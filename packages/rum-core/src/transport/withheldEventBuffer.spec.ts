import type { Context } from '@flashcatcloud/browser-core'
import { ONE_SECOND, PageExitReason } from '@flashcatcloud/browser-core'
import type { Clock } from '@flashcatcloud/browser-core/test'
import { mockClock, registerCleanupTask } from '@flashcatcloud/browser-core/test'
import { createRumSessionManagerMock, noopRecorderApi } from '../../test'
import type { RecorderApi } from '../boot/rumPublicApi'
import { RumEventType } from '../rawRumEvent.types'
import type { AssembledRumEvent } from '../rawRumEvent.types'
import { LifeCycle, LifeCycleEventType } from '../domain/lifeCycle'
import {
  WITHHELD_BUFFER_BYTES_LIMIT,
  WITHHELD_BUFFER_DURATION,
  WITHHELD_BUFFER_EVENTS_LIMIT,
  WITHHELD_BUFFER_VIEWS_LIMIT,
  WITHHELD_BUFFER_RELEASE_MAX_DELAY,
  computeReleaseDelay,
  startWithheldEventBuffer,
} from './withheldEventBuffer'

describe('startWithheldEventBuffer', () => {
  let clock: Clock
  let lifeCycle: LifeCycle
  let sessionManager: ReturnType<typeof createRumSessionManagerMock>
  let forwarded: AssembledRumEvent[]
  let stopBuffer: () => void
  /** Records captured per view by the recorder, as its replay stats report them. */
  let recordsByView: { [viewId: string]: number }

  function collect(type: RumEventType, overrides: Context = {}) {
    const event = {
      type,
      date: 1234,
      view: { id: 'view-1' },
      session: {},
      ...(type === RumEventType.RESOURCE ? { resource: { status_code: 200 } } : {}),
      ...overrides,
    } as unknown as AssembledRumEvent
    lifeCycle.notify(LifeCycleEventType.RUM_EVENT_COLLECTED, event)
    return event
  }

  /** Everything the buffer released, once the release jitter has elapsed. */
  function releasedAfterJitter() {
    clock.tick(WITHHELD_BUFFER_RELEASE_MAX_DELAY)
    return forwarded
  }

  beforeEach(() => {
    clock = mockClock()
    lifeCycle = new LifeCycle()
    forwarded = []
    sessionManager = createRumSessionManagerMock().setTrackedOnError()
    recordsByView = {}
    const recorderApi: RecorderApi = {
      ...noopRecorderApi,
      getReplayStats: (viewId) =>
        viewId in recordsByView
          ? { records_count: recordsByView[viewId], segments_count: 1, segments_total_raw_size: 100 }
          : undefined,
    }
    const { stop } = startWithheldEventBuffer(lifeCycle, sessionManager, recorderApi, (event) => forwarded.push(event))
    stopBuffer = stop
    registerCleanupTask(() => {
      stop()
      clock.cleanup()
    })
  })

  it('releases immediately when the current session is forced', () => {
    collect(RumEventType.VIEW)
    collect(RumEventType.RESOURCE)
    sessionManager.setForcedReplay()
    lifeCycle.notify(LifeCycleEventType.SESSION_RELEASED, { sessionId: 'session-id', reason: 'force' })
    expect(forwarded.length).toBe(2)
  })

  it('schedules a release learned from another tab without requiring a new event', () => {
    collect(RumEventType.VIEW)
    sessionManager.setSessionHasError()
    lifeCycle.notify(LifeCycleEventType.SESSION_RELEASED, { sessionId: 'session-id', reason: 'error' })
    expect(forwarded.length).toBe(0)
    expect(releasedAfterJitter().length).toBe(1)
  })

  it('ignores a release notification for another session', () => {
    collect(RumEventType.VIEW)
    lifeCycle.notify(LifeCycleEventType.SESSION_RELEASED, { sessionId: 'other-session', reason: 'force' })
    expect(releasedAfterJitter().length).toBe(0)
  })

  it('settles an errored buffer before stopping and does not forward again', () => {
    collect(RumEventType.VIEW)
    sessionManager.setSessionHasError()
    collect(RumEventType.ERROR)
    stopBuffer()
    expect(forwarded.length).toBe(2)
    stopBuffer()
    expect(releasedAfterJitter().length).toBe(2)
  })

  it('forwards immediately when the session is not withholding', () => {
    sessionManager.setTrackedWithSessionReplay()

    collect(RumEventType.VIEW)
    collect(RumEventType.RESOURCE)

    expect(forwarded.length).toBe(2)
  })

  it('forwards an event collected after the release instead of holding it again', () => {
    collect(RumEventType.VIEW)
    collect(RumEventType.RESOURCE)
    sessionManager.setSessionHasError()
    collect(RumEventType.ERROR)
    releasedAfterJitter()
    const forwardedAfterRelease = forwarded.length

    // The buffer released and cleared; a later event of the same, now-released session must reach
    // the batch straight away rather than be held into a fresh hold-then-release cycle.
    collect(RumEventType.RESOURCE, { date: 5678 })

    expect(forwarded.length).toBe(forwardedAfterRelease + 1)
  })

  it('uploads nothing while the session has not reported an error', () => {
    collect(RumEventType.VIEW)
    collect(RumEventType.RESOURCE)
    collect(RumEventType.ACTION)
    clock.tick(30 * ONE_SECOND)

    expect(forwarded.length).toBe(0)
  })

  it('releases the buffer once the session reports an error', () => {
    collect(RumEventType.VIEW)
    collect(RumEventType.RESOURCE)
    collect(RumEventType.ACTION)

    sessionManager.setSessionHasError()
    collect(RumEventType.ERROR)

    const released = releasedAfterJitter()
    // The errors right behind the views, then the rest oldest first: only the first requests of a
    // release at page exit are sure to leave, and the error is what the session is kept for.
    expect(released.map((event) => event.type)).toEqual([
      RumEventType.VIEW,
      RumEventType.ERROR,
      RumEventType.RESOURCE,
      RumEventType.ACTION,
    ])
  })

  it('preserves the history and a releasing error larger than the buffer budget', () => {
    const view = collect(RumEventType.VIEW)
    const resource = collect(RumEventType.RESOURCE)
    sessionManager.setSessionHasError()
    const error = collect(RumEventType.ERROR, {
      error: { source: 'custom', message: 'x'.repeat(WITHHELD_BUFFER_BYTES_LIMIT + 1) },
    })

    // The oversized error cannot be held, so it goes out first, ahead of the history it precedes;
    // the backend orders by client time, so the wire order does not matter.
    expect(releasedAfterJitter()).toEqual([error, view, resource])
  })

  it('still spreads the history behind the jitter when the releasing error is oversized', () => {
    const view = collect(RumEventType.VIEW)
    const resource = collect(RumEventType.RESOURCE)
    sessionManager.setSessionHasError()
    const error = collect(RumEventType.ERROR, {
      error: { source: 'custom', message: 'x'.repeat(WITHHELD_BUFFER_BYTES_LIMIT + 1) },
    })

    // Only the oversized error has left so far; releasing the history in this same tick would defeat
    // the jitter for exactly the correlated outage it protects against.
    expect(forwarded).toEqual([error])
    expect(releasedAfterJitter()).toEqual([error, view, resource])
  })

  it('does not release a large error while the session is still withholding', () => {
    collect(RumEventType.VIEW)
    collect(RumEventType.ERROR, {
      error: { source: 'agent', message: 'x'.repeat(WITHHELD_BUFFER_BYTES_LIMIT + 1) },
    })
    expect(releasedAfterJitter()).toEqual([])
  })

  it('keeps only the latest event of a view, since a view event supersedes the ones before it', () => {
    collect(RumEventType.VIEW, { documentVersion: 1 })
    collect(RumEventType.VIEW, { documentVersion: 2 })
    collect(RumEventType.VIEW, { documentVersion: 3 })

    sessionManager.setSessionHasError()
    collect(RumEventType.ERROR)

    const views = releasedAfterJitter().filter((event) => event.type === RumEventType.VIEW)
    expect(views.length).toBe(1)
    expect((views[0] as unknown as Context).documentVersion).toBe(3)
  })

  it('drops detail that has aged out of the window', () => {
    collect(RumEventType.VIEW)
    collect(RumEventType.RESOURCE)
    clock.tick(WITHHELD_BUFFER_DURATION + ONE_SECOND)
    collect(RumEventType.ACTION)

    sessionManager.setSessionHasError()
    collect(RumEventType.ERROR)

    const types = releasedAfterJitter().map((event) => event.type)
    expect(types).not.toContain(RumEventType.RESOURCE)
    expect(types).toContain(RumEventType.ACTION)
  })

  it('drops the buffer, and what is still arriving for it, when the session ends without an error', () => {
    collect(RumEventType.VIEW)
    collect(RumEventType.RESOURCE)

    sessionManager.setNotTracked()
    collect(RumEventType.RESOURCE)

    expect(releasedAfterJitter().length).toBe(0)
  })

  it('forwards the events of a new session that withholds nothing', () => {
    sessionManager.setId('session-1')
    collect(RumEventType.VIEW, { session: { id: 'session-1' } })

    sessionManager.setId('session-2').setTrackedWithSessionReplay()
    collect(RumEventType.RESOURCE, { session: { id: 'session-2' } })

    expect(releasedAfterJitter().map((event) => (event.session as Context).id)).toEqual(['session-2'])
  })

  it('releases on page exit when the session errored without the buffer having noticed yet', () => {
    // the event arrives synchronously, but the session state behind it is written through a lock
    // that can defer the write - so the buffer can still read the session as withholding
    collect(RumEventType.VIEW)
    collect(RumEventType.RESOURCE)
    sessionManager.setSessionHasError()
    // no further event, so nothing re-reads the session before the page goes

    lifeCycle.notify(LifeCycleEventType.PAGE_MAY_EXIT, { reason: PageExitReason.UNLOADING })

    expect(forwarded.map((event) => event.type)).toEqual([RumEventType.VIEW, RumEventType.RESOURCE])
  })

  it('keeps the buffer when the page is only hidden, since it comes back', () => {
    collect(RumEventType.VIEW)
    collect(RumEventType.RESOURCE, { date: 111 })

    lifeCycle.notify(LifeCycleEventType.PAGE_MAY_EXIT, { reason: PageExitReason.HIDDEN })
    expect(forwarded.length).toBe(0)

    sessionManager.setSessionHasError()
    collect(RumEventType.ERROR)

    const dates = releasedAfterJitter().map((event) => event.date)
    expect(dates).toContain(111)
  })

  it('drops the buffer when the session ends without ever having errored', () => {
    collect(RumEventType.VIEW)
    collect(RumEventType.RESOURCE)

    lifeCycle.notify(LifeCycleEventType.SESSION_EXPIRED)

    expect(releasedAfterJitter().length).toBe(0)
  })

  it('sends a release that is still waiting on jitter when the page is about to go', () => {
    collect(RumEventType.VIEW)
    collect(RumEventType.RESOURCE)
    sessionManager.setSessionHasError()
    collect(RumEventType.ERROR)
    // still inside the jitter window: the error rides along with the buffer, so nothing left yet
    expect(forwarded.length).toBe(0)

    lifeCycle.notify(LifeCycleEventType.PAGE_MAY_EXIT, { reason: PageExitReason.UNLOADING })

    expect(forwarded.map((event) => event.type)).toEqual([RumEventType.VIEW, RumEventType.ERROR, RumEventType.RESOURCE])
  })

  it('drops long tasks before actions when it runs out of room', () => {
    collect(RumEventType.VIEW)
    for (let i = 0; i < WITHHELD_BUFFER_EVENTS_LIMIT; i++) {
      collect(RumEventType.LONG_TASK)
    }
    collect(RumEventType.ACTION)

    sessionManager.setSessionHasError()
    collect(RumEventType.ERROR)

    expect(releasedAfterJitter().map((event) => event.type)).toContain(RumEventType.ACTION)
  })

  it('drops newer long tasks before an older action, by tier rather than by age', () => {
    collect(RumEventType.VIEW)
    // the action is the oldest detail, so eviction by age would take it first; its tier is above a
    // long task's, so tiered eviction must keep it and give up the newer long tasks instead
    collect(RumEventType.ACTION, { date: 1 })
    for (let i = 0; i < WITHHELD_BUFFER_EVENTS_LIMIT; i++) {
      collect(RumEventType.LONG_TASK, { date: 2 })
    }

    sessionManager.setSessionHasError()
    collect(RumEventType.ERROR)

    // the eviction gives up a long task, not the older action - collapsing the action into the long
    // task's tier would take the oldest detail, the action, instead
    expect(releasedAfterJitter().map((event) => event.type)).toContain(RumEventType.ACTION)
  })

  it('drops a single event larger than the whole budget instead of evicting the minute for it', () => {
    const view = collect(RumEventType.VIEW)
    const resource = collect(RumEventType.RESOURCE)
    // one action whose context alone exceeds the budget: it can never be part of a released buffer,
    // so holding it would evict the history to make room it will never fit into
    collect(RumEventType.ACTION, { context: { blob: 'x'.repeat(WITHHELD_BUFFER_BYTES_LIMIT + 1) } })

    sessionManager.setSessionHasError()
    const error = collect(RumEventType.ERROR)

    const released = releasedAfterJitter()
    expect(released).toContain(view)
    expect(released).toContain(resource)
    expect(released).toContain(error)
    expect(released.some((event) => event.type === RumEventType.ACTION)).toBeFalse()
  })

  it('never drops errors, however full the buffer gets', () => {
    collect(RumEventType.VIEW)
    collect(RumEventType.ERROR, { date: 1 })
    for (let i = 0; i < WITHHELD_BUFFER_EVENTS_LIMIT * 2; i++) {
      collect(RumEventType.LONG_TASK)
    }

    sessionManager.setSessionHasError()
    collect(RumEventType.ERROR, { date: 2 })

    const errors = releasedAfterJitter().filter((event) => event.type === RumEventType.ERROR)
    expect(errors.some((event) => event.date === 1)).toBeTrue()
  })

  it('gives up the newest error rather than the first one when only errors are left', () => {
    collect(RumEventType.VIEW)
    for (let i = 0; i < WITHHELD_BUFFER_EVENTS_LIMIT + 20; i++) {
      collect(RumEventType.ERROR, { date: i })
    }

    sessionManager.setSessionHasError()
    collect(RumEventType.ERROR, { date: 9999 })

    const dates = releasedAfterJitter()
      .filter((event) => event.type === RumEventType.ERROR)
      .map((event) => event.date)
    // the first error - the one the session is about - survives
    expect(dates).toContain(0)
  })

  it('releases every detail alongside the view it hangs from', () => {
    // the backend builds the session row out of view events, so a detail without its view would be
    // unreachable however the view came to be missing
    for (let i = 0; i < 60; i++) {
      collect(RumEventType.VIEW, { view: { id: `view-${i}` } })
      collect(RumEventType.RESOURCE, { view: { id: `view-${i}` } })
    }

    sessionManager.setSessionHasError()
    collect(RumEventType.ERROR, { view: { id: 'view-59' } })

    const released = releasedAfterJitter()
    const releasedViewIds = new Set(
      released.filter((event) => event.type === RumEventType.VIEW).map((event) => event.view.id)
    )
    released
      .filter((event) => event.type !== RumEventType.VIEW)
      .forEach((event) => expect(releasedViewIds.has(event.view.id)).toBeTrue())
  })

  it('lets a view go once none of its detail is left inside the window', () => {
    collect(RumEventType.VIEW, { view: { id: 'old-view' } })
    collect(RumEventType.RESOURCE, { view: { id: 'old-view' } })
    clock.tick(WITHHELD_BUFFER_DURATION + ONE_SECOND)
    collect(RumEventType.VIEW, { view: { id: 'current-view' } })

    sessionManager.setSessionHasError()
    collect(RumEventType.ERROR, { view: { id: 'current-view' } })

    const releasedViewIds = releasedAfterJitter()
      .filter((event) => event.type === RumEventType.VIEW)
      .map((event) => event.view.id)
    expect(releasedViewIds).not.toContain('old-view')
    expect(releasedViewIds).toContain('current-view')
  })

  it('drops a straggler of a session whose buffer was already thrown away', () => {
    collect(RumEventType.VIEW, { session: { id: 'session-id' } })
    collect(RumEventType.RESOURCE, { session: { id: 'session-id' } })

    lifeCycle.notify(LifeCycleEventType.SESSION_EXPIRED)
    sessionManager.setNotTracked()

    // a request that started before the session ended completes after it, still carrying its id -
    // uploading it would store the very session the withholding was there to avoid
    collect(RumEventType.RESOURCE, { session: { id: 'session-id' } })

    expect(releasedAfterJitter().length).toBe(0)
  })

  it('does not let a straggler of the previous session ride the new one buffer', () => {
    sessionManager.setId('session-1')
    collect(RumEventType.VIEW, { session: { id: 'session-1' } })
    collect(RumEventType.RESOURCE, { session: { id: 'session-1' } })

    lifeCycle.notify(LifeCycleEventType.SESSION_EXPIRED)
    sessionManager.setId('session-2')

    collect(RumEventType.RESOURCE, { session: { id: 'session-1' } })
    collect(RumEventType.VIEW, { session: { id: 'session-2' } })

    sessionManager.setSessionHasError()
    collect(RumEventType.ERROR, { session: { id: 'session-2' } })

    const releasedSessionIds = releasedAfterJitter().map((event) => (event.session as Context).id)
    expect(releasedSessionIds).toEqual(['session-2', 'session-2'])
  })

  it('keeps the minute before the error when the release timer is held back', () => {
    collect(RumEventType.VIEW)
    collect(RumEventType.RESOURCE, { date: 111 })

    sessionManager.setSessionHasError()
    collect(RumEventType.ERROR)

    // a backgrounded tab clamps timers to about once a minute, so the release runs long after it
    // was scheduled - the window it releases has to be the one around the error, not around now
    clock.setDate(new Date(Date.now() + WITHHELD_BUFFER_DURATION + ONE_SECOND))
    clock.tick(WITHHELD_BUFFER_RELEASE_MAX_DELAY)

    expect(forwarded.map((event) => event.date)).toContain(111)
  })

  it('still drops a straggler of a session discarded several renewals ago', () => {
    sessionManager.setId('session-1')
    collect(RumEventType.VIEW, { session: { id: 'session-1' } })
    lifeCycle.notify(LifeCycleEventType.SESSION_EXPIRED)

    sessionManager.setId('session-2')
    collect(RumEventType.VIEW, { session: { id: 'session-2' } })
    lifeCycle.notify(LifeCycleEventType.SESSION_EXPIRED)

    sessionManager.setId('session-3')
    collect(RumEventType.VIEW, { session: { id: 'session-3' } })

    // a request that outlived two withheld sessions finally completes
    collect(RumEventType.RESOURCE, { session: { id: 'session-1' } })

    sessionManager.setSessionHasError()
    collect(RumEventType.ERROR, { session: { id: 'session-3' } })

    const releasedSessionIds = releasedAfterJitter().map((event) => (event.session as Context).id)
    expect(releasedSessionIds).toEqual(['session-3', 'session-3'])
  })

  it('drops the withheld buffer but keeps uploading a session an older bundle rewrote under the same id', () => {
    const view = collect(RumEventType.VIEW, { session: { id: 'session-id' }, date: 1 })
    const resource = collect(RumEventType.RESOURCE, { session: { id: 'session-id' }, date: 2 })

    // an older SDK sharing the same session store does not know this tracking type and redraws it,
    // keeping the id: the session stops withholding, but it never reported an error
    sessionManager.setTrackedWithoutSessionReplay()
    const resourceAfter = collect(RumEventType.RESOURCE, { session: { id: 'session-id' }, date: 3 })
    const laterResource = collect(RumEventType.RESOURCE, { session: { id: 'session-id' }, date: 4 })

    const released = releasedAfterJitter()
    // what was withheld never earned release and is dropped...
    expect(released).not.toContain(view)
    expect(released).not.toContain(resource)
    // ...but the session is not gone, so its id is not blacklisted and its events go on uploading as
    // the plain session it now is - both the one that triggered the discard and the ones after it,
    // rather than being dropped for the rest of the session
    expect(released).toContain(resourceAfter)
    expect(released).toContain(laterResource)
  })

  it('does not blacklist a session an older bundle rewrote under the same id when the expiry arrives first', () => {
    collect(RumEventType.VIEW, { session: { id: 'session-id' }, date: 1 })
    collect(RumEventType.RESOURCE, { session: { id: 'session-id' }, date: 2 })

    // The store poll notices the foreign rewrite before any event of the plain session arrives:
    // the session expires with nothing tracked anymore, which discards the buffer and blacklists
    // its id...
    sessionManager.setNotTracked()
    lifeCycle.notify(LifeCycleEventType.SESSION_EXPIRED)

    // ...and the store then renews it under the SAME id, as the plain session the older bundle
    // redrew it into
    sessionManager.setTrackedWithoutSessionReplay()
    const resourceAfter = collect(RumEventType.RESOURCE, { session: { id: 'session-id' }, date: 3 })

    // The id is blacklisted, but the session wearing it is live and the backend goes on storing
    // it: its events must not be dropped for the rest of the session.
    expect(forwarded).toEqual([resourceAfter])
  })

  it('releases the views oldest first, since a session is built out of the first one to arrive', () => {
    collect(RumEventType.VIEW, { date: 1000, view: { id: 'view-1' } })
    collect(RumEventType.RESOURCE, { view: { id: 'view-1' } })
    collect(RumEventType.VIEW, { date: 2000, view: { id: 'view-2' } })
    collect(RumEventType.RESOURCE, { view: { id: 'view-2' } })
    collect(RumEventType.VIEW, { date: 3000, view: { id: 'view-3' } })
    collect(RumEventType.RESOURCE, { view: { id: 'view-3' } })
    // a late update of the first view, which puts the oldest view last in the buffer
    collect(RumEventType.VIEW, { date: 1000, view: { id: 'view-1' } })

    sessionManager.setSessionHasError()
    collect(RumEventType.ERROR, { view: { id: 'view-3' } })

    const releasedViewDates = releasedAfterJitter()
      .filter((event) => event.type === RumEventType.VIEW)
      .map((event) => event.date)
    expect(releasedViewDates).toEqual([1000, 2000, 3000])
  })

  it('claims the replay a released view kept, on the view and on its events', () => {
    recordsByView = { 'view-1': 12, 'view-2': 0 }
    collect(RumEventType.VIEW, { date: 1000, view: { id: 'view-1' } })
    collect(RumEventType.RESOURCE, { view: { id: 'view-1' } })
    collect(RumEventType.VIEW, { date: 2000, view: { id: 'view-2' } })
    sessionManager.setSessionHasError()
    collect(RumEventType.ERROR, { view: { id: 'view-2' } })

    const released = releasedAfterJitter()
    const hasReplay = (type: RumEventType, viewId: string) =>
      (released.find((event) => event.type === type && event.view.id === viewId)!.session as { has_replay?: boolean })
        .has_replay

    expect(hasReplay(RumEventType.VIEW, 'view-1')).toBeTrue()
    expect(hasReplay(RumEventType.RESOURCE, 'view-1')).toBeTrue()
    // a view whose records were all dropped with their segments has no replay to offer
    expect(hasReplay(RumEventType.VIEW, 'view-2')).toBeUndefined()
    expect(hasReplay(RumEventType.ERROR, 'view-2')).toBeUndefined()
  })

  it('spreads the release over the window it computed for this session', () => {
    const delay = computeReleaseDelay('session-id')
    // the fixture itself has to have something to spread, or this proves nothing
    expect(delay).toBeGreaterThan(0)

    collect(RumEventType.VIEW)
    collect(RumEventType.RESOURCE)
    sessionManager.setSessionHasError()
    collect(RumEventType.ERROR)

    clock.tick(delay - 1)
    expect(forwarded.length).toBe(0)

    clock.tick(1)
    expect(forwarded.length).toBeGreaterThan(0)
  })

  it('gives up detail once the bytes budget is spent, not only once the count is', () => {
    const bulk = 'x'.repeat(8000)
    collect(RumEventType.VIEW)
    const heldCount = Math.ceil(WITHHELD_BUFFER_BYTES_LIMIT / 8000) + 2
    for (let i = 0; i < heldCount; i++) {
      collect(RumEventType.LONG_TASK, { date: i + 1, context: { bulk } })
    }

    sessionManager.setSessionHasError()
    collect(RumEventType.ERROR)

    const releasedLongTasks = releasedAfterJitter().filter((event) => event.type === RumEventType.LONG_TASK)
    expect(releasedLongTasks.length).toBeLessThan(heldCount)
  })

  it('gives up requests that succeeded before those that failed', () => {
    collect(RumEventType.VIEW)
    collect(RumEventType.RESOURCE, { resource: { status_code: 500 }, date: 500 })
    collect(RumEventType.RESOURCE, { resource: { status_code: 0 }, date: 1 })
    for (let i = 0; i < WITHHELD_BUFFER_EVENTS_LIMIT; i++) {
      collect(RumEventType.RESOURCE, { date: 200 })
    }

    sessionManager.setSessionHasError()
    collect(RumEventType.ERROR)

    const releasedDates = releasedAfterJitter().map((event) => event.date)
    expect(releasedDates).toContain(500)
    expect(releasedDates).toContain(1)
    expect(releasedDates.filter((date) => date === 200).length).toBeLessThan(WITHHELD_BUFFER_EVENTS_LIMIT)
  })

  it('keeps no more views than its limit, however many the page goes through', () => {
    const viewCount = WITHHELD_BUFFER_VIEWS_LIMIT + 10
    for (let i = 0; i < viewCount; i++) {
      collect(RumEventType.VIEW, { date: i + 1, view: { id: `view-${i}` } })
      collect(RumEventType.RESOURCE, { view: { id: `view-${i}` } })
    }

    sessionManager.setSessionHasError()
    collect(RumEventType.ERROR, { view: { id: `view-${viewCount - 1}` } })

    const releasedViews = releasedAfterJitter().filter((event) => event.type === RumEventType.VIEW)
    expect(releasedViews.length).toBe(WITHHELD_BUFFER_VIEWS_LIMIT)
  })

  it('drops what has aged out even when the release comes from the page going', () => {
    collect(RumEventType.VIEW)
    collect(RumEventType.RESOURCE, { date: 111 })
    // another tab marked the session; this one collects nothing further before the page goes
    clock.tick(WITHHELD_BUFFER_DURATION + ONE_SECOND)
    sessionManager.setSessionHasError()

    lifeCycle.notify(LifeCycleEventType.PAGE_MAY_EXIT, { reason: PageExitReason.UNLOADING })

    expect(forwarded.map((event) => event.date)).not.toContain(111)
  })

  it('forwards a straggler of a session that was never withholding', () => {
    sessionManager.setId('session-2')
    collect(RumEventType.VIEW, { session: { id: 'session-2' } })

    // a request of an earlier, plainly sampled session completes now: it was never withheld from
    // anyone, and dropping it would lose an event of a session that is already stored
    collect(RumEventType.RESOURCE, { session: { id: 'session-1' } })

    expect(forwarded.map((event) => (event.session as Context).id)).toEqual(['session-1'])
  })

  it('sends a release that is still waiting on jitter when the session ends', () => {
    collect(RumEventType.VIEW)
    collect(RumEventType.RESOURCE)
    sessionManager.setSessionHasError()
    collect(RumEventType.ERROR)
    expect(forwarded.length).toBe(0)

    lifeCycle.notify(LifeCycleEventType.SESSION_EXPIRED)

    expect(forwarded.map((event) => event.type)).toEqual([RumEventType.VIEW, RumEventType.ERROR, RumEventType.RESOURCE])
  })

  it('discards an unreleased buffer when stopping', () => {
    collect(RumEventType.VIEW)
    collect(RumEventType.RESOURCE)

    stopBuffer()
    clock.tick(WITHHELD_BUFFER_RELEASE_MAX_DELAY)

    expect(forwarded.length).toBe(0)
  })

  it('keeps the view an error hangs from even when the view cap has to evict one', () => {
    const last = WITHHELD_BUFFER_VIEWS_LIMIT - 1
    // a page that has been through exactly as many views as the buffer will hold
    for (let i = 0; i <= last; i++) {
      collect(RumEventType.VIEW, { date: i + 1, view: { id: `view-${i}` } })
      collect(RumEventType.RESOURCE, { view: { id: `view-${i}` } })
    }
    // every earlier view is updated late, which moves each of them behind the current one - so the
    // view in progress ends up the oldest entry, and the cap takes from the oldest
    for (let i = 0; i < last; i++) {
      collect(RumEventType.VIEW, { date: i + 1, view: { id: `view-${i}` } })
    }
    // one more late update, for a view old enough to have been dropped already, tips it over the cap
    collect(RumEventType.VIEW, { date: 1, view: { id: 'long-gone-view' } })

    sessionManager.setSessionHasError()
    collect(RumEventType.ERROR, { view: { id: `view-${last}` } })

    expect(releasedAfterJitter().map((event) => event.type)).toContain(RumEventType.ERROR)
  })

  it('keeps the view an error hangs from when a view that already ended is updated late', () => {
    collect(RumEventType.VIEW, { date: 1000, view: { id: 'first-view' } })
    collect(RumEventType.VIEW, { date: 2000, view: { id: 'second-view' } })
    // nothing happens in the second view for longer than the window
    clock.tick(WITHHELD_BUFFER_DURATION + ONE_SECOND)
    // a late update of the view that already ended: it carries that view's start date, so it must
    // not become current again - otherwise the view the error hangs from is the one pruned away
    collect(RumEventType.VIEW, { date: 1000, view: { id: 'first-view' } })

    sessionManager.setSessionHasError()
    collect(RumEventType.ERROR, { view: { id: 'second-view' } })

    expect(releasedAfterJitter().map((event) => event.type)).toContain(RumEventType.ERROR)
  })
})

