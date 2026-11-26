import type { RawError, HttpRequest, DeflateEncoder } from '@flashcatcloud/browser-core'
import { createHttpRequest, RetryPolicy, addTelemetryDebug, canUseEventBridge, noop } from '@flashcatcloud/browser-core'
import type { LifeCycle, ViewHistory, RumConfiguration, RumSessionManager } from '@flashcatcloud/browser-rum-core'
import { LifeCycleEventType, SessionReplayState } from '@flashcatcloud/browser-rum-core'

import { record } from '../domain/record'
import { startSegmentCollection, SEGMENT_BYTES_LIMIT } from '../domain/segmentCollection'
import type { BrowserRecord } from '../types'
import { startRecordBridge } from '../domain/startRecordBridge'

export function startRecording(
  lifeCycle: LifeCycle,
  configuration: RumConfiguration,
  sessionManager: RumSessionManager,
  viewHistory: ViewHistory,
  encoder: DeflateEncoder,
  httpRequest?: HttpRequest
) {
  const cleanupTasks: Array<() => void> = []

  const reportError = (error: RawError) => {
    lifeCycle.notify(LifeCycleEventType.RAW_ERROR_COLLECTED, { error })
    addTelemetryDebug('Error reported to customer', { 'error.message': error.message })
  }

  // Create the session replay HTTP client with MINIMIZE_DATA_LOSS to bias toward successful
  // delivery; losing segments can corrupt the replay, while duplicates are tolerated by the backend.
  const replayRequest =
    httpRequest ||
    createHttpRequest(
      configuration.sessionReplayEndpointBuilder,
      SEGMENT_BYTES_LIMIT,
      reportError,
      RetryPolicy.MINIMIZE_DATA_LOSS
    )

  let addRecord: (record: BrowserRecord) => void

  // Assigned once recording has started. Segment collection is created first because `record()`
  // emits into it, so the buffer reaches for the snapshot through this holder rather than directly.
  let takeSubsequentFullSnapshot: () => void = noop

  // FLASHCAT FORK (2/4) - see `sessionReplayDirectUpload` in RumInitConfiguration.
  // Without the option, records are handed over to the host application through the bridge. With
  // it, they go through the regular segment collection and are uploaded from this page.
  if (!canUseEventBridge() || configuration.sessionReplayDirectUpload) {
    const segmentCollection = startSegmentCollection(
      lifeCycle,
      configuration,
      sessionManager,
      viewHistory,
      replayRequest,
      encoder,
      {
        getWithholdingSessionId: () => {
          const session = sessionManager.findTrackedSession()
          return session?.sessionReplay === SessionReplayState.BUFFERED_ON_ERROR ? session.id : undefined
        },
        isReleased: (sessionId) => {
          const session = sessionManager.findTrackedSession()
          // Still the same session, still one whose replay is kept only on an error, and no longer
          // withholding. The middle condition matters: a session can stop withholding without ever
          // erroring - an older SDK sharing the same store does not know these tracking types and
          // redraws them - and that is a session ending, not a replay earning its way out.
          return (
            !!session &&
            session.id === sessionId &&
            session.sampledOnErrorReplay &&
            session.sessionReplay !== SessionReplayState.BUFFERED_ON_ERROR
          )
        },
        restartFromFullSnapshot: () => takeSubsequentFullSnapshot(),
      }
    )
    addRecord = segmentCollection.addRecord
    cleanupTasks.push(segmentCollection.stop)
  } else {
    ;({ addRecord } = startRecordBridge(viewHistory))
  }

  // FLASHCAT FORK - the privacy level a recording runs under is the one its session was drawn
  // with, not whatever the console has delivered since. Resolved once, here, because a recording
  // begins and ends with its session: the recorders below read the level on every node they
  // serialise, so anything that could change underneath them would leave a single replay partly
  // masked and partly not — and an upload cannot be masked after the fact.
  const recordConfiguration = {
    ...configuration,
    defaultPrivacyLevel:
      sessionManager.findTrackedSession()?.drawnConfiguration?.defaultPrivacyLevel ?? configuration.defaultPrivacyLevel,
  }

  const recording = record({
    emit: addRecord,
    configuration: recordConfiguration,
    lifeCycle,
    viewHistory,
  })
  takeSubsequentFullSnapshot = recording.takeSubsequentFullSnapshot
  cleanupTasks.push(recording.stop)

  return {
    stop: () => {
      cleanupTasks.forEach((task) => task())
    },
  }
}
