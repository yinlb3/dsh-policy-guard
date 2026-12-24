import { listShellCommands } from './shell.js'

const START = '(?:^|[\\r\\n;&|({!`]\\s*)'
const END = '(?:\\s|$)'

const DELETE_COMMANDS = new Set([
  'rm', 'del', 'erase', 'rd', 'rmdir', 'unlink', 'shred',
  'remove-item', 'ri', 'clear-content', 'clc',
])

const UPLOAD_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

const PIP_NAME = /^pip(?:3(?:\.\d+)*)?$/
const PYTHON_NAME = /^(?:python|py)(?:\d+(?:\.\d+)*)?$/

const PIP_VALUE_OPTIONS = new Set([
  '--python', '--log', '--log-file', '--proxy', '--retries', '--timeout',
  '--exists-action', '--trusted-host', '--cert', '--client-cert',
  '--cache-dir', '--keyring-provider', '--use-feature', '--use-deprecated',
  '--index-url', '-i', '--extra-index-url', '--find-links', '-f',
  '--no-binary', '--only-binary', '--progress-bar', '--root', '--target',
  '--platform', '--implementation', '--abi', '--python-version', '--prefix',
  '--src', '--upgrade-strategy', '--config-settings', '-C',
  '--global-option', '--install-option', '--report',
])

const PIP_BOOL_OPTIONS = new Set([
  '-q', '--quiet', '-v', '--verbose', '-V', '--version', '-h', '--help',
  '--isolated', '--require-virtualenv', '--no-input', '--no-color',
  '--no-python-version-warning', '--disable-pip-version-check',
  '--no-cache-dir', '--debug', '--use-pep517', '--no-use-pep517', '--pre',
  '--no-deps', '--no-build-isolation', '--no-warn-script-location',
  '--no-warn-conflicts',
])

const PIP_READ_ONLY = new Set([
  'list', 'show', 'freeze', 'check', 'inspect', 'index', 'help', 'debug',
])

const PIP_NESTED_READ_ONLY = new Map([
  ['cache', new Set(['dir', 'list', 'info'])],
  ['config', new Set(['list', 'get', 'debug'])],
])

const CONDA_VALUE_OPTIONS = new Set([
  '-n', '--name', '-p', '--prefix', '-c', '--channel', '--repodata-fn',
  '--solver', '--file', '--stack', '--platform', '--subdir',
])

const CONDA_BOOL_OPTIONS = new Set([
  '--json', '-y', '--yes', '--dry-run', '--offline', '--use-index-cache',
  '--use-local', '--debug', '-q', '--quiet', '-v', '--verbose', '-V',
  '--version', '-h', '--help', '--no-capture-output', '--no-plugins',
  '--no-deps', '--download-only', '--force-reinstall', '--override-channels',
  '--auto-update-conda', '--copy', '--no-prompt',
])

const CONDA_READ_ONLY = new Set([
  'list', 'info', 'search', 'show', 'doctor', 'compare',
])

const UV_VALUE_OPTIONS = new Set([
  '--cache-dir', '--color', '--directory', '--project', '--python',
  '--python-preference', '--config-file', '--default-index', '--index',
  '--index-url', '--extra-index-url', '--find-links', '--allow-insecure-host',
  '--link-mode', '--resolution', '--prerelease', '--exclude-newer',
  '--keyring-provider', '--refresh-package',
])

const UV_BOOL_OPTIONS = new Set([
  '--no-config', '--offline', '--no-cache', '--native-tls', '--no-index',
  '--no-progress', '-q', '--quiet', '-v', '--verbose', '-V', '--version',
  '-h', '--help',
])

const UV_READ_ONLY = new Set(['tree', 'help'])

const UV_NESTED_READ_ONLY = new Map([
  ['pip', new Set(['list', 'show', 'freeze', 'check', 'inspect', 'index', 'help'])],
  ['python', new Set(['list', 'find'])],
  ['tool', new Set(['list'])],
  ['cache', new Set(['dir', 'size'])],
])

const UPLOAD_COMMANDS = new Set([
  'scp', 'pscp', 'sftp', 'ftp', 'winscp', 'psftp', 'rclone', 'azcopy',
])

const COPY_TO_REMOTE = new Set([
  'cp', 'mv', 'copy-item', 'move-item', 'cpi', 'mi', 'copy', 'move',
  'xcopy', 'robocopy',
])

const SIMPLE_SYSTEM_COMMANDS = new Set([
  'format', 'format-volume', 'diskpart', 'shutdown', 'reboot', 'halt',
  'poweroff', 'taskkill', 'bcdedit', 'wipefs', 'restart-computer',
  'stop-computer', 'new-service', 'set-service', 'remove-service',
])

const TUNNEL_COMMANDS = new Set(['ngrok', 'chisel', 'frpc', 'frps'])

/**
 * Read-only prefixes for MCP tool names.
 */
