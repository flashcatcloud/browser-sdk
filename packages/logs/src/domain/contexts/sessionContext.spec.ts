import type { RelativeTime } from '@flashcatcloud/browser-core'
import { HookNames } from '@flashcatcloud/browser-core'
import type { LogsSessionManager } from '../logsSessionManager'
import type { Hooks } from '../hooks'
import { createHooks } from '../hooks'
import { startSessionContext } from './sessionContext'

describe('session context', () => {
  let hooks: Hooks

  beforeEach(() => {
    hooks = createHooks()
  })

  describe('assemble telemetry hook', () => {
    it('should set the session id', () => {
      startSessionContext(hooks, { findTrackedSession: () => ({ id: 'session-id' }) } as LogsSessionManager)

      const defaultRumEventAttributes = hooks.triggerHook(HookNames.AssembleTelemetry, {
        startTime: 0 as RelativeTime,
      })

      expect(defaultRumEventAttributes).toEqual({
        session: { id: 'session-id' },
      })
    })

    it('should not set the session id if session is not tracked', () => {
      startSessionContext(hooks, { findTrackedSession: () => undefined } as LogsSessionManager)

      const defaultRumEventAttributes = hooks.triggerHook(HookNames.AssembleTelemetry, {
        startTime: 0 as RelativeTime,
      })

      expect(defaultRumEventAttributes).toBeUndefined()
    })
  })
})
