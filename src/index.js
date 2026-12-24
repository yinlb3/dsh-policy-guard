import { PACK_CATALOG } from './policy/rules.js'
import { recentDenials } from './state.js'

export const name = 'dsh-policy-guard-panel'
export const inject = []

/**
 * Panel host entry (hidden group row in the detail component list):
 * hosts the client settings panel module and exposes its read-only data RPC.
 * Guard interception lives in the policy-guard row, notifications in the
 * policy-guard-notify row.
 */
export function apply(ctx) {
  const handleRpc = async (method, payload, signal, peer) => {
    if (peer?.principal?.kind !== 'owner') {
      return {
        ok: false,
        error: {
          code: 'dsh-policy-guard/forbidden',
          message: 'Owner access is required.',
          details: {},
        },
      }
    }
    if (method === 'info' || method === 'dsh-policy-guard/info') {
      return {
        ok: true,
        value: {
          entryIds: ['policy-guard'],
          packs: PACK_CATALOG,
          recent: [...recentDenials].reverse(),
        },
      }
    }
    return {
      ok: false,
      error: {
        code: 'dsh-policy-guard/unknown-method',
        message: `Unknown method: ${String(method)}`,
        details: {},
      },
    }
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection', 'webServer'], (scope) => {
      scope.connection.rpc.handle('/dsh-policy-guard', handleRpc)
    })
  }
}