export const DEFAULT_MCP_READ_ONLY_PREFIXES = Object.freeze([
  'get', 'list', 'search', 'read', 'fetch', 'query', 'describe', 'check',
  'find', 'status',
])

/**
 * DSH schedule tools that only read scheduled tasks.
 */
export const DEFAULT_SCHEDULE_READ_ONLY = Object.freeze([
  'schedule_list',
  'schedule_view',
])

/**
 * Pack metadata shared by the plugin and its tests.
 */
export const MCP_PACK = {
  id: 'mcp-non-readonly',
  label: 'non-read-only MCP tool call',
  labelZh: 'MCP 非只读调用',
  hint: 'Only read-only MCP tools are allowed without a user exception. Add the tool to mcp.allowedTools only when the user has approved it.',
}

export const SCHEDULE_PACK = {
  id: 'scheduled-task',
  label: 'scheduled task change',
  labelZh: '定时任务变更',
  hint: 'Scheduled tasks must be created, edited, paused, or deleted by the user.',
}

export const PATH_BOUNDARY_PACK = {
  id: 'path-boundary',
  label: 'write outside the session workspace',
  labelZh: '项目外写入',
  hint: 'Writes must stay inside the session workspace or a configured writable root.',
}

export const PROTECTED_ASSET_PACK = {
  id: 'protected-asset',
  label: 'protected safety asset',
  labelZh: '受保护的安全资产',
  hint: 'This file is a protected safety asset. Only the user may modify it; the user may create the MAINTENANCE gate to service safety assets.',
}

export const MAINTENANCE_GATE_PACK = {
  id: 'maintenance-gate',
  label: 'maintenance gate file',
  labelZh: '维护门文件',
  hint: 'The MAINTENANCE gate is a user-only control file. It cannot be created or changed by the agent.',
}

export const BLOCKED_TOOL_PACK = {
  id: 'blocked-tool',
  label: 'blocked tool call',
  labelZh: '受限工具调用',
  hint: 'This tool is blocked by policy. The user can adjust the blockedTools list or open a maintenance gate.',
}

/**
 * Tools blocked by default by the blocked-tool pack.
 */
export const DEFAULT_BLOCKED_TOOLS = Object.freeze(['skill'])

function pattern(source) {
  return new RegExp(source, 'i')
}

function at(source) {
  return new RegExp(`${START}(?:${source})${END}`, 'i')
}

function raw(source) {
  return new RegExp(source, 'i')
}

function isPipName(value) {
  return typeof value === 'string' && PIP_NAME.test(value.toLowerCase())
}

function isCondaName(value) {
  return typeof value === 'string' && value.toLowerCase() === 'conda'
}

function isUvName(value) {
  return typeof value === 'string' && value.toLowerCase() === 'uv'
}

function isPythonName(value) {
  return typeof value === 'string' && PYTHON_NAME.test(value.toLowerCase())
}

function hasShortOption(args, letters) {
  for (const arg of args) {
    if (!arg.startsWith('-') || arg.startsWith('--') || arg === '-') continue
    for (const character of arg.slice(1)) {
      if (letters.includes(character)) return true
    }
  }
  return false
}

function hasLongOption(args, names) {
  for (const arg of args) {
    if (!arg.startsWith('--')) continue
    const equal = arg.indexOf('=')
    const name = (equal === -1 ? arg : arg.slice(0, equal)).toLowerCase()
    if (names.includes(name)) return true
  }
  return false
}

function optionValues(args, names) {
  const values = []
  const expected = new Set(names.map((name) => name.toLowerCase()))
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    const lower = arg.toLowerCase()
    if (expected.has(lower)) {
      const value = args[index + 1]
      if (value !== undefined) values.push(value)
      index += 1
      continue
    }
    const colon = arg.indexOf(':')
    const equal = arg.indexOf('=')
    const splitAt = colon > 1 ? colon : equal
    if (splitAt > 1 && expected.has(arg.slice(0, splitAt).toLowerCase())) {
      values.push(arg.slice(splitAt + 1))
    }
  }
  return values
}

function hasValueOption(args, names, values) {
  const expected = new Set(values.map((value) => value.toUpperCase()))
  return optionValues(args, names).some((value) => expected.has(value.toUpperCase()))
}

function firstOperand(args, valueOptions = new Set()) {
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]
    if (token === '--') return args[index + 1]
    if (!token.startsWith('-') || token === '-') return token
    if (token.startsWith('--')) {
      const equal = token.indexOf('=')
      const name = equal === -1 ? token : token.slice(0, equal)
      if (equal === -1 && valueOptions.has(name)) index += 1
      continue
    }
    for (let position = 1; position < token.length; position += 1) {
      const flag = `-${token[position]}`
      if (!valueOptions.has(flag)) continue
      if (position === token.length - 1) index += 1
      break
    }
  }
  return undefined
}

