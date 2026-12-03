import {
  ONE_DAY,
  ONE_KIBI_BYTE,
  ONE_MEBI_BYTE,
  ONE_MINUTE,
  ONE_SECOND,
  clearTimeout,
  computeBytesCount,
  dateNow,
  generateUUID,
  monitor,
  noop,
  setTimeout,
} from '@flashcatcloud/browser-core'
import type { PendingMessages, TimeoutId, TrackingConsentState } from '@flashcatcloud/browser-core'
import type { RumConfiguration } from '../domain/configuration'

export const UNSENT_EVENTS_DB = '_fc_rum'
export const UNSENT_EVENTS_STORE = 'unsent'
export const QUEUED_PAYLOADS_STORE = 'queued'
export const DB_VERSION = 2

/** The record is written at most this often: writing on every event costs too much CPU. */
export const MIRROR_WRITE_INTERVAL = ONE_SECOND
/** While it holds events the intake has not received, a live page rewrites its record this often. */
export const HEARTBEAT_INTERVAL = 20 * ONE_SECOND
/**
 * A record not rewritten for this long belongs to a page that died. Well above the heartbeat: the
 * timers of a long hidden tab may run only once a minute.
 */
export const ORPHAN_DELAY = 3 * ONE_MINUTE
/** A claim older than this is taken to have failed (the claiming page died too). */
export const CLAIM_TIMEOUT = ONE_MINUTE
/** Recoveries of one page's events before they are given up. */
export const MAX_SEND_ATTEMPTS = 3
/** Dead pages recovered by one page start. */
export const MAX_RECOVERED_PER_START = 10
/** Matches how late the intake accepts events. */
export const RECOVERED_MAX_AGE = ONE_DAY
/** Room for the batch being filled (16 KB by default) with margin; the oldest messages go first. */
export const MIRROR_MAX_BYTES = 64 * ONE_KIBI_BYTE
/** Payloads held in the retry queue kept per page, and their total size; the oldest go first. */
export const MAX_QUEUED_PAYLOADS = 30
export const QUEUED_MAX_BYTES = ONE_MEBI_BYTE
/** Size of one recovery request. */
export const RECOVERED_REQUEST_MAX_BYTES = 64 * ONE_KIBI_BYTE
/** localStorage key of a page's exit marker, followed by its page id. */
export const EXIT_MARKER_PREFIX = '_fc_rum_exit_'

/**
 * What a page still held when it last flushed on exit: fingerprints of its unsent messages and of the
 * messages of its queued payloads (whose writes may not have completed either), and the ids of those
 * payloads. Written synchronously, so it outlives a page ended right after. `seq` orders it with the
 * page's record writes.
 */
export interface ExitMarker {
  seq: number
  unsent: string[]
  queued: number[]
}

/** A page's record: the batch it has not handed to the request yet, and its heartbeat. */
export interface UnsentRecord {
  pageId: string
  applicationId: string
  messages: string[]
  updatedAt: number
  /** Orders the page's record writes and exit markers: a wall clock may stand still or go back. */
  seq?: number
  claimedBy?: string
  claimedAt?: number
  attempts?: number
}

/** A payload the page's request holds in its retry queue, written once. */
export interface QueuedPayloadRecord {
  pageId: string
  id: number
  messages: string[]
  /** Orders it with the page's exit markers: one queued after the last marker is not in it. */
  seq?: number
}

interface QueuedEntry {
  id: number
  messages: string[]
  bytes: number
  written: boolean
  /** Computed on the first exit flush that holds it, then reused. */
  fingerprints?: string[]
}

