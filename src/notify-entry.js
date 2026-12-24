import { createToastNotifier } from './notify.js'
import { errorMessage, TOAST_HELPER } from './shared.js'

export const name = 'dsh-policy-guard-notify'

/**
 * Standalone notification row entry: desktop toasts only, toggled by its own
 * Loader row switch. Never answers approvals or user questions.
 *
 * @param {object} ctx Cordis context.
 * @param {object} [config] Row configuration.
 * @param {object} [internals] Test-only collaborators.
 */
export function apply(ctx, config = {}, internals = {}) {
  const warn = (message) => {
    try {
      ctx.logger?.warn?.(message)
    } catch {
      // Logger is optional.
    }
  }
  const enabled = config?.enabled !== false
  const notifier = internals.notifier ?? createToastNotifier({
    enabled,
    scriptPath: TOAST_HELPER,
    platform: process.platform,
    warn,
  })
  const previousStatus = new Map()
  const lifecycle = new AbortController()

  function isSubagent(agent) {
    try {
      return agent?.session?.header?.origin === 'subagent'
    } catch {
      return false
    }
  }

  function seedStatuses() {
    try {
      const registry = ctx.get?.('agents')
      const agents = typeof registry?.list === 'function' ? registry.list() : []
      for (const agent of agents ?? []) {
        if (agent && typeof agent.status === 'string') {
          previousStatus.set(agent, agent.status)
        }
      }
    } catch {
      // Seed is best-effort only.
    }
  }

  const onAgentStatus = (payload) => {
    try {
      const agent = payload?.agent
      const status = payload?.status
      if (!agent || typeof status !== 'string') return
      const previous = previousStatus.get(agent)
      previousStatus.set(agent, status)
      if (
        previous === 'running'
        && status === 'idle'
        && !isSubagent(agent)
      ) {
        notifier.notify('idle')
      }
    } catch (error) {
      warn(`dsh-policy-guard notify: agent status failed: ${errorMessage(error)}`)
    }
  }

  const tap = (kind) => (request, next) => {
    const downstream = next()
    try {
      if (!lifecycle.signal.aborted) notifier.notify(kind)
    } catch (error) {
      warn(`dsh-policy-guard notify: ${kind} toast failed: ${errorMessage(error)}`)
    }
    return downstream
  }

  ctx.effect(() => {
    seedStatuses()
    const stops = [
      ctx.on('agent/status', onAgentStatus, { global: true }),
      ctx.on('approval/request', tap('approval'), { prepend: true, global: true }),
      ctx.on('user-questions/request', tap('question'), { prepend: true, global: true }),
    ]
    return () => {
      lifecycle.abort()
      previousStatus.clear()
      for (const stop of stops) {
        if (typeof stop === 'function') stop()
      }
    }
  }, 'dsh-policy-guard notifications lifecycle')
}
