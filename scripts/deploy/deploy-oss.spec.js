const assert = require('node:assert/strict')
const { beforeEach, afterEach, describe, it, mock } = require('node:test')

process.env.OSS_REGION = 'oss-region'
process.env.OSS_ACCESS_KEY = 'oss-access-key'
process.env.OSS_SECRET_KEY = 'oss-secret-key'
process.env.OSS_BUCKET = 'oss-bucket'

const OSS = require('ali-oss')
const CDN = require('@alicloud/cdn20180510')
const { packages } = require('./lib/deploymentUtils')
const { main, isPrereleaseVersion, isHighestRelease } = require('./deploy-oss.js')

void describe('deploy-oss', () => {
  void it('detects prerelease versions', () => {
    assert.equal(isPrereleaseVersion('v0.0.4-alpha.2'), true)
    assert.equal(isPrereleaseVersion('v1.2.3-beta.1'), true)
    assert.equal(isPrereleaseVersion('v1.2.3-rc.1'), true)
    assert.equal(isPrereleaseVersion('v1.2.3'), false)
    assert.equal(isPrereleaseVersion('v0'), false)
  })

  void it('updates latest only for the highest full release', () => {
    const published = ['v0', 'v0.4.0', 'v0.5.0', 'v0.10.0', 'v0.11.0-beta.1', 'latest']
    assert.equal(isHighestRelease('v0.10.0', published), true)
    assert.equal(isHighestRelease('v0.10.1', [...published, 'v0.10.1']), true)
    assert.equal(isHighestRelease('v0.5.0', published), false)
    assert.equal(isHighestRelease('v0.9.1', [...published, 'v0.9.1']), false)
    assert.equal(isHighestRelease('v1.0.0', [...published, 'v1.0.0']), true)
    assert.equal(isHighestRelease('v1.0.0-beta.1', [...published, 'v1.0.0-beta.1']), false)
    assert.equal(isHighestRelease('v1.0.0-beta.1', ['v1.0.0-beta.1']), false)
  })

  void describe('CDN refresh', () => {
    let refreshedUrls
    let savedPackages

    beforeEach(() => {
      refreshedUrls = []
      // Nothing to upload: only the refresh requests matter here.
      savedPackages = packages.splice(0)
      mock.method(OSS.prototype, 'list', () => Promise.resolve({ prefixes: ['browser-sdk/v1.0.0/'] }))
      mock.method(CDN.default.prototype, 'refreshObjectCaches', (request) => {
        assert.equal(request.objectType, 'Directory')
        refreshedUrls.push(...request.objectPath.split('\n'))
        return Promise.resolve()
      })
    })

    afterEach(() => {
      mock.restoreAll()
      packages.push(...savedPackages)
    })

    void it('refreshes latest on every host for a full release', async () => {
      await main('prod', 'v1.0.0')
      assert.deepEqual(refreshedUrls, [
        'https://static.flashcat.cloud/browser-sdk/latest/',
        'https://static.flashduty.com/browser-sdk/latest/',
      ])
    })

    void it('refreshes the version directory on every host for a staging prerelease', async () => {
      await main('staging', 'v1.0.0-beta.1')
      assert.deepEqual(refreshedUrls, [
        'https://static.flashcat.cloud/browser-sdk-staging/v1.0.0-beta.1/',
        'https://static.flashduty.com/browser-sdk-staging/v1.0.0-beta.1/',
      ])
    })

    void it('does not refresh anything for a prod prerelease', async () => {
      await main('prod', 'v1.0.0-beta.1')
      assert.deepEqual(refreshedUrls, [])
    })
  })
})
