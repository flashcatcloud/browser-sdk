const { browserSdkVersion } = require('../lib/browserSdkVersion')
const { printError, printLog, runMain, timeout } = require('../lib/executionUtils')
const { command } = require('../lib/command')

const MAX_PUBLISH_ATTEMPTS = 3
const RETRY_DELAY_MS = 5000

// Sigstore's TLogClient defaults `fetchOnConflict` to false, so a timed-out Rekor write that
// actually succeeded fails on its internal retry with 409 (TLOG_CREATE_ENTRY_ERROR). Retrying
// `lerna publish from-package` is safe because it skips already-published packages and mints a
// fresh ephemeral signing certificate on each attempt.
const TRANSIENT_PUBLISH_ERROR_PATTERN =
  /\b(TLOG_CREATE_ENTRY_ERROR|TLOG_FETCH_ENTRY_ERROR|CA_CREATE_SIGNING_CERTIFICATE_ERROR|TSA_CREATE_TIMESTAMP_ERROR|E408|E429|E50[0234]|E52[0-4]|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ESOCKETTIMEDOUT|EAI_AGAIN|ENOTFOUND|EPIPE)\b|socket hang up/

const LERNA_ERROR_LINE_PATTERN = /^\s*lerna ERR!/

function isTransientPublishError(error) {
  if (!(error instanceof Error)) {
    return false
  }
  // When lerna emits fatal `ERR!` lines, classify only those so earlier non-fatal retry logs do
  // not trigger retries on a subsequent permanent failure (such as E403).
  const lernaErrorLines = error.message.split('\n').filter((line) => LERNA_ERROR_LINE_PATTERN.test(line))
  const textToCheck = lernaErrorLines.length > 0 ? lernaErrorLines.join('\n') : error.message
  return TRANSIENT_PUBLISH_ERROR_PATTERN.test(textToCheck)
}

async function publishWithRetry(publishFn, { onRetry, sleep = timeout } = {}) {
  for (let attempt = 1; attempt <= MAX_PUBLISH_ATTEMPTS; attempt += 1) {
    try {
      return await publishFn()
    } catch (error) {
      if (attempt === MAX_PUBLISH_ATTEMPTS || !isTransientPublishError(error)) {
        throw error
      }
      const delayMs = RETRY_DELAY_MS * attempt
      printError(
        `Transient npm publish error on attempt ${attempt}/${MAX_PUBLISH_ATTEMPTS}; retrying in ${delayMs}ms:\n${error.message}`
      )
      if (onRetry) {
        await onRetry()
      }
      await sleep(delayMs)
    }
  }
}

// Prereleases must never land on npm's default `latest` dist-tag: route `0.7.0-beta.1` to `beta`,
// `0.7.0-rc.1` to `rc`, etc., and fall back to `prerelease` for numeric or `latest` identifiers.
function getDistTag(version) {
  const withoutBuild = version.split('+')[0]
  const dashIndex = withoutBuild.indexOf('-')
  if (dashIndex === -1) {
    return undefined
  }
  const prerelease = withoutBuild.slice(dashIndex + 1)
  const match = /^([A-Za-z][0-9A-Za-z]*)/.exec(prerelease)
  const tag = match ? match[1] : undefined
  if (!tag || tag.toLowerCase() === 'latest') {
    return 'prerelease'
  }
  return tag
}

if (require.main === module) {
  runMain(async () => {
    printLog('Building the project')
    command`yarn build`.withEnvironment({ BUILD_MODE: 'release' }).run()
    const distTag = getDistTag(browserSdkVersion)
    const distTagArgs = distTag ? ['--dist-tag', distTag] : []

    printLog(
      distTag ? `Publishing ${browserSdkVersion} under dist-tag "${distTag}"` : `Publishing ${browserSdkVersion}`
    )
    // No token here: lerna authenticates each package through npm Trusted Publishing (GitHub OIDC).
    await publishWithRetry(() => command`yarn lerna publish from-package --yes ${distTagArgs}`.run(), {
      // Lerna writes `gitHead` into workspace `package.json` files before publishing and only resets
      // them after `publishPacked()` succeeds; restore tracked files before retrying so the next
      // `lerna publish` invocation does not fail its clean-working-tree check (EUNCOMMIT).
      onRetry: () => command`git checkout -- .`.run(),
    })
  })
}

module.exports = {
  getDistTag,
  isTransientPublishError,
  publishWithRetry,
}
