import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { normalizeConfig } from '../src/config.js'
import {
  compilePathGlob,
  createProtectedMatcher,
  isWithinRoot,
  temporaryRoots,
} from '../src/policy/paths.js'
import {
  DEFAULT_MCP_READ_ONLY_PREFIXES,
  DEFAULT_SCHEDULE_READ_ONLY,
} from '../src/policy/rules.js'

const home = path.join(os.tmpdir(), 'dsh-policy-guard-test-home')
const dshHome = path.join(os.tmpdir(), 'dsh-policy-guard-test-dsh')
const env = { DSH_HOME: dshHome }

test('normalizes default configuration', () => {
  const options = normalizeConfig({}, { env, home })
  assert.deepEqual(options.errors, [])
  assert.equal(options.mode, 'deny')
  assert.equal(options.disabledPacks.size, 0)
  assert.deepEqual(options.gates, [path.join(dshHome, 'MAINTENANCE')])
  assert.deepEqual(options.hooks, [])
  assert.equal(options.allowTemp, true)
  assert.deepEqual(options.mcpReadOnlyPrefixes, [
    ...DEFAULT_MCP_READ_ONLY_PREFIXES,
  ])
  assert.deepEqual(options.scheduleReadOnlyTools, [
    ...DEFAULT_SCHEDULE_READ_ONLY,
  ])
  assert.equal(
    options.logPath,
    path.join(dshHome, 'dsh-policy-guard', 'audit.jsonl'),
  )
  assert.equal(options.logAllowed, false)
  assert.equal(
    options.hooksDir,
    path.join(dshHome, 'dsh-policy-guard', 'hooks'),
  )
  assert.equal(options.notifications, false)
  assert.ok(options.protectedPatterns.includes('~/.dsh/**'))
  assert.ok(options.protectedPatterns.includes('**/AGENTS.md'))
  assert.equal(options.home, home)
  assert.equal(options.dshHome, dshHome)
})

test('normalizes hooks, tools, paths, and logging overrides', () => {
  const options = normalizeConfig({
    mode: 'auto',
    disabledPacks: ['upload-or-publish', 'system-damage'],
    protectedPaths: ['.dsh-policy-guard/**'],
    additionalProtectedPaths: ['**/AGENTS.md'],
    allowedWriteRoots: ['../shared'],
    allowTemp: false,
    gates: ['MAINTENANCE2', '~/ALT'],
    logPath: 'logs/guard.log',
    logAllowed: true,
    mcpReadOnlyPrefixes: ['Get', 'LIST'],
    mcpAllowedTools: ['mcp__github__create_*'],
    scheduleReadOnlyTools: ['schedule_list'],
    hooks: [
      {
        id: 'one',
        command: ['node', '-e', ''],
        matcher: '^(pwsh|bash)$',
        timeoutMs: 2000,
        env: { A: 'b' },
      },
      { command: 'python policy.py' },
    ],
  }, { env, home })

  assert.deepEqual(options.errors, [])
  assert.equal(options.mode, 'auto')
  assert.deepEqual([...options.disabledPacks], [
    'upload-or-publish', 'system-damage',
  ])
  assert.deepEqual(options.protectedPatterns, [
    '.dsh-policy-guard/**', '**/AGENTS.md',
  ])
  assert.deepEqual(options.allowedWriteRoots, ['../shared'])
  assert.equal(options.allowTemp, false)
  assert.ok(options.gates.includes(path.join(dshHome, 'MAINTENANCE')))
  assert.ok(options.gates.includes(path.join(dshHome, 'MAINTENANCE2')))
  assert.ok(options.gates.includes(path.join(home, 'ALT')))
  assert.equal(
    options.logPath,
    path.join(dshHome, 'logs', 'guard.log'),
  )
  assert.equal(options.logAllowed, true)
  assert.deepEqual(options.mcpReadOnlyPrefixes, ['get', 'list'])
  assert.equal(options.mcpAllowedTools.length, 1)
  assert.equal(
    options.mcpAllowedTools[0].test('mcp__github__create_issue'),
    true,
  )
  assert.equal(
    options.mcpAllowedTools[0].test('mcp__github__get_issue'),
    false,
  )
  assert.deepEqual(options.scheduleReadOnlyTools, ['schedule_list'])
  assert.equal(options.hooks.length, 2)
  const [first, second] = options.hooks
  assert.equal(first.id, 'one')
  assert.deepEqual(first.command, ['node', '-e', ''])
  assert.equal(first.shell, false)
  assert.equal(first.timeoutMs, 2000)
  assert.equal(first.matcher.test('pwsh'), true)
  assert.equal(first.matcher.test('read'), false)
  assert.deepEqual(first.env, { A: 'b' })
  assert.equal(second.id, 'hook-2')
  assert.equal(second.command, 'python policy.py')
  assert.equal(second.shell, true)
  assert.equal(second.timeoutMs, 10_000)
})

