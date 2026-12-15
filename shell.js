import os from 'node:os'
import path from 'node:path'

const MAX_NESTING = 4

const SHELL_KEYWORDS = new Set([
  '!', 'if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until',
  'for', 'in', 'case', 'esac', 'foreach', 'try', 'catch', 'finally',
  'switch', 'function',
])

const WRAPPER_VALUE_OPTIONS = new Map([
  ['sudo', new Set([
    '-u', '--user', '-g', '--group', '-h', '--host', '-p', '--prompt',
    '-c', '--close-from', '-r', '--role', '-t', '--type',
    '-u', '--other-user', '-T', '--command-timeout',
  ])],
  ['doas', new Set(['-u', '-C'])],
  ['time', new Set(['-f', '--format', '-o', '--output'])],
  ['exec', new Set(['-a'])],
  ['nohup', new Set()],
])

const POSIX_SHELLS = new Set(['bash', 'sh', 'dash', 'zsh', 'ksh', 'ash'])

const PS_VALUE_FLAGS = new Set([
  '-value', '-inputobject', '-encoding', '-delimiter', '-stream', '-filter',
  '-include', '-exclude', '-credential', '-erroraction', '-warningaction',
  '-informationaction', '-errorvariable', '-warningvariable', '-outvariable',
  '-outbuffer', '-pipelinevariable', '-compiletimeparameter',
  '-itemtype', '-compressionlevel', '-operationtimeout', '-proxy',
  '-proxycredential', '-timeoutsec', '-maximumredirection', '-headers',
  '-method', '-body', '-contenttype', '-usedefaultcredentials',
  '-websession', '-sessionvariable', '-form', '-infile', '-newname',
])

const PS_FLAG_NAMES = {
  path: new Set(['-path', '-literalpath']),
  file: new Set(['-path', '-literalpath', '-filepath']),
  destination: new Set(['-destination']),
  destinationPath: new Set(['-destinationpath']),
  outFile: new Set(['-outfile']),
}

function isSpace(character) {
  return character === ' ' || character === '\t' || character === '\r'
}

function normalizeShell(shell) {
  return shell === 'pwsh' ? 'pwsh' : 'bash'
}

/**
 * Lowercase a command name and reduce executable paths to a basename.
 *
 * @param {string} value Raw command token.
 * @returns {string}
 */
export function normalizeCommandName(value) {
  let text = String(value)
  const separator = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'))
  if (separator >= 0) text = text.slice(separator + 1)
  const lower = text.toLowerCase()
  return lower.replace(/\.(?:exe|cmd|bat|com)$/, '')
}

function lookupEnv(env, name) {
  if (Object.hasOwn(env, name)) return env[name]
  if (process.platform === 'win32') {
    const lower = name.toLowerCase()
    for (const key of Object.keys(env)) {
      if (key.toLowerCase() === lower) return env[key]
    }
  }
  return undefined
}

function expansionValue(name, { cwd, home, env }) {
  const lower = name.toLowerCase()
  if (lower === 'home') return home
  if (lower === 'pwd') return typeof cwd === 'string' && cwd !== '' ? cwd : undefined
  return lookupEnv(env, name)
}

function resolveVariables(text, shell, context) {
  let result = text
  let unknown = false
  const replace = (match, name) => {
    const value = expansionValue(name, context)
    if (value === undefined) {
      unknown = true
      return match
    }
    return value
  }
  if (shell === 'pwsh') {
    result = result.replace(/\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/gi, replace)
    result = result.replace(/\$env:([A-Za-z_][A-Za-z0-9_]*)/gi, replace)
    result = result.replace(/\$\{HOME\}/gi, (match) => replace(match, 'HOME'))
    result = result.replace(/\$HOME\b/gi, (match) => replace(match, 'HOME'))
    result = result.replace(/\$\{PWD\}/gi, (match) => replace(match, 'PWD'))
    result = result.replace(/\$PWD\b/gi, (match) => replace(match, 'PWD'))
    return { text: result, unknown }
  }
  result = result.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, replace)
  result = result.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, replace)
  return { text: result, unknown }
}

