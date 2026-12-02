import { DOCS_TROUBLESHOOTING, MORE_DETAILS, display } from '../tools/display'
import type { Context } from '../tools/serialisation/context'
import { objectValues } from '../tools/utils/polyfills'
import { PageExitReason, isPageExitReason } from '../browser/pageMayExitObservable'
import { jsonStringify } from '../tools/serialisation/jsonStringify'
import type { Encoder, EncoderResult } from '../tools/encoder'
import { computeBytesCount } from '../tools/utils/byteUtils'
import type { HttpRequest, Payload } from './httpRequest'
import type { FlushController, FlushEvent } from './flushController'

/** FLASHCAT FORK - see createBatch's onPendingChange. */
export interface PendingMessages {
  unsent: string[]
  queued: Array<{ id: number; messages: string[] }>
  /**
   * The page is leaving: an exit flush other than visibility_hidden happened, and no regular flush
   * since. Messages added meanwhile go out with the next exit send, and the page is frozen or gone
   * right after it, so a copy of them could be left behind with no chance to remove it.
   */
  leaving: boolean
}

interface InFlightPayload {
  id: number
  messages: string[]
  queued: boolean
  /** The encoder has produced its payload and it went to the request. */
  handedOver: boolean
  /** Sent on exit while the intake was failing: kept until the retry queue drains. */
  exitCopy: boolean
  /** Last sent as a keepalive fetch, which outlives the page. */
  keepAlive: boolean
}

export interface Batch {
  flushController: FlushController
  add: (message: Context) => void
  upsert: (message: Context, key: string) => void
  stop: () => void
}

