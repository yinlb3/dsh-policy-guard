import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAuditLog } from './audit.js'
import { normalizeConfig } from './config.js'
import {
  askDecision,
  builtinAskReason,
  builtinDisplayReason,
  cancelDecision,
  denyDecision,
  describeHit,
  summarizeCommand,
  summarizeHookText,
  summarizeText,
} from './decision.js'
import { runPolicyHook } from './hooks.js'
import { parsePatchTargets } from './patch.js'
import {
  createProtectedMatcher,
  isWithinRoot,
  resolveConfigPath,
  temporaryRoots,
} from './paths.js'
import { HOOK_EVENT, normalizeHookEvent } from './events.js'
import { readHookDirectory } from './hook-directory.js'
import { createToastNotifier } from './notify.js'
import {
  classifyCommand,
  classifyScheduledTool,
  isReadOnlyMcpTool,
  packDisabled,
  parseMcpToolName,
  MAINTENANCE_GATE_PACK,
  MCP_PACK,
  PACKS,
  PATH_BOUNDARY_PACK,
  PROTECTED_ASSET_PACK,
  SCHEDULE_PACK,
} from './rules.js'
import { analyzeShell } from './shell.js'

export const name = 'dsh-policy-guard'
export const inject = ['tools']

const SHELL_DIALECTS = new Map([
  ['pwsh', 'pwsh'],
  ['bash', 'bash'],
])
const FILE_WRITE_TOOLS = new Set(['write', 'edit', 'apply_patch'])
const PLUGIN_ROOT = path.dirname(fileURLToPath(import.meta.url))
const RECYCLE_HELPER = process.platform === 'win32'
  ? path.join(PLUGIN_ROOT, 'bin', 'recycle.ps1')
  : path.join(PLUGIN_ROOT, 'bin', 'recycle.sh')
const TOAST_HELPER = path.join(PLUGIN_ROOT, 'bin', 'toast.ps1')
const HARD_DELETE_PACK = PACKS.find((pack) => pack.id === 'hard-delete')

const CODES = {
  denied: 'DSH_POLICY_GUARD_DENIED',
  config: 'DSH_POLICY_GUARD_CONFIG',
  failed: 'DSH_POLICY_GUARD_FAILED',
  hookDenied: 'DSH_POLICY_GUARD_HOOK_DENIED',
  hookFailed: 'DSH_POLICY_GUARD_HOOK_FAILED',
  eventHookFailed: 'DSH_POLICY_GUARD_EVENT_HOOK_FAILED',
}

function caseInsensitivePaths() {
  return process.platform === 'win32' || process.platform === 'darwin'
}

function pathKey(value) {
  const resolved = path.resolve(value)
  return caseInsensitivePaths() ? resolved.toLowerCase() : resolved
}

function recycleInstruction() {
  if (process.platform === 'win32') {
    return `Recycle helper: ${RECYCLE_HELPER} (in pwsh: & "${RECYCLE_HELPER}" -Paths <path>).`
  }
  return `Recycle helper: ${RECYCLE_HELPER} (run: bash "${RECYCLE_HELPER}" <path>).`
}

function hitFromPack(pack, summary, detail) {
  return {
    id: pack.id,
    label: pack.label,
    labelZh: pack.labelZh,
    hint: pack.id === 'hard-delete'
      ? `${pack.hint} ${recycleInstruction()}`
      : pack.hint,
    summary,
    ...(detail === undefined ? {} : { detail }),
  }
}

function hitFromCommand(commandHit, command) {
  return hitFromPack(commandHit, `Command: ${summarizeCommand(command)}`, commandHit.detail)
}

function toolNameOf(exec) {
  return typeof exec?.name === 'string' && exec.name !== ''
    ? exec.name
    : undefined
}

function callIdOf(exec) {
  return typeof exec?.callId === 'string' ? exec.callId : undefined
}

