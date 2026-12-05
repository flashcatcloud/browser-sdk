import type { RelativeTime, TimeoutId } from '@flashcatcloud/browser-core'
import {
  ONE_KIBI_BYTE,
  ONE_SECOND,
  addTelemetryDebug,
  clearTimeout,
  computeBytesCount,
  jsonStringify,
  relativeNow,
  setTimeout,
} from '@flashcatcloud/browser-core'
import type { RecorderApi } from '../boot/rumPublicApi'
import type { LifeCycle } from '../domain/lifeCycle'
import { LifeCycleEventType } from '../domain/lifeCycle'
import type { RumSessionManager } from '../domain/rumSessionManager'
import { RumEventType } from '../rawRumEvent.types'
import type { RumEvent } from '../rumEvent.types'
import type { AssembledRumEvent } from '../rawRumEvent.types'

/**
 * How much history a withheld buffer may span, on the event side and on the replay side alike: it is
 * one promise to the customer, that an error session shows the minute leading up to the error. The
 * replay side also drops and restarts its buffer on it, which bounds what a session that never
 * errors holds on to.
 */
export const WITHHELD_BUFFER_DURATION = 60 * ONE_SECOND

/** Memory bound. Above it the least valuable events are dropped first, see {@link EvictionTier}. */
export const WITHHELD_BUFFER_BYTES_LIMIT = 64 * ONE_KIBI_BYTE
export const WITHHELD_BUFFER_EVENTS_LIMIT = 200

/**
 * A view is the container its events hang from: the backend builds the session row out of view
 * events, so a detail released without its view would be unreachable. Views are kept out of the
 * eviction budget for that reason, and this only bounds pathological single-page navigation counts.
 */
export const WITHHELD_BUFFER_VIEWS_LIMIT = 50

/**
 * Correlated errors make every client release at the same instant, right when whatever caused them
 * is already under strain. Releases are spread over this window instead.
 */
export const WITHHELD_BUFFER_RELEASE_MAX_DELAY = 3 * ONE_SECOND

/**
 * How many thrown-away sessions to remember, so their stragglers are thrown away too. The session
 * context history holds a session for up to its maximum length, so a request that outlives this many
 * discarded sessions - hours of them - is forwarded after all. What escapes is a lone detail event
 * with no view of its own, which has nothing to attach to at the other end; paying for a longer
 * memory to catch it would cost more than it saves.
 */
const DISCARDED_SESSIONS_REMEMBERED = 4

/** What gets dropped first when the buffer is over budget. Lower goes first. */
const enum EvictionTier {
  /** Long tasks, and requests that succeeded without complaint. */
  FIRST,
  /** Actions and vitals: they explain what the user was doing. */
  LAST,
  /**
   * Errors are the reason the session is kept at all, so they go only once nothing else is left -
   * and even then the newest goes first, because the earliest error is the one that releases the
   * buffer and the one the session is about.
   */
  LAST_RESORT,
}

interface WithheldEvent {
  event: AssembledRumEvent
  viewId: string
  time: RelativeTime
  bytes: number
  tier: EvictionTier
}