function isNullDevice(value, shell) {
  const lower = value.toLowerCase()
  if (lower === '/dev/null' || lower === 'nul' || lower === 'nul:') return true
  return shell === 'pwsh' && lower === '$null'
}

function resolveShellTarget(raw, { shell, cwd, home, env }) {
  if (typeof raw !== 'string' || raw === '') return { unresolved: true }
  let value = raw
  const variables = resolveVariables(value, shell, { cwd, home, env })
  value = variables.text
  if (variables.unknown) return { unresolved: true }
  if (value === '~') {
    value = home
  } else if (value.startsWith('~/') || value.startsWith('~\\')) {
    value = path.join(home, value.slice(2))
  } else if (value.startsWith('~')) {
    return { unresolved: true }
  }
  if (value === '') return { unresolved: true }
  if (value.includes('$') || value.includes('`')) return { unresolved: true }
  if (/[*?[\]]/.test(value)) return { unresolved: true }
  if (/^[A-Za-z]:[^\\/]/.test(value)) return { unresolved: true }
  if (!path.isAbsolute(value)) {
    if (typeof cwd !== 'string' || cwd === '') return { unresolved: true }
    return { absolute: path.resolve(cwd, value) }
  }
  return { absolute: path.normalize(value) }
}

function readRedirection(input, start) {
  const length = input.length
  let index = start
  if (input.startsWith('&>', index)) {
    index += 2
    if (input[index] === '>') index += 1
    return {
      token: { type: 'redir', kind: 'out', text: input.slice(start, index) },
      next: index,
    }
  }
  while (index < length && /[0-9*]/.test(input[index])) index += 1
  const character = input[index]
  if (character !== '>' && character !== '<') return undefined
  if (character === '>') {
    index += 1
    if (input[index] === '>' || input[index] === '|') {
      index += 1
    } else if (input[index] === '&') {
      let probe = index + 1
      if (input[probe] === '-') {
        probe += 1
        return {
          token: {
            type: 'redir', kind: 'dup', text: input.slice(start, probe),
          },
          next: probe,
        }
      }
      while (probe < length && /[0-9]/.test(input[probe])) probe += 1
      if (probe > index + 1) {
        return {
          token: {
            type: 'redir', kind: 'dup', text: input.slice(start, probe),
          },
          next: probe,
        }
      }
      index += 1
    }
    return {
      token: { type: 'redir', kind: 'out', text: input.slice(start, index) },
      next: index,
    }
  }
  index += 1
  if (input[index] === '>') {
    index += 1
    return {
      token: { type: 'redir', kind: 'out', text: input.slice(start, index) },
      next: index,
    }
  }
  if (input[index] === '<') {
    index += 1
    if (input[index] === '<' || input[index] === '-') index += 1
  } else if (input[index] === '&') {
    let probe = index + 1
    if (input[probe] === '-') {
      probe += 1
      return {
        token: {
          type: 'redir', kind: 'dup', text: input.slice(start, probe),
        },
        next: probe,
      }
    }
    while (probe < length && /[0-9]/.test(input[probe])) probe += 1
    if (probe > index + 1) {
      return {
        token: {
          type: 'redir', kind: 'dup', text: input.slice(start, probe),
        },
        next: probe,
      }
    }
    index += 1
  }
  return {
    token: { type: 'redir', kind: 'in', text: input.slice(start, index) },
    next: index,
  }
}