function sessionIdOf(exec) {
  const session = exec?.agent?.session
  const id = session?.id ?? exec?.agent?.id
  return typeof id === 'string' ? id : undefined
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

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
 * Register the guard on one DSH profile.
 *
 * @param {object} ctx Cordis context with the tools service.
 * @param {object} [config] Row configuration from cordis.patch.yml.
 * @param {object} [internals] Test-only collaborators; DSH passes two args.
 */
export function apply(ctx, config = {}, internals = {}) {
  let options
  try {
    options = normalizeConfig(config)
  } catch (error) {
    options = normalizeConfig(undefined)
    options.errors.push(
      `configuration could not be normalized: ${errorMessage(error)}`,
    )
  }
  const warn = (message) => {
    try {
      ctx.logger?.warn?.(message)
    } catch {
      // The logger is optional and never changes a guard decision.
    }
  }
  if (options.errors.length > 0) {
    warn(`dsh-policy-guard configuration errors: ${options.errors.join('; ')}`)
  }
  const audit = createAuditLog({ filePath: options.logPath, warn })
  const notifier = internals.notifier ?? createToastNotifier({
    enabled: options.notifications,
    scriptPath: TOAST_HELPER,
    platform: options.platform,
    warn,
  })
  const lifecycle = new AbortController()
  const previousAgentStatus = new Map()
  const reportedDirectoryErrors = new Set()
  const gatePaths = options.gates
  const gateSet = new Set(gatePaths.map(pathKey))
  const tempRoots = temporaryRoots()
  const matcherCache = new Map()
  const rootsCache = new Map()
  const evaluationCache = new WeakMap()

  function readService(serviceName) {
    try {
      return typeof ctx.get === 'function' ? ctx.get(serviceName) : undefined
    } catch {
      return undefined
    }
  }

  function findActiveGate() {
    for (const gate of gatePaths) {
      try {
        if (fs.existsSync(gate)) return gate
      } catch {
        // An unreadable gate is treated as absent.
      }
    }
    return undefined
  }

  function resolveWorkspace(exec) {
    const hostCwd = exec?.host?.cwd
    if (typeof hostCwd === 'string' && hostCwd !== '') {
      return path.resolve(hostCwd)
    }
    const session = exec?.agent?.session
    if (session !== undefined) {
      const workingDirectory = readService('workingDirectory')
      if (workingDirectory !== undefined) {
        try {
          if (typeof workingDirectory.host === 'function') {
            const host = workingDirectory.host(session)
            if (host !== undefined && typeof host.cwd === 'string'
              && host.cwd !== '') {
              return path.resolve(host.cwd)
            }
          }
        } catch {
          // Fall back to the session directory below.
        }
        try {
          const current = workingDirectory.get(session)
          if (typeof current === 'string' && current !== '') {
            return path.resolve(current)
          }
        } catch {
          // Fall back to the session header below.
        }
      }
      const recorded = session.header?.cwd
      if (typeof recorded === 'string' && recorded !== '') {
        return path.resolve(recorded)
      }
    }
    return undefined
  }

  function loadDirectoryHooks() {
    if (options.hooksDir === false) return { hooks: [], errors: [] }
    return readHookDirectory(options.hooksDir)
  }

  function reportDirectoryErrorsForEvent(eventId, errors) {
    if (errors.length === 0) return
    const unseen = errors.filter((error) => (
      !reportedDirectoryErrors.has(`${eventId}\0${error}`)
    ))
    if (unseen.length === 0) return
    for (const error of unseen) {
      reportedDirectoryErrors.add(`${eventId}\0${error}`)
    }
    const detail = summarizeText(unseen.join('; '), 800)
    warn(`dsh-policy-guard hook directory errors for ${eventId}: ${detail}`)
    writeLog({
      event: 'eventHook',
      hookEvent: eventId,
      layer: 'event-hook',
      decision: 'error',
      code: CODES.config,
      reason: `DSH Policy Guard hook directory configuration error: ${detail}`,
      error: detail,
    }, true)
  }

  function loadDirectoryForEvent(eventId) {
    const directory = loadDirectoryHooks()
    reportDirectoryErrorsForEvent(eventId, directory.errors)
    return directory
  }

  function agentIdOf(agent) {
    return typeof agent?.id === 'string' && agent.id !== ''
      ? agent.id
      : undefined
  }

  function isSubagentAgent(agent) {
    try {
      return agent?.session?.header?.origin === 'subagent'
    } catch {
      return false
    }
  }

  function eventBaseFields(agent) {
    const workspace = agent === undefined || agent === null
      ? undefined
      : resolveWorkspace({ agent })
    const session = agent?.session
    const sessionId = session?.id ?? agent?.id
    return {
      agent_id: agentIdOf(agent),
      session_id: typeof sessionId === 'string' && sessionId !== ''
        ? sessionId
        : undefined,
      cwd: workspace,
      subagent: agent === undefined || agent === null
        ? undefined
        : isSubagentAgent(agent),
    }
  }

  function buildEventPayload(eventId, agent, extra = {}) {
    const definition = normalizeHookEvent(eventId)
    const fields = eventBaseFields(agent)
    return {
      hook_event_name: definition?.hookEventName,
      event: eventId,
      ...fields,
      guard: {
        version: 1,
        project_root: fields.cwd,
      },
      ...extra,
    }
  }

  function matchingHooksFor(eventId, subject, directoryHooks) {
    const subjectText = typeof subject === 'string' ? subject : ''
    const matches = (hook) => (
      hook.event === eventId
      && (hook.matcher === undefined || hook.matcher.test(subjectText))
    )
    return [
      ...options.hooks.filter(matches),
      ...directoryHooks.hooks.filter(matches),
    ]
  }

  function reportObserverFailure(eventId, hook, result, payload) {
    const detail = summarizeText(
      result.message ?? 'unknown hook failure',
      800,
    )
    const reason = `DSH Policy Guard event hook '${hook.id}' failed for ${eventId}: ${detail}`
    warn(`dsh-policy-guard: ${reason}`)
    writeLog({
      event: 'eventHook',
      hookEvent: eventId,
      layer: 'event-hook',
      hook: hook.id,
      decision: 'error',
      code: CODES.eventHookFailed,
      hookCode: result.code,
      exitCode: result.exitCode,
      sessionId: payload.session_id,
      reason,
      error: detail,
    }, true)
  }

  async function runObserverHookList(eventId, hooks, payload) {
    for (const hook of hooks) {
      if (lifecycle.signal.aborted) return
      let result
      try {
        result = await runPolicyHook(hook, payload, {
          cwd: payload.cwd,
          signal: lifecycle.signal,
          observe: true,
        })
      } catch (error) {
        result = {
          action: 'error',
          code: 'DSH_HOOK_DISPATCH',
          message: errorMessage(error),
        }
      }
      if (result.action === 'cancel') return
      if (result.action === 'error') {
        reportObserverFailure(eventId, hook, result, payload)
      }
    }
  }

  function scheduleObserverHooks(
    eventId,
    subject,
    payload,
    directoryHooks,
  ) {
    const hooks = matchingHooksFor(eventId, subject, directoryHooks)
    if (hooks.length === 0) return
    void runObserverHookList(eventId, hooks, payload).catch((error) => {
      warn(
        `dsh-policy-guard: observer hooks for ${eventId} failed: `
          + errorMessage(error),
      )
    })
  }

  function seedAgentStatuses() {
    const registry = readService('agents')
    if (registry === undefined) return
    let agents
    try {
      agents = typeof registry.list === 'function' ? registry.list() : undefined
    } catch {
      return
    }
    if (agents === undefined || agents === null) return
    if (!Array.isArray(agents)) {
      if (typeof agents[Symbol.iterator] !== 'function') return
      try {
        agents = [...agents]
      } catch {
        return
      }
    }
    for (const agent of agents) {
      if (
        agent !== null
        && typeof agent === 'object'
        && typeof agent.status === 'string'
      ) {
        previousAgentStatus.set(agent, agent.status)
      }
    }
  }

  function approvalPolicyOf(exec) {
    const approval = readService('approval')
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

  function evaluateBuiltin(exec, toolName, workspace) {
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

  function builtinFor(exec, toolName, workspace) {
    if (evaluationCache.has(exec)) return evaluationCache.get(exec).hit
    const hit = evaluateBuiltin(exec, toolName, workspace)
    evaluationCache.set(exec, { toolName, workspace, hit })
    return hit
  }

  function configFailure(extraErrors = []) {
    const detail = summarizeText(
      [...options.errors, ...extraErrors].join('; '),
      800,
    )
    return {
      error: detail,
      reason: `DSH Policy Guard configuration is invalid: ${detail}. Tool calls stay blocked until the user fixes the configuration.`,
    }
  }

  function hookPayload(exec, toolName, workspace, baseAction, hit, callId, sessionId) {
    return {
      hook_event_name: 'PreToolUse',
      tool_name: toolName,
      tool_input: exec.arguments,
      cwd: workspace,
      session_id: sessionId,
      call_id: callId,
      guard: {
        version: 1,
        project_root: workspace,
        builtin_action: baseAction,
        builtin_pack: hit?.id,
        builtin_summary: hit?.summary,
      },
    }
  }

  function writeLog(record, force = false) {
    if (!audit.enabled) return
    if (record.decision === 'allow' && !options.logAllowed && !force) return
    audit.write(record)
  }

  function baseFields(exec) {
    return {
      event: 'preToolUse',
      tool: toolNameOf(exec),
      callId: callIdOf(exec),
      sessionId: sessionIdOf(exec),
    }
  }

  function handleFailure(exec, error, layer) {
    const message = errorMessage(error)
    const reason = `DSH Policy Guard failed closed: ${message}`
    const decision = denyDecision(reason, CODES.failed)
    writeLog({
      ...baseFields(exec),
      layer,
      decision: 'deny',
      code: CODES.failed,
      reason: decision.reason,
      error: summarizeText(message, 800),
    })
    return decision
  }

  function handleAgentStatus(payload) {
    try {
      const agent = payload?.agent
      if (agent === null || typeof agent !== 'object') return
      const status = typeof payload?.status === 'string'
        ? payload.status
        : undefined
      if (status === undefined) return
      const previousStatus = previousAgentStatus.get(agent)
      previousAgentStatus.set(agent, status)
      const observerPayload = buildEventPayload(
        HOOK_EVENT.AGENT_STATUS,
        agent,
        {
          status,
          previous_status: previousStatus,
        },
      )
      const directoryHooks = loadDirectoryForEvent(HOOK_EVENT.AGENT_STATUS)
      scheduleObserverHooks(
        HOOK_EVENT.AGENT_STATUS,
        status,
        observerPayload,
        directoryHooks,
      )
      if (
        previousStatus === 'running'
        && status === 'idle'
        && !isSubagentAgent(agent)
      ) {
        notifier.notify('idle')
      }
    } catch (error) {
      warn(
        `dsh-policy-guard: agent-status handling failed: ${errorMessage(error)}`,
      )
    }
  }

  function handleAgentCreated(payload) {
    try {
      const agent = payload?.agent
      if (agent !== null && typeof agent === 'object') {
        if (typeof agent.status === 'string') {
          previousAgentStatus.set(agent, agent.status)
        }
      }
      const source = typeof payload?.source === 'string'
        ? payload.source
        : undefined
      const observerPayload = buildEventPayload(
        HOOK_EVENT.AGENT_CREATED,
        agent,
        { source },
      )
      const directoryHooks = loadDirectoryForEvent(HOOK_EVENT.AGENT_CREATED)
      scheduleObserverHooks(
        HOOK_EVENT.AGENT_CREATED,
        source ?? '',
        observerPayload,
        directoryHooks,
      )
    } catch (error) {
      warn(
        `dsh-policy-guard: agent-created handling failed: ${errorMessage(error)}`,
      )
    }
  }

  function handleAgentDisposed(payload) {
    try {
      const agent = payload?.agent
      if (agent !== null && typeof agent === 'object') {
        previousAgentStatus.delete(agent)
      }
      const observerPayload = buildEventPayload(
        HOOK_EVENT.AGENT_DISPOSED,
        agent,
      )
      const directoryHooks = loadDirectoryForEvent(HOOK_EVENT.AGENT_DISPOSED)
      scheduleObserverHooks(
        HOOK_EVENT.AGENT_DISPOSED,
        agentIdOf(agent) ?? '',
        observerPayload,
        directoryHooks,
      )
    } catch (error) {
      warn(
        `dsh-policy-guard: agent-disposed handling failed: ${errorMessage(error)}`,
      )
    }
  }

  function notifyApprovalRequest(request) {
    const toolName = typeof request?.toolName === 'string'
      ? request.toolName
      : undefined
    const observerPayload = buildEventPayload(
      HOOK_EVENT.APPROVAL_REQUEST,
      request?.agent,
      {
        tool_name: toolName,
        reason: typeof request?.reason === 'string'
          ? request.reason
          : undefined,
        call_id: typeof request?.callId === 'string'
          ? request.callId
          : undefined,
      },
    )
    const directoryHooks = loadDirectoryForEvent(HOOK_EVENT.APPROVAL_REQUEST)
    scheduleObserverHooks(
      HOOK_EVENT.APPROVAL_REQUEST,
      toolName ?? '',
      observerPayload,
      directoryHooks,
    )
    notifier.notify('approval')
  }

  function notifyUserQuestionsRequest(request) {
    const questions = Array.isArray(request?.questions)
      ? request.questions
      : []
    const subject = questions.find((question) => (
      typeof question?.intent?.kind === 'string'
    ))?.intent.kind ?? 'question'
    const observerPayload = buildEventPayload(
      HOOK_EVENT.USER_QUESTIONS_REQUEST,
      request?.agent,
      {
        questions,
        question_count: questions.length,
        call_id: typeof request?.wait?.callId === 'string'
          ? request.wait.callId
          : undefined,
        timed: typeof request?.wait?.timed === 'boolean'
          ? request.wait.timed
          : undefined,
      },
    )
    const directoryHooks = loadDirectoryForEvent(
      HOOK_EVENT.USER_QUESTIONS_REQUEST,
    )
    scheduleObserverHooks(
      HOOK_EVENT.USER_QUESTIONS_REQUEST,
      subject,
      observerPayload,
      directoryHooks,
    )
    notifier.notify('question')
  }

  const onAgentStatus = (payload) => {
    handleAgentStatus(payload)
  }

  const onAgentCreated = (payload) => {
    handleAgentCreated(payload)
  }

  const onAgentDisposed = (payload) => {
    handleAgentDisposed(payload)
  }

  const onApprovalRequest = (request, next) => {
    const downstream = next()
    try {
      notifyApprovalRequest(request)
    } catch (error) {
      warn(
        `dsh-policy-guard: approval-request handling failed: ${errorMessage(error)}`,
      )
    }
    return downstream
  }

  const onUserQuestionsRequest = (request, next) => {
    const downstream = next()
    try {
      notifyUserQuestionsRequest(request)
    } catch (error) {
      warn(
        `dsh-policy-guard: user-questions-request handling failed: `
          + errorMessage(error),
      )
    }
    return downstream
  }

  const listener = async (exec, next) => {
    if (exec?.signal?.aborted === true) return cancelDecision()
    try {
      const toolName = toolNameOf(exec)
      const callId = callIdOf(exec)
      const sessionId = sessionIdOf(exec)
      const fields = {
        event: 'preToolUse',
        tool: toolName,
        callId,
        sessionId,
      }
      const activeGate = findActiveGate()
      if (activeGate !== undefined) {
        writeLog({
          ...fields,
          layer: 'pre-execute',
          decision: 'allow',
          pack: 'maintenance',
          gate: activeGate,
          reason: 'Maintenance gate is active.',
        }, true)
        return next()
      }
      const directoryHooks = options.errors.length > 0
        ? { hooks: [], errors: [] }
        : loadDirectoryHooks()
      if (options.errors.length > 0 || directoryHooks.errors.length > 0) {
        const failure = configFailure(directoryHooks.errors)
        const decision = denyDecision(failure.reason, CODES.config)
        writeLog({
          ...fields,
          layer: 'pre-execute',
          decision: 'deny',
          code: CODES.config,
          reason: decision.reason,
          error: failure.error,
        })
        return decision
      }
      if (toolName === undefined) {
        const reason = 'DSH Policy Guard failed closed: the tool call has no usable tool name.'
        const decision = denyDecision(reason, CODES.failed)
        writeLog({
          ...fields,
          layer: 'pre-execute',
          decision: 'deny',
          code: CODES.failed,
          reason: decision.reason,
          error: 'missing tool name',
        })
        return decision
      }
      const workspace = resolveWorkspace(exec)
      const hit = builtinFor(exec, toolName, workspace)
      const baseAction = hit === undefined
        ? 'allow'
        : actionForHit(hit, exec)
      if (baseAction === 'deny') {
        const decision = denyDecision(
          describeHit(hit, hit.summary),
          CODES.denied,
        )
        writeLog({
          ...fields,
          cwd: workspace,
          layer: 'pre-execute',
          decision: 'deny',
          code: CODES.denied,
          pack: hit.id,
          summary: hit.summary,
          detail: hit.detail,
          reason: decision.reason,
        })
        return decision
      }
      let hookAsk
      let hookDeny
      let hookFailure
      const matchingHooks = matchingHooksFor(
        HOOK_EVENT.PRE_TOOL,
        toolName,
        directoryHooks,
      )
      if (matchingHooks.length > 0) {
        if (workspace === undefined) {
          throw new Error(
            `Cannot determine the session workspace for ${toolName}; policy hooks cannot run.`,
          )
        }
        const payload = hookPayload(
          exec, toolName, workspace, baseAction, hit, callId, sessionId,
        )
        for (const hook of matchingHooks) {
          const result = await runPolicyHook(hook, payload, {
            cwd: workspace,
            signal: exec.signal,
          })
          if (result.action === 'cancel') return cancelDecision()
          if (result.action === 'error') {
            hookFailure = { hook, result }
            break
          }
          if (result.action === 'deny') {
            hookDeny = { hook, result }
            break
          }
          if (result.action === 'ask' && baseAction === 'allow'
            && hookAsk === undefined) {
            hookAsk = { hook, result }
          }
        }
      }
      if (hookFailure !== undefined) {
        const { hook, result } = hookFailure
        const detail = summarizeText(
          result.message ?? 'unknown hook failure',
          800,
        )
        const decision = denyDecision(
          `DSH Policy Guard failed closed: policy hook '${hook.id}' could not decide this call: ${detail}`,
          CODES.hookFailed,
          'DshPolicyGuardHook',
        )
        writeLog({
          ...fields,
          cwd: workspace,
          layer: 'pre-execute',
          decision: 'deny',
          code: CODES.hookFailed,
          pack: hit?.id,
          summary: hit?.summary,
          hook: hook.id,
          hookCode: result.code,
          exitCode: result.exitCode,
          reason: decision.reason,
          error: detail,
        })
        return decision
      }
      if (hookDeny !== undefined) {
        const { hook, result } = hookDeny
        const code = result.code ?? CODES.hookDenied
        const decision = denyDecision(
          summarizeHookText(
            result.reason ?? `Policy hook '${hook.id}' denied the tool call.`,
          ),
          code,
          'DshPolicyGuardHook',
        )
        writeLog({
          ...fields,
          cwd: workspace,
          layer: 'pre-execute',
          decision: 'deny',
          code,
          pack: hit?.id,
          summary: hit?.summary,
          hook: hook.id,
          exitCode: result.exitCode,
          reason: decision.reason,
        })
        return decision
      }
      if (baseAction === 'ask') {
        const decision = askDecision(
          builtinAskReason(hit, hit.summary),
          builtinDisplayReason(hit, hit.summary),
        )
        writeLog({
          ...fields,
          cwd: workspace,
          layer: 'pre-execute',
          decision: 'ask',
          pack: hit.id,
          summary: hit.summary,
          detail: hit.detail,
          reason: decision.reason,
        })
        return decision
      }
      if (hookAsk !== undefined) {
        const { hook, result } = hookAsk
        const fallback = {
          en: `Policy hook '${hook.id}' requires approval for ${toolName}.`,
          zh: `策略脚本“${hook.id}”要求批准工具调用 ${toolName}。`,
        }
        const displayReason = result.displayReason ?? fallback
        const decision = askDecision(
          summarizeHookText(
            result.reason ?? displayReason.en
              ?? `Approval required by policy hook '${hook.id}'.`,
          ),
          displayReason,
        )
        writeLog({
          ...fields,
          cwd: workspace,
          layer: 'pre-execute',
          decision: 'ask',
          pack: hit?.id,
          summary: hit?.summary,
          hook: hook.id,
          exitCode: result.exitCode,
          reason: decision.reason,
        })
        return decision
      }
      writeLog({
        ...fields,
        cwd: workspace,
        layer: 'pre-execute',
        decision: 'allow',
        pack: hit?.id,
        summary: hit?.summary,
      })
      return next()
    } catch (error) {
      return handleFailure(exec, error, 'pre-execute')
    }
  }

  const guard = (exec) => {
    try {
      if (findActiveGate() !== undefined) return undefined
      const toolName = toolNameOf(exec)
      const directoryHooks = options.errors.length > 0
        ? { hooks: [], errors: [] }
        : loadDirectoryHooks()
      if (options.errors.length > 0 || directoryHooks.errors.length > 0) {
        const failure = configFailure(directoryHooks.errors)
        const decision = denyDecision(failure.reason, CODES.config)
        writeLog({
          ...baseFields(exec),
          layer: 'guard',
          decision: 'deny',
          code: CODES.config,
          reason: decision.reason,
          error: failure.error,
        })
        return { reason: decision.reason, info: decision.info }
      }
      if (toolName === undefined) {
        const reason = 'DSH Policy Guard failed closed: the tool call has no usable tool name.'
        const decision = denyDecision(reason, CODES.failed)
        writeLog({
          ...baseFields(exec),
          layer: 'guard',
          decision: 'deny',
          code: CODES.failed,
          reason: decision.reason,
          error: 'missing tool name',
        })
        return { reason: decision.reason, info: decision.info }
      }
      let cached
      if (evaluationCache.has(exec)) {
        cached = evaluationCache.get(exec)
      } else {
        const workspace = resolveWorkspace(exec)
        const hit = evaluateBuiltin(exec, toolName, workspace)
        cached = { toolName, workspace, hit }
        evaluationCache.set(exec, cached)
      }
      const hit = cached.hit
      if (hit === undefined) return undefined
      if (actionForHit(hit, exec) !== 'deny') return undefined
      const decision = denyDecision(
        describeHit(hit, hit.summary),
        CODES.denied,
      )
      writeLog({
        ...baseFields(exec),
        cwd: cached.workspace,
        layer: 'guard',
        decision: 'deny',
        code: CODES.denied,
        pack: hit.id,
        summary: hit.summary,
        detail: hit.detail,
        reason: decision.reason,
      })
      return { reason: decision.reason, info: decision.info }
    } catch (error) {
      const decision = handleFailure(exec, error, 'guard')
      return { reason: decision.reason, info: decision.info }
    }
  }

  ctx.effect(() => {
    seedAgentStatuses()
    const stops = [
      ctx.on('tools/pre-execute', listener, { prepend: true }),
      ctx.on('agent/status', onAgentStatus, { global: true }),
      ctx.on('agent/created', onAgentCreated, { global: true }),
      ctx.on('agent/disposed', onAgentDisposed, { global: true }),
      ctx.on('approval/request', onApprovalRequest, {
        prepend: true,
        global: true,
      }),
      ctx.on('user-questions/request', onUserQuestionsRequest, {
        prepend: true,
        global: true,
      }),
    ]
    const stopGuard = typeof ctx.tools.guard === 'function'
      ? ctx.tools.guard(guard)
      : undefined
    return () => {
      lifecycle.abort()
      for (const stop of stops) {
        if (typeof stop === 'function') stop()
      }
      if (typeof stopGuard === 'function') stopGuard()
    }
  }, 'dsh-policy-guard lifecycle')
}