/**
 * FLASHCAT FORK - keeps a copy in IndexedDB of the RUM events the intake has not received from this
 * page, and sends the copies other pages left behind.
 *
 * A page that leaves normally sends its batch on its way out (pageMayExit), but the payloads waiting
 * in its retry queue (intake down, network lost) are lost with it, and a page whose renderer
 * crashes, or whose browser is killed, loses everything it holds. Two copies outlive it: the batch
 * being filled (UNSENT_EVENTS_STORE, rewritten as it changes, small), and each payload held in the
 * retry queue (QUEUED_PAYLOADS_STORE, written once, removed when the intake has it).
 *
 * The next page of the same site and application sends them, tagged `recovered` so the intake
 * accepts them late and drops what the page did manage to send. A live page rewrites its record
 * every HEARTBEAT_INTERVAL while it holds anything, so a record left alone for ORPHAN_DELAY is a
 * dead page's. Several new pages may find the same record; the one whose transaction claims it sends
 * it, with that page's queued payloads.
 *
 * IndexedDB writes are asynchronous: a page ended right after its exit flush (a closed window of an
 * embedded browser, a tab closed during a navigation) may never commit the write that drops what the
 * exit send delivered, and its copy would be sent twice. So each exit flush also writes an exit
 * marker to localStorage, synchronously: what the page still held. Recovering a record no newer than
 * the marker sends only what the marker lists.
 *
 * Only the RUM batch is mirrored, not session replay segments. Withdrawn tracking consent deletes
 * this application's copies, this page's and the ones dead pages left, and ends the mirror for this
 * page: consent granted again later is mirrored from the next page on.
 */
