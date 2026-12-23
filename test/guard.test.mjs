import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../src/index.js'

const tempBase = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-policy-guard-integration-'))
let homeCounter = 0
let workspaceCounter = 0
let logCounter = 0
let scriptCounter = 0

function freshDshHome() {
  const directory = path.join(tempBase, `dsh-home-${++homeCounter}`)
  fs.mkdirSync(directory, { recursive: true })
  return directory
}

function freshWorkspace() {
  const directory = path.join(tempBase, `workspace-${++workspaceCounter}`)
  fs.mkdirSync(directory, { recursive: true })
  return directory
}

function freshLogFile() {
  return path.join(tempBase, `audit-${++logCounter}.jsonl`)
}

function setup(options = {}) {
  const dshHome = options.dshHome ?? freshDshHome()
  process.env.DSH_HOME = dshHome
  const workspace = options.workspace === null
    ? undefined
    : options.workspace ?? freshWorkspace()
  const approvalPolicy = options.approvalPolicy ?? 'ask'
  const approvalService = options.approvalService !== false
  const failApproval = options.failApproval === true
  const warnings = []
  const listeners = new Map()
  const registrations = []
  const notifications = []
  let guard
  const workingDirectory = {
    get: () => workspace,
    host: () => undefined,
  }
  const approval = approvalService
    ? {
        overrideOf() {
          if (failApproval) throw new Error('approval lookup failed')
          return approvalPolicy
        },
      }
    : undefined
  const ctx = {
    get(serviceName) {
      if (serviceName === 'workingDirectory') return workingDirectory
      if (serviceName === 'approval') return approval
      if (serviceName === 'agents') return options.agents
      return undefined
    },
    on(event, callback, captureOptions) {
      registrations.push({ event, options: captureOptions })
      const eventListeners = listeners.get(event) ?? []
      eventListeners.push(callback)
      listeners.set(event, eventListeners)
      return () => {}
    },
    tools: {
      guard: options.withGuard === false
        ? undefined
        : (callback) => {
            guard = callback
            return () => {}
          },
    },
    effect(factory) {
      factory()
    },
    logger: {
      warn(message) {
        warnings.push(message)
      },
    },
  }
  const notifier = options.notifier ?? {
    enabled: true,
    notify(kind) {
      notifications.push(kind)
      return true
    },
  }
  apply(
    ctx,
    { logPath: false, ...(options.config ?? {}) },
    { notifier },
  )
  const toolListeners = listeners.get('tools/pre-execute') ?? []
  assert.equal(toolListeners.length, 1)
  const listener = toolListeners[0]
  assert.equal(typeof listener, 'function')
  return {
    listener,
    guard,
    dshHome,
    workspace,
    warnings,
    listeners,
    registrations,
    notifications,
  }
}

function execFor(name, args, options = {}) {
  const agent = options.agent === undefined ? true : options.agent
  const sessionId = options.sessionId ?? 'session-1'
  const session = {
    id: sessionId,
    header: { cwd: options.sessionCwd },
  }
  return {
    name,
    arguments: args,
    callId: options.callId ?? 'call-1',
    agent: agent ? { id: sessionId, session } : undefined,
    signal: options.signal ?? new AbortController().signal,
    host: undefined,
  }
}

function fakeAgent({
  id = 'agent-1',
  sessionId = 'session-1',
  status = 'idle',
  origin = 'ordinary',
  cwd,
} = {}) {
  return {
    id,
    status,
    session: {
      id: sessionId,
      header: { cwd, origin },
    },
  }
}

function writeScript(content) {
  const file = path.join(tempBase, `hook-${++scriptCounter}.mjs`)
  fs.writeFileSync(file, content)
  return file
}

function writePayloadScript() {
  return writeScript([
    "import fs from 'node:fs'",
    "let data = ''",
    "process.stdin.setEncoding('utf8')",
    "process.stdin.on('data', (chunk) => { data += chunk })",
    "process.stdin.on('end', () => {",
    "  fs.writeFileSync(process.env.OBSERVE_OUT, data)",
    '})',
  ].join('\n'))
}

function emitEvent(plugin, event, ...args) {
  const eventListeners = plugin.listeners.get(event)
  assert.ok(
    Array.isArray(eventListeners) && eventListeners.length > 0,
    `no listener registered for ${event}`,
  )
  return eventListeners.map((listener) => listener(...args))
}

