import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createToastNotifier,
  notificationLanguage,
  notificationTexts,
} from '../src/notify.js'

test('selects localized notification messages', () => {
  assert.equal(notificationLanguage('zh-CN'), 'zh')
  assert.equal(notificationLanguage('zh_CN'), 'zh')
  assert.equal(notificationLanguage('zh'), 'zh')
  assert.equal(notificationLanguage('en-US'), 'en')
  assert.equal(notificationLanguage(undefined), notificationLanguage())
  assert.deepEqual(notificationTexts('zh-CN'), {
    idle: 'DSH 已回答，等你继续',
    approval: 'DSH 等待审批',
    question: 'DSH 需要你回答',
  })
  assert.ok(notificationTexts('en-US').idle.includes('finished'))
})

test('the Windows notifier spawns the bundled toast helper', () => {
  const calls = []
  const warnings = []
  const notifier = createToastNotifier({
    enabled: true,
    scriptPath: 'C:/plugin/bin/toast.ps1',
    platform: 'win32',
    exists: () => true,
    spawnImpl(command, args, options) {
      calls.push({ command, args, options })
      return { on() {}, unref() {} }
    },
    warn: (message) => warnings.push(message),
    locale: 'zh-CN',
    seconds: 3,
  })

  assert.equal(notifier.enabled, true)
  assert.equal(notifier.notify('idle'), true)
  assert.equal(calls.length, 1)
  const [{ command, args, options }] = calls
  assert.match(command, /powershell\.exe$/i)
  assert.deepEqual(args.slice(0, 5), [
    '-NoProfile',
    '-STA',
    '-File',
    'C:/plugin/bin/toast.ps1',
    '-Text',
  ])
  assert.equal(args[5], 'DSH 已回答，等你继续')
  assert.equal(args[6], '-Seconds')
  assert.equal(args[7], '3')
  assert.equal(options.detached, false)
  assert.deepEqual(options.stdio, ['ignore', 'ignore', 'pipe'])
  assert.equal(warnings.length, 0)
})

test('the notifier is a no-op when disabled, unsupported, or missing its helper', () => {
  let spawns = 0
  const spawnImpl = () => {
    spawns += 1
    return { on() {}, unref() {} }
  }
  const disabled = createToastNotifier({
    enabled: false,
    platform: 'win32',
    scriptPath: 'toast.ps1',
    exists: () => true,
    spawnImpl,
  })
  assert.equal(disabled.enabled, false)
  assert.equal(disabled.notify('approval'), false)

  const warnings = []
  const unsupported = createToastNotifier({
    enabled: true,
    platform: 'linux',
    scriptPath: 'toast.ps1',
    exists: () => true,
    spawnImpl,
    warn: (message) => warnings.push(message),
  })
  assert.equal(unsupported.enabled, false)
  assert.equal(unsupported.notify('idle'), false)
  assert.ok(warnings.some((message) => message.includes('Windows only')))

  const missingWarnings = []
  const missing = createToastNotifier({
    enabled: true,
    platform: 'win32',
    scriptPath: 'missing.ps1',
    exists: () => false,
    spawnImpl,
    warn: (message) => missingWarnings.push(message),
  })
  assert.equal(missing.enabled, false)
  assert.equal(missing.notify('question'), false)
  assert.ok(missingWarnings.some((message) => message.includes('missing.ps1')))
  assert.equal(spawns, 0)
})
