import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply, Config } from '../src/guard-entry.js'
import { apply as applyPanelHost } from '../src/index.js'
import { unwrapConfigInput } from '../src/config-schema.js'

function makeRef(initial) {
  const write = Symbol.for('cosmokit.volatile.write')
  let current = initial
  return {
    get: () => current,
    [write]: (value) => {
      current = value
    },
    setInternal(next) {
      current = next
    },
  }
}

function setupVolatile(overrides = {}) {
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = fs.mkdtempSync(
    path.join(os.tmpdir(), 'dsh-pg-settings-home-'),
  )
  const refs = {
    mode: makeRef('deny'),
    notifications: makeRef(false),
    allowPackagePublish: makeRef(false),
    blockedTools: makeRef(['skill']),
    disabledPacks: makeRef([]),
    ...overrides,
  }
  const listeners = new Map()
  const disposers = []
  let guard
  let rpcHandler
  const ctx = {
    fiber: { entry: { options: { id: 'policy-guard' } } },
    get(name) {
      if (name === 'approval') return { overrideOf: () => 'ask' }
      if (name === 'workingDirectory') {
        return { get: () => process.cwd(), host: () => undefined }
      }
      return undefined
    },
    on(event, cb) {
      const list = listeners.get(event) ?? []
      list.push(cb)
      listeners.set(event, list)
      return () => {
        const current = listeners.get(event) ?? []
        listeners.set(event, current.filter((fn) => fn !== cb))
      }
    },
    effect(factory) {
      const dispose = factory()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
    tools: {
      guard(cb) {
        guard = cb
        return () => {}
      },
    },
    logger: { warn() {} },
    inject(deps, cb) {
      const child = {
        ...ctx,
        connection: {
          rpc: {
            handle(channel, handler) {
              assert.equal(channel, '/dsh-policy-guard')
              rpcHandler = handler
              return async () => { rpcHandler = undefined }
            },
          },
        },
      }
      cb(child)
      return () => {}
    },
  }
  apply(ctx, refs)
  const preListeners = listeners.get('tools/pre-execute') ?? []
  const listener = preListeners[0]
  const invoke = async (name, args) => {
    let nextCalls = 0
    const exec = {
      name,
      arguments: args,
      callId: 'c1',
      agent: { id: 's1', session: { id: 's1', header: { cwd: process.cwd() } } },
      signal: new AbortController().signal,
    }
    const result = await listener(exec, async () => {
      nextCalls += 1
      return { kind: 'allow' }
    })
    return { result, nextCalls }
  }
  const changeField = (key, value) => {
    refs[key].setInternal(value)
    for (const cb of [...(listeners.get('loader/volatile-update') ?? [])]) {
      cb([[key]])
    }
  }
  return {
    refs,
    invoke,
    changeField,
    volatileListenerCount: () => (
      listeners.get('loader/volatile-update') ?? []
    ).length,
    guardFor: (name, args) => guard({
      name,
      arguments: args,
      callId: 'c1',
      agent: { id: 's1', session: { id: 's1', header: { cwd: process.cwd() } } },
    }),
    callRpc: (method, peer = { principal: { kind: 'owner' } }) => (
      rpcHandler(method, {}, new AbortController().signal, peer)
    ),
    dispose: () => {
      for (const d of disposers) d()
      process.env.DSH_HOME = prevHome
    },
  }
}

test('Config schema exposes volatile defaults and unwraps them', () => {
  const result = Config['~standard'].validate({})
  assert.equal(result.issues, undefined)
  assert.equal(result.value.mode.get(), 'deny')
  assert.equal(result.value.allowPackagePublish.get(), false)
  assert.deepEqual(result.value.blockedTools.get(), ['skill'])
  const plain = unwrapConfigInput(result.value)
  assert.equal(plain.mode, 'deny')
  assert.deepEqual(plain.blockedTools, ['skill'])
})

test('volatile form edits hot-update guard decisions without restart', async () => {
  const plugin = setupVolatile()
  try {
    const before = await plugin.invoke('pwsh', { command: 'npm publish' })
    assert.equal(before.result.kind, 'deny')
    assert.match(before.result.reason, /upload-or-publish/)

    const skillBefore = await plugin.invoke('skill', { name: 'x' })
    assert.equal(skillBefore.result.kind, 'deny')
    assert.match(skillBefore.result.reason, /blocked-tool/)

    // Publish the package while the guard stays loaded.
    plugin.changeField('allowPackagePublish', true)
    const publishNow = await plugin.invoke('pwsh', { command: 'npm publish' })
    assert.equal(publishNow.nextCalls, 1)

    // Other outbound actions and non-form defaults remain protected.
    const pushStillDenied = await plugin.invoke('pwsh', { command: 'git push origin main' })
    assert.equal(pushStillDenied.result.kind, 'deny')

    plugin.changeField('blockedTools', [])
    const skillAfter = await plugin.invoke('skill', { name: 'x' })
    assert.equal(skillAfter.nextCalls, 1)

    plugin.changeField('mode', 'auto')
    plugin.changeField('allowPackagePublish', false)
    const askNow = await plugin.invoke('pwsh', { command: 'npm publish' })
    assert.equal(askNow.result.kind, 'ask')
  } finally {
    plugin.dispose()
  }
  assert.equal(plugin.volatileListenerCount(), 0)
})

test('status RPC on panel host returns shared denials and packs to owner only', async () => {
  const plugin = setupVolatile()
  let rpcHandler
  const hostCtx = {
    inject(deps, cb) {
      cb({
        connection: {
          rpc: {
            handle(channel, handler) {
              assert.equal(channel, '/dsh-policy-guard')
              rpcHandler = handler
              return () => {}
            },
          },
        },
      })
    },
  }
  applyPanelHost(hostCtx)
  try {
    await plugin.invoke('skill', { name: 'user-preferences' })
    const call = (peer) => rpcHandler('info', {}, new AbortController().signal, peer)
    const forbidden = await call({ principal: { kind: 'anonymous' } })
    assert.equal(forbidden.ok, false)
    const ok = await call({ principal: { kind: 'owner' } })
    assert.equal(ok.ok, true)
    assert.ok(ok.value.entryIds.includes('policy-guard'))
    assert.ok(ok.value.packs.some((p) => p.id === 'upload-or-publish'))
    assert.ok(ok.value.packs.every((p) => p.id !== 'maintenance-gate'))
    assert.ok(ok.value.recent.length >= 1)
    assert.equal(ok.value.recent[0].tool, 'skill')
    assert.equal(ok.value.recent[0].pack, 'blocked-tool')
  } finally {
    plugin.dispose()
  }
})