function readWord(input, start, shell) {
  const escape = shell === 'pwsh' ? '`' : '\\'
  const length = input.length
  let index = start
  let context = 'plain'
  let value = ''
  let quoted = false

  const readEscape = () => {
    if (index + 1 >= length) {
      index += 1
      return
    }
    const next = input[index + 1]
    if (next === '\n') {
      index += 2
      return
    }
    if (next === '\r' && input[index + 2] === '\n') {
      index += 3
      return
    }
    value += next
    index += 2
  }

  while (index < length) {
    const character = input[index]
    if (context === 'plain') {
      if (
        isSpace(character) || character === '\n' || character === ';'
        || character === '&' || character === '|' || character === '('
        || character === ')' || character === '{' || character === '}'
        || character === '<' || character === '>'
      ) break
      if (character === "'") {
        quoted = true
        context = 'single'
        index += 1
        continue
      }
      if (character === '"') {
        quoted = true
        context = 'double'
        index += 1
        continue
      }
      if (character === escape) {
        readEscape()
        continue
      }
      value += character
      index += 1
      continue
    }
    if (context === 'single') {
      if (character === "'") {
        if (shell === 'pwsh' && input[index + 1] === "'") {
          value += "'"
          index += 2
          continue
        }
        context = 'plain'
        index += 1
        continue
      }
      value += character
      index += 1
      continue
    }
    if (character === '"') {
      if (shell === 'pwsh' && input[index + 1] === '"') {
        value += '"'
        index += 2
        continue
      }
      context = 'plain'
      index += 1
      continue
    }
    if (shell === 'bash' && character === '\\') {
      const next = input[index + 1]
      if (next === undefined) {
        index += 1
        continue
      }
      if (next === '\n') {
        index += 2
        continue
      }
      if (next === '$' || next === '`' || next === '"' || next === '\\') {
        value += next
        index += 2
        continue
      }
      value += character
      index += 1
      continue
    }
    if (character === escape) {
      readEscape()
      continue
    }
    value += character
    index += 1
  }
  return { token: { type: 'word', value, quoted }, next: index }
}

function skipLineContinuation(input, index, shell) {
  const escape = shell === 'pwsh' ? '`' : '\\'
  if (input[index] !== escape) return 0
  if (input[index + 1] === '\n') return 2
  if (input[index + 1] === '\r' && input[index + 2] === '\n') return 3
  return 0
}

function tokenizeShell(command, shell) {
  const input = String(command)
  const tokens = []
  let index = 0
  while (index < input.length) {
    const character = input[index]
    if (isSpace(character)) {
      index += 1
      continue
    }
    const continuation = skipLineContinuation(input, index, shell)
    if (continuation > 0) {
      index += continuation
      continue
    }
    if (character === '\n') {
      tokens.push({ type: 'sep', value: '\n' })
      index += 1
      continue
    }
    if (shell === 'pwsh' && input.startsWith('<#', index)) {
      const end = input.indexOf('#>', index + 2)
      index = end === -1 ? input.length : end + 2
      continue
    }
    if (character === '#') {
      while (index < input.length && input[index] !== '\n') index += 1
      continue
    }
    const redirection = readRedirection(input, index)
    if (redirection !== undefined) {
      tokens.push(redirection.token)
      index = redirection.next
      continue
    }
    if (character === ';') {
      tokens.push({ type: 'sep', value: ';' })
      index += 1
      continue
    }
    if (character === '|') {
      if (input[index + 1] === '|') {
        tokens.push({ type: 'sep', value: '||' })
        index += 2
      } else if (input[index + 1] === '&') {
        tokens.push({ type: 'sep', value: '|&' })
        index += 2
      } else {
        tokens.push({ type: 'sep', value: '|' })
        index += 1
      }
      continue
    }
    if (character === '&') {
      if (input[index + 1] === '&') {
        tokens.push({ type: 'sep', value: '&&' })
        index += 2
      } else {
        tokens.push({ type: 'sep', value: '&' })
        index += 1
      }
      continue
    }
    if (character === '`' && shell === 'bash') {
      tokens.push({ type: 'sep', value: '`' })
      index += 1
      continue
    }
    if ('(){}'.includes(character)) {
      tokens.push({ type: 'sep', value: character })
      index += 1
      continue
    }
    const word = readWord(input, index, shell)
    if (word.token.value !== '' || word.token.quoted) tokens.push(word.token)
    index = word.next
  }
  return tokens
}

function skipEnvPrefix(values) {
  let index = 0
  while (index < values.length) {
    const value = values[index]
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(value)) {
      index += 1
      continue
    }
    if (value.startsWith('-') && value !== '-') {
      const option = value.split('=')[0].toLowerCase()
      const takesValue = ['-u', '--unset', '-c', '--chdir', '-s', '--split-string']
      if (takesValue.includes(option) && !value.includes('=')) index += 2
      else index += 1
      continue
    }
    break
  }
  return index
}

