import { createAuditLog } from './audit.js'
import { normalizeConfig } from './config.js'
import { createToastNotifier } from './notify.js'
import { createEvaluator } from './policy/evaluator.js'
import { createPipeline } from './policy/pipeline.js'
import { createObserver } from './hooks/observer.js'
import { createHookSource } from './hooks/source.js'
import { createHostAccess } from './host.js'
import { errorMessage, TOAST_HELPER } from './shared.js'

export const name = 'dsh-policy-guard'
export const inject = ['tools']

const REQUIRED_CONTEXT_METHODS = ['effect', 'get', 'on']

/**
 * Refuse to load on a host missing the interfaces the guard relies on.
 * Throws instead of degrading to an unguarded session.
 *
 * @param {object} ctx Cordis context.
 */
function assertRuntimeInterfaces(ctx) {
  const missing = []
  for (const method of REQUIRED_CONTEXT_METHODS) {
    if (typeof ctx?.[method] !== 'function') missing.push(`ctx.${method}`)
  }
  if (typeof ctx?.tools?.guard !== 'function') missing.push('ctx.tools.guard')
  if (missing.length > 0) {
    throw new Error(
      `dsh-policy-guard cannot start on this DSH runtime: missing required interface(s): ${missing.join(', ')}`,
    )
  }
}

/**
 * Register the guard on one DSH profile.
 *
 * @param {object} ctx Cordis context with the tools service.
 * @param {object} [config] Row configuration from cordis.patch.yml.
 * @param {object} [internals] Test-only collaborators; DSH passes two args.
 */
export function apply(ctx, config = {}, internals = {}) {
  assertRuntimeInterfaces(ctx)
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
  const writeLog = (record, force = false) => {
    if (!audit.enabled) return
    if (record.decision === 'allow' && !options.logAllowed && !force) return
    audit.write(record)
  }

  const host = createHostAccess(ctx, options.gates)
  const hookSource = createHookSource({ options, warn, writeLog })
  const evaluator = createEvaluator({ options, host })
  const pipeline = createPipeline({
    options,
    host,
    evaluator,
    hookSource,
    writeLog,
  })
  const observer = createObserver({
    options,
    lifecycle,
    notifier,
    warn,
    writeLog,
    host,
    hookSource,
  })

  ctx.effect(() => {
    observer.seedAgentStatuses()
    const stops = [
      ctx.on('tools/pre-execute', pipeline.listener, { prepend: true }),
      ctx.on('agent/status', observer.handlers.onAgentStatus, {
        global: true,
      }),
      ctx.on('agent/created', observer.handlers.onAgentCreated, {
        global: true,
      }),
      ctx.on('agent/disposed', observer.handlers.onAgentDisposed, {
        global: true,
      }),
      ctx.on('approval/request', observer.handlers.onApprovalRequest, {
        prepend: true,
        global: true,
      }),
      ctx.on('user-questions/request', observer.handlers.onUserQuestionsRequest, {
        prepend: true,
        global: true,
      }),
    ]
    const stopGuard = ctx.tools.guard(pipeline.guard)
    return () => {
      lifecycle.abort()
      for (const stop of stops) {
        if (typeof stop === 'function') stop()
      }
      if (typeof stopGuard === 'function') stopGuard()
    }
  }, 'dsh-policy-guard lifecycle')
}