function findSubcommand(args, { valueOptions, boolOptions }) {
  let index = 0
  while (index < args.length) {
    const token = args[index]
    if (token === '--') {
      const next = args[index + 1]
      return next === undefined
        ? { subcommand: undefined, rest: [] }
        : { subcommand: next, rest: args.slice(index + 2) }
    }
    if (!token.startsWith('-') || token === '-') {
      return { subcommand: token, rest: args.slice(index + 1) }
    }
    if (token.startsWith('--')) {
      const equal = token.indexOf('=')
      const name = equal === -1 ? token : token.slice(0, equal)
      if (boolOptions.has(name)) {
        index += 1
        continue
      }
      if (valueOptions.has(name)) {
        index += equal === -1 ? 2 : 1
        continue
      }
      return { unknown: token }
    }
    let consumedNext = false
    let unknown
    for (let position = 1; position < token.length; position += 1) {
      const flag = `-${token[position]}`
      if (boolOptions.has(flag)) continue
      if (valueOptions.has(flag)) {
        if (position === token.length - 1) consumedNext = true
        break
      }
      unknown = token
      break
    }
    if (unknown !== undefined) return { unknown }
    index += consumedNext ? 2 : 1
  }
  return { subcommand: undefined, rest: [] }
}

function classifyPip(args) {
  const parsed = findSubcommand(args, {
    valueOptions: PIP_VALUE_OPTIONS,
    boolOptions: PIP_BOOL_OPTIONS,
  })
  if (parsed.unknown !== undefined) return { readOnly: false, label: 'pip' }
  if (parsed.subcommand === undefined) return { readOnly: true, label: 'pip' }
  const subcommand = parsed.subcommand.toLowerCase()
  if (PIP_READ_ONLY.has(subcommand)) {
    return { readOnly: true, label: `pip ${subcommand}` }
  }
  const nested = PIP_NESTED_READ_ONLY.get(subcommand)
  if (nested !== undefined) {
    const action = (parsed.rest[0] ?? '').toLowerCase()
    if (nested.has(action)) {
      return { readOnly: true, label: `pip ${subcommand} ${action}` }
    }
  }
  return { readOnly: false, label: `pip ${subcommand}` }
}

function classifyConda(args) {
  const parsed = findSubcommand(args, {
    valueOptions: CONDA_VALUE_OPTIONS,
    boolOptions: CONDA_BOOL_OPTIONS,
  })
  if (parsed.unknown !== undefined) return { readOnly: false, label: 'conda' }
  if (parsed.subcommand === undefined) return { readOnly: true, label: 'conda' }
  const subcommand = parsed.subcommand.toLowerCase()
  if (CONDA_READ_ONLY.has(subcommand)) {
    return { readOnly: true, label: `conda ${subcommand}` }
  }
  if (subcommand === 'env') {
    const action = (parsed.rest[0] ?? '').toLowerCase()
    if (action === 'list') return { readOnly: true, label: 'conda env list' }
  }
  return { readOnly: false, label: `conda ${subcommand}` }
}

function classifyUv(args) {
  const parsed = findSubcommand(args, {
    valueOptions: UV_VALUE_OPTIONS,
    boolOptions: UV_BOOL_OPTIONS,
  })
  if (parsed.unknown !== undefined) return { readOnly: false, label: 'uv' }
  if (parsed.subcommand === undefined) return { readOnly: true, label: 'uv' }
  const subcommand = parsed.subcommand.toLowerCase()
  if (UV_READ_ONLY.has(subcommand)) {
    return { readOnly: true, label: `uv ${subcommand}` }
  }
  const nested = UV_NESTED_READ_ONLY.get(subcommand)
  if (nested !== undefined) {
    const action = (parsed.rest[0] ?? '').toLowerCase()
    if (nested.has(action)) {
      return { readOnly: true, label: `uv ${subcommand} ${action}` }
    }
  }
  return { readOnly: false, label: `uv ${subcommand}` }
}

function pythonModule(args) {
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]
    if (token === '-m') {
      const module = args[index + 1]
      if (module === undefined) return undefined
      return { module, rest: args.slice(index + 2) }
    }
    if (token === '-c') return undefined
    if (token.startsWith('-') && token !== '-') {
      if (token === '-X' || token === '-W' || token === '-Q') index += 1
      continue
    }
    return undefined
  }
  return undefined
}

function gitInvocation(args) {
  const valueOptions = new Set([
    '-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix',
    '--exec-path', '--config-env', '--attr-source',
  ])
  let index = 0
  while (index < args.length) {
    const arg = args[index]
    if (arg === '--') {
      const next = args[index + 1]
      return next === undefined
        ? undefined
        : { subcommand: next, args: args.slice(index + 2) }
    }
    if (arg.startsWith('--')) {
      const equal = arg.indexOf('=')
      const name = equal === -1 ? arg : arg.slice(0, equal)
      index += equal === -1 && valueOptions.has(name) ? 2 : 1
      continue
    }
    if (arg.startsWith('-') && arg !== '-') {
      if (arg === '-C' || arg === '-c') index += 2
      else index += 1
      continue
    }
    return { subcommand: arg, args: args.slice(index + 1) }
  }
  return undefined
}