export function startUnsentEventsMirror(configuration: RumConfiguration, trackingConsentState: TrackingConsentState) {
  const indexedDB = getIndexedDB()
  if (!indexedDB) {
    return { onPendingChange: noop, stop: noop }
  }

  const pageId = generateUUID()
  const applicationId = configuration.applicationId
  let db: IDBDatabase | undefined
  let unsent: string[] = []
  let queued: QueuedEntry[] = []
  let lastWriteAt = 0
  let writeTimeoutId: TimeoutId | undefined
  let recordWrittenWhileLeaving = false
  let stopped = false
  let seq = 0
  // Recovery requests go one at a time, so a page start never bursts them.
  let sending: Promise<unknown> = Promise.resolve()

  const consentSubscription = trackingConsentState.observable.subscribe(() => {
    if (trackingConsentState.isGranted() || stopped) {
      return
    }
    stopped = true
    clearTimeout(writeTimeoutId)
    removeExitMarker(pageId)
    if (db) {
      deleteApplicationRecords(db, applicationId)
    }
  })

  openDatabase(indexedDB, (opened) => {
    if (stopped) {
      if (!trackingConsentState.isGranted()) {
        // Withdrawn before the database opened; the deletes run before the connection closes.
        deleteApplicationRecords(opened, applicationId)
      }
      opened.close()
      return
    }
    db = opened
    // A newer SDK upgrading the database must not wait on this page.
    opened.onversionchange = monitor(() => {
      opened.close()
      db = undefined
    })
    recoverOrphans(opened)
    syncQueued(opened)
    if (holdsAnything()) {
      // At once: the page may already be leaving and be frozen before a timer runs.
      writeNow()
      scheduleWrite(HEARTBEAT_INTERVAL)
    }
  })

  function holdsAnything() {
    return unsent.length > 0 || queued.length > 0
  }

  function onPendingChange(pending: PendingMessages) {
    if (stopped) {
      return
    }
    unsent = pending.unsent
    if (!pending.leaving) {
      recordWrittenWhileLeaving = false
    }
    const previous = queued
    queued = pending.queued.map(({ id, messages }) => {
      for (const entry of previous) {
        if (entry.id === id) {
          return entry
        }
      }
      return { id, messages, bytes: sumBytes(messages), written: false }
    })
    if (db) {
      for (const entry of previous) {
        if (entry.written && queued.indexOf(entry) < 0) {
          deleteQueuedPayload(db, pageId, entry.id)
        }
      }
      syncQueued(db)
      if (pending.exit) {
        seq += 1
        writeExitMarker(pageId, {
          seq,
          unsent: unsent
            .map(fingerprint)
            .concat(
              ...queued.map((entry) => entry.fingerprints || (entry.fingerprints = entry.messages.map(fingerprint)))
            ),
          queued: queued.map((entry) => entry.id),
        })
      }
    }

    clearTimeout(writeTimeoutId)
    writeTimeoutId = undefined
    if (!holdsAnything()) {
      // The intake has it all: nothing left to lose.
      if (db) {
        deleteRecord(db, pageId)
      }
      return
    }
    if (pending.leaving && !recordWrittenWhileLeaving && db) {
      // What is left (queued payloads, a plain fetch in flight) is kept, and the page may be frozen
      // before a timer runs: the record is written once at once, then on the usual heartbeat.
      recordWrittenWhileLeaving = true
      writeNow()
    }
    scheduleWrite()
  }

  /** Writes the newest queued payloads that fit, once each, and drops the oldest beyond. */
  function syncQueued(database: IDBDatabase) {
    let count = 0
    let bytes = 0
    for (let i = queued.length - 1; i >= 0; i--) {
      const entry = queued[i]
      if (count < MAX_QUEUED_PAYLOADS && bytes + entry.bytes <= QUEUED_MAX_BYTES) {
        count += 1
        bytes += entry.bytes
        if (!entry.written) {
          entry.written = true
          seq += 1
          putQueuedPayload(database, { pageId, id: entry.id, messages: entry.messages, seq })
        }
      } else if (entry.written) {
        entry.written = false
        deleteQueuedPayload(database, pageId, entry.id)
      }
    }
  }

  function scheduleWrite(delay = Math.max(0, lastWriteAt + MIRROR_WRITE_INTERVAL - dateNow())) {
    if (writeTimeoutId !== undefined || !db) {
      return
    }
    writeTimeoutId = setTimeout(() => {
      writeTimeoutId = undefined
      writeNow()
      scheduleWrite(HEARTBEAT_INTERVAL)
    }, delay)
  }

  function writeNow() {
    if (!db || !holdsAnything()) {
      return
    }
    lastWriteAt = dateNow()
    seq += 1
    writeOwnRecord(db, {
      pageId,
      applicationId,
      messages: keepNewest(unsent, MIRROR_MAX_BYTES),
      updatedAt: lastWriteAt,
      seq,
    })
  }

  function recoverOrphans(database: IDBDatabase) {
    readAllRecords(database, (records) => {
      if (stopped) {
        return
      }
      const now = dateNow()
      let claims = 0
      const kept: string[] = [pageId]
      for (const record of records) {
        if (!isRecord(record) || record.updatedAt < now - RECOVERED_MAX_AGE) {
          deletePage(database, record.pageId)
        } else {
          kept.push(record.pageId)
          if (claims < MAX_RECOVERED_PER_START && isClaimable(record, now)) {
            claims += 1
            claimRecord(database, record.pageId, (claimed) => {
              readQueuedPayloads(database, claimed.pageId, (payloads) => {
                sending = sending.then(() =>
                  stopped ? undefined : sendRecovered(database, ...applyExitMarker(database, claimed, payloads))
                )
              })
            })
          }
        }
      }
      // A marker matters only next to its page's record.
      removeExitMarkersExcept(kept)
    })
  }

  function isClaimable(record: UnsentRecord, now: number) {
    return (
      record.pageId !== pageId &&
      record.applicationId === applicationId &&
      record.updatedAt <= now - ORPHAN_DELAY &&
      (record.claimedAt === undefined || record.claimedAt < now - CLAIM_TIMEOUT)
    )
  }

  function claimRecord(database: IDBDatabase, id: string, callback: (record: UnsentRecord) => void) {
    try {
      // Read and claim in one transaction: of several pages starting together, one claims it.
      const transaction = database.transaction(UNSENT_EVENTS_STORE, 'readwrite')
      const store = transaction.objectStore(UNSENT_EVENTS_STORE)
      let claimed: UnsentRecord | undefined
      const request = store.get(id)
      request.onsuccess = monitor(() => {
        const record = request.result as UnsentRecord | undefined
        if (record && isRecord(record) && isClaimable(record, dateNow())) {
          claimed = { ...record, claimedBy: pageId, claimedAt: dateNow(), attempts: (record.attempts || 0) + 1 }
          store.put(claimed)
        }
      })
      transaction.oncomplete = monitor(() => {
        if (claimed) {
          callback(claimed)
        }
      })
    } catch {
      // the database is unusable: leave the copy for a later page
    }
  }

  /**
   * Sends a dead page's events in requests of up to RECOVERED_REQUEST_MAX_BYTES, oldest first (its
   * queued payloads, then its batch), each request of one session, as the intake checks the quota on
   * the first event's session; events without a session are left out. A queued payload is removed
   * once the intake has all of it, and the claim renewed; the first request that fails stops the
   * rest, left for a later page once the claim expires.
   */
  function sendRecovered(database: IDBDatabase, record: UnsentRecord, payloads: QueuedPayloadRecord[]) {
    const parts: RecoveryPart[] = payloads.map((payload) => ({ messages: payload.messages, queuedId: payload.id }))
    parts.push({ messages: record.messages })
    const { requests, emptyQueuedIds } = groupRecovery(parts, RECOVERED_REQUEST_MAX_BYTES)
    for (const id of emptyQueuedIds) {
      deleteQueuedPayload(database, record.pageId, id)
    }

    function sendFrom(index: number): Promise<void> {
      if (stopped) {
        return Promise.resolve()
      }
      if (index >= requests.length) {
        deleteClaimedRecord(database, record, pageId)
        return Promise.resolve()
      }
      return postRecovered(requests[index].messages).then(
        monitor((status: number) => {
          if (status === 429) {
            // Metered, not failed: the claim stays as a cool-down, the attempt does not count.
            updateClaimedRecord(database, record, pageId, (current) => ({
              ...current,
              attempts: Math.max(0, (current.attempts || 1) - 1),
            }))
            return
          }
          if (!isDelivered(status)) {
            if ((record.attempts || 0) >= MAX_SEND_ATTEMPTS) {
              deleteClaimedRecord(database, record, pageId, true)
            }
            return
          }
          for (const id of requests[index].queuedIds) {
            deleteQueuedPayload(database, record.pageId, id)
          }
          updateClaimedRecord(database, record, pageId, (current) => ({ ...current, claimedAt: dateNow() }))
          return sendFrom(index + 1)
        })
      )
    }
    return sendFrom(0)
  }

  function postRecovered(messages: string[]): Promise<number> {
    const data = messages.join('\n')
    const url = configuration.rumEndpointBuilder.build('fetch', {
      data,
      bytesCount: computeBytesCount(data),
      recovered: true,
    })
    return fetch(url, { method: 'POST', body: data, mode: 'cors' }).then(
      (response) => response.status,
      () => 0
    )
  }

  return {
    onPendingChange,
    stop: () => {
      stopped = true
      consentSubscription.unsubscribe()
      clearTimeout(writeTimeoutId)
      if (db) {
        db.close()
      }
    },
  }
}