describe('computeReleaseDelay', () => {
  function randomSessionId() {
    const hex = '0123456789abcdef'
    let id = ''
    for (let i = 0; i < 36; i++) {
      id += i === 8 || i === 13 || i === 18 || i === 23 ? '-' : hex[Math.floor(Math.random() * 16)]
    }
    return id
  }

  it('is stable for a given session', () => {
    const id = randomSessionId()

    expect(computeReleaseDelay(id)).toBe(computeReleaseDelay(id))
  })

  it('stays within the release window', () => {
    for (let i = 0; i < 1000; i++) {
      const delay = computeReleaseDelay(randomSessionId())
      expect(delay).toBeGreaterThanOrEqual(0)
      expect(delay).toBeLessThan(WITHHELD_BUFFER_RELEASE_MAX_DELAY)
    }
  })

  it('spreads sessions across the window rather than bunching them up', () => {
    // session ids are same-length strings over one small alphabet, so a running sum of their
    // character codes lands nearly all of them within a few hundred ms of each other - which delays
    // the herd instead of spreading it
    const bucketCount = 10
    const buckets = new Array<number>(bucketCount).fill(0)
    const samples = 10000
    for (let i = 0; i < samples; i++) {
      const bucket = Math.floor(
        (computeReleaseDelay(randomSessionId()) / WITHHELD_BUFFER_RELEASE_MAX_DELAY) * bucketCount
      )
      buckets[bucket] += 1
    }

    buckets.forEach((count) => {
      // a flat spread puts 10% in each; allow a wide margin and still catch bunching
      expect(count / samples).toBeGreaterThan(0.05)
      expect(count / samples).toBeLessThan(0.2)
    })
  })
})
