import z from '@deepseek-ai/schemastery'

/**
 * Host config schema. Simple toggles are volatile so settings form edits
 * update in place without restarting the guard; structured fields pass
 * through to normalizeConfig for full business validation.
 */
export const Config = z.object({
  mode: z.union([z.const('deny'), z.const('auto')]).default('deny').volatile(),
  // Kept volatile for compatibility with older already-loaded panels; the
  // separate notification row owns desktop toasts at runtime.
  notifications: z.boolean().default(false).volatile(),
  allowPackagePublish: z.boolean().default(false).volatile(),
  blockedTools: z.array(z.string()).default(['skill']).volatile(),
  disabledPacks: z.array(z.string()).default([]).volatile(),
  protectedPaths: z.any(),
  additionalProtectedPaths: z.any(),
  allowedWriteRoots: z.any(),
  allowTemp: z.any(),
  gates: z.any(),
  hooks: z.any(),
  hooksDir: z.any(),
  mcpReadOnlyPrefixes: z.any(),
  mcpAllowedTools: z.any(),
  scheduleReadOnlyTools: z.any(),
  logPath: z.any(),
  logAllowed: z.any(),
})

const VOLATILE_FIELDS = [
  'mode',
  'allowPackagePublish',
  'blockedTools',
  'disabledPacks',
]

function isVolatileRef(value) {
  return value !== null
    && typeof value === 'object'
    && typeof value.get === 'function'
    && (
      Symbol.for('cosmokit.volatile.write') in value
      || typeof value.subscribe === 'function'
    )
}

/**
 * Resolve volatile references in raw plugin config to plain values.
 *
 * @param {unknown} raw Raw config passed to apply.
 * @returns {unknown}
 */
export function unwrapConfigInput(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return raw
  const out = {}
  for (const [key, value] of Object.entries(raw)) {
    out[key] = isVolatileRef(value) ? value.get() : value
  }
  return out
}

/**
 * Keep volatile fields in the live options object up to date without restart.
 * Non-volatile settings and configuration lockdown errors stay unchanged.
 *
 * @param {object} ctx Cordis context receiving loader/volatile-update.
 * @param {object} options Mutable options shared by evaluator and pipeline.
 * @param {unknown} rawConfig Raw config containing volatile references.
 * @param {(fresh: object) => object} normalize Normalizer for plain config.
 * @param {() => void} onChange Cache invalidation callback.
 * @returns {() => void} Disposer that unsubscribes all volatile listeners.
 */
export function watchVolatileOptions(
  ctx,
  options,
  rawConfig,
  normalize,
  onChange,
) {
  if (rawConfig === null || typeof rawConfig !== 'object') return () => {}
  const sync = () => {
    const fresh = normalize(unwrapConfigInput(rawConfig))
    for (const key of VOLATILE_FIELDS) {
      options[key] = fresh[key]
    }
    onChange()
  }
  const stops = []
  if (typeof ctx?.on === 'function') {
    const stopEvent = ctx.on('loader/volatile-update', () => sync())
    if (typeof stopEvent === 'function') stops.push(stopEvent)
  }
  for (const key of VOLATILE_FIELDS) {
    const ref = rawConfig[key]
    if (isVolatileRef(ref) && typeof ref.subscribe === 'function') {
      // Compatibility with browser-style references exposing subscribe.
      stops.push(ref.subscribe(() => sync()))
    }
  }
  return () => {
    for (const stop of stops) {
      try {
        stop()
      } catch {
        // Unsubscribing never changes guard state.
      }
    }
  }
}
