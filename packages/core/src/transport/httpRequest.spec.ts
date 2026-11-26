import {
  collectAsyncCalls,
  mockEndpointBuilder,
  interceptRequests,
  DEFAULT_FETCH_MOCK,
  TOO_MANY_REQUESTS_FETCH_MOCK,
  NETWORK_ERROR_FETCH_MOCK,
  setNavigatorOnLine,
} from '../../test'
import type { Request } from '../../test'
import type { EndpointBuilder } from '../domain/configuration'
import { createEndpointBuilder } from '../domain/configuration'
import { noop } from '../tools/utils/functionUtils'
import { createHttpRequest, fetchKeepAliveStrategy, fetchStrategy } from './httpRequest'
import type { HttpRequest } from './httpRequest'
import { RetryPolicy } from './retryPolicy'

describe('httpRequest', () => {
  const BATCH_BYTES_LIMIT = 100
  const ENDPOINT_URL = 'http://my.website'
  let interceptor: ReturnType<typeof interceptRequests>
  let requests: Request[]
  let endpointBuilder: EndpointBuilder
  let request: HttpRequest

  beforeEach(() => {
    interceptor = interceptRequests()
    requests = interceptor.requests
    endpointBuilder = mockEndpointBuilder(ENDPOINT_URL)
    request = createHttpRequest(endpointBuilder, BATCH_BYTES_LIMIT, noop)
  })

  describe('send', () => {
    it('should use fetch when fetch keepalive is not available', async () => {
      interceptor.withRequest(false)

      request.send({ data: '{"foo":"bar1"}\n{"foo":"bar2"}', bytesCount: 10 })
      await interceptor.waitForAllFetchCalls()

      expect(requests.length).toEqual(1)
      expect(requests[0].type).toBe('fetch')
      expect(requests[0].url).toContain(ENDPOINT_URL)
      expect(requests[0].body).toEqual('{"foo":"bar1"}\n{"foo":"bar2"}')
    })

    it('should use fetch keepalive when the bytes count is correct', async () => {
      if (!interceptor.isFetchKeepAliveSupported()) {
        pending('no fetch keepalive support')
      }

      request.send({ data: '{"foo":"bar1"}\n{"foo":"bar2"}', bytesCount: 10 })
      await interceptor.waitForAllFetchCalls()

      expect(requests.length).toEqual(1)
      expect(requests[0].type).toBe('fetch-keepalive')
    })

    it('tells the payload whether it went out as a keepalive fetch', async () => {
      if (!interceptor.isFetchKeepAliveSupported()) {
        pending('no fetch keepalive support')
      }
      interceptor.withFetch(DEFAULT_FETCH_MOCK, DEFAULT_FETCH_MOCK)
      const small = jasmine.createSpy('small')
      const big = jasmine.createSpy('big')

      request.send({ data: '{"foo":"bar1"}', bytesCount: 10, onTransport: small })
      request.send({ data: '{"foo":"bar2"}', bytesCount: BATCH_BYTES_LIMIT, onTransport: big })
      await interceptor.waitForAllFetchCalls()

      expect(small).toHaveBeenCalledOnceWith(true)
      expect(big).toHaveBeenCalledOnceWith(false)
    })

    it('should use fetch over fetch keepalive when the bytes count is too high', async () => {
      request.send({ data: '{"foo":"bar1"}\n{"foo":"bar2"}', bytesCount: BATCH_BYTES_LIMIT })
      await interceptor.waitForAllFetchCalls()

      expect(requests.length).toEqual(1)
      expect(requests[0].type).toBe('fetch')
    })

    it('should fallback to fetch when fetch keepalive is not queued', async () => {
      if (!interceptor.isFetchKeepAliveSupported()) {
        pending('no fetch keepalive support')
      }

      const fetchSpy = interceptor.withFetch(NETWORK_ERROR_FETCH_MOCK, DEFAULT_FETCH_MOCK)

      request.send({ data: '{"foo":"bar1"}\n{"foo":"bar2"}', bytesCount: 10 })

      await interceptor.waitForAllFetchCalls()
      await collectAsyncCalls(fetchSpy, 2)
      expect(requests.length).toEqual(2)
      expect(requests[0].type).toBe('fetch-keepalive')
      expect(requests[1].type).toBe('fetch')
    })

    it('should use retry strategy', async () => {
      if (!interceptor.isFetchKeepAliveSupported()) {
        pending('no fetch keepalive support')
      }

      const fetchSpy = interceptor.withFetch(TOO_MANY_REQUESTS_FETCH_MOCK, DEFAULT_FETCH_MOCK)

      request.send({ data: '{"foo":"bar1"}\n{"foo":"bar2"}', bytesCount: 10 })

      await interceptor.waitForAllFetchCalls()
      await collectAsyncCalls(fetchSpy, 2)
    })

    it('should not retry network errors while online by default', async () => {
      setNavigatorOnLine(true)
      interceptor.withRequest(false)
      interceptor.withFetch(DEFAULT_FETCH_MOCK, NETWORK_ERROR_FETCH_MOCK)
      const settled = jasmine.createSpy('settled')

      request.send({ data: '{"foo":"bar1"}', bytesCount: 10, onSettled: settled })
      await interceptor.waitForAllFetchCalls()
      request.send({ data: '{"foo":"bar2"}', bytesCount: 10, onSettled: settled })
      await interceptor.waitForAllFetchCalls()

      expect(settled).toHaveBeenCalledTimes(2)
      expect(requests.length).toEqual(2)
    })

    it('should not retry network errors while online when minimizing data loss before receiving a response from the endpoint', async () => {
      setNavigatorOnLine(true)
      interceptor.withRequest(false)
      interceptor.withFetch(NETWORK_ERROR_FETCH_MOCK)
      request = createHttpRequest(endpointBuilder, BATCH_BYTES_LIMIT, noop, RetryPolicy.MINIMIZE_DATA_LOSS)
      const settled = jasmine.createSpy('settled')

      request.send({ data: '{"foo":"bar1"}', bytesCount: 10, onSettled: settled })
      await interceptor.waitForAllFetchCalls()

      expect(settled).toHaveBeenCalledTimes(1)
      expect(requests.length).toEqual(1)
    })

    it('should retry network errors while online when minimizing data loss after receiving a response from the endpoint', async () => {
      setNavigatorOnLine(true)
      interceptor.withRequest(false)
      const fetchSpy = interceptor.withFetch(DEFAULT_FETCH_MOCK, NETWORK_ERROR_FETCH_MOCK, DEFAULT_FETCH_MOCK)
      request = createHttpRequest(endpointBuilder, BATCH_BYTES_LIMIT, noop, RetryPolicy.MINIMIZE_DATA_LOSS)

      request.send({ data: '{"foo":"bar1"}', bytesCount: 10 })
      await interceptor.waitForAllFetchCalls()
      request.send({ data: '{"foo":"bar2"}', bytesCount: 10 })

      await interceptor.waitForAllFetchCalls()
      await collectAsyncCalls(fetchSpy, 3)
    })
  })

  describe('fetchKeepAliveStrategy onResponse', () => {
    it('should be called with intake response when fetch is used', (done) => {
      if (!interceptor.isFetchKeepAliveSupported()) {
        pending('no fetch keepalive support')
      }

      interceptor.withFetch(TOO_MANY_REQUESTS_FETCH_MOCK)

      fetchKeepAliveStrategy(
        endpointBuilder,
        BATCH_BYTES_LIMIT,
        { data: '{"foo":"bar1"}\n{"foo":"bar2"}', bytesCount: 10 },
        (response) => {
          expect(response).toEqual({ status: 429, type: 'cors' })
          done()
        }
      )
    })

    it('should be called with intake response when fallback to fetch due fetch keepalive not queued', (done) => {
      if (!interceptor.isFetchKeepAliveSupported()) {
        pending('no fetch keepalive support')
      }

      interceptor.withFetch(NETWORK_ERROR_FETCH_MOCK, TOO_MANY_REQUESTS_FETCH_MOCK)

      fetchKeepAliveStrategy(
        endpointBuilder,
        BATCH_BYTES_LIMIT,
        { data: '{"foo":"bar1"}\n{"foo":"bar2"}', bytesCount: 10 },
        (response) => {
          expect(response).toEqual({ status: 429, type: 'cors' })
          done()
        }
      )
    })

    it('should be called with intake response when fallback to fetch due to size', (done) => {
      interceptor.withFetch(TOO_MANY_REQUESTS_FETCH_MOCK)

      fetchKeepAliveStrategy(
        endpointBuilder,
        BATCH_BYTES_LIMIT,
        { data: '{"foo":"bar1"}\n{"foo":"bar2"}', bytesCount: BATCH_BYTES_LIMIT },
        (response) => {
          expect(response).toEqual({ status: 429, type: 'cors' })
          done()
        }
      )
    })
  })

  describe('fetchStrategy onResponse', () => {
    it('should be called with intake response', (done) => {
      interceptor.withFetch(DEFAULT_FETCH_MOCK)

      fetchStrategy(endpointBuilder, { data: '{"foo":"bar1"}\n{"foo":"bar2"}', bytesCount: 10 }, (response) => {
        expect(response).toEqual({ status: 200, type: 'cors' })
        done()
      })
    })

    it('should be called with status 0 when fetch fails', (done) => {
      interceptor.withFetch(NETWORK_ERROR_FETCH_MOCK)

      fetchStrategy(endpointBuilder, { data: '{"foo":"bar1"}\n{"foo":"bar2"}', bytesCount: 10 }, (response) => {
        expect(response).toEqual({ status: 0 })
        done()
      })
    })
  })

  describe('sendOnExit', () => {
    it('should use fetch when sendBeacon is not defined', async () => {
      interceptor.withSendBeacon(false)

      request.sendOnExit({ data: '{"foo":"bar1"}\n{"foo":"bar2"}', bytesCount: 10 })

      await interceptor.waitForAllFetchCalls()

      expect(requests.length).toEqual(1)
      expect(requests[0].type).toBe('fetch')
      expect(requests[0].url).toContain(ENDPOINT_URL)
      expect(requests[0].body).toEqual('{"foo":"bar1"}\n{"foo":"bar2"}')
    })

    it('should use sendBeacon when the bytes count is correct', () => {
      if (!interceptor.isSendBeaconSupported()) {
        pending('no sendBeacon support')
      }

      request.sendOnExit({ data: '{"foo":"bar1"}\n{"foo":"bar2"}', bytesCount: 10 })

      expect(requests.length).toEqual(1)
      expect(requests[0].type).toBe('sendBeacon')
    })

    it('should use fetch over sendBeacon for a single message over the bytes limit', async () => {
      const bigMessage = createMessage(BATCH_BYTES_LIMIT)
      request.sendOnExit({ data: bigMessage, bytesCount: bigMessage.length })

      await interceptor.waitForAllFetchCalls()

      expect(requests.length).toEqual(1)
      expect(requests[0].type).toBe('fetch')
    })

    it('should split messages over the bytes limit into several sendBeacon requests', () => {
      if (!interceptor.isSendBeaconSupported()) {
        pending('no sendBeacon support')
      }

      const message = createMessage(BATCH_BYTES_LIMIT * 0.4)
      const data = [message, message, message].join('\n')

      request.sendOnExit({ data, bytesCount: data.length })

      expect(requests.map(({ type, body }) => ({ type, body }))).toEqual([
        { type: 'sendBeacon', body: `${message}\n${message}` },
        { type: 'sendBeacon', body: message },
      ])
    })

    it('should only use fetch for a split part made of a single message over the bytes limit', async () => {
      if (!interceptor.isSendBeaconSupported()) {
        pending('no sendBeacon support')
      }

      const smallMessage = createMessage(20)
      const bigMessage = createMessage(BATCH_BYTES_LIMIT)
      const data = [smallMessage, bigMessage, smallMessage].join('\n')

      request.sendOnExit({ data, bytesCount: data.length })

      await interceptor.waitForAllFetchCalls()

      expect(requests.map(({ type, body }) => ({ type, body }))).toEqual([
        { type: 'sendBeacon', body: smallMessage },
        { type: 'fetch', body: bigMessage },
        { type: 'sendBeacon', body: smallMessage },
      ])
    })

    it('should not split a payload that is not a string', async () => {
      const data = new Blob([createMessage(BATCH_BYTES_LIMIT)])

      request.sendOnExit({ data, bytesCount: data.size, encoding: 'deflate' })

      await interceptor.waitForAllFetchCalls()

      expect(requests.length).toEqual(1)
      expect(requests[0].type).toBe('fetch')
    })

    it('should fallback to fetch when sendBeacon is not queued', async () => {
      if (!interceptor.isSendBeaconSupported()) {
        pending('no sendBeacon support')
      }
      interceptor.withSendBeacon(() => false)

      request.sendOnExit({ data: '{"foo":"bar1"}\n{"foo":"bar2"}', bytesCount: 10 })

      await interceptor.waitForAllFetchCalls()

      expect(requests.length).toEqual(1)
      expect(requests[0].type).toBe('fetch')
    })

    it('should fallback to fetch when sendBeacon throws', async () => {
      if (!interceptor.isSendBeaconSupported()) {
        pending('no sendBeacon support')
      }
      let sendBeaconCalled = false
      interceptor.withSendBeacon(() => {
        sendBeaconCalled = true
        throw new Error('mock sendBeacon error')
      })

      request.sendOnExit({ data: '{"foo":"bar1"}\n{"foo":"bar2"}', bytesCount: 10 })

      await interceptor.waitForAllFetchCalls()

      expect(sendBeaconCalled).toBe(true)
      expect(requests.length).toEqual(1)
      expect(requests[0].type).toBe('fetch')
    })
  })

  function createMessage(bytesCount: number) {
    const emptyMessage = '{"foo":""}'
    return `{"foo":"${'a'.repeat(Math.floor(bytesCount) - emptyMessage.length)}"}`
  }
})

