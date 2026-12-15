import os from 'node:os'
import path from 'node:path'

/**
 * Case-insensitive platforms for path comparison.
 *
 * The guard compares paths as text because it runs before the filesystem
 * backend resolves them. Windows and default macOS volumes are
 * case-insensitive, so comparisons follow that convention there.
 */
function pathsAreCaseInsensitive(platform) {
  return platform === 'win32' || platform === 'darwin'
}

/**
 * Replace the home-directory prefix of a config value.
 *
 * @param {string} value Raw config path.
 * @param {string} [home] Home directory.
 * @returns {string} Expanded path.
 */
export function expandHome(value, home = os.homedir()) {
  if (value === '~') return home
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(home, value.slice(2))
  }
  return value
}

/**
 * Resolve a config path against a base directory.
 *
 * @param {string} value Raw config path.
 * @param {{ baseDir: string, home?: string }} options Resolution options.
 * @returns {string} Absolute path.
 */
export function resolveConfigPath(value, { baseDir, home = os.homedir() }) {
  const expanded = expandHome(value, home)
  return path.resolve(baseDir, expanded)
}

/**
 * Return the DSH home directory used for guard state and defaults.
 *
 * @param {NodeJS.ProcessEnv} [env] Environment.
 * @param {string} [home] User home directory.
 * @returns {string}
 */
export function dshHomeDirectory(env = process.env, home = os.homedir()) {
  return path.resolve(env.DSH_HOME || path.join(home, '.dsh'))
}

/**
 * Default maintenance gate files. The DSH gate is always included.
 *
 * @param {NodeJS.ProcessEnv} [env] Environment.
 * @param {string} [home] User home directory.
 * @returns {string[]}
 */
export function defaultGateFiles(env = process.env, home = os.homedir()) {
  return [path.join(dshHomeDirectory(env, home), 'MAINTENANCE')]
}

/**
 * Built-in protected paths. Relative entries are workspace-relative;
 * entries starting with `~` are home-relative.
 *
 * @param {NodeJS.ProcessEnv} [env] Environment.
 * @returns {string[]}
 */
export function defaultProtectedPaths(env = process.env) {
  const patterns = [
    '~/.dsh/**',
    '~/.claude/**',
    '~/.claude.json',
    '~/.claude.json.*',
    '~/.codex/**',
    '~/.kimi/**',
    '~/.agents/**',
    '.dsh/**',
    '.dsh-policy-guard/**',
    '.claude/**',
    '.codex/**',
    '.kimi/**',
    '.agents/**',
    '.githooks/**',
    '.git',
    '.git/**',
    '**/AGENTS.md',
    '**/CLAUDE.md',
  ]
  const dshHome = env.DSH_HOME
  if (typeof dshHome === 'string' && dshHome.trim() !== '') {
    patterns.push(path.join(path.resolve(dshHome), '**'))
  }
  const profileDir = env.DSH_PROFILE_DIR
  if (typeof profileDir === 'string' && profileDir.trim() !== '') {
    patterns.push(path.join(path.resolve(profileDir), '**'))
  }
  return patterns
}

/**
 * Platform temporary roots accepted when allowTemp is enabled.
 *
 * @param {NodeJS.ProcessEnv} [env] Environment.
 * @returns {string[]}
 */
export function temporaryRoots(env = process.env) {
  const candidates = [
    os.tmpdir(),
    env.TMPDIR,
    env.TEMP,
    env.TMP,
  ]
  const seen = new Set()
  const roots = []
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || candidate.trim() === '') continue
    const resolved = path.resolve(candidate)
    const key = pathsAreCaseInsensitive(process.platform)
      ? resolved.toLowerCase()
      : resolved
    if (seen.has(key)) continue
    seen.add(key)
    roots.push(resolved)
  }
  return roots
}

/**
 * Test whether a target path lies under a root directory.
 *
 * @param {string} root Candidate root.
 * @param {string} target Candidate target.
 * @param {NodeJS.Platform} [platform] Platform for separator and case rules.
 * @returns {boolean}
 */
export function isWithinRoot(root, target, platform = process.platform) {
  let normalizedRoot = path.resolve(root)
  let normalizedTarget = path.resolve(target)
  if (pathsAreCaseInsensitive(platform)) {
    normalizedRoot = normalizedRoot.toLowerCase()
    normalizedTarget = normalizedTarget.toLowerCase()
  }
  if (normalizedTarget === normalizedRoot) return true
  const separator = path.sep
  const prefix = normalizedRoot.endsWith(separator)
    ? normalizedRoot
    : normalizedRoot + separator
  return normalizedTarget.startsWith(prefix)
}

