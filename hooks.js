import { spawn } from 'node:child_process'
import path from 'node:path'

const MAX_STDOUT_BYTES = 64 * 1024
const MAX_STDERR_BYTES = 16 * 1024
const MAX_DIAGNOSTIC_CHARS = 1000

const DECISIONS = new Map([
  ['allow', 'allow'],
  ['approve', 'allow'],
  ['approved', 'allow'],
  ['deny', 'deny'],
  ['block', 'deny'],
  ['blocked', 'deny'],
  ['ask', 'ask'],
])

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function clip(value, max = MAX_DIAGNOSTIC_CHARS) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  if (text.length <= max) return text
  return `${text.slice(0, max - 3)}...`
}

function decodeOutput(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xEF && buffer[1] === 0xBB
    && buffer[2] === 0xBF) {
    return buffer.subarray(3).toString('utf8')
  }
  if (buffer.length >= 2 && buffer[0] === 0xFF && buffer[1] === 0xFE) {
    return buffer.subarray(2).toString('utf16le')
  }
  if (buffer.length >= 2 && buffer[0] === 0xFE && buffer[1] === 0xFF) {
    const body = Buffer.from(buffer.subarray(2))
    if (body.length % 2 === 0) {
      body.swap16()
      return body.toString('utf16le')
    }
    return body.toString('latin1')
  }
  if (buffer.length >= 2 && buffer[1] === 0 && buffer[0] !== 0) {
    return buffer.toString('utf16le')
  }
  return buffer.toString('utf8')
}

function readDisplayReason(value) {
  if (value === undefined) return { value: undefined }
  if (!isPlainObject(value) || typeof value.en !== 'string') {
    return { error: 'displayReason must be an object with an "en" string' }
  }
  const display = { en: value.en }
  if (value.zh !== undefined) {
    if (typeof value.zh !== 'string') {
      return { error: 'displayReason.zh must be a string' }
    }
    display.zh = value.zh
  }
  return { value: display }
}

/**
 * Parse the JSON result printed by a policy hook.
 *
 * @param {string} text Standard output text.
 * @returns {object} Parsed decision or a failure.
 */
export function parseHookOutput(text) {
  if (typeof text !== 'string') {
    return { ok: false, error: 'hook output is not text' }
  }
  let data
  try {
    data = JSON.parse(text)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, error: `invalid JSON: ${message}` }
  }
  if (!isPlainObject(data)) {
    return { ok: false, error: 'hook output must be a JSON object' }
  }
  let source = data
  if (data.hookSpecificOutput !== undefined) {
    if (!isPlainObject(data.hookSpecificOutput)) {
      return { ok: false, error: 'hookSpecificOutput must be a JSON object' }
    }
    const nested = data.hookSpecificOutput
    if (
      nested.permissionDecision !== undefined
      || nested.decision !== undefined
    ) source = nested
  }
  const rawDecision = source.permissionDecision ?? source.decision
  if (typeof rawDecision !== 'string') {
    return { ok: false, error: 'decision must be a string' }
  }
  const decision = DECISIONS.get(rawDecision.toLowerCase())
  if (decision === undefined) {
    return { ok: false, error: `unsupported decision '${rawDecision}'` }
  }
  const rawReason = source.permissionDecisionReason ?? source.reason
    ?? data.reason
  if (rawReason !== undefined && typeof rawReason !== 'string') {
    return { ok: false, error: 'reason must be a string' }
  }
  const display = readDisplayReason(source.displayReason ?? data.displayReason)
  if (display.error !== undefined) {
    return { ok: false, error: display.error }
  }
  const rawCode = source.code ?? data.code
  if (
    rawCode !== undefined
    && (typeof rawCode !== 'string' || !/^[A-Za-z0-9_.-]{1,80}$/.test(rawCode))
  ) {
    return {
      ok: false,
      error: 'code must contain only letters, digits, dot, underscore, or dash',
    }
  }
  const result = { ok: true, decision }
  if (rawReason !== undefined) result.reason = rawReason
  if (display.value !== undefined) result.displayReason = display.value
  if (rawCode !== undefined) result.code = rawCode
  return result
}

function terminateChild(child) {
  if (child === undefined || child === null) return
  if (child.exitCode !== null) return
  if (process.platform === 'win32') {
    let killed = false
    try {
      const systemRoot = process.env.SystemRoot
      const executable = systemRoot === undefined
        ? 'taskkill'
        : path.join(systemRoot, 'System32', 'taskkill.exe')
      spawn(
        executable,
        ['/pid', String(child.pid), '/t', '/f'],
        { stdio: 'ignore', windowsHide: true },
      )
      killed = true
    } catch {
      killed = false
    }
    if (!killed) {
      try {
        child.kill()
      } catch {
        // The process may already be gone.
      }
    }
    return
  }
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {
    try {
      child.kill('SIGKILL')
    } catch {
      // The process may already be gone.
    }
  }
}

/**
 * Run one policy script. Expected output is either an empty stdout with exit
 * code 0, a JSON decision with exit code 0, or exit code 2 with a reason on
 * stderr. Every other outcome fails closed.
 *
 * @param {object} hook Normalized hook configuration.
 * @param {object} payload JSON-serializable event payload.
 * @param {{ cwd?: string, signal?: AbortSignal, observe?: boolean }} options Execution options.
 * @returns {Promise<object>}
 */