function detectHardDelete({ commands }) {
  for (const command of commands) {
    if (DELETE_COMMANDS.has(command.name)) return `command '${command.name}'`
    if (command.name === 'find' && command.args.includes('-delete')) {
      return 'find ... -delete'
    }
    if (
      ['mv', 'move-item', 'mi'].includes(command.name)
      && command.args.some((arg) => (
        ['/dev/null', '$null'].includes(arg.toLowerCase())
      ))
    ) {
      return `${command.name} ... /dev/null`
    }
    if (command.name === 'truncate') {
      for (let index = 0; index < command.args.length; index += 1) {
        const arg = command.args[index]
        if (arg === '-s' && command.args[index + 1] === '0') {
          return 'truncate -s 0'
        }
        if (/^(?:--size=|-s)0$/.test(arg)) return 'truncate -s 0'
      }
    }
  }
  return undefined
}

function detectDestructiveGit({ commands }) {
  for (const command of commands) {
    if (command.name !== 'git') continue
    const git = gitInvocation(command.args)
    if (git === undefined) continue
    const subcommand = git.subcommand.toLowerCase()
    const args = git.args
    const lowerArgs = args.map((arg) => arg.toLowerCase())
    const detail = `git ${subcommand}`
    if (subcommand === 'reset' && lowerArgs.includes('--hard')) return detail
    if (subcommand === 'clean') return detail
    if (subcommand === 'checkout') {
      if (
        lowerArgs.includes('--') || lowerArgs.includes('.')
        || lowerArgs.includes('-f') || lowerArgs.includes('--force')
      ) return detail
    }
    if (subcommand === 'restore') return detail
    if (
      subcommand === 'branch'
      && (args.includes('-D') || lowerArgs.includes('--delete'))
    ) return detail
    if (subcommand === 'filter-branch' || subcommand === 'filter-repo') {
      return detail
    }
    if (subcommand === 'gc' && lowerArgs.includes('--prune')) return detail
    if (subcommand === 'reflog' && lowerArgs[0] === 'expire') return detail
    if (
      subcommand === 'stash'
      && ['drop', 'clear'].includes(lowerArgs[0])
    ) return detail
    if (
      subcommand === 'tag'
      && (args.includes('-d') || lowerArgs.includes('--delete'))
    ) return detail
    if (
      subcommand === 'update-ref'
      && (args.includes('-d') || lowerArgs.includes('--delete'))
    ) return detail
  }
  return undefined
}

function curlUploads(args) {
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]
    if (token.startsWith('--')) {
      const equal = token.indexOf('=')
      const name = (equal === -1 ? token : token.slice(0, equal)).toLowerCase()
      if ([
        '--upload-file', '--form', '--form-string', '--data', '--data-raw',
        '--data-binary', '--data-urlencode', '--data-ascii', '--json',
      ].includes(name)) return true
      if (name === '--request') {
        const value = equal === -1 ? args[index + 1] : token.slice(equal + 1)
        if (value !== undefined && UPLOAD_METHODS.has(value.toUpperCase())) {
          return true
        }
        if (equal === -1) index += 1
      }
      continue
    }
    if (!token.startsWith('-') || token === '-') continue
    const cluster = token.slice(1)
    for (let position = 0; position < cluster.length; position += 1) {
      const character = cluster[position]
      if (character === 'T' || character === 'F' || character === 'd') {
        return true
      }
      if (character === 'X') {
        let value
        if (position < cluster.length - 1) value = cluster.slice(position + 1)
        else {
          value = args[index + 1]
          index += 1
        }
        if (value !== undefined && UPLOAD_METHODS.has(value.toUpperCase())) {
          return true
        }
        break
      }
      if (['o', 'H', 'A', 'e', 'u', 'x', 'w', 'm', 'r', 'y', 'z'].includes(
        character,
      )) {
        if (position === cluster.length - 1) index += 1
        break
      }
    }
  }
  return false
}

function uploadSequence(args, first, second) {
  for (let index = 0; index < args.length - 1; index += 1) {
    if (
      args[index].toLowerCase() === first
      && args[index + 1].toLowerCase() === second
    ) return true
  }
  return false
}