test('normalizes event hooks, hook directory, and notifications', () => {
  const options = normalizeConfig({
    hooks: [
      {
        id: 'status-logger',
        event: 'agent/status',
        command: ['node', 'logger.mjs'],
        matcher: '^idle$',
      },
      { id: 'pre-allow', event: 'PreToolUse', command: 'policy.exe' },
      {
        id: 'question-logger',
        event: 'UserQuestionsRequest',
        command: 'notify.exe',
      },
    ],
    hooksDir: 'custom-hooks',
    notifications: true,
  }, { env, home })

  assert.deepEqual(options.errors, [])
  assert.equal(options.hooksDir, path.join(dshHome, 'custom-hooks'))
  assert.equal(options.notifications, true)
  assert.equal(options.hooks[0].event, 'agent-status')
  assert.equal(options.hooks[0].eventKind, 'observe')
  assert.equal(options.hooks[0].hookEventName, 'AgentStatus')
  assert.equal(options.hooks[0].matcher.test('idle'), true)
  assert.equal(options.hooks[1].event, 'pre-tool')
  assert.equal(options.hooks[1].eventKind, 'decision')
  assert.equal(options.hooks[1].hookEventName, 'PreToolUse')
  assert.equal(options.hooks[2].event, 'user-questions-request')
  assert.equal(options.hooks[2].hookEventName, 'UserQuestionsRequest')

  const disabled = normalizeConfig({ hooksDir: false }, { env, home })
  assert.deepEqual(disabled.errors, [])
  assert.equal(disabled.hooksDir, false)
})

test('allows logPath to disable auditing', () => {
  const options = normalizeConfig({ logPath: false }, { env, home })
  assert.deepEqual(options.errors, [])
  assert.equal(options.logPath, false)
})

test('collects invalid configuration instead of throwing', () => {
  const cases = [
    [{ mode: 'sometimes' }, 'mode'],
    [{ hooks: 'none' }, 'hooks'],
    [{ hooks: [{}] }, 'command'],
    [{ hooks: [{ command: [] }] }, 'command'],
    [{ hooks: [{ command: ['', 'x'] }] }, 'command'],
    [{ hooks: [{ command: 'x', matcher: '[' }] }, 'matcher'],
    [{ hooks: [{ command: 'x' }, { command: 'y', id: 'hook-1' }] }, 'duplicates'],
    [{ hooks: [{ command: 'x', timeoutMs: 0 }] }, 'timeoutMs'],
    [{ hooks: [{ command: 'x', env: { A: 1 } }] }, 'env.A'],
    [{ hooks: [{ event: 'somewhere-else', command: 'x' }] }, 'event'],
    [{ hooksDir: 42 }, 'hooksDir'],
    [{ notifications: 'yes' }, 'notifications'],
    [{ allowTemp: 'yes' }, 'allowTemp'],
    [{ protectedPaths: 'x' }, 'protectedPaths'],
    [{ allowedWriteRoots: [''] }, 'allowedWriteRoots'],
    [{ gates: [1] }, 'gates'],
    [{ logPath: 42 }, 'logPath'],
    [{ logAllowed: 'yes' }, 'logAllowed'],
    [{ mcpReadOnlyPrefixes: [''] }, 'mcpReadOnlyPrefixes'],
    [{ mcpAllowedTools: [''] }, 'mcpAllowedTools'],
    [{ disabledPacks: ['', 'x'] }, 'disabledPacks'],
    [{ additionalProtectedPaths: 'x' }, 'additionalProtectedPaths'],
  ]
  for (const [config, fragment] of cases) {
    const options = normalizeConfig(config, { env, home })
    assert.ok(options.errors.length > 0, JSON.stringify(config))
    assert.ok(
      options.errors.some((error) => error.includes(fragment)),
      `${JSON.stringify(config)} -> ${options.errors.join('; ')}`,
    )
  }
  assert.ok(normalizeConfig([], { env, home }).errors.length > 0)
  assert.deepEqual(normalizeConfig(null, { env, home }).errors, [])
})

test('matches protected paths and their directories', () => {
  const projectRoot = path.join(os.tmpdir(), 'dsh-policy-guard-test-project')
  const matcher = createProtectedMatcher({
    projectRoot,
    patterns: ['.dsh/**', '**/AGENTS.md', '~/.dsh/**'],
    home,
  })
  assert.equal(matcher.matches(path.join(projectRoot, '.dsh', 'x')), true)
  assert.equal(matcher.matches(path.join(projectRoot, '.dsh')), true)
  assert.equal(matcher.matches(path.join(projectRoot, 'AGENTS.md')), true)
  assert.equal(matcher.matches(path.join(projectRoot, 'sub', 'AGENTS.md')), true)
  assert.equal(matcher.matches(path.join(projectRoot, 'src', 'a.js')), false)
  assert.equal(matcher.matches(path.join(home, '.dsh', 'profiles', 'x')), true)
  assert.equal(matcher.matches(path.join(home, '.claude', 'x')), false)
})

test('path matching follows platform case rules', () => {
  const projectRoot = path.join(os.tmpdir(), 'dsh-policy-guard-test-case')
  const matcher = createProtectedMatcher({
    projectRoot,
    patterns: ['AGENTS.md'],
    home,
  })
  const expected = process.platform === 'win32' || process.platform === 'darwin'
  assert.equal(
    matcher.matches(path.join(projectRoot, 'agents.md')),
    expected,
  )
  const glob = compilePathGlob(path.join(projectRoot, '**', '*.json').replaceAll('\\', '/'))
  assert.equal(glob.test(path.join(projectRoot, 'a', 'b.json').replaceAll('\\', '/')), true)
  assert.equal(glob.test(path.join(projectRoot, 'a', 'b.txt').replaceAll('\\', '/')), false)
})

test('root containment respects separator boundaries', () => {
  const root = path.join(os.tmpdir(), 'dsh-policy-guard-test-root')
  assert.equal(isWithinRoot(root, root), true)
  assert.equal(isWithinRoot(root, path.join(root, 'a', 'b')), true)
  assert.equal(isWithinRoot(root, `${root}-other`), false)
  assert.equal(isWithinRoot(root, path.join(root, '..', 'outside')), false)
})

test('temporary roots include the platform temp directory', () => {
  const roots = temporaryRoots()
  assert.ok(roots.some((root) => root === path.resolve(os.tmpdir())))
})