function parseCommand(values) {
  let index = 0
  while (
    index < values.length
    && /^[A-Za-z_][A-Za-z0-9_]*=/.test(values[index])
  ) index += 1
  while (index < values.length && SHELL_KEYWORDS.has(values[index].toLowerCase())) {
    index += 1
    while (
      index < values.length
      && /^[A-Za-z_][A-Za-z0-9_]*=/.test(values[index])
    ) index += 1
  }
  while (index < values.length) {
    const name = normalizeCommandName(values[index])
    if (name === 'env') {
      const next = skipEnvPrefix(values.slice(index + 1))
      if (next >= values.length - index - 1) {
        index = values.length
        break
      }
      index = index + 1 + next
      continue
    }
    const options = WRAPPER_VALUE_OPTIONS.get(name)
    if (options === undefined) {
      if (name === 'command' && index + 1 < values.length
        && !values[index + 1].startsWith('-')) {
        index += 1
        continue
      }
      break
    }
    let next = index + 1
    while (next < values.length) {
      const token = values[next]
      if (
        (name === 'sudo' || name === 'doas')
        && /^[A-Za-z_][A-Za-z0-9_]*=/.test(token)
      ) {
        next += 1
        continue
      }
      if (!token.startsWith('-') || token === '-') break
      const option = token.split('=')[0].toLowerCase()
      next += options.has(option) && !token.includes('=') ? 2 : 1
    }
    if (next >= values.length) {
      index = values.length
      break
    }
    index = next
  }
  if (index >= values.length) return undefined
  return {
    name: normalizeCommandName(values[index]),
    rawName: values[index],
    args: values.slice(index + 1),
  }
}

function parsePowerShellArgs(args, { pathFlags, valueFlags = PS_VALUE_FLAGS }) {
  const paths = []
  const named = new Map()
  const positional = []
  let endOfOptions = false
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]
    if (endOfOptions) {
      positional.push(token)
      continue
    }
    if (token === '--') {
      endOfOptions = true
      continue
    }
    if (!token.startsWith('-') || token === '-') {
      positional.push(token)
      continue
    }
    let flag = token
    let inline
    const colon = token.indexOf(':')
    const equal = token.indexOf('=')
    let splitAt = -1
    if (colon > 1 && (equal === -1 || colon < equal)) splitAt = colon
    else if (equal > 1) splitAt = equal
    if (splitAt > 1) {
      flag = token.slice(0, splitAt)
      inline = token.slice(splitAt + 1)
    }
    const lower = flag.toLowerCase()
    if (pathFlags.has(lower)) {
      const value = inline ?? args[++index]
      if (value !== undefined) {
        paths.push(value)
        const list = named.get(lower) ?? []
        list.push(value)
        named.set(lower, list)
      }
      continue
    }
    if (valueFlags.has(lower)) {
      if (inline === undefined) index += 1
      continue
    }
  }
  return { paths, named, positional }
}

function firstMatching(map, flags) {
  for (const flag of flags) {
    const values = map.get(flag)
    if (values !== undefined && values.length > 0) return values
  }
  return []
}

function parsePosixOperands(args, valueFlags = new Set()) {
  const operands = []
  let endOfOptions = false
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]
    if (endOfOptions) {
      operands.push(token)
      continue
    }
    if (token === '--') {
      endOfOptions = true
      continue
    }
    if (!token.startsWith('-') || token === '-') {
      operands.push(token)
      continue
    }
    if (token.startsWith('--')) {
      const equal = token.indexOf('=')
      const name = equal === -1 ? token : token.slice(0, equal)
      if (equal === -1 && valueFlags.has(name)) index += 1
      continue
    }
    for (let position = 1; position < token.length; position += 1) {
      const flag = `-${token[position]}`
      if (!valueFlags.has(flag)) continue
      if (position === token.length - 1) index += 1
      break
    }
  }
  return operands
}

