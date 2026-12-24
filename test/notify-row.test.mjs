import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../src/notify-entry.js'

function fakeAgent({ id = 'a1', status = 'idle', origin = 'ordinary' } = {}) {
  return { id, status, session: { id: `${id}-s`, header: { origin } } }
}

function setupRow(config = {}, initialAgents = []) {
  const listeners = new Map()
  const disposers = []
  const notifications = []
  const ctx = {
    get(name) {
      if (name === 'agents') return { list: () => initialAgents }
      return undefined
    },
    on(event, cb) {
      const list = listeners.get(event) ?? []
      list.push(cb)
      listeners.set(event, list)
      return () => {
        listeners.set(event, (listeners.get(event) ?? []).filter((fn) => fn !== cb))
      }
    },
    effect(factory) {
      const dispose = factory()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
    logger: { warn() {} },
  }
  apply(ctx, config, {
    notifier: {
      enabled: config.enabled !== false,
      notify(kind) {
        notifications.push(kind)
        return true
      },
    },
  })
  return {
    listeners,
    notifications,
    emit(event, ...args) {
      for (const cb of [...(listeners.get(event) ?? [])]) cb(...args)
    },
    dispose() {
      for (const d of disposers) d()
    },
  }
}

test('notification row notifies only on running-to-idle and skips subagents', () => {
  const root = fakeAgent({ id: 'root', status: 'running' })
  const sub = fakeAgent({ id: 'sub', status: 'running', origin: 'subagent' })
  const row = setupRow({}, [root, sub])

  // Seed from registry running state -> next idle fires once for root only.
  row.emit('agent/status', { agent: sub, status: 'idle' })
  assert.deepEqual(row.notifications, [])
  row.emit('agent/status', { agent: root, status: 'idle' })
  row.emit('agent/status', { agent: root, status: 'idle' })
  assert.deepEqual(row.notifications, ['idle'])
  row.dispose()
  assert.equal((row.listeners.get('agent/status') ?? []).length, 0)
})

test('notification row passively taps approvals and questions once', () => {
  const row = setupRow()
  const approvalSnapshot = { decision: 'approved' }
  let nextCalls = 0
  const tapApproval = (row.listeners.get('approval/request') ?? [])[0]
  const result = tapApproval({ toolName: 'pwsh' }, () => {
    nextCalls += 1
    return approvalSnapshot
  })
  assert.equal(result, approvalSnapshot)
  assert.equal(nextCalls, 1)

  const tapQuestion = (row.listeners.get('user-questions/request') ?? [])[0]
  tapQuestion({}, () => ({}))
  assert.deepEqual(row.notifications, ['approval', 'question'])
  row.dispose()
})
