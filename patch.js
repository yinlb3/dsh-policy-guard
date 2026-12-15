const BEGIN = '*** Begin Patch'
const END = '*** End Patch'
const EOF = '*** End of File'
const MOVE = '*** Move to: '
const ADD = '*** Add File: '
const DELETE = '*** Delete File: '
const UPDATE = '*** Update File: '

function failure(reason) {
  return { ok: false, reason }
}

function trimEnd(value) {
  return value.replace(/\p{White_Space}+$/u, '')
}

function splitPatch(input) {
  const trimmed = input.trim()
  let lines = trimmed.split(/\r?\n/u)
  if (
    ['<<EOF', "<<'EOF'", '<<"EOF"'].includes(lines[0])
    && lines.at(-1).endsWith('EOF')
    && lines.length >= 4
  ) {
    lines = lines.slice(1, -1)
  }
  if (lines[0]?.trim() !== BEGIN) {
    return failure(`expected '${BEGIN}'`)
  }
  if (lines.at(-1)?.trim() !== END) {
    return failure(`expected '${END}'`)
  }
  return {
    ok: true,
    lines: lines.map((line, index) => (
      index < lines.length - 1 ? line.replace(/\r$/u, '') : line
    )),
  }
}

function hunkState() {
  return { hasContent: false, eof: false }
}

function checkUpdateComplete(operation) {
  if (operation?.kind !== 'update') return undefined
  if (operation.hunks.length === 0) {
    return `update for '${operation.path}' requires at least one hunk`
  }
  const last = operation.hunks.at(-1)
  if (last !== undefined && !last.hasContent) {
    return 'update hunk must contain context, added, or removed lines'
  }
  return undefined
}

function readUpdate(operation, line) {
  const text = trimEnd(line)
  const previous = operation.hunks.at(-1)
  const marker = text === '@@' || text.startsWith('@@ ')
  if (previous?.eof) {
    if (text === '') return undefined
    if (!marker) return "expected '@@' after '*** End of File'"
  }
  if (
    previous === undefined && operation.moveTo === undefined
    && text.startsWith(MOVE)
  ) {
    operation.moveTo = text.slice(MOVE.length)
    return undefined
  }
  if (marker) {
    if (previous !== undefined && !previous.hasContent) {
      return 'update hunk must contain context, added, or removed lines'
    }
    operation.hunks.push(hunkState())
    return undefined
  }
  if (text === EOF) {
    if (previous !== undefined) {
      if (!previous.hasContent) {
        return 'update hunk must contain context, added, or removed lines'
      }
      previous.eof = true
    }
    return undefined
  }
  const prefix = line[0]
  if (line !== '' && prefix !== ' ' && prefix !== '+' && prefix !== '-') {
    return "expected a context (' '), added ('+'), removed ('-') line, or '@@'"
  }
  const hunk = previous ?? hunkState()
  if (previous === undefined) operation.hunks.push(hunk)
  hunk.hasContent = true
  return undefined
}

/**
 * Extract every path an apply_patch call can touch.
 *
 * The accepted grammar mirrors the installed DSH patch parser closely enough
 * that malformed input is rejected rather than treated as an empty patch.
 *
 * @param {unknown} input Raw apply_patch input text.
 * @returns {{ ok: true, operations: Array<{kind: string, path: string, destination?: string}> } | { ok: false, reason: string }}
 */
export function parsePatchTargets(input) {
  if (typeof input !== 'string') return failure('patch input is not a string')
  const split = splitPatch(input)
  if (!split.ok) return split
  const lines = split.lines
  const operations = []
  let ended = false
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index]
    const isLast = index === lines.length - 1
    const operation = operations.at(-1)
    const header = operation?.kind === 'update' && !isLast
      ? trimEnd(line)
      : line.trim()
    if (ended && !isLast) {
      if (line.trim() !== '') return failure(`at line ${index + 1}: unexpected content after '${END}'`)
      continue
    }
    if (header === END) {
      const reason = checkUpdateComplete(operation)
      if (reason !== undefined) return failure(`at line ${index + 1}: ${reason}`)
      ended = true
    } else if (header.startsWith(ADD)) {
      const reason = checkUpdateComplete(operation)
      if (reason !== undefined) return failure(`at line ${index + 1}: ${reason}`)
      operations.push({
        kind: 'add',
        path: header.slice(ADD.length),
        hunks: [],
      })
    } else if (header.startsWith(DELETE)) {
      const reason = checkUpdateComplete(operation)
      if (reason !== undefined) return failure(`at line ${index + 1}: ${reason}`)
      operations.push({
        kind: 'delete',
        path: header.slice(DELETE.length),
        hunks: [],
      })
    } else if (header.startsWith(UPDATE)) {
      const reason = checkUpdateComplete(operation)
      if (reason !== undefined) return failure(`at line ${index + 1}: ${reason}`)
      operations.push({
        kind: 'update',
        path: header.slice(UPDATE.length),
        hunks: [],
      })
    } else if (
      operations.length === 0
      && header.startsWith('*** Environment ID:')
    ) {
      return failure(
        `at line ${index + 1}: environment ID headers are unsupported`,
      )
    } else if (operation?.kind === 'add' && line.startsWith('+')) {
      continue
    } else if (operation?.kind === 'update') {
      const reason = readUpdate(operation, line)
      if (reason !== undefined) {
        return failure(`at line ${index + 1}: ${reason}`)
      }
    } else {
      return failure(
        `at line ${index + 1}: expected an Add File, Delete File, or Update File header`,
      )
    }
  }
  return {
    ok: true,
    operations: operations.map((operation) => (
      operation.kind === 'update' && operation.moveTo !== undefined
        ? {
            kind: 'move',
            path: operation.path,
            destination: operation.moveTo,
          }
        : { kind: operation.kind, path: operation.path }
    )),
  }
}
