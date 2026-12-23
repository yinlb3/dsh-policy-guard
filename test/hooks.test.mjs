import test from 'node:test'
import assert from 'node:assert/strict'
import { parseHookOutput, runPolicyHook } from '../src/hooks/runner.js'

function nodeHook(script, {
  timeoutMs = 4000,
  env,
  id = 'test-hook',
  hookEventName,
} = {}) {
  return {
    id,
    shell: false,
    command: [process.execPath, '-e', script],
    timeoutMs,
    env,
    hookEventName,
  }
}

function run(script, options = {}) {
  return runPolicyHook(
    nodeHook(script, options),
    options.payload ?? { tool_name: 'web_fetch' },
    { cwd: options.cwd ?? process.cwd(), signal: options.signal },
  )
}

test('parses hook decision JSON', () => {
  assert.deepEqual(parseHookOutput(JSON.stringify({ decision: 'allow' })), {
    ok: true,
    decision: 'allow',
  })
  const deny = parseHookOutput(JSON.stringify({
    decision: 'block',
    reason: 'no',
    code: 'MY_CODE',
    displayReason: { en: 'No', zh: '不行', extra: 'ignored' },
  }))
  assert.equal(deny.ok, true)
  assert.equal(deny.decision, 'deny')
  assert.equal(deny.reason, 'no')
  assert.equal(deny.code, 'MY_CODE')
  assert.deepEqual(deny.displayReason, { en: 'No', zh: '不行' })
  assert.equal(
    parseHookOutput(JSON.stringify({ decision: 'approve' })).decision,
    'allow',
  )
  const nested = parseHookOutput(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'ask',
      permissionDecisionReason: 'check',
    },
  }))
  assert.equal(nested.ok, true)
  assert.equal(nested.decision, 'ask')
  assert.equal(nested.reason, 'check')
})

test('rejects malformed hook decision JSON', () => {
  const cases = [
    'not json',
    '[]',
    '{}',
    JSON.stringify({ decision: 'maybe' }),
    JSON.stringify({ decision: 'deny', reason: 5 }),
    JSON.stringify({ decision: 'deny', displayReason: 'no' }),
    JSON.stringify({ decision: 'deny', displayReason: { en: 5 } }),
    JSON.stringify({ decision: 'deny', code: 'bad code' }),
    JSON.stringify({ hookSpecificOutput: [] }),
  ]
  for (const text of cases) {
    assert.equal(parseHookOutput(text).ok, false, text)
  }
})

test('runs a hook, passes stdin, and returns its decision', async () => {
  const script = "let d='';process.stdin.on('data',c=>d+=c);"
    + "process.stdin.on('end',()=>{const p=JSON.parse(d);"
    + "process.stdout.write(JSON.stringify({decision:'deny',"
    + "reason:p.tool_name+'|'+p.cwd}))})"
  const cwd = process.cwd()
  const result = await run(script, {
    payload: { tool_name: 'web_fetch', cwd },
    cwd,
  })
  assert.equal(result.action, 'deny')
  assert.equal(result.reason, `web_fetch|${cwd}`)
  assert.equal(result.exitCode, 0)
})

test('treats empty stdout and exit 0 as allow', async () => {
  const result = await run('')
  assert.deepEqual(result, { action: 'allow', exitCode: 0 })
})

test('returns ask decisions with display labels', async () => {
  const script = "process.stdout.write(JSON.stringify({decision:'ask',"
    + "reason:'need approval',displayReason:{en:'Need approval',zh:'需要批准'}}))"
  const result = await run(script)
  assert.equal(result.action, 'ask')
  assert.equal(result.reason, 'need approval')
  assert.deepEqual(result.displayReason, {
    en: 'Need approval',
    zh: '需要批准',
  })
})

test('supports exit-code hook semantics', async () => {
  const blocked = await run(
    "process.stderr.write('policy blocked this');process.exit(2)",
  )
  assert.equal(blocked.action, 'deny')
  assert.equal(blocked.reason, 'policy blocked this')
  assert.equal(blocked.exitCode, 2)

  const failed = await run(
    "process.stderr.write('boom');process.exit(1)",
  )
  assert.equal(failed.action, 'error')
  assert.equal(failed.code, 'DSH_HOOK_EXIT')
  assert.match(failed.message, /exit code 1/)
  assert.match(failed.message, /boom/)
})

test('fails closed on invalid output, missing commands, and timeouts', async () => {
  const invalid = await run("process.stdout.write('not json')")
  assert.equal(invalid.action, 'error')
  assert.equal(invalid.code, 'DSH_HOOK_INVALID_OUTPUT')

  const missing = await runPolicyHook(
    {
      id: 'missing',
      shell: false,
      command: ['definitely-not-a-real-command-xyz'],
      timeoutMs: 2000,
    },
    {},
    { cwd: process.cwd() },
  )
  assert.equal(missing.action, 'error')
  assert.equal(missing.code, 'DSH_HOOK_SPAWN_FAILED')

  const timedOut = await run(
    'setInterval(() => {}, 1000)',
    { timeoutMs: 150 },
  )
  assert.equal(timedOut.action, 'error')
  assert.equal(timedOut.code, 'DSH_HOOK_TIMEOUT')
})

test('supports an already-aborted call signal', async () => {
  const controller = new AbortController()
  controller.abort()
  const result = await run(
    'setInterval(() => {}, 1000)',
    { signal: controller.signal, timeoutMs: 5000 },
  )
  assert.deepEqual(result, { action: 'cancel' })
})

test('passes configured environment variables', async () => {
  const script = "process.stdout.write(JSON.stringify({decision:'allow',"
    + "reason:process.env.MY_GUARD_TEST || 'missing'}))"
  const result = await run(script, { env: { MY_GUARD_TEST: 'present' } })
  assert.equal(result.action, 'allow')
  assert.equal(result.reason, 'present')
})

test('runs string commands through the platform shell', async () => {
  const result = await runPolicyHook(
    {
      id: 'shell-hook',
      shell: true,
      command: `"${process.execPath}" -e "process.exit(2)"`,
      timeoutMs: 4000,
    },
    {},
    { cwd: process.cwd() },
  )
  assert.equal(result.action, 'deny')
  assert.equal(result.exitCode, 2)
})

test('observer hooks ignore stdout and receive the event environment', async () => {
  const script = "let d='';process.stdin.on('data',c=>d+=c);"
    + "process.stdin.on('end',()=>{const p=JSON.parse(d);"
    + "process.stdout.write('not a decision');"
    + "process.exit(process.env.DSH_POLICY_GUARD_EVENT==='AgentStatus'"
    + "&&p.event==='agent-status'?0:1)})"
  const result = await runPolicyHook(
    nodeHook(script, { hookEventName: 'AgentStatus' }),
    { event: 'agent-status' },
    { cwd: process.cwd(), observe: true },
  )
  assert.deepEqual(result, { action: 'allow', exitCode: 0 })
})

test('observer hooks treat non-zero exits as errors instead of decisions', async () => {
  const result = await runPolicyHook(
    nodeHook("process.stderr.write('boom');process.exit(2)"),
    { event: 'agent-status' },
    { cwd: process.cwd(), observe: true },
  )
  assert.equal(result.action, 'error')
  assert.equal(result.code, 'DSH_HOOK_EXIT')
  assert.equal(result.exitCode, 2)
  assert.match(result.message, /boom/)
})
