import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'

const MESSAGES = {
  zh: {
    idle: 'DSH 已回答，等你继续',
    approval: 'DSH 等待审批',
    question: 'DSH 需要你回答',
  },
  en: {
    idle: 'DSH finished and is waiting for you',
    approval: 'DSH is waiting for approval',
    question: 'DSH needs your answer',
  },
}

/**
 * Choose a notification message language.
 *
 * @param {string} [locale] Locale id, or undefined to ask the runtime.
 * @returns {'zh' | 'en'} Message language.
 */
export function notificationLanguage(locale) {
  let value = locale
  if (value === undefined) {
    try {
      value = Intl.DateTimeFormat().resolvedOptions().locale
    } catch {
      value = 'en'
    }
  }
  return typeof value === 'string' && /^zh(?:\b|[-_])/i.test(value)
    ? 'zh'
    : 'en'
}

/**
 * Return the built-in notification texts for a language.
 *
 * @param {string} [locale] Locale id.
 * @returns {{ idle: string, approval: string, question: string }}
 */
export function notificationTexts(locale) {
  return MESSAGES[notificationLanguage(locale)]
}

function powershellExecutable() {
  if (process.platform !== 'win32') return 'powershell.exe'
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows'
  return path.join(
    root,
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  )
}

function report(warn, message) {
  if (typeof warn !== 'function') return
  try {
    warn(message)
  } catch {
    // A warning sink must never affect event delivery.
  }
}

/**
 * Create the optional built-in Windows toast helper.
 *
 * Spawning is deliberately non-blocking: notifications must never delay
 * DSH's tool, approval, or question pipelines.
 *
 * @param {object} [options] Notifier options.
 * @param {boolean} [options.enabled] Enable built-in notifications.
 * @param {string} [options.scriptPath] Windows toast helper.
 * @param {string} [options.platform] Platform override for tests.
 * @param {(file: string) => boolean} [options.exists] Existence check override.
 * @param {Function} [options.spawnImpl] Spawn override for tests.
 * @param {(message: string) => void} [options.warn] Warning sink.
 * @param {string} [options.locale] Message locale override.
 * @param {number} [options.seconds] Display seconds.
 * @returns {{ enabled: boolean, notify: (kind: string) => boolean }}
 */
export function createToastNotifier({
  enabled = false,
  scriptPath,
  platform = process.platform,
  exists = fs.existsSync,
  spawnImpl = spawn,
  warn,
  locale,
  seconds = 4,
} = {}) {
  let active = enabled === true
  if (active && platform !== 'win32') {
    report(
      warn,
      'dsh-policy-guard built-in notifications are implemented for Windows only; '
        + 'use event hooks on this platform or set notifications: false',
    )
    active = false
  }
  if (
    active
    && (typeof scriptPath !== 'string' || scriptPath === '' || !exists(scriptPath))
  ) {
    report(
      warn,
      `dsh-policy-guard could not find the Windows toast helper at ${String(scriptPath)}; `
        + 'built-in notifications are disabled',
    )
    active = false
  }
  const texts = notificationTexts(locale)

  return {
    enabled: active,
    notify(kind) {
      if (!active) return false
      const message = texts[kind]
      if (typeof message !== 'string') return false
      const args = [
        '-NoProfile',
        '-STA',
        '-File',
        scriptPath,
        '-Text',
        message,
        '-Seconds',
        String(seconds),
      ]
      try {
        const child = spawnImpl(
          powershellExecutable(),
          args,
          {
            detached: false,
            stdio: ['ignore', 'ignore', 'pipe'],
            windowsHide: true,
          },
        )
        let stderr = ''
        child?.stderr?.setEncoding?.('utf8')
        child?.stderr?.on?.('data', (chunk) => {
          stderr += chunk
        })
        child?.on?.('error', (error) => {
          report(
            warn,
            `dsh-policy-guard toast could not start: ${
              error instanceof Error ? error.message : String(error)
            }`,
          )
        })
        child?.on?.('exit', (code, signal) => {
          if (code === 0 && stderr.trim() === '') return
          report(
            warn,
            `dsh-policy-guard toast process exited: code=${String(code)} `
              + `signal=${String(signal)} stderr=${stderr.trim()}`,
          )
        })
        child?.unref?.()
        return true
      } catch (error) {
        report(
          warn,
          `dsh-policy-guard toast could not start: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
        return false
      }
    },
  }
}