interface RecoveryPart {
  messages: string[]
  queuedId?: number
}

/** The newest messages that fit in maxBytes (UTF-8), oldest first. */
export function keepNewest(messages: string[], maxBytes: number) {
  let total = 0
  let start = messages.length
  while (start > 0) {
    const bytes = computeBytesCount(messages[start - 1])
    if (total + bytes > maxBytes) {
      break
    }
    start -= 1
    total += bytes
  }
  return messages.slice(start)
}

/**
 * Groups parts into requests of up to maxBytes, in order, starting a new one when the session changes
 * (a single event bigger than maxBytes goes alone). Events without a session id (telemetry) are left
 * out. A request lists the queued payloads it completes; emptyQueuedIds are those left with nothing.
 */
export function groupRecovery(parts: RecoveryPart[], maxBytes: number) {
  const requests: Array<{ messages: string[]; queuedIds: number[]; bytes: number; sessionId: string }> = []
  const emptyQueuedIds: number[] = []
  for (const part of parts) {
    let last: (typeof requests)[number] | undefined
    for (const message of part.messages) {
      const sessionId = sessionIdOf(message)
      if (!sessionId) {
        continue
      }
      const bytes = computeBytesCount(message) + 1
      last = requests[requests.length - 1]
      if (!last || last.sessionId !== sessionId || last.bytes + bytes > maxBytes) {
        last = { messages: [], queuedIds: [], bytes: 0, sessionId }
        requests.push(last)
      }
      last.messages.push(message)
      last.bytes += bytes
    }
    if (part.queuedId !== undefined) {
      if (last) {
        last.queuedIds.push(part.queuedId)
      } else {
        emptyQueuedIds.push(part.queuedId)
      }
    }
  }
  return { requests, emptyQueuedIds }
}