function posixDestination(args, valueFlags) {
  let destination
  const operands = []
  let endOfOptions = false
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]
    if (endOfOptions) {
      operands.push(token)
      continue
    }
    if (token === '--') {
      endOfOptions = true
      continue
    }
    if (token === '-t' || token === '--target-directory') {
      destination = args[index + 1]
      index += 1
      continue
    }
    if (token.startsWith('--target-directory=')) {
      destination = token.slice('--target-directory='.length)
      continue
    }
    if (token.startsWith('-t') && token.length > 2) {
      destination = token.slice(2)
      continue
    }
    if (!token.startsWith('-') || token === '-') {
      operands.push(token)
      continue
    }
    if (token.startsWith('--')) {
      const equal = token.indexOf('=')
      const name = equal === -1 ? token : token.slice(0, equal)
      if (equal === -1 && valueFlags.has(name)) index += 1
      continue
    }
    for (let position = 1; position < token.length; position += 1) {
      const flag = `-${token[position]}`
      if (!valueFlags.has(flag)) continue
      if (position === token.length - 1) index += 1
      break
    }
  }
  if (destination !== undefined) return destination
  return operands.length >= 2 ? operands.at(-1) : undefined
}

function sedTargets(args) {
  let inPlace = false
  let hasScriptOption = false
  const operands = []
  let endOfOptions = false
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]
    if (endOfOptions) {
      operands.push(token)
      continue
    }
    if (token === '--') {
      endOfOptions = true
      continue
    }
    if (!token.startsWith('-') || token === '-') {
      operands.push(token)
      continue
    }
    if (token.startsWith('--')) {
      const equal = token.indexOf('=')
      const name = equal === -1 ? token : token.slice(0, equal)
      if (name === '--in-place') inPlace = true
      if (name === '--expression' || name === '--file') {
        hasScriptOption = true
        if (equal === -1) index += 1
      }
      if (name === '--line-length' && equal === -1) index += 1
      continue
    }
    for (let position = 1; position < token.length; position += 1) {
      const flag = token[position]
      if (flag === 'i') {
        inPlace = true
        break
      }
      if (flag === 'e' || flag === 'f') {
        hasScriptOption = true
        if (position === token.length - 1) index += 1
        break
      }
      if (flag === 'l') {
        if (position === token.length - 1) index += 1
        break
      }
    }
  }
  if (!inPlace) return []
  return hasScriptOption ? operands : operands.slice(1)
}

function curlTargets(args) {
  const targets = []
  const valueFlags = new Set([
    '-o', '--output', '-D', '--dump-header', '--output-dir',
  ])
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]
    const match = token.match(/^(--output|--dump-header|--output-dir)=(.*)$/)
    if (match !== null) {
      targets.push(match[2])
      continue
    }
    if (valueFlags.has(token)) {
      const value = args[index + 1]
      if (value !== undefined) targets.push(value)
      index += 1
      continue
    }
    if (token.startsWith('-') && !token.startsWith('--') && token.length > 2) {
      const flag = token.slice(0, 2)
      if (['-o', '-D'].includes(flag)) {
        targets.push(token.slice(2))
      }
    }
  }
  return targets.filter((value) => value !== '-')
}

function wgetTargets(args) {
  const targets = []
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]
    if (token === '-O' || token === '--output-document') {
      const value = args[index + 1]
      if (value !== undefined) targets.push(value)
      index += 1
      continue
    }
    if (token.startsWith('--output-document=')) {
      targets.push(token.slice('--output-document='.length))
      continue
    }
    if (token.startsWith('-O') && token.length > 2) {
      targets.push(token.slice(2))
      continue
    }
    if (token === '-P' || token === '--directory-prefix') {
      const value = args[index + 1]
      if (value !== undefined) targets.push(value)
      index += 1
      continue
    }
    if (token.startsWith('--directory-prefix=')) {
      targets.push(token.slice('--directory-prefix='.length))
    }
  }
  return targets.filter((value) => value !== '-')
}

