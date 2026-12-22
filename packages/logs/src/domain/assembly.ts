import type { Context, EventRateLimiter, RawError } from '@flashcatcloud/browser-core'
import {
  DISCARDED,
  ErrorSource,
  HookNames,
  combine,
  createEventRateLimiter,
  getRelativeTime,
  isEmptyObject,
} from '@flashcatcloud/browser-core'
import type { CommonContext } from '../rawLogsEvent.types'
import type { LogsEvent } from '../logsEvent.types'
import type { LogsConfiguration } from './configuration'
import type { LifeCycle } from './lifeCycle'
import { LifeCycleEventType } from './lifeCycle'
import { STATUSES } from './logger'
import type { LogsSessionManager } from './logsSessionManager'
import type { Hooks } from './hooks'

export function startLogsAssembly(
  sessionManager: LogsSessionManager,
  configuration: LogsConfiguration,
  lifeCycle: LifeCycle,
  hooks: Hooks,
  getCommonContext: () => CommonContext,
  reportError: (error: RawError) => void
) {
  const statusWithCustom = (STATUSES as string[]).concat(['custom'])
  const logRateLimiters: { [key: string]: EventRateLimiter } = {}
  statusWithCustom.forEach((status) => {
    logRateLimiters[status] = createEventRateLimiter(status, configuration.eventRateLimiterThreshold, reportError)
  })

  lifeCycle.subscribe(
    LifeCycleEventType.RAW_LOG_COLLECTED,
    ({ rawLogsEvent, messageContext = undefined, savedCommonContext = undefined, domainContext }) => {
      const startTime = getRelativeTime(rawLogsEvent.date)
      // Used to attach a (fresh, safe-to-reference) session id: subject to the default
      // TRACKED_SESSION_MAX_AGE, so it becomes undefined once the session is too old to reference.
      const session = sessionManager.findTrackedSession(startTime)
      // Used for the discard decision: unlike `session` above, this ignores session age (logs
      // should keep being sent indefinitely, with or without a session, once a session was
      // legitimately tracked here) but still respects sampling.
      const shouldSendLog = sessionManager.findTrackedSession(startTime, {
        returnInactive: true,
        maxAge: Infinity,
      })

      if (!shouldSendLog) {
        return
      }

      const commonContext = savedCommonContext || getCommonContext()

      let account

      if (!isEmptyObject(commonContext.account) && commonContext.account.id) {
        account = commonContext.account
      }

      if (session && session.anonymousId && !commonContext.user.anonymous_id) {
        commonContext.user.id = isEmptyObject(commonContext.user) ? session.anonymousId : commonContext.user.id
        commonContext.user.anonymous_id = session.anonymousId
      }

      const defaultLogsEventAttributes = hooks.triggerHook(HookNames.Assemble, {
        startTime,
      })

      if (defaultLogsEventAttributes === DISCARDED) {
        return
      }

      const log = combine(
        {
          service: configuration.service,
          session_id: session ? session.id : undefined,
          session: session ? { id: session.id } : undefined,
          // Insert user and account first to allow overrides from global context
          usr: !isEmptyObject(commonContext.user) ? commonContext.user : undefined,
          account,
          view: commonContext.view,
        },
        commonContext.context,
        defaultLogsEventAttributes,
        rawLogsEvent,
        messageContext
      ) as LogsEvent & Context

      if (
        configuration.beforeSend?.(log, domainContext) === false ||
        (log.origin !== ErrorSource.AGENT &&
          (logRateLimiters[log.status] ?? logRateLimiters['custom']).isLimitReached())
      ) {
        return
      }

      lifeCycle.notify(LifeCycleEventType.LOG_COLLECTED, log)
    }
  )
}
