import path from 'node:path'
import { summarizeText } from '../decision.js'
import { parsePatchTargets } from './patch.js'
import {
  createProtectedMatcher,
  isWithinRoot,
  resolveConfigPath,
  temporaryRoots,
} from './paths.js'
import {
  classifyCommand,
  classifyScheduledTool,
  isReadOnlyMcpTool,
  packDisabled,
  parseMcpToolName,
  BLOCKED_TOOL_PACK,
  MAINTENANCE_GATE_PACK,
  MCP_PACK,
  PACKS,
  PATH_BOUNDARY_PACK,
  PROTECTED_ASSET_PACK,
  SCHEDULE_PACK,
} from './rules.js'
import { analyzeShell } from './shell.js'
import { hitFromCommand, hitFromPack, pathKey } from '../shared.js'

const SHELL_DIALECTS = new Map([
  ['pwsh', 'pwsh'],
  ['bash', 'bash'],
])
const FILE_WRITE_TOOLS = new Set(['write', 'edit', 'apply_patch'])
const HARD_DELETE_PACK = PACKS.find((pack) => pack.id === 'hard-delete')

function shellCommandOf(exec, toolName) {
  const args = exec?.arguments
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error(`${toolName} arguments must be an object`)
  }
  const command = args.command
  if (typeof command !== 'string' || command.trim() === '') {
    throw new Error(`${toolName} arguments.command must be a non-empty string`)
  }
  return command
}

