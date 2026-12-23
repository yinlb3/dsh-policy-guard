import fs from 'node:fs'
import path from 'node:path'
import { compileHooks } from '../config.js'

const MAX_HOOK_FILE_BYTES = 1024 * 1024

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

function stripBom(text) {
  return text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text
}

/**
 * Read drop-in hook manifests from one directory.
 *
 * Every immediate `*.json` file may hold one hook object, an array of hook
 * objects, or `{ "hooks": [...] }`. The directory is re-read on every call so
 * scripts and manifests can be changed without reloading the plugin.
 *
 * @param {string | false} directory Hook directory.
 * @returns {{ hooks: object[], errors: string[] }} Loaded hooks and errors.
 */
export function readHookDirectory(directory) {
  if (typeof directory !== 'string' || directory === '') {
    return { hooks: [], errors: [] }
  }
  let entries
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true })
  } catch (error) {
    if (isPlainObject(error) && error.code === 'ENOENT') {
      return { hooks: [], errors: [] }
    }
    return {
      hooks: [],
      errors: [
        `hook directory ${directory} could not be read: ${errorMessage(error)}`,
      ],
    }
  }

  const files = entries
    .filter((entry) => (
      entry.isFile() && entry.name.toLowerCase().endsWith('.json')
    ))
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right))

  const hooks = []
  const errors = []
  const ids = new Set()
  for (const name of files) {
    const filePath = path.join(directory, name)
    let text
    try {
      const stat = fs.statSync(filePath)
      if (stat.size > MAX_HOOK_FILE_BYTES) {
        errors.push(
          `hook file ${filePath} is larger than ${MAX_HOOK_FILE_BYTES} bytes`,
        )
        continue
      }
      text = fs.readFileSync(filePath, 'utf8')
    } catch (error) {
      errors.push(
        `hook file ${filePath} could not be read: ${errorMessage(error)}`,
      )
      continue
    }

    let parsed
    try {
      parsed = JSON.parse(stripBom(text))
    } catch (error) {
      errors.push(
        `hook file ${filePath} is not valid JSON: ${errorMessage(error)}`,
      )
      continue
    }

    let value
    if (Array.isArray(parsed)) {
      value = parsed
    } else if (isPlainObject(parsed) && Array.isArray(parsed.hooks)) {
      value = parsed.hooks
    } else {
      value = [parsed]
    }
    if (value.length === 0) continue

    const fileErrors = []
    const baseId = path.basename(name, path.extname(name))
    const fileHooks = compileHooks(value, fileErrors, {
      labelPrefix: `hook file ${name}`,
      defaultId: (index) => (
        index === 0 ? baseId : `${baseId}-${index + 1}`
      ),
      ids,
    })
    for (const error of fileErrors) errors.push(error)
    hooks.push(...fileHooks)
  }
  return { hooks, errors }
}