/**
 * Compile a path glob. Slash is always the separator in globs.
 *
 * @param {string} pattern Pattern using `/` separators.
 * @param {{ caseSensitive?: boolean }} [options] Matching options.
 * @returns {RegExp}
 */
export function compilePathGlob(pattern, { caseSensitive = !pathsAreCaseInsensitive(process.platform) } = {}) {
  let source = '^'
  let normalized = pattern
  let allowsDirectory = false
  if (normalized.endsWith('/**')) {
    normalized = normalized.slice(0, -3)
    allowsDirectory = true
  }
  let index = 0
  while (index < normalized.length) {
    const char = normalized[index]
    if (char === '*') {
      if (normalized.startsWith('**', index)) {
        if (normalized[index + 2] === '/') {
          source += '(?:.*/)?'
          index += 3
        } else {
          source += '.*'
          index += 2
        }
        continue
      }
      source += '[^/]*'
      index += 1
      continue
    }
    if (char === '?') {
      source += '[^/]'
      index += 1
      continue
    }
    source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    index += 1
  }
  if (allowsDirectory) source += '(?:/.*)?'
  source += '$'
  return new RegExp(source, caseSensitive ? '' : 'i')
}

/**
 * Compile a simple glob over arbitrary text, such as an MCP tool name.
 *
 * @param {string} pattern Glob pattern.
 * @param {{ caseSensitive?: boolean }} [options] Matching options.
 * @returns {RegExp}
 */
export function compileTextGlob(pattern, { caseSensitive = false } = {}) {
  let source = '^'
  for (const char of pattern) {
    if (char === '*') source += '.*'
    else if (char === '?') source += '.'
    else source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  source += '$'
  return new RegExp(source, caseSensitive ? '' : 'i')
}

/**
 * Turn a configured protection pattern into an absolute glob.
 *
 * @param {string} pattern Configured pattern.
 * @param {string} projectRoot Session workspace.
 * @param {string} home User home directory.
 * @returns {string} Absolute pattern using forward slashes.
 */
export function resolveProtectedPattern(pattern, projectRoot, home = os.homedir()) {
  const slashPattern = pattern.replaceAll('\\', '/')
  let resolved
  if (slashPattern === '~') {
    resolved = home
  } else if (slashPattern.startsWith('~/')) {
    resolved = path.join(home, slashPattern.slice(2))
  } else if (/^(?:[A-Za-z]:\/|\/)/.test(slashPattern)) {
    resolved = path.resolve(pattern)
  } else {
    resolved = path.resolve(projectRoot, pattern)
  }
  return resolved.replaceAll('\\', '/')
}

/**
 * Create a matcher over resolved absolute paths.
 *
 * @param {object} input Matcher input.
 * @param {string} input.projectRoot Session workspace.
 * @param {string[]} input.patterns Configured protection patterns.
 * @param {string[]} [input.exactPaths] Exact paths protected regardless of patterns.
 * @param {string} [input.home] User home directory.
 * @returns {{ matches: (target: string) => boolean, exactPaths: Set<string> }}
 */
export function createProtectedMatcher({
  projectRoot,
  patterns,
  exactPaths = [],
  home = os.homedir(),
}) {
  const caseSensitive = !pathsAreCaseInsensitive(process.platform)
  const regexes = []
  const seen = new Set()
  for (const pattern of patterns) {
    const absolutePattern = resolveProtectedPattern(pattern, projectRoot, home)
    if (seen.has(absolutePattern)) continue
    seen.add(absolutePattern)
    regexes.push(compilePathGlob(absolutePattern, { caseSensitive }))
  }
  const exact = new Set()
  for (const value of exactPaths) {
    const resolved = path.resolve(value)
    exact.add(caseSensitive ? resolved : resolved.toLowerCase())
  }
  return {
    matches(target) {
      let resolved = path.resolve(target)
      if (!caseSensitive) resolved = resolved.toLowerCase()
      if (exact.has(resolved)) return true
      const globPath = resolved.replaceAll('\\', '/')
      return regexes.some((regex) => regex.test(globPath))
    },
    exactPaths: exact,
  }
}