function detectUpload({ commands, context }) {
  for (const command of commands) {
    const name = command.name
    const args = command.args
    const lowerArgs = args.map((arg) => arg.toLowerCase())
    if (name === 'git') {
      const git = gitInvocation(args)
      if (git?.subcommand.toLowerCase() === 'push') return 'git push'
      continue
    }
    if (UPLOAD_COMMANDS.has(name)) return name
    if (
      ['npm', 'yarn', 'pnpm'].includes(name)
      && context?.allowPackagePublish !== true
      && lowerArgs.includes('publish')
    ) {
      return `${name} publish`
    }
    if (name === 'twine' && lowerArgs.includes('upload')) return 'twine upload'
    if (name === 'docker' && lowerArgs.includes('push')) return 'docker push'
    if (name === 'nuget' && lowerArgs.includes('push')) return 'nuget push'
    if (
      name === 'gh'
      && (uploadSequence(args, 'release', 'upload')
        || (uploadSequence(args, 'repo', 'create'))
        || (uploadSequence(args, 'repo', 'delete')))
    ) return `gh ${firstOperand(args) ?? 'upload'}`
    if (name === 'curl' && curlUploads(args)) return 'curl upload'
    if (
      name === 'wget'
      && (hasLongOption(args, ['--post-data', '--post-file'])
        || args.some((arg) => (
          arg.startsWith('--post-data=')
          || arg.startsWith('--post-file=')
        )))
    ) return 'wget upload'
    if (
      name === 'certutil'
      && (hasLongOption(args, ['-urlcache'])
        || lowerArgs.includes('-urlcache'))
    ) return 'certutil -urlcache'
    if (name === 'bitsadmin' && lowerArgs.includes('/transfer')) {
      return 'bitsadmin /transfer'
    }
    if (['invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm'].includes(name)) {
      const hasMethod = hasValueOption(args, ['-method', '-custommethod'], [
        'POST', 'PUT', 'PATCH', 'DELETE',
      ])
      const hasInFile = optionValues(args, ['-infile']).length > 0
        || lowerArgs.some((arg) => arg.startsWith('-infile:'))
      if (hasMethod || hasInFile) return `${name} upload`
    }
    if (
      COPY_TO_REMOTE.has(name)
      && args.some((arg) => arg.startsWith('\\\\') || arg.startsWith('//'))
    ) return `${name} to network path`
  }
  return undefined
}

function detectPackageEnvironment({ commands }) {
  for (const command of commands) {
    const name = command.name
    if (isPipName(name)) {
      const result = classifyPip(command.args)
      if (!result.readOnly) return result.label
      continue
    }
    if (isCondaName(name)) {
      const result = classifyConda(command.args)
      if (!result.readOnly) return result.label
      continue
    }
    if (isUvName(name)) {
      const result = classifyUv(command.args)
      if (!result.readOnly) return result.label
      continue
    }
    if (isPythonName(name)) {
      const module = pythonModule(command.args)
      if (module !== undefined && isPipName(module.module)) {
        const result = classifyPip(module.rest)
        if (!result.readOnly) return result.label
      }
    }
  }
  return undefined
}

function detectListener({ commands }) {
  for (const command of commands) {
    const name = command.name
    const args = command.args
    const lowerArgs = args.map((arg) => arg.toLowerCase())
    const module = pythonModule(args)
    if (
      module !== undefined
      && ['http.server', 'simplehttpserver'].includes(
        module.module.toLowerCase(),
      )
    ) return 'python HTTP server'
    if (name === 'php' && lowerArgs.includes('-s')) return 'php -S'
    if (['nc', 'ncat', 'netcat'].includes(name)) {
      if (
        hasShortOption(args, 'lL') || hasLongOption(args, ['--listen'])
      ) return `${name} listener`
      if (
        hasShortOption(args, 'e') || hasLongOption(args, ['--exec'])
      ) return `${name} -e`
    }
    if (
      name === 'socat'
      && args.some((arg) => /(?:TCP|UDP|OPENSSL|SCTP)[46]?-LISTEN/i.test(arg))
    ) return 'socat listener'
    if (name === 'ssh' && hasShortOption(args, 'LRD')) {
      return 'ssh port forwarding'
    }
    if (TUNNEL_COMMANDS.has(name)) return name
    if (name === 'cloudflared' && lowerArgs.includes('tunnel')) {
      return 'cloudflared tunnel'
    }
    if (
      name === 'tailscale'
      && lowerArgs.some((arg) => ['funnel', 'serve'].includes(arg))
    ) return 'tailscale serve'
    if (name === 'powershell' || name === 'pwsh') {
      if (
        lowerArgs.some((arg) => (
          /^-(?:e|en|enc|ec|encodedcommand)(?::|$)/.test(arg)
        ))
      ) return `${name} encoded command`
      if (hasValueOption(args, ['-windowstyle', '-w'], ['Hidden'])) {
        return `${name} hidden window`
      }
    }
    if (name === 'invoke-expression' || name === 'iex') {
      return 'Invoke-Expression'
    }
  }
  return undefined
}

