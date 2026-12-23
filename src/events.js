/**
 * Hook events supported by dsh-policy-guard.
 *
 * Canonical ids use kebab case. Aliases keep Claude Code's PreToolUse input
 * names and DSH's native event names working as hook `event` values.
 */
const EVENT_DEFINITIONS = [
  {
    id: 'pre-tool',
    kind: 'decision',
    hookEventName: 'PreToolUse',
    aliases: ['PreToolUse', 'tools/pre-execute'],
  },
  {
    id: 'agent-status',
    kind: 'observe',
    hookEventName: 'AgentStatus',
    aliases: ['AgentStatus', 'agent/status'],
  },
  {
    id: 'approval-request',
    kind: 'observe',
    hookEventName: 'ApprovalRequest',
    aliases: ['ApprovalRequest', 'approval/request'],
  },
  {
    id: 'user-questions-request',
    kind: 'observe',
    hookEventName: 'UserQuestionsRequest',
    aliases: ['UserQuestionsRequest', 'user-questions/request'],
  },
  {
    id: 'agent-created',
    kind: 'observe',
    hookEventName: 'AgentCreated',
    aliases: ['AgentCreated', 'agent/created'],
  },
  {
    id: 'agent-disposed',
    kind: 'observe',
    hookEventName: 'AgentDisposed',
    aliases: ['AgentDisposed', 'agent/disposed'],
  },
].map((definition) => Object.freeze({
  ...definition,
  aliases: Object.freeze(definition.aliases),
}))

const EVENTS_BY_ALIAS = new Map()
for (const definition of EVENT_DEFINITIONS) {
  for (const alias of [definition.id, ...definition.aliases]) {
    EVENTS_BY_ALIAS.set(alias.toLowerCase(), definition)
  }
}

export const HOOK_EVENTS = Object.freeze(EVENT_DEFINITIONS)
export const HOOK_EVENT_IDS = Object.freeze(
  EVENT_DEFINITIONS.map((definition) => definition.id),
)
export const DEFAULT_HOOK_EVENT = 'pre-tool'
export const HOOK_EVENT = Object.freeze({
  PRE_TOOL: 'pre-tool',
  AGENT_STATUS: 'agent-status',
  APPROVAL_REQUEST: 'approval-request',
  USER_QUESTIONS_REQUEST: 'user-questions-request',
  AGENT_CREATED: 'agent-created',
  AGENT_DISPOSED: 'agent-disposed',
})

/**
 * Resolve one hook event id or alias.
 *
 * @param {unknown} value Raw configured event.
 * @returns {object | undefined} Event definition.
 */
export function normalizeHookEvent(value) {
  if (typeof value !== 'string') return undefined
  const key = value.trim().toLowerCase()
  if (key === '') return undefined
  return EVENTS_BY_ALIAS.get(key)
}
