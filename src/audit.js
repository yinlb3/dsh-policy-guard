import fs from 'node:fs'
import path from 'node:path'

/**
 * Create the append-only JSON Lines audit log.
 *
 * @param {object} options Logger options.
 * @param {string | false} options.filePath Log file, or false to disable.
 * @param {(message: string) => void} [options.warn] Optional warning sink.
 * @returns {{ enabled: boolean, write: (record: object) => boolean }}
 */
export function createAuditLog({ filePath, warn } = {}) {
  if (typeof filePath !== 'string' || filePath === '') {
    return {
      enabled: false,
      write() {
        return false
      },
    }
  }
  let directoryReady = false
  let warned = false
  const report = (message) => {
    if (warned) return
    warned = true
    try {
      warn?.(message)
    } catch {
      // A warning sink must never change a guard decision.
    }
  }
  return {
    enabled: true,
    write(record) {
      try {
        if (!directoryReady) {
          fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
          directoryReady = true
        }
        const entry = {
          time: new Date().toISOString(),
          ...record,
        }
        fs.appendFileSync(
          filePath,
          `${JSON.stringify(entry)}\n`,
          { encoding: 'utf8', mode: 0o600 },
        )
        return true
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        report(`dsh-policy-guard: could not write audit log ${filePath}: ${message}`)
        return false
      }
    },
  }
}