function recycleTargets(command) {
  const name = command.name
  if (name === 'recycle.ps1') {
    const paths = []
    for (let index = 0; index < command.args.length; index += 1) {
      const token = command.args[index]
      if (token.toLowerCase().startsWith('-paths')) {
        const inline = token.includes(':') ? token.slice(token.indexOf(':') + 1) : undefined
        if (inline !== undefined && inline !== '') paths.push(inline)
        for (let position = index + 1; position < command.args.length; position += 1) {
          const value = command.args[position]
          if (value.startsWith('-')) break
          paths.push(value)
        }
        break
      }
    }
    return paths
  }
  if (name === 'recycle.sh' || name === 'recycle') {
    return parsePosixOperands(command.args)
  }
  if (name === 'powershell' || name === 'pwsh') {
    let fileIndex = -1
    for (let index = 0; index < command.args.length; index += 1) {
      const token = command.args[index].toLowerCase()
      if (token === '-file' || token === '-f') {
        fileIndex = index
        break
      }
    }
    if (fileIndex === -1) return []
    const script = command.args[fileIndex + 1]
    if (script === undefined) return []
    if (normalizeCommandName(script) !== 'recycle.ps1') return []
    return recycleTargets({
      name: 'recycle.ps1',
      args: command.args.slice(fileIndex + 2),
    })
  }
  if (name === 'bash' || name === 'sh' || name === 'dash' || name === 'zsh') {
    const scriptIndex = command.args.findIndex(
      (arg) => normalizeCommandName(arg) === 'recycle.sh'
        || normalizeCommandName(arg) === 'recycle',
    )
    if (scriptIndex === -1) return []
    return parsePosixOperands(command.args.slice(scriptIndex + 1))
  }
  return []
}

function commandWriteTargets(command) {
  const name = command.name
  const args = command.args

  if (['tee', 'tee-object'].includes(name)) {
    const parsed = parsePowerShellArgs(args, {
      pathFlags: new Set(['-filepath', '-path', '-literalpath']),
    })
    return [...parsed.paths, ...parsed.positional]
  }

  if (['set-content', 'add-content', 'out-file', 'export-csv'].includes(name)) {
    const parsed = parsePowerShellArgs(args, { pathFlags: PS_FLAG_NAMES.file })
    if (parsed.paths.length > 0) return parsed.paths
    return parsed.positional.slice(0, 1)
  }

  if (['new-item', 'ni', 'mkdir', 'md', 'touch'].includes(name)) {
    const parsed = parsePowerShellArgs(args, {
      pathFlags: new Set([
        '-path', '-literalpath', '-name',
      ]),
      valueFlags: new Set([
        ...PS_VALUE_FLAGS,
        '-itemtype',
      ]),
    })
    if (name === 'new-item' || name === 'ni') return [...parsed.paths, ...parsed.positional]
    return parsePosixOperands(args)
  }

  if (['copy-item', 'cpi', 'cp', 'copy'].includes(name)) {
    if (name === 'copy-item' || name === 'cpi') {
      const parsed = parsePowerShellArgs(args, {
        pathFlags: new Set([
          '-path', '-literalpath', '-destination',
        ]),
      })
      const destination = firstMatching(parsed.named, ['-destination'])
      if (destination.length > 0) return destination.slice(0, 1)
      const sourceFlags = firstMatching(parsed.named, ['-path', '-literalpath'])
      if (parsed.positional.length >= 2) return [parsed.positional.at(-1)]
      if (parsed.positional.length === 1 && sourceFlags.length > 0) {
        return [parsed.positional[0]]
      }
      return []
    }
    const destination = posixDestination(args, new Set([
      '-t', '-S', '--suffix', '--backup',
    ]))
    return destination === undefined ? [] : [destination]
  }

  if (['move-item', 'mi', 'mv', 'move'].includes(name)) {
    if (name === 'move-item' || name === 'mi') {
      const parsed = parsePowerShellArgs(args, {
        pathFlags: new Set([
          '-path', '-literalpath', '-destination',
        ]),
      })
      return [...parsed.paths, ...parsed.positional]
    }
    return parsePosixOperands(args, new Set(['-t', '-S', '--suffix']))
  }

  if (['rename-item', 'rni', 'ren'].includes(name)) {
    const parsed = parsePowerShellArgs(args, {
      pathFlags: PS_FLAG_NAMES.path,
    })
    if (parsed.paths.length > 0) return parsed.paths
    return parsed.positional.slice(0, 1)
  }

  if (['invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm'].includes(name)) {
    const parsed = parsePowerShellArgs(args, {
      pathFlags: new Set(['-outfile']),
    })
    return parsed.paths
  }

  if (['expand-archive', 'compress-archive'].includes(name)) {
    const parsed = parsePowerShellArgs(args, {
      pathFlags: new Set(['-destinationpath', '-path', '-literalpath']),
    })
    const destination = firstMatching(parsed.named, ['-destinationpath'])
    if (destination.length > 0) return destination
    return parsed.positional.length >= 2 ? [parsed.positional.at(-1)] : []
  }

  if (name === 'start-bitstransfer') {
    const parsed = parsePowerShellArgs(args, {
      pathFlags: new Set(['-destination']),
    })
    return parsed.paths
  }

  if (name === 'sed') return sedTargets(args)
  if (name === 'curl') return curlTargets(args)
  if (name === 'wget') return wgetTargets(args)
  if (name === 'ln') {
    const destination = posixDestination(args, new Set(['-t', '-S']))
    return destination === undefined ? [] : [destination]
  }

  const recycle = recycleTargets(command)
  if (recycle.length > 0) return recycle
  return []
}