function sessionIdOf(message: string): string | undefined {
  try {
    const event = JSON.parse(message) as { session?: { id?: unknown } }
    return event.session && typeof event.session.id === 'string' ? event.session.id : undefined
  } catch {
    return undefined
  }
}

function sumBytes(messages: string[]) {
  let total = 0
  for (const message of messages) {
    total += computeBytesCount(message)
  }
  return total
}

/**
 * Narrows a claimed record and its queued payloads to what its page still held at its last exit
 * flush, unless the record was written after it. Queued payloads the marker no longer lists were
 * delivered: they are removed. The record keeps a held message unless a queued payload read here
 * already carries it: a payload the marker lists may never have been written.
 */
function applyExitMarker(
  db: IDBDatabase,
  record: UnsentRecord,
  payloads: QueuedPayloadRecord[]
): [UnsentRecord, QueuedPayloadRecord[]] {
  const marker = readExitMarker(record.pageId)
  if (!marker || marker.seq < (record.seq || 0)) {
    return [record, payloads]
  }
  const held = new Set(marker.unsent)
  const listed = new Set(marker.queued)
  // A payload written before the marker and not in it was delivered; one written after it is kept.
  const delivered = (payload: QueuedPayloadRecord) =>
    !listed.has(payload.id) && payload.seq !== undefined && payload.seq <= marker.seq
  payloads.filter(delivered).forEach((payload) => deleteQueuedPayload(db, record.pageId, payload.id))
  const keptPayloads = payloads.filter((payload) => !delivered(payload))
  const inPayloads = new Set(
    ([] as string[]).concat(...keptPayloads.map((payload) => payload.messages)).map(fingerprint)
  )
  return [
    {
      ...record,
      messages: record.messages.filter((message) => {
        const id = fingerprint(message)
        return held.has(id) && !inPayloads.has(id)
      }),
    },
    keptPayloads,
  ]
}

/**
 * A 53-bit hash of the message (cyrb53), far too wide for collisions between the few thousand
 * messages a page holds to matter.
 */
