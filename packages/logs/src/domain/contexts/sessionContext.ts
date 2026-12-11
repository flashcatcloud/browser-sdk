import { HookNames, SKIPPED } from '@flashcatcloud/browser-core'
import type { LogsSessionManager } from '../logsSessionManager'
import type { Hooks } from '../hooks'

// FLASHCAT FORK - the upstream session context also owns the session fields of every log, through the Assemble
// hook. Here the logs assembly still adds them itself, so only the telemetry part is taken.
export function startSessionContext(hooks: Hooks, sessionManager: LogsSessionManager) {
  hooks.register(HookNames.AssembleTelemetry, ({ startTime }) => {
    const session = sessionManager.findTrackedSession(startTime)

    if (!session || !session.id) {
      return SKIPPED
    }

    return {
      session: { id: session.id },
    }
  })
}