function nestedShell(command) {
  const name = command.name
  if (POSIX_SHELLS.has(name)) {
    const args = command.args
    for (let index = 0; index < args.length; index += 1) {
      const token = args[index]
      if (token === '--') return undefined
      if (!token.startsWith('-') && !token.startsWith('+')) return undefined
      if (token.startsWith('--')) {
        const equal = token.includes('=')
        if (!equal && ['--rcfile', '--init-file'].includes(token)) index += 1
        continue
      }
      if (token.length > 1 && token.startsWith('-')) {
        if (token.includes('c')) {
          const script = args[index + 1]
          return script === undefined
            ? undefined
            : { script, shell: 'bash' }
        }
        if (['-o', '+o', '-O', '+O'].includes(token)) index += 1
      }
    }
    return undefined
  }
  if (name === 'pwsh' || name === 'powershell') {
    const valueOptions = new Set([
      '-executionpolicy', '-ep', '-windowstyle', '-workingdirectory',
      '-configurationname', '-settingsfile', '-inputformat', '-outputformat',
      '-custompipename', '-configurationfile',
    ])
    const args = command.args
    for (let index = 0; index < args.length; index += 1) {
      const token = args[index]
      if (token === '-' || !token.startsWith('-')) return undefined
      const colon = token.indexOf(':')
      const lower = (colon > 1 ? token.slice(0, colon) : token).toLowerCase()
      if (lower === '-command' || lower === '-c') {
        const script = args.slice(index + 1).join(' ')
        return script === '' ? undefined : { script, shell: 'pwsh' }
      }
      if (
        lower === '-file' || lower === '-f' || lower.startsWith('-encodedcommand')
        || lower === '-e' || lower === '-ec' || lower === '-enc'
      ) return undefined
      if (valueOptions.has(lower)) index += 1
    }
    return undefined
  }
  if (name === 'cmd') {
    const args = command.args
    for (let index = 0; index < args.length; index += 1) {
      const lower = args[index].toLowerCase()
      if (lower === '/c' || lower === '/k') {
        const script = args.slice(index + 1).join(' ')
        return script === '' ? undefined : { script, shell: 'pwsh' }
      }
    }
  }
  return undefined
}

function directoryCommand(command) {
  const name = command.name
  if (['cd', 'set-location', 'chdir', 'sl', 'pushd', 'push-location'].includes(name)) {
    return 'set'
  }
  if (['popd', 'pop-location'].includes(name)) return 'pop'
  return undefined
}

function changeDirectory(command, context) {
  if (command.name === 'popd' || command.name === 'pop-location') {
    return { known: false }
  }
  const args = command.args
  let target
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]
    if (token === '--') {
      target = args[index + 1]
      break
    }
    if (token.startsWith('-') && token !== '-') {
      const lower = token.toLowerCase()
      if (lower === '-path' || lower === '-literalpath') {
        target = args[index + 1]
        index += 1
        continue
      }
      if (lower === '-stackname' || lower === '-location' || lower === '-destination') {
        index += 1
        continue
      }
      continue
    }
    target = token
    break
  }
  if (target === undefined) return { known: true, path: context.home }
  if (target === '-') return { known: false }
  const resolved = resolveShellTarget(target, context)
  if (resolved.absolute === undefined) return { known: false }
  return { known: true, path: resolved.absolute }
}

