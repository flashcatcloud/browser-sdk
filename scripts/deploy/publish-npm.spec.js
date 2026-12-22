const assert = require('node:assert/strict')
const { describe, it } = require('node:test')

const { getDistTag, isTransientPublishError, publishWithRetry } = require('./publish-npm.js')

void describe('publish-npm', () => {
  void it('leaves full releases on the default npm dist-tag', () => {
    assert.equal(getDistTag('0.7.0'), undefined)
    assert.equal(getDistTag('1.2.3'), undefined)
    assert.equal(getDistTag('0.7.0+build-123'), undefined)
  })

  void it('maps prerelease versions to their prerelease dist-tag', () => {
    assert.equal(getDistTag('0.5.0-beta.1'), 'beta')
    assert.equal(getDistTag('0.0.4-alpha.2'), 'alpha')
    assert.equal(getDistTag('1.0.0-rc.1'), 'rc')
    assert.equal(getDistTag('1.0.0-beta'), 'beta')
    assert.equal(getDistTag('1.0.0-0'), 'prerelease')
    assert.equal(getDistTag('1.0.0-latest.1'), 'prerelease')
  })

  void it('classifies Sigstore and transient registry/network errors as retryable', () => {
    assert.equal(
      isTransientPublishError(
        new Error('lerna ERR! TLOG_CREATE_ENTRY_ERROR error creating tlog entry - (409) an equivalent entry exists')
      ),
      true
    )
    assert.equal(isTransientPublishError(new Error('lerna ERR! CA_CREATE_SIGNING_CERTIFICATE_ERROR')), true)
    assert.equal(isTransientPublishError(new Error('lerna ERR! E408 Request Timeout')), true)
    assert.equal(isTransientPublishError(new Error('lerna ERR! E429 Too Many Requests')), true)
    assert.equal(isTransientPublishError(new Error('lerna ERR! E503 Service Unavailable')), true)
    assert.equal(isTransientPublishError(new Error('lerna ERR! E522 Connection Timed Out')), true)
    assert.equal(isTransientPublishError(new Error('request failed, reason: read ECONNRESET')), true)
    assert.equal(isTransientPublishError(new Error('lerna ERR! FETCH_ERROR reason: socket hang up')), true)
  })

  void it('does not classify auth or package validation errors as retryable', () => {
    assert.equal(isTransientPublishError(new Error('lerna ERR! E403 Forbidden - Trusted Publisher mismatch')), false)
    assert.equal(isTransientPublishError(new Error('lerna ERR! E401 Unauthorized')), false)
    assert.equal(isTransientPublishError(new Error('lerna ERR! ENEEDAUTH')), false)
    assert.equal(isTransientPublishError(new Error('lerna ERR! IDENTITY_TOKEN_READ_ERROR')), false)
    assert.equal(isTransientPublishError('TLOG_CREATE_ENTRY_ERROR'), false)
    assert.equal(
      isTransientPublishError(
        new Error(
          [
            'lerna http fetch GET https://registry.npmjs.org/foo attempt 1 failed with ECONNRESET',
            'lerna ERR! E403 Forbidden',
          ].join('\n')
        )
      ),
      false
    )
  })

  void it('retries transient publish errors, runs onRetry cleanup, and succeeds', async () => {
    let attempts = 0
    const events = []

    const result = await publishWithRetry(
      () => {
        attempts += 1
        events.push(`attempt:${attempts}`)
        if (attempts < 3) {
          throw new Error('lerna ERR! TLOG_CREATE_ENTRY_ERROR (409) an equivalent entry already exists')
        }
        return 'published'
      },
      {
        onRetry: () => {
          events.push('cleanup')
        },
        sleep: (ms) => {
          events.push(`sleep:${ms}`)
          return Promise.resolve()
        },
      }
    )

    assert.equal(result, 'published')
    assert.equal(attempts, 3)
    assert.deepEqual(events, ['attempt:1', 'cleanup', 'sleep:5000', 'attempt:2', 'cleanup', 'sleep:10000', 'attempt:3'])
  })

  void it('fails immediately on non-transient errors without retrying or running onRetry', async () => {
    let attempts = 0
    const events = []

    await assert.rejects(
      () =>
        publishWithRetry(
          () => {
            attempts += 1
            throw new Error('lerna ERR! E403 Forbidden')
          },
          {
            onRetry: () => {
              events.push('cleanup')
            },
            sleep: (ms) => {
              events.push(`sleep:${ms}`)
              return Promise.resolve()
            },
          }
        ),
      /E403 Forbidden/
    )

    assert.equal(attempts, 1)
    assert.deepEqual(events, [])
  })

  void it('rethrows after exhausting max attempts on persistent transient errors', async () => {
    let attempts = 0
    const events = []

    await assert.rejects(
      () =>
        publishWithRetry(
          () => {
            attempts += 1
            throw new Error('lerna ERR! E503 Service Unavailable')
          },
          {
            onRetry: () => {
              events.push('cleanup')
            },
            sleep: (ms) => {
              events.push(`sleep:${ms}`)
              return Promise.resolve()
            },
          }
        ),
      /E503 Service Unavailable/
    )

    assert.equal(attempts, 3)
    assert.deepEqual(events, ['cleanup', 'sleep:5000', 'cleanup', 'sleep:10000'])
  })
})