export function runPolicyHook(hook, payload, {
  cwd,
  signal,
  observe = false,
} = {}) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ action: 'cancel' })
      return
    }
    let payloadText
    try {
      payloadText = JSON.stringify(payload)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      resolve({
        action: 'error',
        code: 'DSH_HOOK_PAYLOAD',
        message: `Policy hook '${hook.id}' payload is not JSON serializable: ${message}`,
      })
      return
    }
    if (payloadText === undefined) payloadText = 'null'

    const environment = {
      ...process.env,
      ...(hook.env ?? {}),
      DSH_POLICY_GUARD_EVENT: hook.hookEventName ?? 'PreToolUse',
      DSH_POLICY_GUARD_HOOK_ID: hook.id,
    }
    const options = {
      cwd,
      env: environment,
      shell: hook.shell === true,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    }
    if (process.platform !== 'win32') options.detached = true

    let child
    try {
      if (Array.isArray(hook.command)) {
        child = spawn(hook.command[0], hook.command.slice(1), options)
      } else {
        child = spawn(hook.command, [], options)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      resolve({
        action: 'error',
        code: 'DSH_HOOK_SPAWN_FAILED',
        message: `Policy hook '${hook.id}' could not start: ${message}`,
      })
      return
    }

    const stdoutChunks = []
    const stderrChunks = []
    let stdoutBytes = 0
    let stderrBytes = 0
    let settled = false
    let timer
    let abortListener

    const finish = (result) => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      if (signal !== undefined && abortListener !== undefined) {
        signal.removeEventListener('abort', abortListener)
      }
      try {
        child.stdout?.destroy()
        child.stderr?.destroy()
        child.stdin?.destroy()
      } catch {
        // Streams may already be closed.
      }
      resolve(result)
    }

    const outputLimit = (which) => {
      terminateChild(child)
      finish({
        action: 'error',
        code: 'DSH_HOOK_OUTPUT_LIMIT',
        message: `Policy hook '${hook.id}' exceeded the ${which} limit.`,
      })
    }

    child.stdout?.on('data', (chunk) => {
      if (settled) return
      const length = chunk.length
      if (stdoutBytes + length > MAX_STDOUT_BYTES) {
        outputLimit('stdout')
        return
      }
      stdoutBytes += length
      stdoutChunks.push(chunk)
    })
    child.stderr?.on('data', (chunk) => {
      if (settled) return
      const length = chunk.length
      if (stderrBytes + length > MAX_STDERR_BYTES) {
        outputLimit('stderr')
        return
      }
      stderrBytes += length
      stderrChunks.push(chunk)
    })
    child.stdin?.on('error', () => {
      // EPIPE means the hook exited before reading the payload.
    })
    child.on('error', (error) => {
      if (settled) return
      const message = error instanceof Error ? error.message : String(error)
      finish({
        action: 'error',
        code: 'DSH_HOOK_SPAWN_FAILED',
        message: `Policy hook '${hook.id}' could not start: ${message}`,
      })
    })

    timer = setTimeout(() => {
      if (settled) return
      terminateChild(child)
      finish({
        action: 'error',
        code: 'DSH_HOOK_TIMEOUT',
        message: `Policy hook '${hook.id}' timed out after ${hook.timeoutMs} ms.`,
      })
    }, hook.timeoutMs)

    abortListener = () => {
      if (settled) return
      terminateChild(child)
      finish({ action: 'cancel' })
    }
    signal?.addEventListener('abort', abortListener, { once: true })
    if (signal?.aborted === true) abortListener()

    child.stdin?.end(payloadText)

    child.on('close', (code, terminationSignal) => {
      if (settled) return
      const stdoutBuffer = Buffer.concat(stdoutChunks)
      const stderrBuffer = Buffer.concat(stderrChunks)
      const stdout = decodeOutput(stdoutBuffer)
      const stderr = decodeOutput(stderrBuffer)
      const exitCode = code ?? undefined
      if (code === 0) {
        if (observe) {
          finish({ action: 'allow', exitCode })
          return
        }
        const text = stdout.trim()
        if (text === '') {
          finish({ action: 'allow', exitCode })
          return
        }
        const parsed = parseHookOutput(text)
        if (!parsed.ok) {
          finish({
            action: 'error',
            code: 'DSH_HOOK_INVALID_OUTPUT',
            message: `Policy hook '${hook.id}' produced invalid output: ${parsed.error}. stdout: ${clip(stdout)}`,
            exitCode,
          })
          return
        }
        const result = { action: parsed.decision, exitCode }
        if (parsed.reason !== undefined) result.reason = clip(parsed.reason)
        if (parsed.displayReason !== undefined) {
          result.displayReason = parsed.displayReason
        }
        if (parsed.code !== undefined) result.code = parsed.code
        finish(result)
        return
      }
      if (!observe && code === 2) {
        const reason = clip(stderr) || clip(stdout)
          || `Policy hook '${hook.id}' blocked the tool call.`
        finish({ action: 'deny', reason, exitCode })
        return
      }
      const detail = clip(stderr) || clip(stdout)
      const ending = terminationSignal === null
        ? `exit code ${String(code)}`
        : `signal ${terminationSignal}`
      finish({
        action: 'error',
        code: 'DSH_HOOK_EXIT',
        message: `Policy hook '${hook.id}' failed with ${ending}.${detail === '' ? '' : ` ${detail}`}`,
        exitCode,
        signal: terminationSignal ?? undefined,
      })
    })
  })
}
