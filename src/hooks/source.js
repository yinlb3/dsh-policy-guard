import { CODES, summarizeText } from '../decision.js'
import { readHookDirectory } from './directory.js'

/**
 * Load inline and directory hooks and match them for one event.
 *
 * @param {object} deps Shared options, logger, and audit writer.
 * @returns {object}
 */
export function createHookSource({ options, warn, writeLog }) {
  const reportedDirectoryErrors = new Set()

  function loadDirectoryHooks() {
    if (options.hooksDir === false) return { hooks: [], errors: [] }
    return readHookDirectory(options.hooksDir)
  }

  function reportDirectoryErrorsForEvent(eventId, errors) {
    if (errors.length === 0) return
    const unseen = errors.filter((error) => (
      !reportedDirectoryErrors.has(`${eventId}\0${error}`)
    ))
    if (unseen.length === 0) return
    for (const error of unseen) {
      reportedDirectoryErrors.add(`${eventId}\0${error}`)
    }
    const detail = summarizeText(unseen.join('; '), 800)
    warn(`dsh-policy-guard hook directory errors for ${eventId}: ${detail}`)
    writeLog({
      event: 'eventHook',
      hookEvent: eventId,
      layer: 'event-hook',
      decision: 'error',
      code: CODES.config,
      reason: `DSH Policy Guard hook directory configuration error: ${detail}`,
      error: detail,
    }, true)
  }

  function loadDirectoryForEvent(eventId) {
    const directory = loadDirectoryHooks()
    reportDirectoryErrorsForEvent(eventId, directory.errors)
    return directory
  }

  function matchingHooksFor(eventId, subject, directoryHooks) {
    const subjectText = typeof subject === 'string' ? subject : ''
    const matches = (hook) => (
      hook.event === eventId
      && (hook.matcher === undefined || hook.matcher.test(subjectText))
    )
    return [
      ...options.hooks.filter(matches),
      ...directoryHooks.hooks.filter(matches),
    ]
  }

  return {
    loadDirectoryHooks,
    loadDirectoryForEvent,
    matchingHooksFor,
  }
}