export function fingerprint(message: string) {
  /* eslint-disable no-bitwise */
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < message.length; i++) {
    const code = message.charCodeAt(i)
    h1 = Math.imul(h1 ^ code, 2654435761)
    h2 = Math.imul(h2 ^ code, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
  /* eslint-enable no-bitwise */
}

function writeExitMarker(pageId: string, marker: ExitMarker) {
  try {
    localStorage.setItem(EXIT_MARKER_PREFIX + pageId, JSON.stringify(marker))
  } catch {
    // unavailable or full: an older marker must not apply either, the copy is recovered whole
    removeExitMarker(pageId)
  }
}

function readExitMarker(pageId: string): ExitMarker | undefined {
  try {
    const value = localStorage.getItem(EXIT_MARKER_PREFIX + pageId)
    const marker = value ? (JSON.parse(value) as ExitMarker) : undefined
    return marker && typeof marker.seq === 'number' && isStrings(marker.unsent) && Array.isArray(marker.queued)
      ? marker
      : undefined
  } catch {
    return undefined
  }
}

function removeExitMarker(pageId: string) {
  try {
    localStorage.removeItem(EXIT_MARKER_PREFIX + pageId)
  } catch {
    // left for the next page start
  }
}

function removeExitMarkersExcept(pageIds: string[]) {
  try {
    const stale: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key && key.startsWith(EXIT_MARKER_PREFIX) && pageIds.indexOf(key.slice(EXIT_MARKER_PREFIX.length)) < 0) {
        stale.push(key)
      }
    }
    stale.forEach((key) => localStorage.removeItem(key))
  } catch {
    // left for the next page start
  }
}

/** Received, or rejected for good (4xx other than 408 and 429): either way not sent again. */
function isDelivered(status: number) {
  return (status >= 200 && status < 300) || (status >= 400 && status < 500 && status !== 408 && status !== 429)
}

function isStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function isRecord(record: UnsentRecord) {
  return typeof record.pageId === 'string' && typeof record.updatedAt === 'number' && isStrings(record.messages)
}

function getIndexedDB(): IDBFactory | undefined {
  try {
    return window.indexedDB || undefined
  } catch {
    // some privacy settings throw on access
    return undefined
  }
}

function openDatabase(indexedDB: IDBFactory, callback: (db: IDBDatabase) => void) {
  try {
    const request = indexedDB.open(UNSENT_EVENTS_DB, DB_VERSION)
    request.onupgradeneeded = monitor(() => {
      const db = request.result
      if (!db.objectStoreNames.contains(UNSENT_EVENTS_STORE)) {
        db.createObjectStore(UNSENT_EVENTS_STORE, { keyPath: 'pageId' })
      }
      if (!db.objectStoreNames.contains(QUEUED_PAYLOADS_STORE)) {
        db.createObjectStore(QUEUED_PAYLOADS_STORE, { keyPath: ['pageId', 'id'] })
      }
    })
    request.onsuccess = monitor(() => callback(request.result))
    request.onerror = noop
  } catch {
    // IndexedDB unusable (private mode in some browsers): nothing is mirrored
  }
}

function pageRange(pageId: string) {
  return IDBKeyRange.bound([pageId, -Infinity], [pageId, Infinity])
}

function readAllRecords(db: IDBDatabase, callback: (records: UnsentRecord[]) => void) {
  try {
    const request = db.transaction(UNSENT_EVENTS_STORE, 'readonly').objectStore(UNSENT_EVENTS_STORE).getAll()
    request.onsuccess = monitor(() => callback(request.result as UnsentRecord[]))
  } catch {
    // nothing to recover
  }
}

function readQueuedPayloads(db: IDBDatabase, pageId: string, callback: (payloads: QueuedPayloadRecord[]) => void) {
  try {
    const request = db
      .transaction(QUEUED_PAYLOADS_STORE, 'readonly')
      .objectStore(QUEUED_PAYLOADS_STORE)
      .getAll(pageRange(pageId))
    request.onsuccess = monitor(() =>
      callback((request.result as QueuedPayloadRecord[]).filter((payload) => isStrings(payload.messages)))
    )
    request.onerror = monitor(() => callback([]))
  } catch {
    callback([])
  }
}

/**
 * Writes this page's record, keeping a claim another page holds on it: that page took this one for
 * dead and is sending its events, and a later page must not send them a third time.
 */