function analyze(command, options, depth) {
  const shell = normalizeShell(options.shell)
  const cwd = typeof options.cwd === 'string' && options.cwd !== ''
    ? path.resolve(options.cwd)
    : undefined
  const home = options.home ?? os.homedir()
  const env = options.env ?? process.env
  const tokens = tokenizeShell(command, shell)
  const commands = []
  const writes = []
  const directoryStack = []
  let currentCwd = cwd
  let cwdKnown = cwd !== undefined
  let words = []
  let pendingRedirection

  const recordWrite = (raw, source) => {
    if (typeof raw !== 'string' || raw === '') return
    const trimmed = raw.trim()
    if (trimmed === '' || isNullDevice(trimmed, shell)) return
    const resolved = resolveShellTarget(trimmed, {
      shell, cwd: cwdKnown ? currentCwd : undefined, home, env,
    })
    if (resolved.absolute === undefined) {
      writes.push({ raw: trimmed, source, resolved: false })
      return
    }
    writes.push({ raw: trimmed, source, path: resolved.absolute })
  }

  const flush = () => {
    if (words.length === 0) return
    const parsed = parseCommand(words.map((word) => word.value))
    words = []
    if (parsed === undefined) return
    commands.push(parsed)
    if (depth < MAX_NESTING) {
      const nested = nestedShell(parsed)
      if (nested !== undefined) {
        const inner = analyze(nested.script, {
          shell: nested.shell,
          cwd: cwdKnown ? currentCwd : undefined,
          home,
          env,
        }, depth + 1)
        commands.push(...inner.commands)
        writes.push(...inner.writes)
      }
    }
    for (const target of commandWriteTargets(parsed)) {
      recordWrite(target, parsed.name)
    }
    const directory = directoryCommand(parsed)
    if (directory === 'pop') {
      if (directoryStack.length > 0) {
        currentCwd = directoryStack.pop()
        cwdKnown = true
      } else {
        cwdKnown = false
        currentCwd = undefined
      }
    } else if (directory === 'set') {
      if (parsed.name === 'pushd' || parsed.name === 'push-location') {
        if (cwdKnown) directoryStack.push(currentCwd)
      }
      const next = changeDirectory(parsed, {
        shell, cwd: cwdKnown ? currentCwd : undefined, home, env,
      })
      if (next.known) {
        currentCwd = next.path
        cwdKnown = true
      } else {
        currentCwd = undefined
        cwdKnown = false
      }
    }
  }

  for (const token of tokens) {
    if (token.type === 'word') {
      if (pendingRedirection !== undefined) {
        if (pendingRedirection === 'out') recordWrite(token.value, 'redirection')
        pendingRedirection = undefined
        continue
      }
      words.push(token)
      continue
    }
    if (token.type === 'redir') {
      pendingRedirection = undefined
      if (token.kind === 'out') pendingRedirection = 'out'
      else if (token.kind === 'in') pendingRedirection = 'in'
      continue
    }
    flush()
    pendingRedirection = undefined
  }
  flush()
  return { commands, writes, cwdKnown, cwd: currentCwd }
}

/**
 * Remove quoting noise and keyword prefixes, returning simple commands.
 *
 * @param {string} command Shell command text.
 * @param {{ shell?: 'pwsh' | 'bash' }} [options] Shell dialect.
 * @returns {Array<{ name: string, rawName: string, args: string[] }>}
 */
export function listShellCommands(command, options = {}) {
  return analyze(command, options, 0).commands
}

/**
 * Analyze one shell command for nested invocations and write targets.
 *
 * @param {string} command Shell command text.
 * @param {object} [options] Analysis options.
 * @param {'pwsh' | 'bash'} [options.shell] Shell dialect.
 * @param {string} [options.cwd] Initial working directory.
 * @param {string} [options.home] User home directory.
 * @param {NodeJS.ProcessEnv} [options.env] Environment for simple expansions.
 * @returns {object}
 */
export function analyzeShell(command, options = {}) {
  return analyze(command, options, 0)
}
