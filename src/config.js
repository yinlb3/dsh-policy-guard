import os from 'node:os'
import path from 'node:path'
import {
  compileTextGlob,
  defaultGateFiles,
  defaultProtectedPaths,
  dshHomeDirectory,
  resolveConfigPath,
} from './policy/paths.js'
import {
  DEFAULT_MCP_READ_ONLY_PREFIXES,
  DEFAULT_BLOCKED_TOOLS,
  DEFAULT_SCHEDULE_READ_ONLY,
} from './policy/rules.js'
import {
  DEFAULT_HOOK_EVENT,
  HOOK_EVENT_IDS,
  normalizeHookEvent,
} from './events.js'

export const DEFAULT_HOOK_TIMEOUT_MS = 10_000
export const MAX_HOOK_TIMEOUT_MS = 600_000

function stringArray(value, field, errors) {
  if (!Array.isArray(value)) {
    errors.push(`${field} must be an array of strings`)
    return undefined
  }
  const result = []
  for (const item of value) {
    if (typeof item !== 'string' || item.trim() === '') {
      errors.push(`${field} must contain only non-empty strings`)
      return undefined
    }
    result.push(item)
  }
  return result
}

/**
 * Compile hook definitions from configuration or a directory manifest.
 *
 * @param {unknown} value Raw hook list.
 * @param {string[]} errors Error sink.
 * @param {object} [options] Compilation options.
 * @param {string} [options.labelPrefix] Field label prefix.
 * @param {(index: number) => string} [options.defaultId] Default id factory.
 * @param {Set<string>} [options.ids] Ids already claimed by another list.
 * @returns {object[]} Normalized hooks.
 */
export function compileHooks(value, errors, {
  labelPrefix = 'hooks',
  defaultId = (index) => `hook-${index + 1}`,
  ids = new Set(),
} = {}) {
  if (value === undefined) return []
  if (!Array.isArray(value)) {
    errors.push(`${labelPrefix} must be an array`)
    return []
  }
  const hooks = []
  for (let index = 0; index < value.length; index += 1) {
    const entry = value[index]
    const label = `${labelPrefix}[${index}]`
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push(`${label} must be an object`)
      continue
    }
    const rawEvent = entry.event === undefined
      ? DEFAULT_HOOK_EVENT
      : entry.event
    const event = normalizeHookEvent(rawEvent)
    if (event === undefined) {
      errors.push(
        `${label}.event must be one of: ${HOOK_EVENT_IDS.join(', ')}`,
      )
      continue
    }
    const rawCommand = entry.command
    let command
    let shell
    if (typeof rawCommand === 'string') {
      if (rawCommand.trim() === '') {
        errors.push(`${label}.command must be a non-empty string or array`)
        continue
      }
      command = rawCommand.trim()
      shell = true
    } else if (Array.isArray(rawCommand)) {
      const argv = rawCommand.map((item) => (
        typeof item === 'string' ? item : undefined
      ))
      if (
        argv.length === 0
        || argv[0] === undefined
        || argv[0].trim() === ''
        || argv.some((item) => item === undefined)
      ) {
        errors.push(
          `${label}.command must be a non-empty string array`
          + ' with a non-empty executable',
        )
        continue
      }
      command = argv
      shell = false
    } else {
      errors.push(`${label}.command must be a non-empty string or array`)
      continue
    }
    const id = entry.id === undefined
      ? defaultId(index)
      : typeof entry.id === 'string' && entry.id.trim() !== ''
        ? entry.id.trim()
        : undefined
    if (id === undefined) {
      errors.push(`${label}.id must be a non-empty string`)
      continue
    }
    if (ids.has(id)) {
      errors.push(`${label}.id duplicates hook id '${id}'`)
      continue
    }
    ids.add(id)
    let timeoutMs = DEFAULT_HOOK_TIMEOUT_MS
    if (entry.timeoutMs !== undefined) {
      if (
        typeof entry.timeoutMs !== 'number'
        || !Number.isInteger(entry.timeoutMs)
        || entry.timeoutMs < 1
        || entry.timeoutMs > MAX_HOOK_TIMEOUT_MS
      ) {
        errors.push(
          `${label}.timeoutMs must be an integer from 1 to ${MAX_HOOK_TIMEOUT_MS}`,
        )
        continue
      }
      timeoutMs = entry.timeoutMs
    }
    let matcher
    if (entry.matcher !== undefined) {
      if (typeof entry.matcher !== 'string') {
        errors.push(`${label}.matcher must be a regular expression string`)
        continue
      }
      try {
        matcher = new RegExp(entry.matcher)
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        errors.push(`${label}.matcher is invalid: ${reason}`)
        continue
      }
    }
    let env
    if (entry.env !== undefined) {
      if (
        entry.env === null
        || typeof entry.env !== 'object'
        || Array.isArray(entry.env)
      ) {
        errors.push(`${label}.env must be an object of strings`)
        continue
      }
      env = {}
      let valid = true
      for (const [key, environmentValue] of Object.entries(entry.env)) {
        if (typeof environmentValue !== 'string') {
          errors.push(`${label}.env.${key} must be a string`)
          valid = false
          break
        }
        env[key] = environmentValue
      }
      if (!valid) continue
    }
    hooks.push({
      id,
      event: event.id,
      eventKind: event.kind,
      hookEventName: event.hookEventName,
      command,
      shell,
      timeoutMs,
      matcher,
      env,
    })
  }
  return hooks
}