function writeOwnRecord(db: IDBDatabase, record: UnsentRecord) {
  try {
    const store = db.transaction(UNSENT_EVENTS_STORE, 'readwrite').objectStore(UNSENT_EVENTS_STORE)
    const request = store.get(record.pageId)
    request.onsuccess = monitor(() => {
      const existing = request.result as UnsentRecord | undefined
      store.put(
        existing && existing.claimedAt !== undefined
          ? { ...record, claimedBy: existing.claimedBy, claimedAt: existing.claimedAt, attempts: existing.attempts }
          : record
      )
    })
  } catch {
    // quota exceeded or database closed: the record is skipped, sending is unaffected
  }
}

/**
 * Changes a record this page claimed, unless it changed hands meanwhile: deleted (consent withdrawn,
 * or sent), claimed by another page once the claim expired, or rewritten by its page, which is alive.
 */
function updateClaimedRecord(
  db: IDBDatabase,
  claimed: UnsentRecord,
  claimerId: string,
  update: ((current: UnsentRecord) => UnsentRecord) | 'delete',
  withQueued = false,
  onDeleted: () => void = noop
) {
  try {
    const transaction = db.transaction([UNSENT_EVENTS_STORE, QUEUED_PAYLOADS_STORE], 'readwrite')
    const store = transaction.objectStore(UNSENT_EVENTS_STORE)
    const request = store.get(claimed.pageId)
    request.onsuccess = monitor(() => {
      const current = request.result as UnsentRecord | undefined
      if (!current || current.claimedBy !== claimerId || current.updatedAt !== claimed.updatedAt) {
        return
      }
      if (update === 'delete') {
        store.delete(claimed.pageId)
        if (withQueued) {
          transaction.objectStore(QUEUED_PAYLOADS_STORE).delete(pageRange(claimed.pageId))
        }
        transaction.oncomplete = monitor(onDeleted)
      } else {
        store.put(update(current))
      }
    })
  } catch {
    // the claim expires on its own
  }
}

/**
 * Deletes a record this page claimed and sent, or gave up (with its queued payloads), then its exit
 * marker: removed first, a record left behind would be recovered whole.
 */
function deleteClaimedRecord(db: IDBDatabase, claimed: UnsentRecord, claimerId: string, withQueued = false) {
  updateClaimedRecord(db, claimed, claimerId, 'delete', withQueued, () => removeExitMarker(claimed.pageId))
}

function putQueuedPayload(db: IDBDatabase, payload: QueuedPayloadRecord) {
  try {
    db.transaction(QUEUED_PAYLOADS_STORE, 'readwrite').objectStore(QUEUED_PAYLOADS_STORE).put(payload)
  } catch {
    // quota exceeded or database closed: the payload stays only in the retry queue
  }
}

function deleteQueuedPayload(db: IDBDatabase, pageId: string, id: number) {
  try {
    db.transaction(QUEUED_PAYLOADS_STORE, 'readwrite').objectStore(QUEUED_PAYLOADS_STORE).delete([pageId, id])
  } catch {
    // removed with its page
  }
}

function deleteRecord(db: IDBDatabase, pageId: string) {
  try {
    db.transaction(UNSENT_EVENTS_STORE, 'readwrite').objectStore(UNSENT_EVENTS_STORE).delete(pageId)
  } catch {
    // the record is left to expire
  }
}

/** A page's record and its queued payloads. */
function deletePage(db: IDBDatabase, pageId: string) {
  try {
    const transaction = db.transaction([UNSENT_EVENTS_STORE, QUEUED_PAYLOADS_STORE], 'readwrite')
    transaction.objectStore(UNSENT_EVENTS_STORE).delete(pageId)
    transaction.objectStore(QUEUED_PAYLOADS_STORE).delete(pageRange(pageId))
  } catch {
    // left to expire
  }
}

function deleteApplicationRecords(db: IDBDatabase, applicationId: string) {
  readAllRecords(db, (records) => {
    for (const record of records) {
      if (record.applicationId === applicationId) {
        deletePage(db, record.pageId)
      }
    }
  })
}