function detectSystemDamage({ commands }) {
  for (const command of commands) {
    const name = command.name
    const args = command.args
    const lowerArgs = args.map((arg) => arg.toLowerCase())
    if (SIMPLE_SYSTEM_COMMANDS.has(name)) return name
    if (name.startsWith('mkfs')) return 'mkfs'
    if (name === 'dd' && lowerArgs.some((arg) => arg.startsWith('of=/dev/'))) {
      return 'dd of=/dev/'
    }
    if (
      name === 'reg'
      && ['add', 'delete', 'import'].includes(lowerArgs[0])
    ) return 'reg modification'
    if (
      name === 'schtasks'
      && lowerArgs.some((arg) => (
        ['/create', '/delete', '/change'].includes(arg)
      ))
    ) return 'schtasks modification'
    if (
      name === 'sc'
      && ['create', 'delete', 'stop', 'config'].includes(lowerArgs[0])
    ) return 'service control'
    if (name === 'cipher' && lowerArgs.includes('/w')) return 'cipher /w'
    if (name === 'vssadmin' && lowerArgs.includes('delete')) {
      return 'vssadmin delete'
    }
    if (name === 'wbadmin' && lowerArgs.includes('delete')) {
      return 'wbadmin delete'
    }
    if (name === 'wevtutil' && lowerArgs.includes('cl')) {
      return 'wevtutil cl'
    }
    if (
      name === 'wmic'
      && lowerArgs.includes('shadowcopy')
      && lowerArgs.includes('delete')
    ) return 'wmic shadowcopy delete'
    if (name === 'manage-bde' && lowerArgs.includes('-off')) {
      return 'manage-bde -off'
    }
    if (name === 'systemctl') {
      const subcommand = firstOperand(args)
      if (
        subcommand !== undefined
        && ['poweroff', 'reboot', 'halt', 'kexec'].includes(
          subcommand.toLowerCase(),
        )
      ) return 'systemctl power state'
    }
    if (
      ['init', 'telinit'].includes(name)
      && lowerArgs.some((arg) => ['0', '6'].includes(arg))
    ) return `${name} runlevel`
    if (name === 'crontab' && hasShortOption(args, 'r')) {
      return 'crontab removal'
    }
    if (
      name === 'net'
      && ['user', 'localgroup'].includes(lowerArgs[0])
      && lowerArgs.some((arg) => ['/add', '/delete'].includes(arg))
    ) return 'local account change'
  }
  return undefined
}

