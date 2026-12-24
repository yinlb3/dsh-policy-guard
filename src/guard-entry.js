import { createAuditLog } from './audit.js'
import { normalizeConfig } from './config.js'
import {
  Config,
  unwrapConfigInput,
  watchVolatileOptions,
} from './config-schema.js'
import { summarizeText } from './decision.js'
import { createEvaluator } from './policy/evaluator.js'
import { createPipeline } from './policy/pipeline.js'
import { createObserver } from './hooks/observer.js'
import { createHookSource } from './hooks/source.js'
import { createHostAccess } from './host.js'
import { errorMessage } from './shared.js'
import { recentDenials } from './state.js'

export { Config }
export const name = 'policy-guard'
export const inject = ['tools']

const REQUIRED_CONTEXT_METHODS = ['effect', 'get', 'on']
const MAX_RECENT_DENIALS = 50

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
 * Guard row entry: tool interception, policy hooks, and audit logging.
 * Desktop notifications live in the notify row; panel RPC lives in panel host.
 */
export function apply(ctx, config = {}, internals = {}) {
  assertRuntimeInterfaces(ctx)
  let options
  try {
    options = normalizeConfig(unwrapConfigInput(config))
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
  const notifier = { enabled: false, notify: () => false }
  const lifecycle = new AbortController()
  const writeLog = (record, force = false) => {
    if (record?.decision === 'deny' && typeof record?.tool === 'string') {
      recentDenials.push({
        time: new Date().toISOString(),
        tool: record.tool,
        pack: typeof record.pack === 'string' ? record.pack : undefined,
        layer: typeof record.layer === 'string' ? record.layer : undefined,
        reason: summarizeText(record.reason ?? '', 200),
      })
      if (recentDenials.length > MAX_RECENT_DENIALS) {
        recentDenials.splice(0, recentDenials.length - MAX_RECENT_DENIALS)
      }
    }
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
  const stopVolatileWatch = watchVolatileOptions(
    ctx,
    options,
    config,
    normalizeConfig,
    () => evaluator.invalidateCaches(),
  )

  ctx.effect(() => {
    observer.seedAgentStatuses()
    const stops = [stopVolatileWatch]
    stops.push(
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
    )
    const stopGuard = ctx.tools.guard(pipeline.guard)
    return () => {
      lifecycle.abort()
      for (const stop of stops) {
        try {
          if (typeof stop === 'function') stop()
        } catch {
          // Cleanup failures never leave half-registered hooks behind.
        }
      }
      if (typeof stopGuard === 'function') stopGuard()
    }
  }, 'dsh-policy-guard lifecycle')
}