describe('httpRequest intake parameters', () => {
  const clientToken = 'some_client_token'
  const BATCH_BYTES_LIMIT = 100
  let interceptor: ReturnType<typeof interceptRequests>
  let requests: Request[]
  let endpointBuilder: EndpointBuilder
  let request: HttpRequest

  beforeEach(() => {
    interceptor = interceptRequests()
    requests = interceptor.requests
    endpointBuilder = createEndpointBuilder({ clientToken }, 'logs', [])
    request = createHttpRequest(endpointBuilder, BATCH_BYTES_LIMIT, noop)
  })

  it('should have a unique request id', async () => {
    interceptor.withFetch(DEFAULT_FETCH_MOCK, DEFAULT_FETCH_MOCK)

    request.send({ data: '{"foo":"bar1"}\n{"foo":"bar2"}', bytesCount: 10 })
    request.send({ data: '{"foo":"bar1"}\n{"foo":"bar2"}', bytesCount: 10 })

    await interceptor.waitForAllFetchCalls()

    const search = /dd-request-id=([^&]*)/
    const requestId1 = search.exec(requests[0].url)?.[1]
    const requestId2 = search.exec(requests[1].url)?.[1]

    expect(requestId1).not.toBe(requestId2)
    expect(requests.length).toEqual(2)
  })
})