export function startWithheldEventBuffer(
  lifeCycle: LifeCycle,
  sessionManager: RumSessionManager,
  recorderApi: RecorderApi,
  forward: (event: AssembledRumEvent) => void
) {
  /** Latest event per view, in insertion order. */
  let views = new Map<string, AssembledRumEvent>()
  let details: WithheldEvent[] = []
  let bytes = 0
  let currentViewId: string | undefined
  let currentViewDate = -Infinity
  let withheldForSessionId: string | undefined
  /** The sessions whose buffers were thrown away, so their stragglers are thrown away too. */
  const discardedSessionIds: string[] = []
  let releaseTimeoutId: TimeoutId | undefined
  /** When the release was scheduled, which is what freezes the window - see {@link prune}. */
  let releaseScheduledAt: RelativeTime | undefined
  let droppedCount = 0

  const eventSubscription = lifeCycle.subscribe(LifeCycleEventType.RUM_EVENT_COLLECTED, (event) => {
    const session = sessionManager.findTrackedSession()
    // Which session an event belongs to is what the event says, not whichever session is current:
    // assembly resolves the session at the event's own start time, so a request or a view update
    // that finishes after its session ended still carries that session's id. An event that does not
    // say is treated as the current one's, which is how it was handled before there was a buffer.
    const eventSessionId = event.session?.id
    const isFrom = (sessionId: string | undefined) => eventSessionId === undefined || eventSessionId === sessionId

    if (
      eventSessionId !== undefined &&
      discardedSessionIds.indexOf(eventSessionId) !== -1 &&
      session?.id !== eventSessionId
    ) {
      // Its session ended without ever reporting an error and everything held for it was thrown
      // away. Letting a straggler through would store the very session the withholding avoided.
      // The blacklist is only enforced against a session that is not the current one: a blacklisted
      // id that is nonetheless live can only come from an older bundle that redrew the session
      // under the same id - the store poll then expires and blacklists it before any event of the
      // plain session arrives, so the branch below never gets to speak for it. That session never
      // died and the backend goes on storing it, so its events keep uploading. A session that
      // truly ended comes back with a new id, so a real straggler still matches here.
      return
    }

    if (withheldForSessionId !== undefined && !(session?.id === withheldForSessionId && session.sampledOnError)) {
      // The session that was withholding is gone without ever reporting an error, so what it
      // collected never earned its way out. Gone covers more than expiry and renewal: the session
      // store is shared with every other SDK bundle on the domain, and one that predates these
      // tracking types does not recognise them, so it redraws the session and rewrites the type.
      // A session that did report an error keeps both its id and its type, and is left alone here.
      const wasWithheldFor = withheldForSessionId
      // Blacklist the id only when the session truly changed: a straggler of a renewed or expired
      // session must be dropped. But an older bundle that rewrote the type kept the SAME id - the
      // session is not gone, it just no longer withholds. Blacklisting its id there would drop every
      // event of a session the backend goes on storing; instead drop only the buffer and let this
      // event and the ones after it upload as the plain session it now is.
      const sessionStillPresent = session?.id === wasWithheldFor
      discardBuffer(!sessionStillPresent)
      if (isFrom(wasWithheldFor) && !sessionStillPresent) {
        return
      }
    }

    if (session?.eventsWithheld && isFrom(session.id)) {
      withheldForSessionId = session.id
      hold(event)
      return
    }

    if (withheldForSessionId !== undefined && isFrom(withheldForSessionId)) {
      if (
        event.type === RumEventType.ERROR &&
        computeBytesCount(jsonStringify(event) ?? '') > WITHHELD_BUFFER_BYTES_LIMIT
      ) {
        // The session has already earned its release. A single error larger than the history
        // budget must reach the normal batch, without evicting itself or the history preceding it -
        // so it is forwarded straight away rather than held. The history it precedes still leaves
        // behind the jitter: releasing it here in the same tick would defeat the anti-thundering-herd
        // spread for exactly the correlated outage the jitter exists for. `scheduleRelease` is a
        // no-op if the release the mark already scheduled is still pending.
        forward(event)
        scheduleRelease()
        return
      }
      // Whatever is still withheld here belongs to a session that has just reported its error: the
      // guard above ended every other case. This event, typically the error itself, joins what is
      // held so that the whole history leaves in order, and behind the same jitter.
      hold(event)
      scheduleRelease()
      return
    }

    forward(event)
  })

  /**
   * Called when what is held may not get another chance to leave: the page is going away, or the
   * session ended (which is also how a withdrawn tracking consent arrives here).
   *
   * `discardIfUnreleased` says whether the buffer has anything left to wait for. A session that
   * ended is over, so what it never released goes no further. A page being hidden is not: it comes
   * back, and dropping the minute it had collected would leave the error that follows with nothing.
   *
   * A session that had already reported its error is released here rather than dropped, and that
   * holds when the session ended because consent was withdrawn: everything held was collected while
   * consent stood, and the batch has always flushed what it was holding when a session ends. The
   * difference this feature makes is the size of that last flush, up to a minute rather than up to
   * a batch. Deliberate, and settled - do not turn it into a discard without saying so out loud.
   */
  function settleBuffer(discardIfUnreleased: boolean) {
    if (withheldForSessionId === undefined) {
      return
    }
    // A release already scheduled goes out now rather than being lost to the jitter window. The
    // session is also re-read, because it may have reported its error without the buffer noticing:
    // the event arrives synchronously but the state behind it is written through a lock that can
    // defer the write, and "an error, then the user leaves" is exactly what this feature is for.
    const session = sessionManager.findTrackedSession()
    const hasSinceErrored = !!session && session.id === withheldForSessionId && !session.eventsWithheld

    if (releaseTimeoutId !== undefined || hasSinceErrored) {
      release()
    } else if (discardIfUnreleased) {
      discardBuffer()
    }
  }

  // Kept on a page exit: switching tabs raises one and the page comes straight back, while a page
  // that is really unloading takes the buffer with it either way - so there is nothing to gain by
  // dropping it, and a minute of history to lose. The replay side reasons the same way.
  const sessionReleaseSubscription = lifeCycle.subscribe(
    LifeCycleEventType.SESSION_RELEASED,
    ({ sessionId, reason }) => {
      if (withheldForSessionId !== sessionId) {
        return
      }
      if (reason === 'force') {
        release()
      } else {
        // The local triggering error is collected later in the same synchronous notification.
        scheduleRelease()
      }
    }
  )
  const pageMayExitSubscription = lifeCycle.subscribe(LifeCycleEventType.PAGE_MAY_EXIT, () => settleBuffer(false))
  const sessionExpireSubscription = lifeCycle.subscribe(LifeCycleEventType.SESSION_EXPIRED, () => settleBuffer(true))

  function hold(event: AssembledRumEvent) {
    if (event.type === RumEventType.VIEW) {
      // Upsert: a view event is cumulative, so the latest one supersedes the ones before it. This
      // mirrors what the batch already does with view events. The delete is deliberate - setting an
      // existing key leaves its insertion order untouched, so without it the oldest entry would be
      // the first view seen rather than the least recently updated one.
      views.delete(event.view.id)
      views.set(event.view.id, event)
      // A view event carries its view's start date, so a late update of a view that already ended
      // does not make it current again. Letting it would have `prune` drop the view the next error
      // hangs from, and the release would then filter that error out of its own buffer.
      if (event.date >= currentViewDate) {
        currentViewDate = event.date
        currentViewId = event.view.id
      }
      while (views.size > WITHHELD_BUFFER_VIEWS_LIMIT) {
        const oldestViewId: string = views.keys().next().value!
        if (oldestViewId === currentViewId) {
          // The view in progress is the container the error will hang from, which is why `prune`
          // spares it too. Late updates of ended views can push it to the front of the map, so it is
          // moved to the back here rather than dropped - which, as above, takes a delete.
          const currentView = views.get(oldestViewId)!
          views.delete(oldestViewId)
          views.set(oldestViewId, currentView)
        }
        views.delete(views.keys().next().value!)
      }
      prune()
      return
    }

    const eventBytes = computeBytesCount(jsonStringify(event) ?? '')
    if (eventBytes > WITHHELD_BUFFER_BYTES_LIMIT) {
      // A single non-error event larger than the whole budget can never be part of a released
      // buffer, and holding it would evict the entire preceding minute to make room it will never
      // fit into. Drop it and keep the history instead. The releasing error takes the other path,
      // above, where it is forwarded on its own without touching the buffer.
      droppedCount += 1
      return
    }
    const held: WithheldEvent = {
      event,
      viewId: event.view.id,
      time: relativeNow(),
      bytes: eventBytes,
      tier: getEvictionTier(event),
    }
    details.push(held)
    bytes += held.bytes

    prune()
    while (details.length > WITHHELD_BUFFER_EVENTS_LIMIT || bytes > WITHHELD_BUFFER_BYTES_LIMIT) {
      if (!evictOne()) {
        break
      }
    }
  }

  /** Drops what has aged out of the window, so the span kept is the one we promise. */
  function prune() {
    // Once a release is scheduled the window stops moving. The timer carrying that release is
    // clamped to about once a minute in a background tab, and pruning against a later `now` would
    // throw away exactly the minute before the error that the release exists to deliver.
    const now = releaseScheduledAt ?? relativeNow()
    const oldestAllowed = (now - WITHHELD_BUFFER_DURATION) as RelativeTime
    let cutoff = 0
    while (cutoff < details.length && details[cutoff].time < oldestAllowed) {
      bytes -= details[cutoff].bytes
      droppedCount += 1
      cutoff += 1
    }
    if (cutoff > 0) {
      details = details.slice(cutoff)
    }

    // A view is kept as the container of the detail hanging from it, so once none of its detail is
    // left inside the window it has nothing left to contain. Without this the map would grow with
    // every route change for as long as the page lives, holding more than the detail budget itself.
    // The view in progress always stays: it is the container the error will hang from.
    const viewsWithDetail = new Set(details.map((held) => held.viewId))
    views.forEach((_, viewId) => {
      if (viewId !== currentViewId && !viewsWithDetail.has(viewId)) {
        views.delete(viewId)
      }
    })
  }

  /** Removes one event of the least valuable tier present. Returns false when there is none left. */
  function evictOne() {
    for (const tier of [EvictionTier.FIRST, EvictionTier.LAST]) {
      const index = details.findIndex((held) => held.tier === tier)
      if (index !== -1) {
        evictAt(index)
        return true
      }
    }

    // Only errors are left. One still has to go to stay within budget, and it is the newest: an
    // error storm would otherwise push out the first error, which is the one that released the
    // buffer and the one the session is really about.
    for (let index = details.length - 1; index >= 0; index -= 1) {
      if (details[index].tier === EvictionTier.LAST_RESORT) {
        evictAt(index)
        return true
      }
    }
    return false
  }

  function evictAt(index: number) {
    bytes -= details[index].bytes
    droppedCount += 1
    details.splice(index, 1)
  }

  function scheduleRelease() {
    if (releaseTimeoutId !== undefined) {
      return
    }
    releaseScheduledAt = relativeNow()
    releaseTimeoutId = setTimeout(release, computeReleaseDelay(withheldForSessionId!))
  }

  function release() {
    prune()

    // A detail whose view is gone has no container to hang from, so it would be unreachable.
    const releasable = details.filter((held) => views.has(held.viewId))

    // Oldest first. A Map holds its entries in the order they were last updated, which for a burst
    // released all at once is not the order the views happened - and a session is built out of
    // whichever of its views arrives first, so that one has to be the earliest.
    const orderedViews: AssembledRumEvent[] = []
    views.forEach((view) => orderedViews.push(view))
    orderedViews.sort((left, right) => left.date - right.date)

    orderedViews.forEach(forwardReleased)
    // The errors right behind the views, then the rest oldest first. A release at page exit leaves in
    // as many requests as the page still gets to send, and only the first ones are sure to go: the
    // error is what the session is kept for, so it must not ride in the last of them.
    releasable.filter((held) => held.event.type === RumEventType.ERROR).forEach((held) => forwardReleased(held.event))
    releasable.filter((held) => held.event.type !== RumEventType.ERROR).forEach((held) => forwardReleased(held.event))

    addTelemetryDebug('Error session event buffer released', {
      'buffer.views_count': views.size,
      'buffer.events_count': releasable.length,
      'buffer.dropped_count': droppedCount,
      'buffer.bytes': bytes,
    })

    clearBuffer()
  }

  /**
   * Forwards a released event, claiming the replay its view kept. It was assembled while the replay
   * was withheld and could not claim one then - see sessionContext. A view's records survive only in
   * a segment still held, since a dropped one rolls its stats back, so they are exactly what is
   * released alongside it.
   */
  function forwardReleased(event: AssembledRumEvent) {
    const stats = recorderApi.getReplayStats(event.view.id)
    if (event.session && stats && stats.records_count > 0) {
      ;(event.session as { has_replay?: boolean }).has_replay = true
    }
    forward(event)
  }

  /** Throws the buffer away, and remembers whose it was so its stragglers go the same way. */
  function discardBuffer(blacklist = true) {
    if (blacklist && withheldForSessionId !== undefined) {
      discardedSessionIds.push(withheldForSessionId)
      if (discardedSessionIds.length > DISCARDED_SESSIONS_REMEMBERED) {
        discardedSessionIds.shift()
      }
    }
    clearBuffer()
  }

  function clearBuffer() {
    clearTimeout(releaseTimeoutId)
    releaseTimeoutId = undefined
    releaseScheduledAt = undefined
    views = new Map()
    details = []
    bytes = 0
    droppedCount = 0
    currentViewId = undefined
    currentViewDate = -Infinity
    withheldForSessionId = undefined
  }

  return {
    stop: () => {
      settleBuffer(true)
      sessionReleaseSubscription.unsubscribe()
      eventSubscription.unsubscribe()
      pageMayExitSubscription.unsubscribe()
      sessionExpireSubscription.unsubscribe()
    },
  }
}