function validatePatchPath(value, toolName) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${toolName} contains an empty path`)
  }
  if (value.includes('\0')) {
    throw new Error(`${toolName} path contains a NUL byte`)
  }
  return value
}

function fileToolTargets(exec, toolName, projectRoot) {
  const args = exec?.arguments
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error(`${toolName} arguments must be an object`)
  }
  if (toolName === 'write' || toolName === 'edit') {
    const raw = validatePatchPath(args.file_path, `${toolName} arguments.file_path`)
    return {
      paths: [path.resolve(projectRoot, raw)],
      deletePath: undefined,
    }
  }
  if (typeof args.input !== 'string') {
    throw new Error('apply_patch arguments.input must be a string')
  }
  const parsed = parsePatchTargets(args.input)
  if (!parsed.ok) {
    throw new Error(`apply_patch input could not be parsed: ${parsed.reason}`)
  }
  const paths = []
  let deletePath
  for (const operation of parsed.operations) {
    const source = validatePatchPath(operation.path, 'apply_patch')
    paths.push(path.resolve(projectRoot, source))
    if (operation.kind === 'move') {
      const destination = validatePatchPath(
        operation.destination,
        'apply_patch move destination',
      )
      paths.push(path.resolve(projectRoot, destination))
    }
    if (operation.kind === 'delete' && deletePath === undefined) {
      deletePath = source
    }
  }
  return { paths, deletePath }
}

/**
 * Create the built-in pack evaluator with per-project caches.
 *
 * @param {object} deps Shared options and host accessors.
 * @returns {object}
 */
export function createEvaluator({ options, host }) {
  const gateSet = new Set(options.gates.map(pathKey))
  const tempRoots = temporaryRoots()
  const matcherCache = new Map()
  const rootsCache = new Map()
  let evaluationCache = new WeakMap()

  function approvalPolicyOf(exec) {
    const approval = host.readService('approval')
    const session = exec?.agent?.session
    if (
      approval === undefined || session === undefined
      || typeof approval.overrideOf !== 'function'
    ) return undefined
    return approval.overrideOf(session) ?? 'ask'
  }

  function actionForHit(hit, exec) {
    if (hit.id === MAINTENANCE_GATE_PACK.id) return 'deny'
    if (options.mode === 'deny') return 'deny'
    return approvalPolicyOf(exec) === 'ask' ? 'ask' : 'deny'
  }

  function matcherFor(projectRoot) {
    let matcher = matcherCache.get(projectRoot)
    if (matcher === undefined) {
      matcher = createProtectedMatcher({
        projectRoot,
        patterns: options.protectedPatterns,
        home: options.home,
      })
      matcherCache.set(projectRoot, matcher)
    }
    return matcher
  }

  function rootsFor(projectRoot) {
    let roots = rootsCache.get(projectRoot)
    if (roots === undefined) {
      roots = [projectRoot]
      if (options.allowTemp) roots.push(...tempRoots)
      for (const value of options.allowedWriteRoots) {
        roots.push(resolveConfigPath(value, {
          baseDir: projectRoot,
          home: options.home,
        }))
      }
      rootsCache.set(projectRoot, roots)
    }
    return roots
  }

  function pathViolation(target, projectRoot) {
    const summary = `Path: ${summarizeText(target, 200)}`
    if (gateSet.has(pathKey(target))) {
      return hitFromPack(MAINTENANCE_GATE_PACK, summary)
    }
    if (
      !packDisabled(options.disabledPacks, PROTECTED_ASSET_PACK.id)
      && matcherFor(projectRoot).matches(target)
    ) {
      return hitFromPack(PROTECTED_ASSET_PACK, summary)
    }
    if (!packDisabled(options.disabledPacks, PATH_BOUNDARY_PACK.id)) {
      const allowed = rootsFor(projectRoot).some((root) => (
        isWithinRoot(root, target)
      ))
      if (!allowed) return hitFromPack(PATH_BOUNDARY_PACK, summary)
    }
    return undefined
  }

  function inspectPaths(targets, projectRoot) {
    let firstHit
    for (const target of targets) {
      const hit = pathViolation(target, projectRoot)
      if (hit === undefined) continue
      if (hit.id === MAINTENANCE_GATE_PACK.id) return hit
      if (firstHit === undefined) firstHit = hit
    }
    return firstHit
  }

  function evaluateFileTool(exec, toolName, workspace) {
    if (workspace === undefined) {
      throw new Error(
        `Cannot determine the session workspace for ${toolName}; path policy cannot be evaluated.`,
      )
    }
    const targets = fileToolTargets(exec, toolName, workspace)
    const pathHit = inspectPaths(targets.paths, workspace)
    if (pathHit !== undefined) return pathHit
    if (
      targets.deletePath !== undefined
      && !packDisabled(options.disabledPacks, 'hard-delete')
    ) {
      return hitFromPack(
        HARD_DELETE_PACK,
        `Patch delete: ${summarizeText(targets.deletePath, 200)}`,
        'apply_patch delete',
      )
    }
    return undefined
  }

  function evaluateShellTool(exec, toolName, dialect, workspace) {
    if (workspace === undefined) {
      throw new Error(
        `Cannot determine the session workspace for ${toolName}; path policy cannot be evaluated.`,
      )
    }
    const command = shellCommandOf(exec, toolName)
    const analysis = analyzeShell(command, {
      shell: dialect,
      cwd: workspace,
      home: options.home,
    })
    const commandHit = classifyCommand(command, options.disabledPacks, {
      shell: dialect,
      commands: analysis.commands,
      allowPackagePublish: options.allowPackagePublish === true,
    })
    let firstPathHit
    for (const write of analysis.writes) {
      if (typeof write.path !== 'string') continue
      const hit = pathViolation(write.path, workspace)
      if (hit === undefined) continue
      if (hit.id === MAINTENANCE_GATE_PACK.id) return hit
      if (firstPathHit === undefined) firstPathHit = hit
    }
    if (commandHit !== undefined) return hitFromCommand(commandHit, command)
    return firstPathHit
  }

  function evaluateMcpTool(toolName) {
    if (packDisabled(options.disabledPacks, MCP_PACK.id)) return undefined
    const parsed = parseMcpToolName(toolName)
    if (parsed === undefined || parsed.malformed === true) {
      throw new Error(
        `MCP tool name "${toolName}" cannot be parsed into server and tool components.`,
      )
    }
    if (options.mcpAllowedTools.some((pattern) => pattern.test(toolName))) {
      return undefined
    }
    if (isReadOnlyMcpTool(toolName, parsed.tool, options.mcpReadOnlyPrefixes)) {
      return undefined
    }
    return hitFromPack(MCP_PACK, `Tool: ${summarizeText(toolName, 200)}`)
  }

  function evaluateScheduleTool(toolName) {
    if (packDisabled(options.disabledPacks, SCHEDULE_PACK.id)) return undefined
    const kind = classifyScheduledTool(toolName, options.scheduleReadOnlyTools)
    if (kind !== 'mutating') return undefined
    return hitFromPack(SCHEDULE_PACK, `Tool: ${summarizeText(toolName, 200)}`)
  }

  function evaluateBlockedTool(toolName) {
    if (packDisabled(options.disabledPacks, BLOCKED_TOOL_PACK.id)) {
      return undefined
    }
    if (!options.blockedTools.includes(toolName.toLowerCase())) return undefined
    return hitFromPack(BLOCKED_TOOL_PACK, `Tool: ${summarizeText(toolName, 200)}`)
  }

  function evaluateBuiltin(exec, toolName, workspace) {
    const blockedHit = evaluateBlockedTool(toolName)
    if (blockedHit !== undefined) return blockedHit
    const dialect = SHELL_DIALECTS.get(toolName)
    if (dialect !== undefined) {
      return evaluateShellTool(exec, toolName, dialect, workspace)
    }
    if (FILE_WRITE_TOOLS.has(toolName)) {
      return evaluateFileTool(exec, toolName, workspace)
    }
    if (toolName.startsWith('mcp__')) return evaluateMcpTool(toolName)
    return evaluateScheduleTool(toolName)
  }

  function entryFor(exec, toolName, workspace) {
    if (evaluationCache.has(exec)) return evaluationCache.get(exec)
    const entry = {
      toolName,
      workspace,
      hit: evaluateBuiltin(exec, toolName, workspace),
    }
    evaluationCache.set(exec, entry)
    return entry
  }

  function invalidateCaches() {
    rootsCache.clear()
    evaluationCache = new WeakMap()
  }

  return { actionForHit, entryFor, invalidateCaches }
}
