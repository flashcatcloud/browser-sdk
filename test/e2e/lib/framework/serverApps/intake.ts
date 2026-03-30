import { createInflate, inflateSync } from 'zlib'
import connectBusboy from 'connect-busboy'
import express from 'express'

import cors from 'cors'
import type { BrowserSegmentMetadataAndSegmentSizes } from '@flashcatcloud/browser-rum/src/domain/segmentCollection'
import type { BrowserSegment } from '@flashcatcloud/browser-rum/src/types'
import type {
  IntakeRegistry,
  IntakeRequest,
  LogsIntakeRequest,
  ReplayIntakeRequest,
  RumIntakeRequest,
} from '../intakeRegistry'

interface IntakeRequestInfos {
  isBridge: boolean
  intakeType: IntakeRequest['intakeType']
  encoding: string | null
  transport: string | null
}

export function createIntakeServerApp(intakeRegistry: IntakeRegistry) {
  const app = express()

  app.use(cors())
  app.use(connectBusboy({ immediate: true }))

  app.post('/', (async (req, res) => {
    if (isActiveBeacon(req)) {
      res.status(202).end()
      return
    }
    const infos = computeIntakeRequestInfos(req)

    try {
      const intakeRequest = await readIntakeRequest(req, infos)
      intakeRegistry.push(intakeRequest)
    } catch (error) {
      console.error('Error while processing request:', error)
    }
    res.end()
  }) as express.RequestHandler)

  return app
}

// The daily active beacon (POST /api/v2/rum/active) is not an event batch: answer it the way the
// real intake does and keep it out of the registry, where it would fail the RUM event format check.
function isActiveBeacon(req: express.Request) {
  const ddforward = req.query.ddforward as string | undefined
  return !!ddforward && new URL(ddforward, 'https://example.org').pathname === '/api/v2/rum/active'
}

function computeIntakeRequestInfos(req: express.Request): IntakeRequestInfos {
  const ddforward = req.query.ddforward as string | undefined
  if (!ddforward) {
    throw new Error('ddforward is missing')
  }
  const { pathname, searchParams } = new URL(ddforward, 'https://example.org')

  const encoding = req.headers['content-encoding'] || searchParams.get('dd-evp-encoding')
  const transport =
    searchParams
      .get('ddtags')
      ?.split(',')
      .find((tag) => tag.startsWith('api:'))
      ?.slice('api:'.length) ?? null

  if (req.query.bridge === 'true') {
    const eventType = req.query.event_type
    return {
      isBridge: true,
      encoding,
      transport,
      intakeType: eventType === 'log' ? 'logs' : eventType === 'record' ? 'replay' : 'rum',
    }
  }

  let intakeType: IntakeRequest['intakeType']
  // pathname = /api/v2/rum
  const endpoint = pathname.split(/[/?]/)[3]
  if (endpoint === 'logs' || endpoint === 'rum' || endpoint === 'replay') {
    intakeType = endpoint
  } else {
    throw new Error("Can't find intake type")
  }
  return {
    isBridge: false,
    encoding,
    transport,
    intakeType,
  }
}

function readIntakeRequest(req: express.Request, infos: IntakeRequestInfos): Promise<IntakeRequest> {
  return infos.intakeType === 'replay'
    ? readReplayIntakeRequest(req, infos as IntakeRequestInfos & { intakeType: 'replay' })
    : readRumOrLogsIntakeRequest(req, infos as IntakeRequestInfos & { intakeType: 'rum' | 'logs' })
}

async function readRumOrLogsIntakeRequest(
  req: express.Request,
  infos: IntakeRequestInfos & { intakeType: 'rum' | 'logs' }
): Promise<RumIntakeRequest | LogsIntakeRequest> {
  const rawBody = await readStream(req)
  const encodedBody = infos.encoding === 'deflate' ? inflateSync(rawBody) : rawBody

  return {
    ...infos,
    events: encodedBody
      .toString('utf-8')
      .split('\n')
      .map((line): any => JSON.parse(line)),
  }
}

function readReplayIntakeRequest(
  req: express.Request,
  infos: IntakeRequestInfos & { intakeType: 'replay' }
): Promise<ReplayIntakeRequest> {
  return new Promise((resolve, reject) => {
    if (infos.isBridge) {
      readStream(req)
        .then((rawBody) => {
          resolve({
            ...infos,
            segment: {
              records: rawBody
                .toString('utf-8')
                .split('\n')
                .map((line): unknown => JSON.parse(line)),
            },
          } as ReplayIntakeRequest)
        })
        .catch(reject)
      return
    }

    let segmentPromise: Promise<{
      encoding: string
      filename: string
      mimetype: string
      segment: BrowserSegment
    }>
    let metadataPromise: Promise<BrowserSegmentMetadataAndSegmentSizes>

    req.busboy.on('file', (name, stream, info) => {
      const { filename, encoding, mimeType } = info
      if (name === 'segment') {
        segmentPromise = readStream(stream.pipe(createInflate())).then((data) => ({
          encoding,
          filename,
          mimetype: mimeType,
          segment: JSON.parse(data.toString()),
        }))
      } else if (name === 'event') {
        metadataPromise = readStream(stream).then(
          (data) => JSON.parse(data.toString()) as BrowserSegmentMetadataAndSegmentSizes
        )
      }
    })

    req.busboy.on('finish', () => {
      Promise.all([segmentPromise, metadataPromise])
        .then(([{ segment, ...segmentFile }, metadata]) => ({
          ...infos,
          segmentFile,
          metadata,
          segment,
        }))
        .then(resolve, reject)
    })
  })
}

function readStream(stream: NodeJS.ReadableStream): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const buffers: Buffer[] = []
    stream.on('data', (data: Buffer) => {
      buffers.push(data)
    })
    stream.on('error', (error) => {
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      reject(error)
    })
    stream.on('end', () => {
      resolve(Buffer.concat(buffers))
    })
  })
}