function compileAllowedTools(value, errors) {
  if (value === undefined) return []
  if (!Array.isArray(value)) {
    errors.push('mcpAllowedTools must be an array of strings')
    return []
  }
  const patterns = []
  for (const item of value) {
    if (typeof item !== 'string' || item.trim() === '') {
      errors.push('mcpAllowedTools must contain only non-empty strings')
      return []
    }
    patterns.push(compileTextGlob(item.trim()))
  }
  return patterns
}

function normalizeList(value, fallback, field, errors, transform) {
  if (value === undefined) return [...fallback]
  const list = stringArray(value, field, errors)
  if (list === undefined) return [...fallback]
  return transform === undefined ? list : list.map(transform)
}

/**
 * Normalize user configuration. Invalid fields are collected instead of
 * thrown so the caller can fail closed and log one useful reason.
 *
 * @param {unknown} rawConfig Row configuration.
 * @param {{ env?: NodeJS.ProcessEnv, home?: string }} [options]
 * @returns {object}
 */
export function normalizeConfig(rawConfig, {
  env = process.env,
  home = os.homedir(),
  platform = process.platform,
} = {}) {
  const errors = []
  const config = rawConfig === undefined || rawConfig === null
    ? {}
    : rawConfig
  if (typeof config !== 'object' || Array.isArray(config)) {
    errors.push('configuration must be an object')
  }
  const source = typeof config === 'object' && !Array.isArray(config) ? config : {}
  const dshHome = dshHomeDirectory(env, home)

  let mode = 'deny'
  if (source.mode !== undefined) {
    if (source.mode === 'deny' || source.mode === 'auto') mode = source.mode
    else errors.push("mode must be 'deny' or 'auto'")
  }

  let disabledPacks = new Set()
  if (source.disabledPacks !== undefined) {
    const list = stringArray(source.disabledPacks, 'disabledPacks', errors)
    if (list !== undefined) disabledPacks = new Set(list)
  }

  const baseProtected = source.protectedPaths === undefined
    ? defaultProtectedPaths(env)
    : normalizeList(
        source.protectedPaths, defaultProtectedPaths(env),
        'protectedPaths', errors,
      )
  const additionalProtected = source.additionalProtectedPaths === undefined
    ? []
    : normalizeList(
        source.additionalProtectedPaths, [],
        'additionalProtectedPaths', errors,
      )
  const protectedPatterns = [...baseProtected, ...additionalProtected]

  const allowedWriteRoots = source.allowedWriteRoots === undefined
    ? []
    : normalizeList(source.allowedWriteRoots, [], 'allowedWriteRoots', errors)

  let allowTemp = true
  if (source.allowTemp !== undefined) {
    if (typeof source.allowTemp === 'boolean') allowTemp = source.allowTemp
    else errors.push('allowTemp must be a boolean')
  }

  const gateFiles = defaultGateFiles(env, home)
  if (source.gates !== undefined) {
    const list = stringArray(source.gates, 'gates', errors)
    if (list !== undefined) {
      for (const value of list) {
        gateFiles.push(resolveConfigPath(value, { baseDir: dshHome, home }))
      }
    }
  }
  const gates = [...new Set(gateFiles.map((value) => path.resolve(value)))]

  const hooks = compileHooks(source.hooks, errors)

  let hooksDir = resolveConfigPath(path.join('dsh-policy-guard', 'hooks'), {
    baseDir: dshHome,
    home,
  })
  if (source.hooksDir !== undefined) {
    if (
      source.hooksDir === false || source.hooksDir === null
      || source.hooksDir === ''
    ) {
      hooksDir = false
    } else if (typeof source.hooksDir === 'string') {
      hooksDir = resolveConfigPath(source.hooksDir, {
        baseDir: dshHome,
        home,
      })
    } else {
      errors.push(
        'hooksDir must be a string, or false to disable hook directory discovery',
      )
    }
  }

  const mcpReadOnlyPrefixes = normalizeList(
    source.mcpReadOnlyPrefixes,
    DEFAULT_MCP_READ_ONLY_PREFIXES,
    'mcpReadOnlyPrefixes',
    errors,
    (value) => value.toLowerCase(),
  )
  const mcpAllowedTools = compileAllowedTools(source.mcpAllowedTools, errors)
  const scheduleReadOnlyTools = normalizeList(
    source.scheduleReadOnlyTools,
    DEFAULT_SCHEDULE_READ_ONLY,
    'scheduleReadOnlyTools',
    errors,
    (value) => value.toLowerCase(),
  )
  const blockedTools = normalizeList(
    source.blockedTools,
    DEFAULT_BLOCKED_TOOLS,
    'blockedTools',
    errors,
    (value) => value.toLowerCase(),
  )

  let logPath = resolveConfigPath(
    path.join('dsh-policy-guard', 'audit.jsonl'),
    { baseDir: dshHome, home },
  )
  if (source.logPath !== undefined) {
    if (
      source.logPath === false || source.logPath === null
      || source.logPath === ''
    ) {
      logPath = false
    } else if (typeof source.logPath === 'string') {
      logPath = resolveConfigPath(source.logPath, {
        baseDir: dshHome,
        home,
      })
    } else {
      errors.push('logPath must be a string, or false to disable logging')
    }
  }

  let logAllowed = false
  if (source.logAllowed !== undefined) {
    if (typeof source.logAllowed === 'boolean') logAllowed = source.logAllowed
    else errors.push('logAllowed must be a boolean')
  }

  let notifications = false
  if (source.notifications !== undefined) {
    if (typeof source.notifications === 'boolean') {
      notifications = source.notifications
    } else {
      errors.push('notifications must be a boolean')
    }
  }

  let allowPackagePublish = false
  if (source.allowPackagePublish !== undefined) {
    if (typeof source.allowPackagePublish === 'boolean') {
      allowPackagePublish = source.allowPackagePublish
    } else {
      errors.push('allowPackagePublish must be a boolean')
    }
  }

  return {
    mode,
    disabledPacks,
    protectedPatterns,
    allowedWriteRoots,
    allowTemp,
    gates,
    hooks,
    hooksDir,
    notifications,
    allowPackagePublish,
    mcpReadOnlyPrefixes,
    mcpAllowedTools,
    scheduleReadOnlyTools,
    blockedTools,
    logPath,
    logAllowed,
    errors,
    home,
    dshHome,
    platform,
  }
}
