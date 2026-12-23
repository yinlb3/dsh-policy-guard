import fs from 'node:fs'
import path from 'node:path'

/**
 * Create read-only accessors for DSH host services, workspace, and gates.
 *
 * @param {object} ctx Cordis context.
 * @param {readonly string[]} gatePaths Resolved maintenance gate paths.
 * @returns {object}
 */
export function createHostAccess(ctx, gatePaths) {
  function readService(serviceName) {
    try {
      return typeof ctx.get === 'function' ? ctx.get(serviceName) : undefined
    } catch {
      return undefined
    }
  }

  function findActiveGate() {
    for (const gate of gatePaths) {
      try {
        if (fs.existsSync(gate)) return gate
      } catch {
        // An unreadable gate is treated as absent.
      }
    }
    return undefined
  }

  function resolveWorkspace(exec) {
    const hostCwd = exec?.host?.cwd
    if (typeof hostCwd === 'string' && hostCwd !== '') {
      return path.resolve(hostCwd)
    }
    const session = exec?.agent?.session
    if (session !== undefined) {
      const workingDirectory = readService('workingDirectory')
      if (workingDirectory !== undefined) {
        try {
          if (typeof workingDirectory.host === 'function') {
            const host = workingDirectory.host(session)
            if (host !== undefined && typeof host.cwd === 'string'
              && host.cwd !== '') {
              return path.resolve(host.cwd)
            }
          }
        } catch {
          // Fall back to the session directory below.
        }
        try {
          const current = workingDirectory.get(session)
          if (typeof current === 'string' && current !== '') {
            return path.resolve(current)
          }
        } catch {
          // Fall back to the session header below.
        }
      }
      const recorded = session.header?.cwd
      if (typeof recorded === 'string' && recorded !== '') {
        return path.resolve(recorded)
      }
    }
    return undefined
  }

  return { readService, findActiveGate, resolveWorkspace }
}
