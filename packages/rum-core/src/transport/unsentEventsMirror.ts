import {
  ONE_DAY,
  ONE_KIBI_BYTE,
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
import type { TimeoutId, TrackingConsentState } from '@flashcatcloud/browser-core'
import type { RumConfiguration } from '../domain/configuration'

export const UNSENT_EVENTS_DB = '_fc_rum'
export const UNSENT_EVENTS_STORE = 'unsent'

/** The copy is written at most this often: writing on every event costs too much CPU. */
export const MIRROR_WRITE_INTERVAL = ONE_SECOND
/** While it holds unsent events, a live page rewrites its copy at least this often. */
export const HEARTBEAT_INTERVAL = 20 * ONE_SECOND
/**
 * A copy not rewritten for this long belongs to a page that died. Well above the heartbeat: the
 * timers of a long hidden tab may run only once a minute.
 */
export const ORPHAN_DELAY = 3 * ONE_MINUTE
/** A claim older than this is taken to have failed (the claiming page died too). */
export const CLAIM_TIMEOUT = ONE_MINUTE
/** Sends of one copy before it is given up. */
export const MAX_SEND_ATTEMPTS = 3
/** Copies sent by one page start, so many dead pages do not burst requests from the next one. */
export const MAX_RECOVERED_PER_START = 10
/** Matches how late the intake accepts recovered events. */
export const RECOVERED_MAX_AGE = 7 * ONE_DAY
/** Room for one batch (16 KB by default) with margin; the oldest messages go first beyond it. */
export const MIRROR_MAX_BYTES = 64 * ONE_KIBI_BYTE

export interface UnsentRecord {
  pageId: string
  applicationId: string
  messages: string[]
  updatedAt: number
  claimedBy?: string
  claimedAt?: number
  attempts?: number
}

/**
 * FLASHCAT FORK - keeps a copy of the RUM events this page has not sent yet in IndexedDB, and sends
 * the copies other pages left behind.
 *
 * A page that leaves normally sends what it holds on its way out (pageMayExit). One whose renderer
 * crashes, or whose browser is killed, cannot: the batch dies with it. Its copy stays in IndexedDB,
 * and the next page of the same site and application sends it, tagged `recovered` so the intake
 * accepts it late and drops what the page did manage to send. A live page rewrites its copy every
 * HEARTBEAT_INTERVAL while it holds events, so a copy left alone for ORPHAN_DELAY is a dead page's.
 * Several new pages may find the same copy; the one whose transaction claims it sends it.
 *
 * Only the RUM batch is mirrored, not session replay segments. Events handed to the request stay
 * in the copy until the intake answers for good. Withdrawn tracking consent deletes this
 * application's copies, this page's and the ones dead pages left.
 */
export function startUnsentEventsMirror(configuration: RumConfiguration, trackingConsentState: TrackingConsentState) {
  const indexedDB = getIndexedDB()
  if (!indexedDB) {
    return { onPendingChange: noop, stop: noop }
  }

  const pageId = generateUUID()
  const applicationId = configuration.applicationId
  let db: IDBDatabase | undefined
  let latest: string[] = []
  let lastWriteAt = 0
  let writeTimeoutId: TimeoutId | undefined
  let stopped = false

  const consentSubscription = trackingConsentState.observable.subscribe(() => {
    if (trackingConsentState.isGranted() || stopped) {
      return
    }
    stopped = true
    clearTimeout(writeTimeoutId)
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
    if (latest.length) {
      scheduleWrite()
    }
  })

  function onPendingChange(messages: string[]) {
    if (stopped) {
      return
    }
    latest = messages
    clearTimeout(writeTimeoutId)
    writeTimeoutId = undefined
    if (!messages.length) {
      // Handed to the request: nothing left to lose.
      if (db) {
        deleteRecord(db, pageId)
      }
      return
    }
    scheduleWrite()
  }

  function scheduleWrite(delay = Math.max(0, lastWriteAt + MIRROR_WRITE_INTERVAL - dateNow())) {
    if (writeTimeoutId !== undefined || !db) {
      return
    }
    writeTimeoutId = setTimeout(() => {
      writeTimeoutId = undefined
      if (!db || !latest.length) {
        return
      }
      lastWriteAt = dateNow()
      const messages = keepNewest(latest, MIRROR_MAX_BYTES)
      if (messages.length) {
        writeOwnRecord(db, { pageId, applicationId, messages, updatedAt: lastWriteAt })
      } else {
        deleteRecord(db, pageId)
      }
      scheduleWrite(HEARTBEAT_INTERVAL)
    }, delay)
  }

  function recoverOrphans(database: IDBDatabase) {
    readAllRecords(database, (records) => {
      const now = dateNow()
      let claims = 0
      for (const record of records) {
        if (!isRecord(record) || record.updatedAt < now - RECOVERED_MAX_AGE) {
          deleteRecord(database, record.pageId)
        } else if (claims < MAX_RECOVERED_PER_START && isClaimable(record, now)) {
          claims += 1
          claimRecord(database, record.pageId, (claimed) => sendRecovered(database, claimed))
        }
      }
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

  function sendRecovered(database: IDBDatabase, record: UnsentRecord) {
    const data = record.messages.join('\n')
    const url = configuration.rumEndpointBuilder.build('fetch', {
      data,
      bytesCount: computeBytesCount(data),
      recovered: true,
    })
    fetch(url, { method: 'POST', body: data, mode: 'cors' }).then(
      monitor((response: Response) => {
        // A rejected copy is not sent again; a failed one is, by a later page once the claim
        // expires, up to MAX_SEND_ATTEMPTS.
        if (response.ok || isRejected(response.status) || (record.attempts || 0) >= MAX_SEND_ATTEMPTS) {
          deleteRecord(database, record.pageId)
        }
      }),
      monitor(() => {
        if ((record.attempts || 0) >= MAX_SEND_ATTEMPTS) {
          deleteRecord(database, record.pageId)
        }
      })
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

function isRejected(status: number) {
  return status >= 400 && status < 500 && status !== 408 && status !== 429
}

function isRecord(record: UnsentRecord) {
  return (
    typeof record.pageId === 'string' &&
    typeof record.updatedAt === 'number' &&
    Array.isArray(record.messages) &&
    record.messages.every((message) => typeof message === 'string')
  )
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
    const request = indexedDB.open(UNSENT_EVENTS_DB, 1)
    request.onupgradeneeded = monitor(() => {
      request.result.createObjectStore(UNSENT_EVENTS_STORE, { keyPath: 'pageId' })
    })
    request.onsuccess = monitor(() => callback(request.result))
    request.onerror = noop
  } catch {
    // IndexedDB unusable (private mode in some browsers): nothing is mirrored
  }
}

function readAllRecords(db: IDBDatabase, callback: (records: UnsentRecord[]) => void) {
  try {
    const request = db.transaction(UNSENT_EVENTS_STORE, 'readonly').objectStore(UNSENT_EVENTS_STORE).getAll()
    request.onsuccess = monitor(() => callback(request.result as UnsentRecord[]))
  } catch {
    // nothing to recover
  }
}

/**
 * Writes this page's copy, keeping a claim another page holds on it: that page took this one for
 * dead and is sending the copy, and a later page must not send it a third time.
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
    // quota exceeded or database closed: the copy is skipped, sending is unaffected
  }
}

function deleteApplicationRecords(db: IDBDatabase, applicationId: string) {
  readAllRecords(db, (records) => {
    for (const record of records) {
      if (record.applicationId === applicationId) {
        deleteRecord(db, record.pageId)
      }
    }
  })
}

function deleteRecord(db: IDBDatabase, id: string) {
  try {
    db.transaction(UNSENT_EVENTS_STORE, 'readwrite').objectStore(UNSENT_EVENTS_STORE).delete(id)
  } catch {
    // the copy is left to expire
  }
}
