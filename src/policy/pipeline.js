import {
  CODES,
  askDecision,
  builtinAskReason,
  builtinDisplayReason,
  cancelDecision,
  denyDecision,
  describeHit,
  summarizeHookText,
  summarizeText,
} from '../decision.js'
import { HOOK_EVENT } from '../events.js'
import { runPolicyHook } from '../hooks/runner.js'
import {
  callIdOf,
  errorMessage,
  sessionIdOf,
  toolNameOf,
} from '../shared.js'

/**
 * Create the pre-execute waterfall listener and monotonic guard callback.
 *
 * @param {object} deps Shared collaborators for tool-call evaluation.
 * @returns {{ listener: Function, guard: Function }}
 */
export function createPipeline({
  options,
  host,
  evaluator,
  hookSource,
  writeLog,
}) {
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

  function loadHooksOrEmpty() {
    return options.errors.length > 0
      ? { hooks: [], errors: [] }
      : hookSource.loadDirectoryHooks()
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
      const activeGate = host.findActiveGate()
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
      const directoryHooks = loadHooksOrEmpty()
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
      const workspace = host.resolveWorkspace(exec)
      const hit = evaluator.entryFor(exec, toolName, workspace).hit
      const baseAction = hit === undefined
        ? 'allow'
        : evaluator.actionForHit(hit, exec)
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
      const matchingHooks = hookSource.matchingHooksFor(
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
      if (host.findActiveGate() !== undefined) return undefined
      const toolName = toolNameOf(exec)
      const directoryHooks = loadHooksOrEmpty()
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
      const workspace = host.resolveWorkspace(exec)
      const cached = evaluator.entryFor(exec, toolName, workspace)
      const hit = cached.hit
      if (hit === undefined) return undefined
      if (evaluator.actionForHit(hit, exec) !== 'deny') return undefined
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

  return { listener, guard }
}
