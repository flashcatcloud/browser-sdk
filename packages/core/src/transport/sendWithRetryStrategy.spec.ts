import { mockClock, setNavigatorOnLine } from '../../test'
import type { Clock } from '../../test'
import { ErrorSource } from '../domain/error/error.types'
import { ONE_MEBI_BYTE } from '../tools/utils/byteUtils'
import type { RetryState } from './sendWithRetryStrategy'
import {
  newRetryState,
  sendWithRetryStrategy,
  MAX_ONGOING_BYTES_COUNT,
  MAX_ONGOING_REQUESTS,
  MAX_QUEUE_BYTES_COUNT,
  INITIAL_BACKOFF_TIME,
} from './sendWithRetryStrategy'
import { RetryPolicy } from './retryPolicy'
import type { Payload, HttpResponse } from './httpRequest'

describe('sendWithRetryStrategy', () => {
  const ENDPOINT_TYPE = 'logs'
  let sendMock: ReturnType<typeof mockSend>
  let state: RetryState
  let sendRequest: (payload?: Partial<Payload>) => void
  let clock: Clock
  let reportErrorSpy: jasmine.Spy<jasmine.Func>

  function mockSend() {
    const requests: Array<(r: HttpResponse) => void> = []
    return {
      sendStrategy: (_: Payload, onResponse: (r: HttpResponse) => void) => {
        requests.push(onResponse)
      },
      respondWith: (index: number, r: HttpResponse) => {
        requests[index](r)
        requests[index] = () => {
          throw new Error('response already handled')
        }
      },
    }
  }

  beforeEach(() => {
    sendMock = mockSend()
    state = newRetryState(RetryPolicy.MINIMIZE_DUPLICATES)
    clock = mockClock()
    reportErrorSpy = jasmine.createSpy('reportError')
    sendRequest = (payload) => {
      const effectivePayload = {
        data: payload?.data ?? 'a',
        bytesCount: payload?.bytesCount ?? 1,
      }
      sendWithRetryStrategy(effectivePayload, state, sendMock.sendStrategy, ENDPOINT_TYPE, reportErrorSpy)
    }
  })

  afterEach(() => {
    clock.cleanup()
  })

  describe('settling', () => {
    it('settles a payload once the intake answers for good, not while it is retried', () => {
      const onSettled = jasmine.createSpy('onSettled')
      sendWithRetryStrategy(
        { data: 'a', bytesCount: 1, onSettled },
        state,
        sendMock.sendStrategy,
        ENDPOINT_TYPE,
        reportErrorSpy
      )

      sendMock.respondWith(0, { status: 500 })
      expect(onSettled).not.toHaveBeenCalled()

      clock.tick(INITIAL_BACKOFF_TIME)
      sendMock.respondWith(1, { status: 200 })
      expect(onSettled).toHaveBeenCalledTimes(1)
    })

    it('settles a payload the full retry queue drops', () => {
      sendRequest({ bytesCount: MAX_QUEUE_BYTES_COUNT })
      sendMock.respondWith(0, { status: 500 })
      const onQueued = jasmine.createSpy('onQueued')
      const onSettled = jasmine.createSpy('onSettled')

      sendWithRetryStrategy(
        { data: 'a', bytesCount: 1, onQueued, onSettled },
        state,
        sendMock.sendStrategy,
        ENDPOINT_TYPE,
        reportErrorSpy
      )

      expect(onQueued).not.toHaveBeenCalled()
      expect(onSettled).toHaveBeenCalledTimes(1)
    })

    it('tells a payload when the retry queue holds it', () => {
      const onQueued = jasmine.createSpy('onQueued')
      sendWithRetryStrategy(
        { data: 'a', bytesCount: 1, onQueued },
        state,
        sendMock.sendStrategy,
        ENDPOINT_TYPE,
        reportErrorSpy
      )
      expect(onQueued).not.toHaveBeenCalled()

      sendMock.respondWith(0, { status: 500 })
      expect(onQueued).toHaveBeenCalledTimes(1)
    })
  })

  describe('nominal cases:', () => {
    it('should send request when no bandwidth limit reached', () => {
      sendRequest()
      expect(state.bandwidthMonitor.ongoingRequestCount).toBe(1)
      expect(state.queuedPayloads.size()).toBe(0)

      sendMock.respondWith(0, { status: 200 })
      expect(state.bandwidthMonitor.ongoingRequestCount).toBe(0)
      expect(state.queuedPayloads.size()).toBe(0)
    })

    it('should allow to send request payload greater than bandwidth limit', () => {
      sendRequest({ bytesCount: MAX_ONGOING_BYTES_COUNT + 10 })
      expect(state.bandwidthMonitor.ongoingRequestCount).toBe(1)
      expect(state.queuedPayloads.size()).toBe(0)
    })

    it('should send concurrent requests ', () => {
      sendRequest()
      sendRequest()
      sendRequest()
      expect(state.bandwidthMonitor.ongoingRequestCount).toBe(3)
      expect(state.queuedPayloads.size()).toBe(0)

      sendMock.respondWith(0, { status: 200 })
      expect(state.bandwidthMonitor.ongoingRequestCount).toBe(2)

      sendMock.respondWith(1, { status: 200 })
      expect(state.bandwidthMonitor.ongoingRequestCount).toBe(1)

      sendMock.respondWith(2, { status: 200 })
      expect(state.bandwidthMonitor.ongoingRequestCount).toBe(0)
    })
  })

  describe('bandwidth limitation:', () => {
    it('should queue request when its payload would overflow bytes limit', () => {
      sendRequest({ bytesCount: MAX_ONGOING_BYTES_COUNT - 10 })
      expect(state.bandwidthMonitor.ongoingRequestCount).toBe(1)
      expect(state.queuedPayloads.size()).toBe(0)

      sendRequest({ bytesCount: 11 })
      expect(state.bandwidthMonitor.ongoingRequestCount).toBe(1)
      expect(state.queuedPayloads.size()).toBe(1)
    })

    it('should queue request when too much ongoing requests', () => {
      for (let i = 1; i <= MAX_ONGOING_REQUESTS; i++) {
        sendRequest()
      }
      expect(state.bandwidthMonitor.ongoingRequestCount).toBe(MAX_ONGOING_REQUESTS)
      expect(state.queuedPayloads.size()).toBe(0)

      sendRequest()
      expect(state.queuedPayloads.size()).toBe(1)
    })
  })

  describe('queue limitation:', () => {
    it('should stop queueing new payloads when queue bytes limit is reached', () => {
      sendRequest({ bytesCount: MAX_ONGOING_BYTES_COUNT })
      sendRequest({ bytesCount: MAX_QUEUE_BYTES_COUNT - 20 })
      sendRequest({ bytesCount: 30 })
      expect(state.queuedPayloads.size()).toBe(2)
      expect(state.queuedPayloads.bytesCount).toBe(MAX_QUEUE_BYTES_COUNT + 10)

      sendRequest({ bytesCount: 1 })
      expect(state.queuedPayloads.size()).toBe(2)
      expect(state.queuedPayloads.bytesCount).toBe(MAX_QUEUE_BYTES_COUNT + 10)
    })

    it('should report a single error when queue is full after request success', () => {
      sendRequest({ bytesCount: MAX_ONGOING_BYTES_COUNT })
      sendRequest({ bytesCount: MAX_QUEUE_BYTES_COUNT })
      expect(state.queuedPayloads.isFull()).toBe(true)

      sendMock.respondWith(0, { status: 200 })
      expect(reportErrorSpy).toHaveBeenCalled()
      expect(reportErrorSpy.calls.argsFor(0)[0]).toEqual(
        jasmine.objectContaining({
          message: `Reached max logs events size queued for upload: ${MAX_QUEUE_BYTES_COUNT / ONE_MEBI_BYTE}MiB`,
          source: ErrorSource.AGENT,
        })
      )
      reportErrorSpy.calls.reset()

      sendRequest({ bytesCount: MAX_QUEUE_BYTES_COUNT })
      expect(state.queuedPayloads.isFull()).toBe(true)

      sendMock.respondWith(1, { status: 200 })
      expect(reportErrorSpy).not.toHaveBeenCalled()
    })

    it('should not report error when queue is full after resuming transport', () => {
      sendRequest()
      sendMock.respondWith(0, { status: 500 })
      sendRequest({ bytesCount: MAX_QUEUE_BYTES_COUNT })
      expect(state.queuedPayloads.isFull()).toBe(true)

      clock.tick(INITIAL_BACKOFF_TIME)
      sendMock.respondWith(1, { status: 200 })

      expect(reportErrorSpy).not.toHaveBeenCalled()
    })
  })

  describe('dequeue:', () => {
    it('should send as much queued request as possible after a successful request', () => {
      sendRequest({ bytesCount: MAX_ONGOING_BYTES_COUNT })
      for (let i = 1; i <= MAX_ONGOING_REQUESTS; i++) {
        sendRequest()
      }
      expect(state.bandwidthMonitor.ongoingRequestCount).toBe(1)
      expect(state.queuedPayloads.size()).toBe(MAX_ONGOING_REQUESTS)

      sendMock.respondWith(0, { status: 200 })
      expect(state.bandwidthMonitor.ongoingRequestCount).toBe(MAX_ONGOING_REQUESTS)
      expect(state.queuedPayloads.size()).toBe(0)
    })

    it('should respect request order', () => {
      sendRequest({ bytesCount: MAX_ONGOING_BYTES_COUNT - 10 })
      sendRequest({ bytesCount: 20 })
      sendRequest({ bytesCount: MAX_ONGOING_BYTES_COUNT - 15 })
      sendRequest({ bytesCount: 10 })
      expect(state.queuedPayloads.size()).toBe(3)
      expect(state.queuedPayloads.bytesCount).toBe(20 + (MAX_ONGOING_BYTES_COUNT - 15) + 10)

      sendMock.respondWith(0, { status: 200 })
      expect(state.queuedPayloads.size()).toBe(2)
      expect(state.queuedPayloads.bytesCount).toBe(MAX_ONGOING_BYTES_COUNT - 15 + 10)

      sendMock.respondWith(1, { status: 200 })
      expect(state.queuedPayloads.size()).toBe(0)
    })
  })
  ;[
    { expectRetry: true, description: 'when the intake returns error:', status: 500 },
    { expectRetry: true, description: 'when the intake returns too many request:', status: 429 },
    { expectRetry: true, description: 'when the intake returns request timeout:', status: 408 },
    { expectRetry: true, description: 'when network error while offline:', status: 0, offLine: true },
    {
      expectRetry: false,
      description: 'when a network error occurs while online, after receiving a response from the endpoint:',
      status: 0,
      endpointResponded: true,
    },
    {
      expectRetry: false,
      description:
        'when a network error occurs while online in MINIMIZE_DATA_LOSS mode, before receiving a response from the endpoint:',
      status: 0,
      retryPolicy: RetryPolicy.MINIMIZE_DATA_LOSS,
    },
    {
      expectRetry: true,
      description:
        'when a network error occurs while online in MINIMIZE_DATA_LOSS mode, after receiving a response from the endpoint:',
      status: 0,
      retryPolicy: RetryPolicy.MINIMIZE_DATA_LOSS,
      endpointResponded: true,
    },
    {
      expectRetry: false,
      description: 'when the intake returns an opaque response:',
      status: 0,
      type: 'opaque' as const,
    },
    {
      expectRetry: false,
      description:
        'when the intake returns an opaque response in MINIMIZE_DATA_LOSS mode, after receiving a response from the endpoint:',
      status: 0,
      type: 'opaque' as const,
      retryPolicy: RetryPolicy.MINIMIZE_DATA_LOSS,
      endpointResponded: true,
    },
  ].forEach(({ expectRetry, description, status, type, offLine, retryPolicy, endpointResponded }) => {
    describe(description, () => {
      beforeEach(() => {
        setNavigatorOnLine(!offLine)
        state = newRetryState(retryPolicy ?? RetryPolicy.MINIMIZE_DUPLICATES)
        if (endpointResponded) {
          sendRequest()
          sendMock.respondWith(0, { status: 200 })
          sendMock = mockSend()
        }
      })

      if (expectRetry) {
        it('should start queueing following requests', () => {
          sendRequest()
          sendMock.respondWith(0, { status, type })
          expect(state.queuedPayloads.size()).toBe(1)

          sendRequest()
          expect(state.queuedPayloads.size()).toBe(2)
          sendRequest()
          expect(state.queuedPayloads.size()).toBe(3)
        })

        it('should send queued requests if another ongoing request succeed', () => {
          sendRequest()
          sendRequest()
          sendMock.respondWith(0, { status, type })
          expect(state.bandwidthMonitor.ongoingRequestCount).toBe(1)
          expect(state.queuedPayloads.size()).toBe(1)

          sendRequest()
          expect(state.bandwidthMonitor.ongoingRequestCount).toBe(1)
          expect(state.queuedPayloads.size()).toBe(2)

          sendMock.respondWith(1, { status: 200 })
          expect(state.bandwidthMonitor.ongoingRequestCount).toBe(2)
          expect(state.queuedPayloads.size()).toBe(0)
        })

        it('should add retry info to payloads', () => {
          sendRequest()

          sendMock.respondWith(0, { status, type })
          expect(state.queuedPayloads.first().retry).toEqual({ count: 1, lastFailureStatus: status })

          clock.tick(INITIAL_BACKOFF_TIME)

          sendMock.respondWith(1, { status, type })
          expect(state.queuedPayloads.first().retry).toEqual({ count: 2, lastFailureStatus: status })
        })
      } else {
        it('should not queue the payload for retry', () => {
          sendRequest()
          sendMock.respondWith(0, { status, type })
          expect(state.queuedPayloads.size()).toBe(0)
        })
      }
    })
  })

  describe('when transport down:', () => {
    it('should regularly try to send first queued request', () => {
      sendRequest()
      sendMock.respondWith(0, { status: 500 })
      expect(state.bandwidthMonitor.ongoingRequestCount).toBe(0)

      clock.tick(INITIAL_BACKOFF_TIME)
      expect(state.bandwidthMonitor.ongoingRequestCount).toBe(1)
      sendMock.respondWith(1, { status: 500 })

      clock.tick(2 * INITIAL_BACKOFF_TIME)
      expect(state.bandwidthMonitor.ongoingRequestCount).toBe(1)
      sendMock.respondWith(2, { status: 500 })

      clock.tick(4 * INITIAL_BACKOFF_TIME)
      expect(state.bandwidthMonitor.ongoingRequestCount).toBe(1)
    })

    it('should send queued requests after first successful request', () => {
      sendRequest()
      sendMock.respondWith(0, { status: 500 })
      sendRequest()
      sendRequest()
      sendRequest()
      expect(state.bandwidthMonitor.ongoingRequestCount).toBe(0)
      expect(state.queuedPayloads.size()).toBe(4)

      clock.tick(INITIAL_BACKOFF_TIME)
      expect(state.bandwidthMonitor.ongoingRequestCount).toBe(1)
      sendMock.respondWith(1, { status: 200 })

      expect(state.bandwidthMonitor.ongoingRequestCount).toBe(3)
      expect(state.queuedPayloads.size()).toBe(0)
    })
  })
})
