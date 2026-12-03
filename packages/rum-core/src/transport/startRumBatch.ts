import type {
  Context,
  TelemetryEvent,
  Observable,
  RawError,
  PageMayExitEvent,
  Encoder,
  TrackingConsentState,
} from '@flashcatcloud/browser-core'
import {
  DeflateEncoderStreamId,
  combine,
  isTelemetryReplicationAllowed,
  startBatchWithReplica,
} from '@flashcatcloud/browser-core'
import type { RecorderApi } from '../boot/rumPublicApi'
import type { RumConfiguration } from '../domain/configuration'
import type { LifeCycle } from '../domain/lifeCycle'
import type { RumSessionManager } from '../domain/rumSessionManager'
import { RumEventType } from '../rawRumEvent.types'
import { startWithheldEventBuffer } from './withheldEventBuffer'
import { startUnsentEventsMirror } from './unsentEventsMirror'

export function startRumBatch(
  configuration: RumConfiguration,
  lifeCycle: LifeCycle,
  telemetryEventObservable: Observable<TelemetryEvent & Context>,
  reportError: (error: RawError) => void,
  pageMayExitObservable: Observable<PageMayExitEvent>,
  sessionManager: RumSessionManager,
  createEncoder: (streamId: DeflateEncoderStreamId) => Encoder,
  recorderApi: RecorderApi,
  trackingConsentState: TrackingConsentState
) {
  const replica = configuration.replica
  // FLASHCAT FORK - a copy of the unsent RUM events survives the page dying with them.
  const unsentEventsMirror = startUnsentEventsMirror(configuration, trackingConsentState)

  const batch = startBatchWithReplica(
    configuration,
    {
      endpoint: configuration.rumEndpointBuilder,
      encoder: createEncoder(DeflateEncoderStreamId.RUM),
      onPendingChange: unsentEventsMirror.onPendingChange,
    },
    replica && {
      endpoint: replica.rumEndpointBuilder,
      transformMessage: (message) => combine(message, { application: { id: replica.applicationId } }),
      encoder: createEncoder(DeflateEncoderStreamId.RUM_REPLICA),
    },
    reportError,
    pageMayExitObservable,
    sessionManager.expireObservable
  )

  // Events reach the batch through the buffer, which either forwards them straight away or withholds
  // them until the session reports an error. A session that never errors uploads nothing at all.
  const withheldEventBuffer = startWithheldEventBuffer(lifeCycle, sessionManager, recorderApi, (serverRumEvent) => {
    if (serverRumEvent.type === RumEventType.VIEW) {
      batch.upsert(serverRumEvent, serverRumEvent.view.id)
    } else {
      batch.add(serverRumEvent)
    }
  })

  telemetryEventObservable.subscribe((event) => batch.add(event, isTelemetryReplicationAllowed(configuration)))

  return {
    ...batch,
    stop: () => {
      // Drain released history while the batch is still listening, then flush its final messages.
      withheldEventBuffer.stop()
      batch.flush('session_expire')
      batch.stop()
      unsentEventsMirror.stop()
    },
  }
}
