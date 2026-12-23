import { CODES, summarizeText } from '../decision.js'
import { HOOK_EVENT, normalizeHookEvent } from '../events.js'
import { runPolicyHook } from './runner.js'
import { errorMessage } from '../shared.js'

/**
 * Create passive listeners for agent, approval, and user-question events.
 *
 * @param {object} deps Shared lifecycle and collaborator dependencies.
 * @returns {object}
 */
export function createObserver({
  options,
  lifecycle,
  notifier,
  warn,
  writeLog,
  host,
  hookSource,
}) {
  const previousAgentStatus = new Map()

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
      : host.resolveWorkspace({ agent })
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
    const hooks = hookSource.matchingHooksFor(
      eventId, subject, directoryHooks,
    )
    if (hooks.length === 0) return
    void runObserverHookList(eventId, hooks, payload).catch((error) => {
      warn(
        `dsh-policy-guard: observer hooks for ${eventId} failed: `
          + errorMessage(error),
      )
    })
  }

  function seedAgentStatuses() {
    const registry = host.readService('agents')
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
      const directoryHooks = hookSource.loadDirectoryForEvent(
        HOOK_EVENT.AGENT_STATUS,
      )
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
      const directoryHooks = hookSource.loadDirectoryForEvent(
        HOOK_EVENT.AGENT_CREATED,
      )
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
      const directoryHooks = hookSource.loadDirectoryForEvent(
        HOOK_EVENT.AGENT_DISPOSED,
      )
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
    const directoryHooks = hookSource.loadDirectoryForEvent(
      HOOK_EVENT.APPROVAL_REQUEST,
    )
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
    const directoryHooks = hookSource.loadDirectoryForEvent(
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

  return {
    seedAgentStatuses,
    handlers: {
      onAgentStatus,
      onAgentCreated,
      onAgentDisposed,
      onApprovalRequest,
      onUserQuestionsRequest,
    },
  }
}
