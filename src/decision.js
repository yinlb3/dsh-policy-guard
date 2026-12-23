const MAX_SUMMARY_CHARS = 240
const MAX_HOOK_REASON_CHARS = 600

export const ACTION_GUIDANCE =
  'ACTION: choose a permitted alternative; if none exists, skip this step, record it under pending user confirmation in the final report, and continue. Do not request sandbox escalation or wait for the user.'

export const CODES = Object.freeze({
  denied: 'DSH_POLICY_GUARD_DENIED',
  config: 'DSH_POLICY_GUARD_CONFIG',
  failed: 'DSH_POLICY_GUARD_FAILED',
  hookDenied: 'DSH_POLICY_GUARD_HOOK_DENIED',
  hookFailed: 'DSH_POLICY_GUARD_HOOK_FAILED',
  eventHookFailed: 'DSH_POLICY_GUARD_EVENT_HOOK_FAILED',
})

/**
 * Collapse whitespace and bound text used in prompts and logs.
 *
 * @param {unknown} value Raw text.
 * @param {number} [max] Maximum characters.
 * @returns {string}
 */
export function summarizeText(value, max = MAX_SUMMARY_CHARS) {
  const normalized = String(value ?? '').replace(/\s+/g, ' ').trim()
  if (normalized.length <= max) return normalized
  return `${normalized.slice(0, max - 3)}...`
}

/**
 * Bound a shell command for a tool-facing reason.
 *
 * @param {string} command Raw command text.
 * @returns {string}
 */
export function summarizeCommand(command) {
  return summarizeText(command, MAX_SUMMARY_CHARS)
}

/**
 * Bound a policy-hook reason or diagnostic.
 *
 * @param {unknown} value Raw reason.
 * @returns {string}
 */
export function summarizeHookText(value) {
  return summarizeText(value, MAX_HOOK_REASON_CHARS)
}

/**
 * Ensure every denial tells the model to keep moving safely.
 *
 * @param {string} reason Denial reason.
 * @returns {string}
 */
export function appendActionGuidance(reason) {
  const text = summarizeText(reason, 1200)
  if (text.includes('ACTION:')) return text
  return `${text} ${ACTION_GUIDANCE}`.trim()
}

/**
 * Describe a built-in pack hit in English.
 *
 * @param {object} hit Pack metadata.
 * @param {string} [summary] Affected command, path, or tool.
 * @returns {string}
 */
export function describeHit(hit, summary) {
  const subject = summary === undefined || summary === ''
    ? hit.label
    : `${hit.label} (${summary})`
  const hint = typeof hit.hint === 'string' && hit.hint !== ''
    ? ` ${hit.hint}`
    : ''
  return `DSH Policy Guard [${hit.id}]: ${subject}.${hint}`
}

/**
 * Build the reason for an approval prompt.
 *
 * @param {object} hit Pack metadata.
 * @param {string} [summary] Affected command, path, or tool.
 * @returns {string}
 */
export function builtinAskReason(hit, summary) {
  return `Approval required before this tool call. ${describeHit(hit, summary)}`
}

/**
 * Build the bilingual label shown by the approval UI.
 *
 * @param {object} hit Pack metadata.
 * @param {string} [summary] Affected command, path, or tool.
 * @returns {{ en: string, zh: string }}
 */
export function builtinDisplayReason(hit, summary) {
  const suffix = summary === undefined || summary === '' ? '' : ` — ${summary}`
  return {
    en: `DSH Policy Guard [${hit.id}]: ${hit.label}${suffix}`,
    zh: `DSH 守卫[${hit.id}]：${hit.labelZh}${suffix}`,
  }
}

/**
 * Create a deny decision. The action guidance is always included.
 *
 * @param {string} reason Denial reason.
 * @param {string} [code] Stable error code.
 * @param {string} [name] Error name.
 * @returns {object}
 */
export function denyDecision(
  reason,
  code = 'DSH_POLICY_GUARD_DENIED',
  name = 'DshPolicyGuard',
) {
  return {
    kind: 'deny',
    reason: appendActionGuidance(reason),
    info: { name, code },
  }
}

/**
 * Create an ask decision.
 *
 * @param {string} reason English approval reason.
 * @param {{ en: string, zh?: string }} displayReason Bilingual UI label.
 * @returns {object}
 */
export function askDecision(reason, displayReason) {
  const display = {
    en: summarizeText(displayReason.en),
  }
  if (typeof displayReason.zh === 'string') {
    display.zh = summarizeText(displayReason.zh)
  }
  return {
    kind: 'ask',
    reason: summarizeText(reason, 1200),
    displayReason: display,
  }
}

/**
 * Create the canonical cancellation decision.
 *
 * @returns {object}
 */
export function cancelDecision() {
  return { kind: 'cancel' }
}
