import { registerCleanupTask } from '@flashcatcloud/browser-core/test'
import { TrackingConsent, createTrackingConsentState } from '@flashcatcloud/browser-core'
import type { Payload, TrackingConsentState } from '@flashcatcloud/browser-core'
import type { RumConfiguration } from '../domain/configuration'
import type { ExitMarker, QueuedPayloadRecord, UnsentRecord } from './unsentEventsMirror'
import {
  DB_VERSION,
  EXIT_MARKER_PREFIX,
  QUEUED_PAYLOADS_STORE,
  RECOVERED_REQUEST_MAX_BYTES,
  groupRecovery,
  MAX_RECOVERED_PER_START,
  MAX_SEND_ATTEMPTS,
  MIRROR_MAX_BYTES,
  ORPHAN_DELAY,
  RECOVERED_MAX_AGE,
  UNSENT_EVENTS_DB,
  UNSENT_EVENTS_STORE,
  fingerprint,
  keepNewest,
  startUnsentEventsMirror,
} from './unsentEventsMirror'

const ev = (type: string, session = 's1') => `{"type":"${type}","session":{"id":"${session}"}}`

describe('startUnsentEventsMirror', () => {
  let fetchSpy: jasmine.Spy
  const configuration = {
    applicationId: 'app',
    rumEndpointBuilder: {
      build: (_api: string, payload: Payload) => `https://intake.test/api/v2/rum?recovered=${!!payload.recovered}`,
    },
  } as unknown as RumConfiguration

  function idb<T>(request: IDBRequest<T>) {
    return new Promise<T>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error as Error)
    })
  }

  function openDb() {
    const request = indexedDB.open(UNSENT_EVENTS_DB, DB_VERSION)
    request.onupgradeneeded = () => {
      request.result.createObjectStore(UNSENT_EVENTS_STORE, { keyPath: 'pageId' })
      request.result.createObjectStore(QUEUED_PAYLOADS_STORE, { keyPath: ['pageId', 'id'] })
    }
    return idb(request)
  }

  async function putQueued(...payloads: QueuedPayloadRecord[]) {
    const db = await openDb()
    const transaction = db.transaction(QUEUED_PAYLOADS_STORE, 'readwrite')
    payloads.forEach((payload) => transaction.objectStore(QUEUED_PAYLOADS_STORE).put(payload))
    await new Promise((resolve) => (transaction.oncomplete = resolve))
    db.close()
  }

  async function readQueued() {
    const db = await openDb()
    const payloads = await idb(db.transaction(QUEUED_PAYLOADS_STORE).objectStore(QUEUED_PAYLOADS_STORE).getAll())
    db.close()
    return payloads as QueuedPayloadRecord[]
  }

  function sentBodies() {
    return fetchSpy.calls.allArgs().map((args) => (args as [string, RequestInit])[1].body as string)
  }

  async function putRecords(...records: UnsentRecord[]) {
    const db = await openDb()
    const transaction = db.transaction(UNSENT_EVENTS_STORE, 'readwrite')
    records.forEach((record) => transaction.objectStore(UNSENT_EVENTS_STORE).put(record))
    await new Promise((resolve) => (transaction.oncomplete = resolve))
    db.close()
  }

  async function readRecords() {
    const db = await openDb()
    const records = await idb(db.transaction(UNSENT_EVENTS_STORE).objectStore(UNSENT_EVENTS_STORE).getAll())
    db.close()
    return records as UnsentRecord[]
  }

  async function waitFor(condition: () => Promise<boolean> | boolean, timeout = 4000) {
    const start = Date.now()
    while (!(await condition())) {
      if (Date.now() - start > timeout) {
        throw new Error('condition not met')
      }
      await new Promise((resolve) => window.setTimeout(resolve, 50))
    }
  }

  function start(consent: TrackingConsentState = createTrackingConsentState(TrackingConsent.GRANTED)) {
    const mirror = startUnsentEventsMirror(configuration, consent)
    registerCleanupTask(mirror.stop)
    return mirror
  }

  function orphan(overrides: Partial<UnsentRecord> = {}): UnsentRecord {
    const now = Date.now()
    return {
      pageId: 'dead-page',
      applicationId: 'app',
      messages: [ev('action'), ev('view')],
      updatedAt: now - ORPHAN_DELAY - 1000,
      ...overrides,
    }
  }

  function exitMarkerKeys() {
    return Object.keys(localStorage).filter((key) => key.startsWith(EXIT_MARKER_PREFIX))
  }

  function putExitMarker(pageId: string, marker: ExitMarker) {
    localStorage.setItem(EXIT_MARKER_PREFIX + pageId, JSON.stringify(marker))
  }

  beforeEach(async () => {
    await idb(indexedDB.deleteDatabase(UNSENT_EVENTS_DB))
    exitMarkerKeys().forEach((key) => localStorage.removeItem(key))
    fetchSpy = spyOn(window, 'fetch').and.callFake(() => Promise.resolve(new Response(null, { status: 202 })))
    registerCleanupTask(() => {
      indexedDB.deleteDatabase(UNSENT_EVENTS_DB)
      exitMarkerKeys().forEach((key) => localStorage.removeItem(key))
    })
  })

  it('keeps a copy of the unsent messages', async () => {
    const before = Date.now()
    start().onPendingChange({ unsent: ['a', 'b'], queued: [], leaving: false })

    await waitFor(async () => (await readRecords()).length === 1)
    const [record] = await readRecords()
    expect(record.messages).toEqual(['a', 'b'])
    expect(record.applicationId).toBe('app')
    expect(record.updatedAt).toBeGreaterThanOrEqual(before)
  })

  it('keeps no part of a message too big to keep', async () => {
    const mirror = start()
    mirror.onPendingChange({ unsent: ['a'], queued: [], leaving: false })
    await waitFor(async () => (await readRecords()).length === 1)

    mirror.onPendingChange({ unsent: ['a', 'x'.repeat(MIRROR_MAX_BYTES + 1)], queued: [], leaving: false })

    await waitFor(async () => (await readRecords())[0].messages.length === 0, 3000)
  })

  it('writes a queued payload once, and removes it when the intake has it', async () => {
    const mirror = start()
    mirror.onPendingChange({ unsent: ['b'], queued: [{ id: 1, messages: ['q1'] }], leaving: false })
    await waitFor(async () => (await readQueued()).length === 1)
    expect((await readQueued())[0].messages).toEqual(['q1'])

    mirror.onPendingChange({ unsent: ['b', 'c'], queued: [{ id: 1, messages: ['q1'] }], leaving: false })
    mirror.onPendingChange({ unsent: ['b', 'c'], queued: [], leaving: false })

    await waitFor(async () => (await readQueued()).length === 0)
    expect((await readRecords()).length).toBe(1)
  })

  it('removes its record when leaving with nothing at risk', async () => {
    const mirror = start()
    mirror.onPendingChange({ unsent: ['a'], queued: [], leaving: false })
    await waitFor(async () => (await readRecords()).length === 1)

    mirror.onPendingChange({ unsent: [], queued: [], leaving: true })

    await waitFor(async () => (await readRecords()).length === 0)
  })

  it('writes its record at once when leaving with payloads still at risk', async () => {
    const mirror = start()
    mirror.onPendingChange({ unsent: ['in-flight'], queued: [], leaving: false })
    await waitFor(async () => (await readRecords()).length === 1)

    // Within the one-second write interval: only the leaving path writes this soon.
    mirror.onPendingChange({ unsent: ['in-flight', 'plain'], queued: [], leaving: true })

    await waitFor(async () => (await readRecords())[0].messages.length === 2, 500)
  })

  it('keeps its record as a heartbeat while it holds only queued payloads', async () => {
    const mirror = start()
    mirror.onPendingChange({ unsent: [], queued: [{ id: 1, messages: ['q1'] }], leaving: false })

    await waitFor(async () => (await readRecords()).length === 1)
    expect((await readRecords())[0].messages).toEqual([])
  })

  it("sends a dead page's queued payloads before its batch, then removes them", async () => {
    await putRecords(orphan())
    await putQueued(
      { pageId: 'dead-page', id: 2, messages: [ev('q2')] },
      { pageId: 'dead-page', id: 1, messages: [ev('q1')] }
    )

    start()

    await waitFor(async () => (await readRecords()).length === 0 && (await readQueued()).length === 0)
    expect(sentBodies()).toEqual([[ev('q1'), ev('q2'), ev('action'), ev('view')].join('\n')])
  })

  it('splits a big recovery into requests, and stops at the first one that fails', async () => {
    const big = `{"session":{"id":"s1"},"pad":"${'x'.repeat(RECOVERED_REQUEST_MAX_BYTES / 2)}"}`
    await putRecords(orphan())
    await putQueued(
      { pageId: 'dead-page', id: 1, messages: [big] },
      { pageId: 'dead-page', id: 2, messages: [big] },
      { pageId: 'dead-page', id: 3, messages: [big] }
    )
    fetchSpy.and.returnValues(
      Promise.resolve(new Response(null, { status: 202 })),
      Promise.resolve(new Response(null, { status: 503 }))
    )

    start()

    await waitFor(() => fetchSpy.calls.count() === 2)
    await waitFor(async () => (await readQueued()).length === 2)
    expect((await readQueued()).map((payload) => payload.id)).toEqual([2, 3])
    expect((await readRecords()).length).toBe(1)
  })

  it('does not count a metered recovery as an attempt', async () => {
    fetchSpy.and.callFake(() => Promise.resolve(new Response(null, { status: 429 })))
    await putRecords(orphan({ attempts: MAX_SEND_ATTEMPTS - 1 }))

    start()

    await waitFor(() => fetchSpy.calls.count() === 1)
    await waitFor(async () => (await readRecords())[0].attempts === MAX_SEND_ATTEMPTS - 1)
    expect((await readRecords())[0].claimedAt).toBeDefined('the claim stays as a cool-down')
  })

  it('sends events without a session apart from nothing, and one session per request', async () => {
    await putRecords(orphan({ messages: [ev('view', 's2')] }))
    await putQueued(
      { pageId: 'dead-page', id: 1, messages: ['{"type":"telemetry"}'] },
      { pageId: 'dead-page', id: 2, messages: [ev('action', 's1'), '{"type":"telemetry"}', ev('action', 's2')] }
    )

    start()

    await waitFor(async () => (await readRecords()).length === 0 && (await readQueued()).length === 0)
    expect(sentBodies()).toEqual([ev('action', 's1'), [ev('action', 's2'), ev('view', 's2')].join('\n')])
  })

  it('leaves the record of a page that turns out to be alive', async () => {
    await putRecords(orphan())
    let respond: (response: Response) => void = () => undefined
    fetchSpy.and.callFake(() => new Promise<Response>((resolve) => (respond = resolve)))

    start()
    await waitFor(() => fetchSpy.calls.count() === 1)
    const [claimed] = await readRecords()
    await putRecords({ ...claimed, messages: [ev('later')], updatedAt: Date.now() })
    respond(new Response(null, { status: 202 }))

    await new Promise((resolve) => window.setTimeout(resolve, 300))
    expect((await readRecords())[0].messages).toEqual([ev('later')])
  })

  it('upgrades a database an earlier version created', async () => {
    const request = indexedDB.open(UNSENT_EVENTS_DB, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(UNSENT_EVENTS_STORE, { keyPath: 'pageId' })
    const old = await idb(request)
    const transaction = old.transaction(UNSENT_EVENTS_STORE, 'readwrite')
    transaction.objectStore(UNSENT_EVENTS_STORE).put(orphan())
    await new Promise((resolve) => (transaction.oncomplete = resolve))
    old.close()

    start()

    await waitFor(() => fetchSpy.calls.count() === 1)
  })

  it('keeps the claim another page holds on its copy', async () => {
    const mirror = start()
    mirror.onPendingChange({ unsent: ['a'], queued: [], leaving: false })
    await waitFor(async () => (await readRecords()).length === 1)
    const [own] = await readRecords()
    const claimedAt = Date.now()
    await putRecords({ ...own, claimedBy: 'other-page', claimedAt })

    mirror.onPendingChange({ unsent: ['a', 'b'], queued: [], leaving: false })

    await waitFor(async () => (await readRecords())[0].messages.length === 2, 3000)
    const [record] = await readRecords()
    expect(record.claimedBy).toBe('other-page')
    expect(record.claimedAt).toBe(claimedAt)
  })

  it('removes the copy once the messages are handed to the request', async () => {
    const mirror = start()
    mirror.onPendingChange({ unsent: ['a'], queued: [], leaving: false })
    await waitFor(async () => (await readRecords()).length === 1)

    mirror.onPendingChange({ unsent: [], queued: [], leaving: false })

    await waitFor(async () => (await readRecords()).length === 0)
  })

  it('sends the copy a dead page left, tagged as recovered, then removes it', async () => {
    await putRecords(orphan())

    start()

    await waitFor(() => fetchSpy.calls.count() === 1)
    const [url, init] = fetchSpy.calls.mostRecent().args as [string, RequestInit]
    expect(url).toContain('recovered=true')
    expect(init.body).toBe(`${ev('action')}\n${ev('view')}`)
    await waitFor(async () => (await readRecords()).length === 0)
  })

  it('leaves copies that may still belong to a live page, and other applications', async () => {
    await putRecords(
      orphan({ pageId: 'recent', updatedAt: Date.now() - 1000 }),
      orphan({ pageId: 'other-app', applicationId: 'other' })
    )

    start()
    await new Promise((resolve) => window.setTimeout(resolve, 500))

    expect(fetchSpy).not.toHaveBeenCalled()
    expect((await readRecords()).map((record) => record.pageId).sort()).toEqual(['other-app', 'recent'])
  })

  it('sends a copy once when several pages start together', async () => {
    await putRecords(orphan())

    start()
    start()

    await waitFor(async () => (await readRecords()).length === 0)
    await new Promise((resolve) => window.setTimeout(resolve, 300))
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('keeps the copy for a later page when sending fails', async () => {
    fetchSpy.and.callFake(() => Promise.resolve(new Response(null, { status: 500 })))
    await putRecords(orphan())

    start()

    await waitFor(() => fetchSpy.calls.count() === 1)
    await new Promise((resolve) => window.setTimeout(resolve, 300))
    const [record] = await readRecords()
    expect(record.claimedAt).toBeDefined()
  })

  it('drops a copy the intake rejects', async () => {
    fetchSpy.and.callFake(() => Promise.resolve(new Response(null, { status: 400 })))
    await putRecords(orphan())

    start()

    await waitFor(async () => (await readRecords()).length === 0)
  })

  it('gives a copy up after its last attempt fails', async () => {
    fetchSpy.and.callFake(() => Promise.reject(new TypeError('network')))
    await putRecords(orphan({ attempts: MAX_SEND_ATTEMPTS - 1 }))

    start()

    await waitFor(async () => (await readRecords()).length === 0)
  })

  it('sends a bounded number of copies per start', async () => {
    const records = []
    for (let i = 0; i < MAX_RECOVERED_PER_START + 2; i++) {
      records.push(orphan({ pageId: `dead-${i}` }))
    }
    await putRecords(...records)

    start()

    await waitFor(async () => (await readRecords()).length === 2)
    expect(fetchSpy).toHaveBeenCalledTimes(MAX_RECOVERED_PER_START)
  })

  it("deletes the application's copies when tracking consent is withdrawn", async () => {
    await putRecords(
      orphan({ pageId: 'recent', updatedAt: Date.now() - 1000 }),
      orphan({ pageId: 'other-app', applicationId: 'other' })
    )
    const consent = createTrackingConsentState(TrackingConsent.GRANTED)
    const mirror = start(consent)
    mirror.onPendingChange({ unsent: ['a'], queued: [], leaving: false })
    await waitFor(async () => (await readRecords()).length === 3)

    consent.update(TrackingConsent.NOT_GRANTED)

    await waitFor(async () => (await readRecords()).length === 1)
    expect((await readRecords())[0].pageId).toBe('other-app')
    mirror.onPendingChange({ unsent: ['a', 'b'], queued: [], leaving: false })
    await new Promise((resolve) => window.setTimeout(resolve, 1500))
    expect((await readRecords()).length).toBe(1)
  })

  it('marks on an exit flush what is still unsent, synchronously', async () => {
    const mirror = start()
    mirror.onPendingChange({ unsent: ['a'], queued: [], leaving: false })
    await waitFor(async () => (await readRecords()).length === 1)

    mirror.onPendingChange({ unsent: ['b'], queued: [{ id: 3, messages: ['q'] }], leaving: false, exit: true })

    const keys = exitMarkerKeys()
    expect(keys.length).toBe(1)
    const marker = JSON.parse(localStorage.getItem(keys[0])!) as ExitMarker
    expect(marker.unsent).toEqual([fingerprint('b'), fingerprint('q')])
    expect(marker.queued).toEqual([3])
  })

  it('does not mark a change that is not an exit flush', async () => {
    const mirror = start()
    mirror.onPendingChange({ unsent: ['a'], queued: [], leaving: false })
    await waitFor(async () => (await readRecords()).length === 1)

    mirror.onPendingChange({ unsent: ['b'], queued: [], leaving: false })

    expect(exitMarkerKeys()).toEqual([])
  })

  it('recovers only what the exit marker lists, then removes the marker', async () => {
    const record = orphan({ messages: [ev('action'), ev('resource'), ev('view')] })
    await putRecords(record)
    await putQueued(
      { pageId: 'dead-page', id: 1, messages: [ev('error')], seq: 1 },
      { pageId: 'dead-page', id: 2, messages: [ev('long_task')], seq: 2 }
    )
    putExitMarker('dead-page', { seq: 3, unsent: [fingerprint(ev('view')), fingerprint(ev('long_task'))], queued: [2] })

    start()

    await waitFor(async () => (await readRecords()).length === 0)
    expect(sentBodies()).toEqual([`${ev('long_task')}\n${ev('view')}`])
    expect(await readQueued()).toEqual([])
    await waitFor(() => exitMarkerKeys().length === 0)
  })

  it('recovers from the record the messages of a listed queued payload that was never written', async () => {
    // Exit while the intake fails: the exit copy is queued, and the page ends before its write.
    await putRecords(orphan({ messages: [ev('action'), ev('error')] }))
    putExitMarker('dead-page', { seq: 1, unsent: [fingerprint(ev('error'))], queued: [7] })

    start()

    await waitFor(async () => (await readRecords()).length === 0)
    expect(sentBodies()).toEqual([ev('error')])
  })

  it('keeps a queued payload written after the exit marker', async () => {
    // The page went on in the background after an exit flush, and a send failed before it died.
    await putRecords(orphan({ messages: [ev('view')] }))
    await putQueued({ pageId: 'dead-page', id: 9, messages: [ev('error')], seq: 4 })
    putExitMarker('dead-page', { seq: 3, unsent: [], queued: [] })

    start()

    await waitFor(async () => (await readRecords()).length === 0)
    expect(sentBodies()).toEqual([ev('error')])
  })

  it('stamps the queued payloads it writes with its sequence', async () => {
    const mirror = start()
    mirror.onPendingChange({ unsent: [], queued: [{ id: 1, messages: ['q'] }], leaving: false })

    await waitFor(async () => (await readQueued()).length === 1)
    expect((await readQueued())[0].seq).toEqual(jasmine.any(Number))
  })

  it('removes its older exit marker when a new one cannot be written', async () => {
    const mirror = start()
    mirror.onPendingChange({ unsent: ['a'], queued: [], leaving: false })
    await waitFor(async () => (await readRecords()).length === 1)
    mirror.onPendingChange({ unsent: ['a'], queued: [], leaving: false, exit: true })
    expect(exitMarkerKeys().length).toBe(1)
    spyOn(Storage.prototype, 'setItem').and.throwError('QuotaExceededError')

    mirror.onPendingChange({ unsent: ['a', 'b'], queued: [], leaving: false, exit: true })

    expect(exitMarkerKeys()).toEqual([])
  })

  it('sends once a message both the record and a listed queued payload hold', async () => {
    await putRecords(orphan({ messages: [ev('error')] }))
    await putQueued({ pageId: 'dead-page', id: 7, messages: [ev('error')] })
    putExitMarker('dead-page', { seq: 1, unsent: [fingerprint(ev('error'))], queued: [7] })

    start()

    await waitFor(async () => (await readRecords()).length === 0)
    expect(sentBodies()).toEqual([ev('error')])
  })

  it('orders its record writes after its exit marker without relying on the clock', async () => {
    const mirror = start()
    mirror.onPendingChange({ unsent: ['a'], queued: [], leaving: false })
    await waitFor(async () => (await readRecords()).length === 1)
    mirror.onPendingChange({ unsent: ['a'], queued: [], leaving: false, exit: true })
    const marker = JSON.parse(localStorage.getItem(exitMarkerKeys()[0])!) as ExitMarker

    mirror.onPendingChange({ unsent: ['a', 'b'], queued: [], leaving: false })

    await waitFor(async () => (await readRecords())[0].messages.length === 2)
    expect((await readRecords())[0].seq!).toBeGreaterThan(marker.seq)
  })

  it("removes the page's exit marker when tracking consent is withdrawn", async () => {
    const consent = createTrackingConsentState(TrackingConsent.GRANTED)
    const mirror = start(consent)
    mirror.onPendingChange({ unsent: ['a'], queued: [], leaving: false })
    await waitFor(async () => (await readRecords()).length === 1)
    mirror.onPendingChange({ unsent: ['b'], queued: [], leaving: false, exit: true })
    expect(exitMarkerKeys().length).toBe(1)

    consent.update(TrackingConsent.NOT_GRANTED)

    expect(exitMarkerKeys()).toEqual([])
  })

  it('drops a copy the exit marker shows was all delivered', async () => {
    await putRecords(orphan({ seq: 3 }))
    putExitMarker('dead-page', { seq: 3, unsent: [], queued: [] })

    start()

    await waitFor(async () => (await readRecords()).length === 0)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('recovers the whole copy when the record is newer than the exit marker', async () => {
    await putRecords(orphan({ seq: 5 }))
    putExitMarker('dead-page', { seq: 4, unsent: [], queued: [] })

    start()

    await waitFor(() => fetchSpy.calls.count() === 1)
    expect(sentBodies()).toEqual([`${ev('action')}\n${ev('view')}`])
  })

  it('removes exit markers left without a record', async () => {
    await putRecords(orphan({ pageId: 'live-page', updatedAt: Date.now() }))
    putExitMarker('gone-page', { seq: 1, unsent: [], queued: [] })
    putExitMarker('live-page', { seq: 1, unsent: [], queued: [] })

    start()

    await waitFor(() => exitMarkerKeys().length === 1)
    expect(exitMarkerKeys()).toEqual([`${EXIT_MARKER_PREFIX}live-page`])
  })

  it('drops copies too old for the intake to accept', async () => {
    await putRecords(orphan({ updatedAt: Date.now() - RECOVERED_MAX_AGE - 1000 }))

    start()

    await waitFor(async () => (await readRecords()).length === 0)
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe('groupRecovery', () => {
  const m = (session: string, pad = '') => `{"session":{"id":"${session}"}${pad}}`

  it('fills requests in order, one session each, never over the limit', () => {
    const { requests, emptyQueuedIds } = groupRecovery(
      [
        { messages: [m('a'), m('a')], queuedId: 1 },
        { messages: ['{"type":"telemetry"}'], queuedId: 2 },
        { messages: [m('a', ',"x":"xxxxxxxxxxxxxxxxxxxx"')], queuedId: 3 },
        { messages: [m('b')] },
      ],
      60
    )
    expect(requests.map((request) => [request.messages.length, request.queuedIds])).toEqual([
      [2, [1]],
      [1, [3]],
      [1, []],
    ])
    expect(emptyQueuedIds).toEqual([2])
  })
})
describe('keepNewest', () => {
  it('drops the oldest messages beyond the limit', () => {
    expect(keepNewest(['aa', 'bb', 'cc'], 4)).toEqual(['bb', 'cc'])
    expect(keepNewest(['aa', '中文'], 6)).toEqual(['中文'], 'counted in UTF-8 bytes')
    expect(keepNewest(['aa', 'bb'], MIRROR_MAX_BYTES)).toEqual(['aa', 'bb'])
    expect(keepNewest(['toolong'], 3)).toEqual([])
  })
})

describe('fingerprint', () => {
  it('tells messages apart, and gives a message the same fingerprint every time', () => {
    expect(fingerprint('{"a":1}')).toBe(fingerprint('{"a":1}'))
    expect(fingerprint('{"a":1}')).not.toBe(fingerprint('{"a":2}'))
    expect(fingerprint('')).not.toBe(fingerprint(' '))
  })
})