export function createBatch({
  encoder,
  request,
  flushController,
  messageBytesLimit,
  onPendingChange,
}: {
  encoder: Encoder
  request: HttpRequest
  flushController: FlushController
  messageBytesLimit: number
  /**
   * FLASHCAT FORK - called with the serialized messages the intake has not received yet, each time
   * they change. `unsent` are the ones in the batch and the ones handed to the request; a payload
   * the request holds in its retry queue moves to `queued`, where it stays, unchanged, until the
   * request settles. Messages sent on page exit count as received: a beacon reports nothing back.
   * The encoder may hold messages compressed in a worker, out of reach, so the batch keeps the
   * plain ones for this.
   */
  onPendingChange?: (pending: PendingMessages) => void
}): Batch {
  let upsertBuffer: { [key: string]: string } = {}
  let pendingAdded: string[] = []
  let inFlight: InFlightPayload[] = []
  let nextPayloadId = 0
  let leaving = false

  function intakeFailing() {
    return inFlight.some((payload) => payload.queued && !payload.exitCopy)
  }

  function notifyPendingChange() {
    if (onPendingChange) {
      const sending = inFlight.filter((payload) => !payload.queued).map((payload) => payload.messages)
      onPendingChange({
        // While leaving, messages added go out with the next exit send, so only payloads in flight
        // are at risk.
        unsent: leaving
          ? ([] as string[]).concat(...sending)
          : ([] as string[]).concat(...sending, pendingAdded, objectValues(upsertBuffer)),
        queued: inFlight.filter((payload) => payload.queued).map(({ id, messages }) => ({ id, messages })),
        leaving,
      })
    }
  }

  // Registered when flushed, as the encoder may only produce the payload later.
  function holdUntilSettled(messages: string[]): (payload: Payload) => Payload {
    if (!onPendingChange || !messages.length) {
      return (payload) => payload
    }
    const held: InFlightPayload = {
      id: nextPayloadId++,
      messages,
      queued: false,
      handedOver: false,
      exitCopy: false,
      keepAlive: false,
    }
    inFlight.push(held)
    return (payload) => {
      held.handedOver = true
      return {
        ...payload,
        onSettled: () => {
          inFlight = inFlight.filter((entry) => entry !== held)
          if (!intakeFailing()) {
            // The intake answers again: the page is alive, and copies kept on exit are not needed.
            inFlight = inFlight.filter((entry) => !entry.exitCopy)
          }
          notifyPendingChange()
        },
        onQueued: () => {
          if (!held.queued) {
            held.queued = true
            notifyPendingChange()
          }
        },
        onKeepAliveSent: () => {
          held.keepAlive = true
        },
      }
    }
  }
  const flushSubscription = flushController.flushObservable.subscribe((event) => flush(event))

  function push(serializedMessage: string, estimatedMessageBytesCount: number, key?: string) {
    flushController.notifyBeforeAddMessage(estimatedMessageBytesCount)

    if (key !== undefined) {
      upsertBuffer[key] = serializedMessage
      flushController.notifyAfterAddMessage()
    } else {
      if (onPendingChange) {
        pendingAdded.push(serializedMessage)
      }
      encoder.write(encoder.isEmpty ? serializedMessage : `\n${serializedMessage}`, (realMessageBytesCount) => {
        flushController.notifyAfterAddMessage(realMessageBytesCount - estimatedMessageBytesCount)
      })
    }
    notifyPendingChange()
  }

  function hasMessageFor(key?: string): key is string {
    return key !== undefined && upsertBuffer[key] !== undefined
  }

  function remove(key: string) {
    const removedMessage = upsertBuffer[key]
    delete upsertBuffer[key]
    const messageBytesCount = encoder.estimateEncodedBytesCount(removedMessage)
    flushController.notifyAfterRemoveMessage(messageBytesCount)
  }

  function addOrUpdate(message: Context, key?: string) {
    const serializedMessage = jsonStringify(message)!

    const estimatedMessageBytesCount = encoder.estimateEncodedBytesCount(serializedMessage)

    if (estimatedMessageBytesCount >= messageBytesLimit) {
      display.warn(
        `Discarded a message whose size was bigger than the maximum allowed size ${messageBytesLimit}KB. ${MORE_DETAILS} ${DOCS_TROUBLESHOOTING}/#technical-limitations`
      )
      return
    }

    if (hasMessageFor(key)) {
      remove(key)
    }

    push(serializedMessage, estimatedMessageBytesCount, key)
  }

  function flush(event: FlushEvent) {
    const flushedMessages = onPendingChange ? pendingAdded.concat(objectValues(upsertBuffer)) : []
    const upsertMessages = objectValues(upsertBuffer).join('\n')
    upsertBuffer = {}
    pendingAdded = []

    const pageMightExit = isPageExitReason(event.reason)
    const send = pageMightExit ? request.sendOnExit : request.send
    // A hidden page may run on for long; leaving starts with beforeunload, pagehide or freeze, and
    // ends with the next regular flush (a cancelled unload, a page restored from the bfcache).
    if (event.reason !== PageExitReason.HIDDEN) {
      leaving = pageMightExit
    }

    if (
      pageMightExit &&
      // Note: checking that the encoder is async is not strictly needed, but it's an optimization:
      // if the encoder is async we need to send two requests in some cases (one for encoded data
      // and the other for non-encoded data). But if it's not async, we don't have to worry about
      // it and always send a single request.
      encoder.isAsync
    ) {
      const encoderResult = encoder.finishSync()

      // Send encoded messages
      if (encoderResult.outputBytesCount) {
        send(formatPayloadFromEncoder(encoderResult))
      }

      // Send messages that are not yet encoded at this point
      const pendingMessages = [encoderResult.pendingData, upsertMessages].filter(Boolean).join('\n')
      if (pendingMessages) {
        send({
          data: pendingMessages,
          bytesCount: computeBytesCount(pendingMessages),
        })
      }
    } else {
      if (upsertMessages) {
        encoder.write(encoder.isEmpty ? upsertMessages : `\n${upsertMessages}`)
      }
      // A beacon reports nothing back: sent on exit counts as received (see below).
      const settle = pageMightExit ? (payload: Payload) => payload : holdUntilSettled(flushedMessages)
      encoder.finish((encoderResult) => {
        send(settle(formatPayloadFromEncoder(encoderResult)))
      })
    }
    if (pageMightExit && onPendingChange) {
      // Payloads the async encoder had not produced yet went out with this exit send (finishSync
      // drops their callbacks).
      const exitMessages = ([] as string[]).concat(
        ...inFlight.filter((payload) => !payload.handedOver).map((payload) => payload.messages),
        flushedMessages
      )
      inFlight = inFlight.filter((payload) => payload.handedOver)
      // A keepalive fetch in flight goes on after the page unloads, as a beacon does: counted as
      // received too, unless the intake is failing. A plain fetch (too big for keepalive) is
      // cancelled with the page and stays.
      if (!intakeFailing()) {
        inFlight = inFlight.filter((payload) => payload.queued || !payload.keepAlive)
      }
      // Sent on exit counts as received, unless the retry queue holds payloads: the intake is failing
      // then, and the beacon is most likely lost too. Kept as queued, so a later page sends them if
      // this one dies; the intake drops them if the beacon did get through.
      if (exitMessages.length && intakeFailing()) {
        inFlight.push({
          id: nextPayloadId++,
          messages: exitMessages,
          queued: true,
          handedOver: true,
          exitCopy: true,
          keepAlive: false,
        })
      }
    }
    notifyPendingChange()
  }

  return {
    flushController,
    add: addOrUpdate,
    upsert: addOrUpdate,
    stop: flushSubscription.unsubscribe,
  }
}

function formatPayloadFromEncoder(encoderResult: EncoderResult): Payload {
  let data: string | Blob
  if (typeof encoderResult.output === 'string') {
    data = encoderResult.output
  } else {
    data = new Blob([encoderResult.output], {
      // This will set the 'Content-Type: text/plain' header. Reasoning:
      // * The intake rejects the request if there is no content type.
      // * The browser will issue CORS preflight requests if we set it to 'application/json', which
      // could induce higher intake load (and maybe has other impacts).
      // * Also it's not quite JSON, since we are concatenating multiple JSON objects separated by
      // new lines.
      type: 'text/plain',
    })
  }

  return {
    data,
    bytesCount: encoderResult.outputBytesCount,
    encoding: encoderResult.encoding,
  }
}