const PACKS = [
  {
    id: 'hard-delete',
    label: 'destructive deletion',
    labelZh: '破坏性删除',
    hint: 'Deletions must move files to the recycle bin. Use the bundled recycle helper instead of hard deletion.',
    patterns: [
      at('rm|del|erase|rd|rmdir|unlink|shred'),
      at('remove-item|clear-content|ri|clc'),
      raw(`${START}find\\b[^;&|]*?\\s-delete(?:\\s|$)`),
      raw(`${START}mv\\b[^;&|]*?\\s(?:/dev/null|\\$null)(?:\\s|$)`),
      raw(`${START}truncate\\b[^;&|]*?(?:-s\\s*0\\b|--size(?:=|\\s)0\\b)`),
    ],
    detect: detectHardDelete,
  },
  {
    id: 'destructive-git',
    label: 'destructive Git command',
    labelZh: '破坏性 Git 操作',
    hint: 'This Git command can discard committed or uncommitted work or rewrite history. Git work stays local while the guard is active.',
    patterns: [
      raw(`${START}git\\b[^;&|]*?\\s+reset\\s+--hard(?:\\s|$)`),
      raw(`${START}git\\b[^;&|]*?\\s+clean(?:\\s|$)`),
      raw(`${START}git\\b[^;&|]*?\\s+checkout\\s+(?:--|\\.(?:\\s|$)|-[fF](?:\\s|$))`),
      raw(`${START}git\\b[^;&|]*?\\s+restore(?:\\s|$)`),
      raw(`${START}git\\b[^;&|]*?\\s+branch\\s+(?:-D|--delete)(?:\\s|$)`),
      raw(`${START}git\\b[^;&|]*?\\s+filter-(?:branch|repo)`),
      raw(`${START}git\\b[^;&|]*?\\s+gc\\s+.*--prune`),
      raw(`${START}git\\b[^;&|]*?\\s+reflog\\s+expire`),
      raw(`${START}git\\b[^;&|]*?\\s+stash\\s+(?:drop|clear)(?:\\s|$)`),
      raw(`${START}git\\b[^;&|]*?\\s+tag\\s+(?:-d|--delete)(?:\\s|$)`),
      raw(`${START}git\\b[^;&|]*?\\s+update-ref\\s+.*-d(?:\\s|$)`),
    ],
    detect: detectDestructiveGit,
  },
  {
    id: 'upload-or-publish',
    label: 'outbound upload or publish',
    labelZh: '对外上传或发布',
    hint: 'Outbound uploads and publishes are blocked while the guard is active.',
    patterns: [
      raw(`${START}git\\b[^;&|]*?\\s+push(?:\\s|$)`),
      at('scp|pscp|sftp|ftp|winscp|psftp|rclone|azcopy'),
      raw(`${START}wget\\b[^;&|]*?\\s--post-(?:data|file)\\b`),
      raw(`${START}(?:twine\\s+upload|docker\\s+push|nuget\\s+push)(?:\\s|$)`),
      raw(`${START}gh\\s+(?:release\\s+upload|repo\\s+(?:create|delete))(?:\\s|$)`),
      raw(`${START}certutil\\b[^;&|]*?\\s-urlcache\\b`),
      raw(`${START}bitsadmin\\b[^;&|]*?\\s/transfer\\b`),
      raw(`${START}(?:invoke-webrequest|invoke-restmethod|iwr|irm)\\b[^;&|]*?\\s-method\\s+(?:post|put|patch|delete)\\b`),
      pattern('DownloadString|DownloadFile'),
    ],
    detect: detectUpload,
  },
  {
    id: 'package-environment',
    label: 'package or environment change',
    labelZh: '包或环境修改',
    hint: 'Package and environment changes must be handled by the user. Read-only queries are allowed.',
    patterns: [
      raw(`${START}(?:conda|pip|pip3(?:\\.[0-9]+)*|uv)\\s+(?:install|uninstall|upgrade|update|remove|add|sync|create|venv|publish|download|lock)(?:\\s|$)`),
      raw(`${START}conda\\s+env\\s+(?:create|remove|update)(?:\\s|$)`),
      raw(`${START}uv\\s+(?:pip\\s+(?:install|uninstall|sync)|tool\\s+(?:install|run|upgrade)|python\\s+install|self\\s+update|run)(?:\\s|$)`),
      raw(`${START}python(?:[0-9]+(?:\\.[0-9]+)*)?\\s+(?:\\S+\\s+)*-m\\s+pip\\s+(?:install|uninstall|download|wheel|upgrade)(?:\\s|$)`),
    ],
    detect: detectPackageEnvironment,
  },
  {
    id: 'listener-or-backdoor',
    label: 'listener, tunnel, or backdoor',
    labelZh: '监听、隧道或后门',
    hint: 'Network listeners, tunnels, encoded PowerShell launches, and dynamic execution are blocked.',
    patterns: [
      raw(`${START}python(?:[0-9]+(?:\\.[0-9]+)*)?\\b[^;&|]*?\\s-m\\s+(?:http\\.server|simplehttpserver)\\b`),
      raw(`${START}php\\b[^;&|]*?\\s-S\\b`),
      raw(`${START}(?:nc|ncat|netcat)\\b[^;&|]*?\\s-[A-Za-z]*l[A-Za-z]*(?:\\s|$)`),
      raw(`${START}socat\\b[^;&|]*?(?:TCP|UDP|OPENSSL|SCTP)[46]?-LISTEN`),
      raw(`${START}(?:ngrok|chisel|frpc|frps)\\b`),
      raw(`${START}(?:powershell|pwsh)(?:\\.exe)?\\b[^;&|]*?\\s-windowstyle\\s+hidden\\b`),
      raw(`${START}(?:powershell|pwsh)(?:\\.exe)?\\b[^;&|]*?\\s-(?:e|en|enc|ec|encodedcommand)\\b`),
      raw(`${START}(?:invoke-expression|iex)\\b`),
    ],
    detect: detectListener,
  },
  {
    id: 'system-damage',
    label: 'system-level destructive command',
    labelZh: '系统级破坏命令',
    hint: 'System-level destructive or persistence-changing commands are blocked.',
    patterns: [
      raw(`${START}(?:format(?:\\.com|\\.exe)?|format-volume)(?:\\s|$)`),
      raw(`${START}(?:diskpart|shutdown|reboot|halt|poweroff|taskkill|bcdedit|wipefs)\\b`),
      raw(`${START}mkfs(?:\\.[A-Za-z0-9_-]+)?\\b`),
      raw(`${START}(?:restart-computer|stop-computer)\\b`),
      raw(`${START}cipher\\b[^;&|]*?\\s/w\\b`),
      raw(`${START}reg(?:\\.exe)?\\s+(?:add|delete|import)\\b`),
      raw(`${START}schtasks\\b[^;&|]*?\\s/(?:create|delete|change)\\b`),
      raw(`${START}sc(?:\\.exe)?\\s+(?:create|delete|stop|config)\\b`),
      raw(`${START}(?:new|set|remove)-service\\b`),
      raw(`${START}vssadmin\\b[^;&|]*?\\sdelete\\b`),
      raw(`${START}wbadmin\\b[^;&|]*?\\sdelete\\b`),
      raw(`${START}wevtutil\\b[^;&|]*?\\scl\\b`),
      raw(`${START}wmic\\b[^;&|]*?shadowcopy\\b[^;&|]*?\\sdelete\\b`),
      raw(`${START}manage-bde\\b[^;&|]*?\\s-off\\b`),
      raw(`${START}dd\\b[^;&|]*?of=/dev/`),
      raw(`${START}systemctl\\s+(?:poweroff|reboot|halt|kexec)\\b`),
      raw(`${START}crontab\\b[^;&|]*?\\s-r(?:\\s|$)`),
      raw(`${START}(?:init|telinit)\\s+[06](?:\\s|$)`),
    ],
    detect: detectSystemDamage,
  },
]