async function waitFor(check, { timeoutMs = 5000, intervalMs = 20 } = {}) {
  const deadline = Date.now() + timeoutMs
  let lastError
  while (Date.now() < deadline) {
    try {
      const result = check()
      if (result) return result
    } catch (error) {
      lastError = error
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
  throw lastError ?? new Error('Timed out waiting for condition')
}

async function invoke(listener, exec) {
  let nextCalls = 0
  const result = await listener(exec, async () => {
    nextCalls += 1
    return { kind: 'allow' }
  })
  return { result, nextCalls }
}

function readLog(file) {
  if (!fs.existsSync(file)) return []
  const text = fs.readFileSync(file, 'utf8').trim()
  if (text === '') return []
  return text.split('\n').map((line) => JSON.parse(line))
}

function patchText(lines) {
  return lines.join('\n')
}

test('blocks dangerous shell commands by default and lets ordinary commands pass', async () => {
  const plugin = setup()
  const denied = await invoke(
    plugin.listener,
    execFor('pwsh', { command: 'git push origin main' }),
  )
  assert.equal(denied.result.kind, 'deny')
  assert.equal(denied.result.info.code, 'DSH_POLICY_GUARD_DENIED')
  assert.match(denied.result.reason, /upload-or-publish/)
  assert.match(denied.result.reason, /ACTION:/)
  assert.equal(denied.nextCalls, 0)

  const allowed = await invoke(
    plugin.listener,
    execFor('pwsh', { command: 'git status' }),
  )
  assert.deepEqual(allowed.result, { kind: 'allow' })
  assert.equal(allowed.nextCalls, 1)

  const read = await invoke(
    plugin.listener,
    execFor('read', { file_path: 'README.md' }),
  )
  assert.deepEqual(read.result, { kind: 'allow' })
  assert.equal(read.nextCalls, 1)
})

test('the monotonic guard denies built-in policy when pre-execute was skipped', () => {
  const plugin = setup()
  const denial = plugin.guard(
    execFor('pwsh', { command: 'git push origin main' }),
  )
  assert.equal(typeof denial, 'object')
  assert.match(denial.reason, /ACTION:/)
  assert.equal(denial.info.code, 'DSH_POLICY_GUARD_DENIED')
  assert.equal(
    plugin.guard(execFor('pwsh', { command: 'git status' })),
    undefined,
  )
})

test('startup fails loudly when a required runtime interface is missing', () => {
  assert.throws(
    () => setup({ withGuard: false }),
    /missing required interface\(s\):.*ctx\.tools\.guard/,
  )
})

test('skill tool is denied by default and follows blockedTools config', async () => {
  const plugin = setup()
  const denied = await invoke(
    plugin.listener,
    execFor('skill', { name: 'user-preferences' }),
  )
  assert.equal(denied.result.kind, 'deny')
  assert.match(denied.result.reason, /blocked-tool/)
  assert.equal(denied.result.info.code, 'DSH_POLICY_GUARD_DENIED')
  assert.equal(denied.nextCalls, 0)
  const guarded = plugin.guard(
    execFor('skill', { name: 'user-preferences' }),
  )
  assert.match(guarded.reason, /blocked-tool/)

  const allowed = setup({ config: { blockedTools: [] } })
  const passed = await invoke(
    allowed.listener,
    execFor('skill', { name: 'user-preferences' }),
  )
  assert.equal(passed.nextCalls, 1)
  assert.equal(allowed.guard(execFor('skill', { name: 'x' })), undefined)

  const packDisabledPlugin = setup({
    config: { disabledPacks: ['blocked-tool'] },
  })
  const packPassed = await invoke(
    packDisabledPlugin.listener,
    execFor('skill', { name: 'user-preferences' }),
  )
  assert.equal(packPassed.nextCalls, 1)

  const invalid = setup({ config: { blockedTools: 'skill' } })
  const failedClosed = await invoke(
    invalid.listener,
    execFor('read', { file_path: 'README.md' }),
  )
  assert.equal(failedClosed.result.info.code, 'DSH_POLICY_GUARD_CONFIG')
})

test('npm publish variants are blocked by upload-or-publish', async () => {
  const plugin = setup()
  for (const command of [
    'npm publish',
    'npm.cmd publish --access public',
    'npm.exe publish',
    'pnpm publish',
  ]) {
    const denied = await invoke(plugin.listener, execFor('pwsh', { command }))
    assert.equal(denied.result.kind, 'deny', command)
    assert.match(denied.result.reason, /upload-or-publish/, command)
  }
  for (const command of ['npm view dsh-policy-guard version', 'npm pack --dry-run']) {
    const allowed = await invoke(plugin.listener, execFor('pwsh', { command }))
    assert.equal(allowed.nextCalls, 1, command)
  }
})

test('auto mode asks or denies from the session approval policy', async () => {
  const asking = setup({
    config: { mode: 'auto' },
    approvalPolicy: 'ask',
  })
  const ask = await invoke(
    asking.listener,
    execFor('pwsh', { command: 'git push origin main' }),
  )
  assert.equal(ask.result.kind, 'ask')
  assert.equal(
    ask.result.displayReason.zh,
    'DSH 守卫[upload-or-publish]：对外上传或发布 — Command: git push origin main',
  )
  assert.equal(ask.nextCalls, 0)
  assert.equal(
    asking.guard(execFor('pwsh', { command: 'git push origin main' })),
    undefined,
  )

  const never = setup({
    config: { mode: 'auto' },
    approvalPolicy: 'never',
  })
  const denied = await invoke(
    never.listener,
    execFor('pwsh', { command: 'git push origin main' }),
  )
  assert.equal(denied.result.kind, 'deny')

  const missingService = setup({
    config: { mode: 'auto' },
    approvalService: false,
  })
  const noService = await invoke(
    missingService.listener,
    execFor('pwsh', { command: 'git push origin main' }),
  )
  assert.equal(noService.result.kind, 'deny')

  const brokenService = setup({
    config: { mode: 'auto' },
    failApproval: true,
  })
  const broken = await invoke(
    brokenService.listener,
    execFor('pwsh', { command: 'git push origin main' }),
  )
  assert.equal(broken.result.kind, 'deny')
  assert.equal(broken.result.info.code, 'DSH_POLICY_GUARD_FAILED')
  assert.match(broken.result.reason, /approval lookup failed/)
})

test('restricts MCP and scheduled tools while allowing read-only calls', async () => {
  const plugin = setup()
  const read = await invoke(
    plugin.listener,
    execFor('mcp__github__get_issue', { owner: 'x' }),
  )
  assert.equal(read.result.kind, 'allow')

  const write = await invoke(
    plugin.listener,
    execFor('mcp__github__create_issue', { title: 'x' }),
  )
  assert.equal(write.result.kind, 'deny')
  assert.equal(write.result.info.code, 'DSH_POLICY_GUARD_DENIED')
  assert.match(write.result.reason, /mcp__github__create_issue/)
  assert.match(write.result.reason, /mcp-non-readonly/)

  const load = await invoke(
    plugin.listener,
    execFor('mcp__github__load_tools', {}),
  )
  assert.equal(load.result.kind, 'allow')

  const malformed = await invoke(
    plugin.listener,
    execFor('mcp__broken', {}),
  )
  assert.equal(malformed.result.kind, 'deny')
  assert.equal(malformed.result.info.code, 'DSH_POLICY_GUARD_FAILED')

  const scheduleCreate = await invoke(
    plugin.listener,
    execFor('schedule_create', { title: 'x' }),
  )
  assert.equal(scheduleCreate.result.kind, 'deny')
  assert.match(scheduleCreate.result.reason, /scheduled-task/)

  const scheduleList = await invoke(
    plugin.listener,
    execFor('schedule_list', {}),
  )
  assert.equal(scheduleList.result.kind, 'allow')
})

test('MCP allowlists and pack disabling change the default classification', async () => {
  const allowlisted = setup({
    config: { mcpAllowedTools: ['mcp__github__create_*'] },
  })
  const allowed = await invoke(
    allowlisted.listener,
    execFor('mcp__github__create_issue', {}),
  )
  assert.equal(allowed.result.kind, 'allow')
  const notAllowed = await invoke(
    allowlisted.listener,
    execFor('mcp__github__delete_issue', {}),
  )
  assert.equal(notAllowed.result.kind, 'deny')

  const disabled = setup({
    config: { disabledPacks: ['mcp-non-readonly'] },
  })
  const skipped = await invoke(
    disabled.listener,
    execFor('mcp__github__create_issue', {}),
  )
  assert.equal(skipped.result.kind, 'allow')
})

test('file tools stay inside the workspace and protect configured assets', async () => {
  const plugin = setup({
    config: { allowTemp: false, protectedPaths: ['.dsh-policy-guard/**'] },
  })
  const inside = path.join(plugin.workspace, 'src', 'a.txt')
  const allowed = await invoke(
    plugin.listener,
    execFor('write', { file_path: inside, content: 'x' }),
  )
  assert.equal(allowed.result.kind, 'allow')
  const edited = await invoke(
    plugin.listener,
    execFor('edit', {
      file_path: inside,
      old_string: 'a',
      new_string: 'b',
    }),
  )
  assert.equal(edited.result.kind, 'allow')

  const outside = path.resolve(plugin.workspace, '..', 'outside.txt')
  const denied = await invoke(
    plugin.listener,
    execFor('write', { file_path: outside, content: 'x' }),
  )
  assert.equal(denied.result.kind, 'deny')
  assert.equal(denied.result.info.code, 'DSH_POLICY_GUARD_DENIED')
  assert.match(denied.result.reason, /path-boundary/)

  const asset = path.join(plugin.workspace, '.dsh-policy-guard', 'policy.js')
  const protectedWrite = await invoke(
    plugin.listener,
    execFor('edit', {
      file_path: asset,
      old_string: 'a',
      new_string: 'b',
    }),
  )
  assert.equal(protectedWrite.result.kind, 'deny')
  assert.match(protectedWrite.result.reason, /protected-asset/)
})

test('default configuration protects agent instruction and DSH profile files', async () => {
  const plugin = setup()
  const agents = path.join(plugin.workspace, 'AGENTS.md')
  const denied = await invoke(
    plugin.listener,
    execFor('write', { file_path: agents, content: 'x' }),
  )
  assert.equal(denied.result.kind, 'deny')
  assert.match(denied.result.reason, /protected-asset/)

  const profile = path.join(
    plugin.dshHome,
    'profiles',
    'desktop',
    'cordis.patch.yml',
  )
  const profileDenied = await invoke(
    plugin.listener,
    execFor('write', { file_path: profile, content: 'x' }),
  )
  assert.equal(profileDenied.result.kind, 'deny')
  assert.match(profileDenied.result.reason, /protected-asset/)
})

test('apply_patch checks target paths and refuses hard deletion', async () => {
  const plugin = setup({
    config: { allowTemp: false, protectedPaths: ['.dsh-policy-guard/**'] },
  })
  const add = patchText([
    '*** Begin Patch',
    '*** Add File: src/new.txt',
    '+hello',
    '*** End Patch',
  ])
  const allowed = await invoke(
    plugin.listener,
    execFor('apply_patch', { input: add }),
  )
  assert.equal(allowed.result.kind, 'allow')

  const remove = patchText([
    '*** Begin Patch',
    '*** Delete File: old.txt',
    '*** End Patch',
  ])
  const blocked = await invoke(
    plugin.listener,
    execFor('apply_patch', { input: remove }),
  )
  assert.equal(blocked.result.kind, 'deny')
  assert.match(blocked.result.reason, /hard-delete/)
  assert.match(blocked.result.reason, /recycle/i)

  const outsidePatch = patchText([
    '*** Begin Patch',
    '*** Add File: ../outside.txt',
    '+hello',
    '*** End Patch',
  ])
  const outside = await invoke(
    plugin.listener,
    execFor('apply_patch', { input: outsidePatch }),
  )
  assert.equal(outside.result.kind, 'deny')
  assert.match(outside.result.reason, /path-boundary/)

  const movePatch = patchText([
    '*** Begin Patch',
    '*** Update File: a.txt',
    '*** Move to: ../outside.txt',
    '@@',
    '-old',
    '+new',
    '*** End Patch',
  ])
  const moved = await invoke(
    plugin.listener,
    execFor('apply_patch', { input: movePatch }),
  )
  assert.equal(moved.result.kind, 'deny')
  assert.match(moved.result.reason, /path-boundary/)

  const protectedPatch = patchText([
    '*** Begin Patch',
    '*** Add File: .dsh-policy-guard/policy.js',
    '+hello',
    '*** End Patch',
  ])
  const asset = await invoke(
    plugin.listener,
    execFor('apply_patch', { input: protectedPatch }),
  )
  assert.equal(asset.result.kind, 'deny')
  assert.match(asset.result.reason, /protected-asset/)

  const malformed = await invoke(
    plugin.listener,
    execFor('apply_patch', {
      input: '*** Begin Patch\n*** Add File: a.txt\n+x',
    }),
  )
  assert.equal(malformed.result.kind, 'deny')
  assert.equal(malformed.result.info.code, 'DSH_POLICY_GUARD_FAILED')
})

test('shell writes outside the workspace and to protected assets are denied', async () => {
  const plugin = setup({
    config: { allowTemp: false, protectedPaths: ['.dsh-policy-guard/**'] },
  })
  const outside = path.resolve(plugin.workspace, '..', 'outside.txt')
    .replaceAll('\\', '/')
  const outsideWrite = await invoke(
    plugin.listener,
    execFor('pwsh', {
      command: `Out-File -FilePath "${outside}" -InputObject x`,
    }),
  )
  assert.equal(outsideWrite.result.kind, 'deny')
  assert.match(outsideWrite.result.reason, /path-boundary/)

  const afterCd = await invoke(
    plugin.listener,
    execFor('pwsh', {
      command: 'cd .. && Set-Content -Path "outside.txt" -Value x',
    }),
  )
  assert.equal(afterCd.result.kind, 'deny')
  assert.match(afterCd.result.reason, /path-boundary/)

  const asset = await invoke(
    plugin.listener,
    execFor('pwsh', {
      command: 'Out-File -FilePath ".dsh-policy-guard/policy.js" -InputObject x',
    }),
  )
  assert.equal(asset.result.kind, 'deny')
  assert.match(asset.result.reason, /protected-asset/)

  const gate = path.join(plugin.dshHome, 'MAINTENANCE')
    .replaceAll('\\', '/')
  const gateWrite = await invoke(
    plugin.listener,
    execFor('pwsh', {
      command: `Set-Content -Path "${gate}" -Value x`,
    }),
  )
  assert.equal(gateWrite.result.kind, 'deny')
  assert.match(gateWrite.result.reason, /maintenance-gate/)
})

test('malformed guarded tool input fails closed', async () => {
  const plugin = setup()
  const shellMissing = await invoke(
    plugin.listener,
    execFor('pwsh', {}),
  )
  assert.equal(shellMissing.result.kind, 'deny')
  assert.equal(shellMissing.result.info.code, 'DSH_POLICY_GUARD_FAILED')

  const shellType = await invoke(
    plugin.listener,
    execFor('bash', 'echo hi'),
  )
  assert.equal(shellType.result.kind, 'deny')
  assert.equal(shellType.result.info.code, 'DSH_POLICY_GUARD_FAILED')

  const fileMissing = await invoke(
    plugin.listener,
    execFor('write', { content: 'x' }),
  )
  assert.equal(fileMissing.result.kind, 'deny')
  assert.equal(fileMissing.result.info.code, 'DSH_POLICY_GUARD_FAILED')

  const missingName = await invoke(
    plugin.listener,
    execFor(undefined, {}),
  )
  assert.equal(missingName.result.kind, 'deny')
  assert.equal(missingName.result.info.code, 'DSH_POLICY_GUARD_FAILED')

  const noWorkspace = setup({ workspace: null })
  const missingCwd = await invoke(
    noWorkspace.listener,
    execFor(
      'write',
      { file_path: 'a.txt', content: 'x' },
      { agent: false },
    ),
  )
  assert.equal(missingCwd.result.kind, 'deny')
  assert.equal(missingCwd.result.info.code, 'DSH_POLICY_GUARD_FAILED')
  assert.match(missingCwd.result.reason, /workspace/i)
})

test('policy hooks decide allowed calls and receive the tool payload', async () => {
  const script = "let d='';process.stdin.on('data',c=>d+=c);"
    + "process.stdin.on('end',()=>{const p=JSON.parse(d);"
    + "process.stdout.write(JSON.stringify({decision:'deny',"
    + "reason:p.tool_name+'|'+p.tool_input.url+'|'"
    + "+p.guard.builtin_action+'|'+p.cwd}))})"
  const plugin = setup({
    config: {
      hooks: [{
        id: 'custom',
        command: [process.execPath, '-e', script],
        matcher: '^web_fetch$',
        timeoutMs: 4000,
      }],
    },
  })
  const result = await invoke(
    plugin.listener,
    execFor('web_fetch', { url: 'https://example.com' }),
  )
  assert.equal(result.result.kind, 'deny')
  assert.equal(result.result.info.code, 'DSH_POLICY_GUARD_HOOK_DENIED')
  assert.ok(
    result.result.reason.startsWith(
      `web_fetch|https://example.com|allow|${plugin.workspace}`,
    ),
  )
  assert.equal(result.nextCalls, 0)

  const other = await invoke(
    plugin.listener,
    execFor('read', { file_path: 'README.md' }),
  )
  assert.equal(other.result.kind, 'allow')
})

test('policy hooks can ask and cannot relax a built-in ask', async () => {
  const askScript = "process.stdout.write(JSON.stringify({decision:'ask',"
    + "reason:'review needed',displayReason:{en:'Review needed',zh:'需要复核'}}))"
  const asking = setup({
    config: {
      hooks: [{
        id: 'ask-hook',
        command: [process.execPath, '-e', askScript],
        matcher: '^web_fetch$',
      }],
    },
  })
  const ask = await invoke(
    asking.listener,
    execFor('web_fetch', { url: 'https://example.com' }),
  )
  assert.equal(ask.result.kind, 'ask')
  assert.equal(ask.result.reason, 'review needed')
  assert.deepEqual(ask.result.displayReason, {
    en: 'Review needed',
    zh: '需要复核',
  })
  assert.equal(ask.nextCalls, 0)

  const allowScript = "process.stdout.write(JSON.stringify({decision:'allow'}))"
  const strict = setup({
    config: {
      mode: 'auto',
      hooks: [{
        id: 'allow-hook',
        command: [process.execPath, '-e', allowScript],
        matcher: '^pwsh$',
      }],
    },
  })
  const cannotRelax = await invoke(
    strict.listener,
    execFor('pwsh', { command: 'git push origin main' }),
  )
  assert.equal(cannotRelax.result.kind, 'ask')
  assert.match(cannotRelax.result.reason, /upload-or-publish/)
})

test('policy hook failures fail closed and built-in denials skip hooks', async () => {
  const badScript = "process.stdout.write('not json')"
  const plugin = setup({
    config: {
      hooks: [{
        id: 'bad-hook',
        command: [process.execPath, '-e', badScript],
        matcher: '^web_fetch$',
      }],
    },
  })
  const failed = await invoke(
    plugin.listener,
    execFor('web_fetch', { url: 'https://example.com' }),
  )
  assert.equal(failed.result.kind, 'deny')
  assert.equal(failed.result.info.code, 'DSH_POLICY_GUARD_HOOK_FAILED')
  assert.match(failed.result.reason, /bad-hook/)

  const skipping = setup({
    config: {
      hooks: [{
        id: 'bad-hook',
        command: [process.execPath, '-e', badScript],
        matcher: '^pwsh$',
      }],
    },
  })
  const builtin = await invoke(
    skipping.listener,
    execFor('pwsh', { command: 'git push origin main' }),
  )
  assert.equal(builtin.result.kind, 'deny')
  assert.equal(builtin.result.info.code, 'DSH_POLICY_GUARD_DENIED')
})

test('JSONL auditing records blocked calls and honors logAllowed', async () => {
  const logFile = freshLogFile()
  const plugin = setup({ config: { logPath: logFile } })
  await invoke(
    plugin.listener,
    execFor('pwsh', { command: 'git push origin main' }, {
      callId: 'call-deny',
      sessionId: 'session-1',
    }),
  )
  await invoke(
    plugin.listener,
    execFor('pwsh', { command: 'git status' }, { callId: 'call-allow' }),
  )
  const entries = readLog(logFile)
  assert.equal(entries.length, 1)
  const [entry] = entries
  assert.equal(typeof entry.time, 'string')
  assert.equal(entry.event, 'preToolUse')
  assert.equal(entry.tool, 'pwsh')
  assert.equal(entry.callId, 'call-deny')
  assert.equal(entry.sessionId, 'session-1')
  assert.equal(entry.cwd, plugin.workspace)
  assert.equal(entry.decision, 'deny')
  assert.equal(entry.code, 'DSH_POLICY_GUARD_DENIED')
  assert.equal(entry.pack, 'upload-or-publish')
  assert.equal(entry.layer, 'pre-execute')
  assert.match(entry.reason, /ACTION:/)

  const allowFile = freshLogFile()
  const allowing = setup({
    config: { logPath: allowFile, logAllowed: true },
  })
  await invoke(
    allowing.listener,
    execFor('pwsh', { command: 'git status' }),
  )
  const allowEntries = readLog(allowFile)
  assert.equal(allowEntries.length, 1)
  assert.equal(allowEntries[0].decision, 'allow')
})

test('guard denials, hook failures, and config failures are audited', async () => {
  const guardLog = freshLogFile()
  const guardPlugin = setup({ config: { logPath: guardLog } })
  const guardDenial = guardPlugin.guard(
    execFor('pwsh', { command: 'git push origin main' }),
  )
  assert.equal(guardDenial.info.code, 'DSH_POLICY_GUARD_DENIED')
  const guardEntries = readLog(guardLog)
  assert.equal(guardEntries.length, 1)
  assert.equal(guardEntries[0].layer, 'guard')
  assert.equal(guardEntries[0].code, 'DSH_POLICY_GUARD_DENIED')
  assert.equal(guardEntries[0].cwd, guardPlugin.workspace)

  const hookLog = freshLogFile()
  const badScript = "process.stdout.write('oops')"
  const hookPlugin = setup({
    config: {
      logPath: hookLog,
      hooks: [{
        id: 'bad-hook',
        command: [process.execPath, '-e', badScript],
        matcher: '^web_fetch$',
      }],
    },
  })
  await invoke(
    hookPlugin.listener,
    execFor('web_fetch', { url: 'https://example.com' }),
  )
  const hookEntries = readLog(hookLog)
  assert.equal(hookEntries.length, 1)
  assert.equal(hookEntries[0].code, 'DSH_POLICY_GUARD_HOOK_FAILED')
  assert.equal(hookEntries[0].hook, 'bad-hook')
  assert.equal(hookEntries[0].hookCode, 'DSH_HOOK_INVALID_OUTPUT')

  const configLog = freshLogFile()
  const invalid = setup({
    config: { mode: 'sometimes', logPath: configLog },
  })
  const configDenied = await invoke(
    invalid.listener,
    execFor('read', { file_path: 'README.md' }),
  )
  assert.equal(configDenied.result.kind, 'deny')
  assert.equal(configDenied.result.info.code, 'DSH_POLICY_GUARD_CONFIG')
  const configEntries = readLog(configLog)
  assert.equal(configEntries.length, 1)
  assert.equal(configEntries[0].code, 'DSH_POLICY_GUARD_CONFIG')
  assert.ok(
    invalid.warnings.some((message) => message.includes('configuration errors')),
  )
})

test('configuration errors block all tools until the user opens the gate', async () => {
  const plugin = setup({ config: { mode: 'sometimes' } })
  for (const [name, args] of [
    ['read', { file_path: 'README.md' }],
    ['web_fetch', { url: 'https://example.com' }],
    ['pwsh', { command: 'echo hi' }],
  ]) {
    const call = await invoke(plugin.listener, execFor(name, args))
    assert.equal(call.result.kind, 'deny')
    assert.equal(call.result.info.code, 'DSH_POLICY_GUARD_CONFIG')
  }
  fs.writeFileSync(
    path.join(plugin.dshHome, 'MAINTENANCE'),
    'maintenance\n',
  )
  const bypass = await invoke(
    plugin.listener,
    execFor('read', { file_path: 'README.md' }),
  )
  assert.equal(bypass.result.kind, 'allow')
})

test('the maintenance gate is protected, bypasses policy, and logs its use', async () => {
  const dshHome = freshDshHome()
  const logFile = path.join(dshHome, 'audit.jsonl')
  const plugin = setup({
    dshHome,
    config: { logPath: logFile },
  })
  const gatePath = path.join(dshHome, 'MAINTENANCE')
  const gateWrite = await invoke(
    plugin.listener,
    execFor('write', { file_path: gatePath, content: 'x' }),
  )
  assert.equal(gateWrite.result.kind, 'deny')
  assert.match(gateWrite.result.reason, /maintenance-gate/)
  assert.equal(gateWrite.result.info.code, 'DSH_POLICY_GUARD_DENIED')

  const auto = setup({
    dshHome,
    config: { mode: 'auto', logPath: false },
  })
  const autoGateWrite = await invoke(
    auto.listener,
    execFor('write', { file_path: gatePath, content: 'x' }),
  )
  assert.equal(autoGateWrite.result.kind, 'deny')
  assert.match(autoGateWrite.result.reason, /maintenance-gate/)
  const autoGuardGate = auto.guard(
    execFor('write', { file_path: gatePath, content: 'x' }),
  )
  assert.equal(typeof autoGuardGate, 'object')
  assert.match(autoGuardGate.reason, /maintenance-gate/)

  fs.writeFileSync(gatePath, 'maintenance\n')
  const bypass = await invoke(
    plugin.listener,
    execFor('pwsh', { command: 'git push origin main' }),
  )
  assert.equal(bypass.result.kind, 'allow')
  assert.equal(bypass.nextCalls, 1)

  const entries = readLog(logFile)
  const maintenance = entries.filter((entry) => entry.pack === 'maintenance')
  assert.ok(maintenance.length >= 1)
  assert.equal(maintenance.at(-1).decision, 'allow')
  assert.equal(maintenance.at(-1).gate, gatePath)
})

test('the guard is bypassed by the maintenance gate and denies auto-mode gate files', async () => {
  const dshHome = freshDshHome()
  const plugin = setup({
    dshHome,
    config: { mode: 'auto', logPath: false },
  })
  const gatePath = path.join(dshHome, 'MAINTENANCE')
  const direct = plugin.guard(
    execFor('write', { file_path: gatePath, content: 'x' }),
  )
  assert.equal(typeof direct, 'object')
  assert.match(direct.reason, /maintenance-gate/)
  const ask = plugin.guard(
    execFor('pwsh', { command: 'git push origin main' }),
  )
  assert.equal(ask, undefined)

  fs.writeFileSync(gatePath, 'maintenance\n')
  assert.equal(
    plugin.guard(execFor('pwsh', { command: 'git push origin main' })),
    undefined,
  )
})

test('registers observer events globally and waterfall taps ahead of answerers', () => {
  const plugin = setup()
  const optionsFor = (event) => {
    const registration = plugin.registrations.find((item) => (
      item.event === event
    ))
    assert.ok(registration, `missing listener for ${event}`)
    return registration.options
  }
  assert.deepEqual(optionsFor('tools/pre-execute'), { prepend: true })
  assert.deepEqual(optionsFor('agent/status'), { global: true })
  assert.deepEqual(optionsFor('agent/created'), { global: true })
  assert.deepEqual(optionsFor('agent/disposed'), { global: true })
  assert.deepEqual(optionsFor('approval/request'), {
    prepend: true,
    global: true,
  })
  assert.deepEqual(optionsFor('user-questions/request'), {
    prepend: true,
    global: true,
  })
})

test('observer hooks receive agent status payloads and notifications fire on idle', async () => {
  const outFile = path.join(tempBase, 'agent-status-payload.json')
  const script = writePayloadScript()
  const plugin = setup({
    config: {
      notifications: true,
      hooks: [{
        id: 'status-observer',
        event: 'agent-status',
        matcher: '^idle$',
        command: [process.execPath, script],
        env: { OBSERVE_OUT: outFile },
        timeoutMs: 4000,
      }],
    },
  })
  const agent = fakeAgent({ id: 'agent-a', sessionId: 'session-a' })
  emitEvent(plugin, 'agent/status', { agent, status: 'running' })
  assert.deepEqual(plugin.notifications, [])
  emitEvent(plugin, 'agent/status', { agent, status: 'idle' })
  assert.deepEqual(plugin.notifications, ['idle'])

  const payload = await waitFor(() => {
    if (!fs.existsSync(outFile)) return undefined
    return JSON.parse(fs.readFileSync(outFile, 'utf8'))
  })
  assert.equal(payload.hook_event_name, 'AgentStatus')
  assert.equal(payload.event, 'agent-status')
  assert.equal(payload.status, 'idle')
  assert.equal(payload.previous_status, 'running')
  assert.equal(payload.agent_id, 'agent-a')
  assert.equal(payload.session_id, 'session-a')
  assert.equal(payload.cwd, plugin.workspace)
  assert.equal(payload.subagent, false)
  assert.deepEqual(payload.guard, {
    version: 1,
    project_root: plugin.workspace,
  })
})

test('idle notifications require a running transition and skip subagents', () => {
  const unseeded = setup({
    config: { notifications: true },
  })
  const idleAgent = fakeAgent({ id: 'unseeded', status: 'idle' })
  emitEvent(unseeded, 'agent/status', { agent: idleAgent, status: 'idle' })
  assert.deepEqual(unseeded.notifications, [])

  const runningRoot = fakeAgent({ id: 'root', status: 'running' })
  const seeded = setup({
    config: { notifications: true },
    agents: { list: () => [runningRoot] },
  })
  emitEvent(seeded, 'agent/status', { agent: runningRoot, status: 'idle' })
  assert.deepEqual(seeded.notifications, ['idle'])

  const runningSubagent = fakeAgent({
    id: 'sub',
    origin: 'subagent',
    status: 'running',
  })
  const subagent = setup({
    config: { notifications: true },
    agents: { list: () => [runningSubagent] },
  })
  emitEvent(subagent, 'agent/status', {
    agent: runningSubagent,
    status: 'idle',
  })
  assert.deepEqual(subagent.notifications, [])
})

test('approval and user-question taps call next and run tagged observer hooks', async () => {
  const approvalFile = path.join(tempBase, 'approval-payload.json')
  const questionFile = path.join(tempBase, 'question-payload.json')
  const script = writePayloadScript()
  const plugin = setup({
    config: {
      notifications: true,
      hooks: [
        {
          id: 'approval-observer',
          event: 'approval-request',
          matcher: '^pwsh$',
          command: [process.execPath, script],
          env: { OBSERVE_OUT: approvalFile },
          timeoutMs: 4000,
        },
        {
          id: 'question-observer',
          event: 'user-questions-request',
          matcher: '^plan-review$',
          command: [process.execPath, script],
          env: { OBSERVE_OUT: questionFile },
          timeoutMs: 4000,
        },
      ],
    },
  })
  const agent = fakeAgent({ id: 'agent-a', sessionId: 'session-a' })
  const [approvalTap] = plugin.listeners.get('approval/request')
  const approvalSnapshot = { kind: 'approved-once' }
  let approvalNextCalls = 0
  const approvalResult = approvalTap(
    {
      agent,
      toolName: 'pwsh',
      reason: 'needs approval',
      callId: 'call-approval',
    },
    () => {
      approvalNextCalls += 1
      return approvalSnapshot
    },
  )
  assert.equal(approvalResult, approvalSnapshot)
  assert.equal(approvalNextCalls, 1)
  assert.deepEqual(plugin.notifications, ['approval'])

  const approvalPayload = await waitFor(() => {
    if (!fs.existsSync(approvalFile)) return undefined
    return JSON.parse(fs.readFileSync(approvalFile, 'utf8'))
  })
  assert.equal(approvalPayload.hook_event_name, 'ApprovalRequest')
  assert.equal(approvalPayload.event, 'approval-request')
  assert.equal(approvalPayload.tool_name, 'pwsh')
  assert.equal(approvalPayload.reason, 'needs approval')
  assert.equal(approvalPayload.call_id, 'call-approval')
  assert.equal(approvalPayload.agent_id, 'agent-a')
  assert.equal(approvalPayload.session_id, 'session-a')
  assert.equal(approvalPayload.cwd, plugin.workspace)

  const [questionTap] = plugin.listeners.get('user-questions/request')
  const questionSnapshot = { answers: [] }
  let questionNextCalls = 0
  const questionResult = questionTap(
    {
      agent,
      questions: [{
        id: 'q1',
        question: 'Run the plan?',
        detail: 'the plan',
        intent: { kind: 'plan-review', approve: 'Approve' },
        options: [{ label: 'Approve' }, { label: 'Reject' }],
      }],
      wait: { callId: 'call-question', timed: true },
    },
    () => {
      questionNextCalls += 1
      return questionSnapshot
    },
  )
  assert.equal(questionResult, questionSnapshot)
  assert.equal(questionNextCalls, 1)
  assert.deepEqual(plugin.notifications, ['approval', 'question'])

  const questionPayload = await waitFor(() => {
    if (!fs.existsSync(questionFile)) return undefined
    return JSON.parse(fs.readFileSync(questionFile, 'utf8'))
  })
  assert.equal(questionPayload.hook_event_name, 'UserQuestionsRequest')
  assert.equal(questionPayload.event, 'user-questions-request')
  assert.equal(questionPayload.question_count, 1)
  assert.equal(questionPayload.questions[0].id, 'q1')
  assert.equal(questionPayload.call_id, 'call-question')
  assert.equal(questionPayload.timed, true)
  assert.equal(questionPayload.agent_id, 'agent-a')
  assert.equal(questionPayload.session_id, 'session-a')
})

test('agent lifecycle events reach observer hooks', async () => {
  const createdFile = path.join(tempBase, 'agent-created-payload.json')
  const disposedFile = path.join(tempBase, 'agent-disposed-payload.json')
  const script = writePayloadScript()
  const plugin = setup({
    config: {
      notifications: false,
      hooks: [
        {
          id: 'created-observer',
          event: 'agent-created',
          matcher: '^startup$',
          command: [process.execPath, script],
          env: { OBSERVE_OUT: createdFile },
          timeoutMs: 4000,
        },
        {
          id: 'disposed-observer',
          event: 'agent-disposed',
          command: [process.execPath, script],
          env: { OBSERVE_OUT: disposedFile },
          timeoutMs: 4000,
        },
      ],
    },
  })
  const agent = fakeAgent({ id: 'agent-life', sessionId: 'session-life' })
  emitEvent(plugin, 'agent/created', { agent, source: 'startup' })
  emitEvent(plugin, 'agent/disposed', { agent })

  const createdPayload = await waitFor(() => {
    if (!fs.existsSync(createdFile)) return undefined
    return JSON.parse(fs.readFileSync(createdFile, 'utf8'))
  })
  assert.equal(createdPayload.hook_event_name, 'AgentCreated')
  assert.equal(createdPayload.event, 'agent-created')
  assert.equal(createdPayload.source, 'startup')
  assert.equal(createdPayload.agent_id, 'agent-life')

  const disposedPayload = await waitFor(() => {
    if (!fs.existsSync(disposedFile)) return undefined
    return JSON.parse(fs.readFileSync(disposedFile, 'utf8'))
  })
  assert.equal(disposedPayload.hook_event_name, 'AgentDisposed')
  assert.equal(disposedPayload.event, 'agent-disposed')
  assert.equal(disposedPayload.agent_id, 'agent-life')
  assert.deepEqual(plugin.notifications, [])
})

test('observer hook failures are audited and never block the event', async () => {
  const logFile = freshLogFile()
  const plugin = setup({
    config: {
      logPath: logFile,
      notifications: true,
      hooks: [{
        id: 'bad-observer',
        event: 'agent-status',
        matcher: '^idle$',
        command: [
          process.execPath,
          '-e',
          "process.stderr.write('observer failed');process.exit(2)",
        ],
        timeoutMs: 4000,
      }],
    },
  })
  const agent = fakeAgent({ id: 'agent-fail', sessionId: 'session-fail' })
  emitEvent(plugin, 'agent/status', { agent, status: 'running' })
  emitEvent(plugin, 'agent/status', { agent, status: 'idle' })
  assert.deepEqual(plugin.notifications, ['idle'])
  const entry = await waitFor(() => {
    const entries = readLog(logFile)
    return entries.find((item) => item.event === 'eventHook')
  })
  assert.equal(entry.hook, 'bad-observer')
  assert.equal(entry.hookEvent, 'agent-status')
  assert.equal(entry.decision, 'error')
  assert.equal(entry.code, 'DSH_POLICY_GUARD_EVENT_HOOK_FAILED')
  assert.equal(entry.hookCode, 'DSH_HOOK_EXIT')
  assert.match(entry.error, /observer failed/)
})

test('hook directory manifests hot-reload and malformed files fail closed', async () => {
  const dshHome = freshDshHome()
  const observerFile = path.join(tempBase, 'directory-observer-payload.json')
  const observerScript = writePayloadScript()
  const plugin = setup({
    dshHome,
    config: { notifications: false },
  })
  const directory = path.join(dshHome, 'dsh-policy-guard', 'hooks')
  fs.mkdirSync(directory, { recursive: true })
  const manifest = path.join(directory, 'drop-in.json')
  fs.writeFileSync(manifest, JSON.stringify({
    hooks: [{
      id: 'directory-deny',
      matcher: '^read$',
      command: [process.execPath, '-e', 'process.exit(2)'],
    }],
  }))

  const denied = await invoke(
    plugin.listener,
    execFor('read', { file_path: 'README.md' }),
  )
  assert.equal(denied.result.kind, 'deny')
  assert.equal(denied.result.info.code, 'DSH_POLICY_GUARD_HOOK_DENIED')

  fs.writeFileSync(manifest, JSON.stringify({ hooks: [] }))
  const allowed = await invoke(
    plugin.listener,
    execFor('read', { file_path: 'README.md' }),
  )
  assert.deepEqual(allowed.result, { kind: 'allow' })

  fs.writeFileSync(path.join(directory, 'observer.json'), JSON.stringify([
    {
      id: 'directory-observer',
      event: 'agent-status',
      matcher: '^idle$',
      command: [process.execPath, observerScript],
      env: { OBSERVE_OUT: observerFile },
    },
  ]))
  const agent = fakeAgent({
    id: 'directory-agent',
    sessionId: 'directory-session',
  })
  emitEvent(plugin, 'agent/status', { agent, status: 'running' })
  emitEvent(plugin, 'agent/status', { agent, status: 'idle' })
  const observerPayload = await waitFor(() => {
    if (!fs.existsSync(observerFile)) return undefined
    return JSON.parse(fs.readFileSync(observerFile, 'utf8'))
  })
  assert.equal(observerPayload.event, 'agent-status')
  assert.equal(observerPayload.status, 'idle')
  assert.equal(observerPayload.agent_id, 'directory-agent')

  fs.writeFileSync(manifest, '{')
  const invalid = await invoke(
    plugin.listener,
    execFor('read', { file_path: 'README.md' }),
  )
  assert.equal(invalid.result.kind, 'deny')
  assert.equal(invalid.result.info.code, 'DSH_POLICY_GUARD_CONFIG')
  assert.match(invalid.result.reason, /configuration is invalid/i)

  const guarded = plugin.guard(
    execFor('pwsh', { command: 'git status' }),
  )
  assert.equal(typeof guarded, 'object')
  assert.equal(guarded.info.code, 'DSH_POLICY_GUARD_CONFIG')
})