function getEvictionTier(event: RumEvent): EvictionTier {
  switch (event.type) {
    case RumEventType.ERROR:
      return EvictionTier.LAST_RESORT
    case RumEventType.LONG_TASK:
      return EvictionTier.FIRST
    case RumEventType.RESOURCE: {
      // A request that failed is part of how the error happened; one that succeeded rarely is.
      // -1 stands for an unknown status code, which is treated like an ordinary success
      const statusCode = event.resource?.status_code ?? -1
      return statusCode === 0 || statusCode >= 400 ? EvictionTier.LAST : EvictionTier.FIRST
    }
    default:
      return EvictionTier.LAST
  }
}

/**
 * Deterministic per session, so a client always spreads to the same offset.
 *
 * Multiplicative rather than a running sum: session ids are same-length strings drawn from the same
 * small alphabet, so summing their character codes lands almost every session within a few hundred
 * milliseconds of the same value - which delays the herd instead of spreading it.
 */
export function computeReleaseDelay(sessionId: string) {
  let hash = 0
  for (let i = 0; i < sessionId.length; i += 1) {
    hash = Math.imul(hash, 31) + sessionId.charCodeAt(i)
  }
  return Math.abs(hash) % WITHHELD_BUFFER_RELEASE_MAX_DELAY
}