/**
 * Command packs in evaluation order.
 */
export { PACKS }

/**
 * All command and tool pack ids understood by disabledPacks.
 */
export const PACK_IDS = Object.freeze([
  ...PACKS.map((pack) => pack.id),
  MCP_PACK.id,
  SCHEDULE_PACK.id,
  PATH_BOUNDARY_PACK.id,
  PROTECTED_ASSET_PACK.id,
  MAINTENANCE_GATE_PACK.id,
  BLOCKED_TOOL_PACK.id,
])

/**
 * User-toggleable packs for the settings panel (maintenance gate stays always on).
 */
export const PACK_CATALOG = Object.freeze([
  ...PACKS.filter((pack) => pack.id !== MAINTENANCE_GATE_PACK.id),
  MCP_PACK,
  SCHEDULE_PACK,
  PATH_BOUNDARY_PACK,
  PROTECTED_ASSET_PACK,
  BLOCKED_TOOL_PACK,
].map((pack) => Object.freeze({
  id: pack.id,
  label: pack.label,
  labelZh: pack.labelZh,
})))

function packHit(pack, detail) {
  return {
    id: pack.id,
    label: pack.label,
    labelZh: pack.labelZh,
    hint: pack.hint,
    detail,
  }
}

/**
 * Check whether a pack is disabled.
 *
 * @param {Set<string>} disabledPacks Configured disabled pack ids.
 * @param {string} id Pack id.
 * @returns {boolean}
 */
export function packDisabled(disabledPacks, id) {
  return disabledPacks.has('all') || disabledPacks.has(id)
}

/**
 * Match a shell command against the built-in command packs.
 *
 * @param {string} command Raw shell command text.
 * @param {Set<string>} [disabledPacks] Pack ids to skip.
 * @param {{ shell?: 'pwsh' | 'bash', commands?: object[] }} [context]
 * @returns {object | undefined}
 */
export function classifyCommand(command, disabledPacks = new Set(), context = {}) {
  if (typeof command !== 'string' || command.trim() === '') return undefined
  const disabled = disabledPacks instanceof Set
    ? disabledPacks
    : new Set(disabledPacks)
  let commands = context.commands
  const getCommands = () => {
    if (commands === undefined) {
      commands = listShellCommands(command, { shell: context.shell })
    }
    return commands
  }
  for (const pack of PACKS) {
    if (packDisabled(disabled, pack.id)) continue
    for (const expression of pack.patterns) {
      if (expression.test(command)) {
        return packHit(pack, expression.source)
      }
    }
    if (pack.detect !== undefined) {
      const detail = pack.detect({ command, commands: getCommands(), context })
      if (detail !== undefined) return packHit(pack, detail)
    }
  }
  return undefined
}

/**
 * Split a server-qualified MCP tool name.
 *
 * @param {unknown} name Tool name.
 * @returns {{ server: string, tool: string } | { malformed: true } | undefined}
 */
export function parseMcpToolName(name) {
  if (typeof name !== 'string' || !name.startsWith('mcp__')) return undefined
  const rest = name.slice('mcp__'.length)
  const separator = rest.indexOf('__')
  if (separator <= 0 || separator + 2 >= rest.length) {
    return { malformed: true }
  }
  return {
    server: rest.slice(0, separator),
    tool: rest.slice(separator + 2),
  }
}

/**
 * Apply the MCP read-only heuristic to one tool name.
 *
 * @param {string} fullName Server-qualified tool name.
 * @param {string} rawTool Raw tool name after the server prefix.
 * @param {readonly string[]} prefixes Allowed read-only prefixes.
 * @returns {boolean}
 */
export function isReadOnlyMcpTool(fullName, rawTool, prefixes) {
  if (rawTool.toLowerCase() === 'load_tools') return true
  const lower = rawTool.toLowerCase()
  for (const prefix of prefixes) {
    const expected = String(prefix).toLowerCase()
    if (expected === '') continue
    if (lower === expected) return true
    if (!lower.startsWith(expected)) continue
    if (lower.startsWith(`${expected}_`) || lower.startsWith(`${expected}-`)) {
      return true
    }
    if (/[A-Z]/.test(rawTool[expected.length] ?? '')) return true
  }
  return false
}

/**
 * Decide whether a schedule-like tool mutates scheduled tasks.
 *
 * @param {string} name Tool name.
 * @param {readonly string[]} readOnlyTools Read-only tool names.
 * @returns {'read-only' | 'mutating' | undefined}
 */
export function classifyScheduledTool(name, readOnlyTools) {
  if (typeof name !== 'string') return undefined
  const lower = name.toLowerCase()
  if (readOnlyTools.some((tool) => tool.toLowerCase() === lower)) {
    return 'read-only'
  }
  if (lower.startsWith('schedule_')) return 'mutating'
  if (/^cron(?:create|delete|edit|update|pause|resume)$/i.test(name)) {
    return 'mutating'
  }
  return undefined
}
