import type {
  Duration,
  XhrCompleteContext,
  XhrStartContext,
  ClocksState,
  FetchStartContext,
  FetchResolveContext,
  ContextManager,
  Observable,
  BufferedData,
  Subscription,
} from '@flashcatcloud/browser-core'
import {
  RequestType,
  BufferedDataType,
  initFetchObservable,
  initXhrObservable,
  readBytesFromStream,
  elapsed,
  relativeNow,
  tryToClone,
} from '@flashcatcloud/browser-core'
import type { RumSessionManager } from '..'
import type { RumConfiguration } from './configuration'
import type { LifeCycle } from './lifeCycle'
import { LifeCycleEventType } from './lifeCycle'
import { isAllowedRequestUrl } from './resource/resourceUtils'
import type { Tracer } from './tracing/tracer'
import { startTracer } from './tracing/tracer'
import type { SpanIdentifier, TraceIdentifier } from './tracing/identifier'

export interface CustomContext {
  requestIndex: number
  spanId?: SpanIdentifier
  traceId?: TraceIdentifier
  traceSampled?: boolean
}
export interface RumFetchStartContext extends FetchStartContext, CustomContext {}
export interface RumFetchResolveContext extends FetchResolveContext, CustomContext {}
export interface RumXhrStartContext extends XhrStartContext, CustomContext {}
export interface RumXhrCompleteContext extends XhrCompleteContext, CustomContext {}

export interface RequestStartEvent {
  requestIndex: number
  url: string
}
export interface RequestCompleteEvent {
  requestIndex: number
  type: RequestType
  method: string
  url: string
  status: number
  responseType?: string
  startClocks: ClocksState
  duration: Duration
  spanId?: SpanIdentifier
  traceId?: TraceIdentifier
  traceSampled?: boolean
  xhr?: XMLHttpRequest
  response?: Response
  input?: unknown
  init?: RequestInit
  error?: Error
  isAborted: boolean
  handlingStack?: string
}

let nextRequestIndex = 1

export function startRequestCollection(
  lifeCycle: LifeCycle,
  configuration: RumConfiguration,
  sessionManager: RumSessionManager,
  userContext: ContextManager,
  accountContext: ContextManager,
  bufferedDataObservable: Observable<BufferedData>
) {
  const tracer = startTracer(configuration, sessionManager, userContext, accountContext)
  trackXhr(lifeCycle, configuration, tracer, bufferedDataObservable)
  trackFetch(lifeCycle, tracer, bufferedDataObservable)
}

export function trackXhr(
  lifeCycle: LifeCycle,
  configuration: RumConfiguration,
  tracer: Tracer,
  bufferedDataObservable: Observable<BufferedData>
) {
  const subscriptions: Subscription[] = []

  subscriptions.push(
    initXhrObservable(configuration).subscribe((context) => {
      if (context.state === 'start' && isAllowedRequestUrl(context.url)) {
        tracer.traceXhr(context, context.xhr)
        assignRequestIndex(context as RumXhrStartContext)
      }
    })
  )

  subscriptions.push(
    bufferedDataObservable.subscribe(({ data, type }) => {
      if (type !== BufferedDataType.XHR) {
        return
      }
      const context = data as RumXhrStartContext | RumXhrCompleteContext
      if (!isAllowedRequestUrl(context.url)) {
        return
      }

      switch (context.state) {
        case 'start':
          assignRequestIndex(context)
          lifeCycle.notify(LifeCycleEventType.REQUEST_STARTED, {
            requestIndex: context.requestIndex,
            url: context.url,
          })
          break
        case 'complete':
          tracer.clearTracingIfNeeded(context)
          lifeCycle.notify(LifeCycleEventType.REQUEST_COMPLETED, {
            duration: context.duration,
            method: context.method,
            requestIndex: context.requestIndex,
            spanId: context.spanId,
            startClocks: context.startClocks,
            status: context.status,
            traceId: context.traceId,
            traceSampled: context.traceSampled,
            type: RequestType.XHR,
            url: context.url,
            xhr: context.xhr,
            isAborted: context.isAborted,
            handlingStack: context.handlingStack,
          })
          break
      }
    })
  )

  return { stop: () => subscriptions.forEach((subscription) => subscription.unsubscribe()) }
}

export function trackFetch(lifeCycle: LifeCycle, tracer: Tracer, bufferedDataObservable: Observable<BufferedData>) {
  const subscriptions: Subscription[] = []

  subscriptions.push(
    initFetchObservable().subscribe((context) => {
      if (context.state === 'start' && isAllowedRequestUrl(context.url)) {
        tracer.traceFetch(context)
        assignRequestIndex(context as RumFetchStartContext)
      }
    })
  )

  subscriptions.push(
    bufferedDataObservable.subscribe(({ data, type }) => {
      if (type !== BufferedDataType.FETCH) {
        return
      }
      const context = data as RumFetchResolveContext | RumFetchStartContext
      if (!isAllowedRequestUrl(context.url)) {
        return
      }

      switch (context.state) {
        case 'start':
          assignRequestIndex(context)
          lifeCycle.notify(LifeCycleEventType.REQUEST_STARTED, {
            requestIndex: context.requestIndex,
            url: context.url,
          })
          break
        case 'resolve':
          waitForResponseToComplete(context, (duration: Duration) => {
            tracer.clearTracingIfNeeded(context)
            lifeCycle.notify(LifeCycleEventType.REQUEST_COMPLETED, {
              duration,
              method: context.method,
              requestIndex: context.requestIndex,
              responseType: context.responseType,
              spanId: context.spanId,
              startClocks: context.startClocks,
              status: context.status,
              traceId: context.traceId,
              traceSampled: context.traceSampled,
              type: RequestType.FETCH,
              url: context.url,
              response: context.response,
              init: context.init,
              input: context.input,
              isAborted: context.isAborted,
              handlingStack: context.handlingStack,
            })
          })
          break
      }
    })
  )
  return { stop: () => subscriptions.forEach((subscription) => subscription.unsubscribe()) }
}

function assignRequestIndex(context: CustomContext) {
  if (!context.requestIndex) {
    context.requestIndex = nextRequestIndex++
  }
}

function waitForResponseToComplete(context: RumFetchResolveContext, callback: (duration: Duration) => void) {
  const clonedResponse = context.response && tryToClone(context.response)
  if (!clonedResponse || !clonedResponse.body) {
    // do not try to wait for the response if the clone failed, fetch error or null body
    callback(elapsed(context.startClocks.relative, relativeNow()))
  } else {
    readBytesFromStream(
      clonedResponse.body,
      () => {
        callback(elapsed(context.startClocks.relative, relativeNow()))
      },
      {
        bytesLimit: Number.POSITIVE_INFINITY,
        collectStreamBody: false,
      }
    )
  }
}
