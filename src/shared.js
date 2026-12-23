import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { summarizeCommand } from './decision.js'

export const PACKAGE_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
)
export const RECYCLE_HELPER = process.platform === 'win32'
  ? path.join(PACKAGE_ROOT, 'bin', 'recycle.ps1')
  : path.join(PACKAGE_ROOT, 'bin', 'recycle.sh')
export const TOAST_HELPER = path.join(PACKAGE_ROOT, 'bin', 'toast.ps1')

function caseInsensitivePaths() {
  return process.platform === 'win32' || process.platform === 'darwin'
}

export function pathKey(value) {
  const resolved = path.resolve(value)
  return caseInsensitivePaths() ? resolved.toLowerCase() : resolved
}

function recycleInstruction() {
  if (process.platform === 'win32') {
    return `Recycle helper: ${RECYCLE_HELPER} (in pwsh: & "${RECYCLE_HELPER}" -Paths <path>).`
  }
  return `Recycle helper: ${RECYCLE_HELPER} (run: bash "${RECYCLE_HELPER}" <path>).`
}

export function hitFromPack(pack, summary, detail) {
  return {
    id: pack.id,
    label: pack.label,
    labelZh: pack.labelZh,
    hint: pack.id === 'hard-delete'
      ? `${pack.hint} ${recycleInstruction()}`
      : pack.hint,
    summary,
    ...(detail === undefined ? {} : { detail }),
  }
}

export function hitFromCommand(commandHit, command) {
  return hitFromPack(
    commandHit,
    `Command: ${summarizeCommand(command)}`,
    commandHit.detail,
  )
}

export function toolNameOf(exec) {
  return typeof exec?.name === 'string' && exec.name !== ''
    ? exec.name
    : undefined
}

export function callIdOf(exec) {
  return typeof exec?.callId === 'string' ? exec.callId : undefined
}

export function sessionIdOf(exec) {
  const session = exec?.agent?.session
  const id = session?.id ?? exec?.agent?.id
  return typeof id === 'string' ? id : undefined
}

export function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}
