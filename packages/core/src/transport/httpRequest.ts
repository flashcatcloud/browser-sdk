import type { EndpointBuilder } from '../domain/configuration'
import type { Context } from '../tools/serialisation/context'
import { monitor, monitorError } from '../tools/monitor'
import type { RawError } from '../domain/error/error.types'
import { computeBytesCount } from '../tools/utils/byteUtils'
import { newRetryState, sendWithRetryStrategy } from './sendWithRetryStrategy'
import { RetryPolicy } from './retryPolicy'

const MESSAGE_SEPARATOR_BYTES_COUNT = 1

/**
 * Use POST request without content type to:
 * - avoid CORS preflight requests
 * - allow usage of sendBeacon
 *
 * multiple elements are sent separated by \n in order
 * to be parsed correctly without content type header
 */

export type HttpRequest = ReturnType<typeof createHttpRequest>

export interface HttpResponse extends Context {
  status: number
  type?: ResponseType
}

export interface Payload {
  data: string | FormData | Blob
  bytesCount: number
  retry?: RetryInfo
  encoding?: 'deflate'
  /**
   * FLASHCAT FORK - events a page left unsent when it died (renderer crash, browser killed), sent
   * from a later page of the same site. Tagged so the intake accepts them late and drops the ones
   * the page did manage to send.
   */
  recovered?: boolean
  /**
   * FLASHCAT FORK - called once the intake has answered and the payload will not be retried, so its
   * events are no longer at risk if the page dies (see createBatch's onPendingChange).
   */
  onSettled?: () => void
  /**
   * FLASHCAT FORK - called when the payload is held in the retry queue (a send failed, or the
   * transport is down), where only this page's memory keeps it.
   */
  onQueued?: () => void
  /**
   * FLASHCAT FORK - called each time the payload goes out: whether as a keepalive fetch, which the
   * browser keeps sending after the page unloads, or as a plain one, which is cancelled with it.
   */
  onTransport?: (keepAlive: boolean) => void
}

export interface RetryInfo {
  count: number
  lastFailureStatus: number
}

export function createHttpRequest(
  endpointBuilder: EndpointBuilder,
  bytesLimit: number,
  reportError: (error: RawError) => void,
  retryPolicy: RetryPolicy = RetryPolicy.MINIMIZE_DUPLICATES
) {
  const retryState = newRetryState(retryPolicy)
  const sendStrategyForRetry = (payload: Payload, onResponse: (r: HttpResponse) => void) =>
    fetchKeepAliveStrategy(endpointBuilder, bytesLimit, payload, onResponse)

  return {
    send: (payload: Payload) => {
      sendWithRetryStrategy(payload, retryState, sendStrategyForRetry, endpointBuilder.trackType, reportError)
    },
    /**
     * Since fetch keepalive behaves like regular fetch on Firefox,
     * keep using sendBeaconStrategy on exit
     */
    sendOnExit: (payload: Payload) => {
      for (const beaconPayload of splitPayloadForBeacon(payload, bytesLimit)) {
        sendBeaconStrategy(endpointBuilder, bytesLimit, beaconPayload)
      }
    },
  }
}

/**
 * sendBeacon is only used for payloads under the bytes limit. A bigger payload falls back to a
 * plain fetch, which the page unload can cancel (WebKit cancels it as soon as a navigation starts).
 * A batch flushed on page exit can go over the limit, e.g. when the final view update grows the
 * view already in the batch. Split such a payload at message boundaries into parts under the limit,
 * so each part can still be sent with sendBeacon. A single message over the limit can't be split.
 */
function splitPayloadForBeacon(payload: Payload, bytesLimit: number): Payload[] {
  if (payload.bytesCount < bytesLimit || typeof payload.data !== 'string') {
    return [payload]
  }

  const payloads: Payload[] = []
  let messages: string[] = []
  let bytesCount = 0

  for (const message of payload.data.split('\n')) {
    const messageBytesCount = computeBytesCount(message)
    if (messages.length > 0 && bytesCount + MESSAGE_SEPARATOR_BYTES_COUNT + messageBytesCount >= bytesLimit) {
      payloads.push({ ...payload, data: messages.join('\n'), bytesCount })
      messages = []
      bytesCount = 0
    }
    bytesCount += (messages.length > 0 ? MESSAGE_SEPARATOR_BYTES_COUNT : 0) + messageBytesCount
    messages.push(message)
  }

  if (payloads.length === 0) {
    return [payload]
  }

  payloads.push({ ...payload, data: messages.join('\n'), bytesCount })
  return payloads
}

function sendBeaconStrategy(endpointBuilder: EndpointBuilder, bytesLimit: number, payload: Payload) {
  const canUseBeacon = !!navigator.sendBeacon && payload.bytesCount < bytesLimit
  if (canUseBeacon) {
    try {
      const beaconUrl = endpointBuilder.build('beacon', payload)
      const isQueued = navigator.sendBeacon(beaconUrl, payload.data)

      if (isQueued) {
        return
      }
    } catch (e) {
      reportBeaconError(e)
    }
  }

  fetchStrategy(endpointBuilder, payload)
}

let hasReportedBeaconError = false

function reportBeaconError(e: unknown) {
  if (!hasReportedBeaconError) {
    hasReportedBeaconError = true
    monitorError(e)
  }
}

export function fetchKeepAliveStrategy(
  endpointBuilder: EndpointBuilder,
  bytesLimit: number,
  payload: Payload,
  onResponse?: (r: HttpResponse) => void
) {
  const canUseKeepAlive = isKeepAliveSupported() && payload.bytesCount < bytesLimit

  if (canUseKeepAlive) {
    const fetchUrl = endpointBuilder.build('fetch-keepalive', payload)
    payload.onTransport?.(true)

    fetch(fetchUrl, { method: 'POST', body: payload.data, keepalive: true, mode: 'cors' })
      .then(monitor((response: Response) => onResponse?.({ status: response.status, type: response.type })))
      .catch(
        monitor(() => {
          // Rejected (network error, or the browser's keepalive quota): sent again as a plain fetch.
          payload.onTransport?.(false)
          fetchStrategy(endpointBuilder, payload, onResponse)
        })
      )
  } else {
    payload.onTransport?.(false)
    fetchStrategy(endpointBuilder, payload, onResponse)
  }
}

export function fetchStrategy(
  endpointBuilder: EndpointBuilder,
  payload: Payload,
  onResponse?: (r: HttpResponse) => void
) {
  const fetchUrl = endpointBuilder.build('fetch', payload)

  fetch(fetchUrl, { method: 'POST', body: payload.data, mode: 'cors' })
    .then(monitor((response: Response) => onResponse?.({ status: response.status, type: response.type })))
    .catch(monitor(() => onResponse?.({ status: 0 })))
}

function isKeepAliveSupported() {
  // Request can throw, cf https://developer.mozilla.org/en-US/docs/Web/API/Request/Request#errors
  try {
    return window.Request && 'keepalive' in new Request('http://a')
  } catch {
    return false
  }
}
