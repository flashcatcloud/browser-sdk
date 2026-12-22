# Changelog

> **Legend**
>
> 💥 - Breaking change.
>
> ✨ - New feature.
>
> 🐛 - Bug fix.
>
> ⚡️ - Performance improvement.
>
> 📝 - Documentation.
>
> ⚗ - Experimental.
>
> See [Gitmoji](https://gitmoji.dev/) for a guide on the emojis used.

---

## v0.8.3

**Public Changes:**

- ✨ [RUM] include browser locale (`device.locale`, `device.locales`) and time zone (`device.time_zone`) on view events. [RUM] [RUM-REACT] [RUM-SLIM]
- 🐛 [RUM] retry Session Replay uploads on transient network errors (`status === 0`) once the intake endpoint has responded, reducing dropped replay segments. [RUM]
- 🐛 [RUM] [LOGS] avoid throwing a `TypeError` in the background task queue when a host page overrides `requestIdleCallback` and omits the `deadline` argument. [LOGS] [RUM] [RUM-REACT] [RUM-SLIM]
- 🐛 [RUM] [LOGS] handle cookie names containing regex special characters, and return `undefined` consistently for empty cookie values in `getCookie` and `getInitCookie`. [LOGS] [RUM] [RUM-REACT] [RUM-SLIM]
- 🐛 [RUM] [LOGS] keep primitive values unchanged during sanitization even if a host page modifies prototype `toJSON` methods. [LOGS] [RUM] [RUM-REACT] [RUM-SLIM]
- 🐛 [RUM] validate and sanitize view names passed to `startView()` and `setViewName()`, and drop custom duration vitals with negative durations. [RUM] [RUM-REACT] [RUM-SLIM]

**Internal Changes:**

- ✨ [RUM-10223] Add locale and timezone data to view event ([#3598](https://github.com/DataDog/browser-sdk/pull/3598)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- 🐛 Sanitize and validate name in startView/setViewName ([#4969](https://github.com/DataDog/browser-sdk/pull/4969)) [RUM] [RUM-REACT] [RUM-SLIM]
- 🐛 Keep primitive values unchanged during sanitization ([#4881](https://github.com/DataDog/browser-sdk/pull/4881)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- fix 🐛: fix regexp for cookie parsing ([#4527](https://github.com/DataDog/browser-sdk/pull/4527)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- 🐛 fix reading cookies containing special characters ([#4066](https://github.com/DataDog/browser-sdk/pull/4066)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- 🐛 Handle null deadline in taskQueue requestIdleCallback ([#4497](https://github.com/DataDog/browser-sdk/pull/4497)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- [PROF-13950] ⚡️ Use lazy initialization for getTimeZone [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- Merge pull request #90 from flashcatcloud/fix/upstream-reliability-and-locale
- fix: align getInitCookie empty value and retry assignment style [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- test: format synced files and wait microtasks in httpRequest retry specs [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- fix(replay): Retry session replay uploads after network errors ([#5334](https://github.com/DataDog/browser-sdk/pull/5334)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- fix(rum): Drop duration vitals with a negative duration ([#5317](https://github.com/DataDog/browser-sdk/pull/5317)) [RUM] [RUM-REACT] [RUM-SLIM]
- Merge pull request #88 from flashcatcloud/fix/taskqueue-null-deadline
- Merge pull request #73 from flashcatcloud/feat/npm-trusted-publishing
- ci(release): publish to npm only from the npm-publish environment
- ci(release): publish to npm through Trusted Publishing

## v0.8.2

**Public Changes:**

- 🐛 [RUM] [LOGS] send intermediate batches flushed on page exit via `sendBeacon`, and split oversized plain-text page-exit batches across multiple beacons so events are not cancelled during unload. [LOGS] [RUM] [RUM-REACT] [RUM-SLIM]
- 🐛 [RUM] stop postponing the 30-second flush timer when repeatedly upserting the same view. [RUM] [RUM-REACT] [RUM-SLIM]
- 🐛 [RUM] finalize ongoing click actions on all page-exit events (`beforeunload`, `visibilitychange` hidden, `freeze`) so clicks triggering navigation are not lost. [RUM] [RUM-REACT] [RUM-SLIM]
- 🐛 [RUM] [LOGS] raise the retry queue limit from 3 MiB to 20 MiB to reduce dropped uploads under network instability, especially for Session Replay. [LOGS] [RUM] [RUM-REACT] [RUM-SLIM]
- 🐛 [RUM] [LOGS] prevent stale Chromium session cookie locks from blocking session writes across tabs by expiring locks after 1 second, and stop attaching sessions older than 12 hours. [LOGS] [RUM] [RUM-REACT] [RUM-SLIM]
- 🐛 [LOGS] keep sending browser logs on long-lived pages after a session expires instead of dropping them 4 hours after expiration. [LOGS]
- 🐛 [RUM] [LOGS] handle inaccessible `document.cookie` (e.g. sandboxed iframes), skip read-only method instrumentation, preserve `fetch(url)` call arity, restore host `toJSON` hooks on `sanitize` errors, and avoid stack overflows on large Session Replay DOM mutations. [LOGS] [RUM] [RUM-REACT] [RUM-SLIM]

**Internal Changes:**

- 🐛 Don't break SDK init when document.cookie is not accessible ([#5178](https://github.com/DataDog/browser-sdk/pull/5178)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- 🐛 Avoid adding an undefined argument to fetch calls ([#5159](https://github.com/DataDog/browser-sdk/pull/5159)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- 🐛 Skip instrumentation of read-only properties ([#5049](https://github.com/DataDog/browser-sdk/pull/5049)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- 🐛 fix logs not being sent long after session expiration ([#4839](https://github.com/DataDog/browser-sdk/pull/4839)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- 🐛 make sure we never send data for very old sessions ([#4462](https://github.com/DataDog/browser-sdk/pull/4462)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- 🐛 Restore sanitize toJSON hooks after failures ([#4750](https://github.com/DataDog/browser-sdk/pull/4750)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- 🐛 [PANA-7563] Fix maximum call stack exceeded error when processing mutations ([#4694](https://github.com/DataDog/browser-sdk/pull/4694)) [RUM]
- 🐛 [RUM-13693] make sure click actions are sent on page exit ([#4070](https://github.com/DataDog/browser-sdk/pull/4070)) [RUM] [RUM-REACT] [RUM-SLIM]
- 🐛 [RUM-10366] mitigate cookie dead lock ([#3637](https://github.com/DataDog/browser-sdk/pull/3637)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- 🐛 [RUM-19391] Send oversized page-exit batches as several beacons ([#5218](https://github.com/DataDog/browser-sdk/pull/5218)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- 🐛 make sure we don't postpone batch indefinitely when upserting a view ([#4583](https://github.com/DataDog/browser-sdk/pull/4583)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- 🐛 [RUM-15239] Fix penultimate batch lost on unload when batch is near size limit ([#4385](https://github.com/DataDog/browser-sdk/pull/4385)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- 🐛 [PANA-3960] Allow more queued request data for better session replay reliability ([#3807](https://github.com/DataDog/browser-sdk/pull/3807)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- Merge pull request #87 from flashcatcloud/fix/upstream-p0-reliability
- Merge pull request #86 from flashcatcloud/fix/upstream-transport-reliability
- fix(rum-core): route cookieObservable through getCookie and clean up session helpers [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- test: adapt session lock fixtures and formatting for P0 upstream sync [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]

## v0.8.1

**Public Changes:**

- 🐛 [RUM] fix an issue where enabling `compressIntakeRequests` could corrupt the next compressed batch or send pending data twice after a page-exit flush. [RUM]

**Internal Changes:**

- 🐛 [RUM-11439] Fix deflate encoder sending data twice in some cases ([#3806](https://github.com/DataDog/browser-sdk/pull/3806)) [RUM]
- Merge pull request #85 from flashcatcloud/fix/deflate-finish-sync-upstream

## v0.8.0

**Public Changes:**

- ✨ [RUM] collect errors, `console.error` calls, fetch and XHR requests that happen before RUM starts. They are kept from the moment the SDK loads (up to 500 entries) and reported once RUM starts, including while RUM waits for `init()`, the remote configuration, a manual `startView()` or tracking consent. [RUM] [RUM-REACT] [RUM-SLIM]
- ✨ [LOGS] collect runtime errors from the moment the SDK loads. Before `init()` every console method is instrumented; after `init()` only the methods listed in `forwardConsoleLogs` stay instrumented. [LOGS]
- ✨ [RUM] break LCP and INP down into phases. `view.performance.lcp.sub_parts` reports `load_delay`, `load_time` and `render_delay`, which add up to the LCP together with `view.first_byte`; `view.performance.inp.sub_parts` reports `input_delay`, `processing_duration` and `presentation_delay`, which add up to the INP. [RUM] [RUM-REACT] [RUM-SLIM]
- 🐛 [RUM] [LOGS] ignore `__proto__` keys when reading contexts and SDK state from `localStorage`, cookies and the remote configuration, so a crafted stored value can no longer modify `Object.prototype`. [LOGS] [RUM] [RUM-REACT] [RUM-SLIM]
- 🐛 [RUM] [LOGS] stop sending logs and SDK telemetry once tracking consent is withdrawn. SDK telemetry is now sent in its own requests, to the same endpoint. [LOGS] [RUM] [RUM-REACT] [RUM-SLIM]
- 🐛 [RUM] remove the anonymous id from the session cookie when tracking consent is not granted, and create a new one when the session cookie is changed without it. [RUM] [RUM-REACT] [RUM-SLIM]
- 🐛 [RUM] Session Replay: mask `aria-label`, `name` and `<video poster>` under the `mask` privacy levels, and keep the `name` of `<slot>` elements, which shadow DOM relies on. [RUM]

**Internal Changes:**

- ✨ feat: enable INP subparts collection by default ([#4371](https://github.com/DataDog/browser-sdk/pull/4371)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- ✨ feat: enable LCP subparts collection by default ([#4368](https://github.com/DataDog/browser-sdk/pull/4368)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- ✨ [RUM-10145] collect errors on module evaluation ([#3622](https://github.com/DataDog/browser-sdk/pull/3622)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- 🐛 show view_update events in the developer extension
- 🐛 prevent log reporting after consent revocation ([#3680](https://github.com/DataDog/browser-sdk/pull/3680)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- 🐛 [RUMS-6434] Do not mask `<slot>` name attribute in session replay ([#5141](https://github.com/DataDog/browser-sdk/pull/5141)) [RUM]
- 🐛 [RUM-SR] Mask <video poster> under MASK privacy levels ([#5297](https://github.com/DataDog/browser-sdk/pull/5297)) [RUM]
- 🐛 Regenerate anonymousId when session cookie is altered without preserving aid ([#4203](https://github.com/DataDog/browser-sdk/pull/4203)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- 🐛 [RUM-11850] Remove anonymous Id when consent is not granted ([#3883](https://github.com/DataDog/browser-sdk/pull/3883)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- 🐛 read the fork's own stored state through tryJsonParse [RUM] [RUM-REACT] [RUM-SLIM]
- 🐛 [VULN-81506] fix prototype pollution via mergeInto and tryJsonParse ([#4820](https://github.com/DataDog/browser-sdk/pull/4820)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- 🐛 [RUM-19299] Only instrument the console APIs that are collected ([#5182](https://github.com/DataDog/browser-sdk/pull/5182)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- 🐛 honor strictest allowUntrustedEvents policy in XHR observable ([#4611](https://github.com/DataDog/browser-sdk/pull/4611)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- 🐛 Fix InvalidStateError when tracing buffered XHR requests ([#4423](https://github.com/DataDog/browser-sdk/pull/4423)) [RUM] [RUM-REACT] [RUM-SLIM]
- ✅ [RUM-10146] mock global performance buffer when mocking PerformanceObserver ([#3752](https://github.com/DataDog/browser-sdk/pull/3752)) [RUM] [RUM-REACT] [RUM-SLIM]
- Merge pull request #79 from flashcatcloud/fix/upstream-security-sync
- Merge pull request #81 from flashcatcloud/feat/rum-vitals-subparts-upstream
- Merge pull request #77 from flashcatcloud/feat/rum-early-data-upstream
- 🏷️ update rum-events-format ([#3923](https://github.com/DataDog/browser-sdk/pull/3923))
- ⚗️feat: collect INP sub-parts RUM-14310 ([#4158](https://github.com/DataDog/browser-sdk/pull/4158)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- ⚗️ feat: collect LCP subparts RUM-13818 ([#4104](https://github.com/DataDog/browser-sdk/pull/4104)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- 🏷️ update rum-events-format ([#3847](https://github.com/DataDog/browser-sdk/pull/3847)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- ♻️ [RUM-10900] Introduce assemble telemetry hook ([#3685](https://github.com/DataDog/browser-sdk/pull/3685)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- 🔈 [RUM-10284] collect telemetry before starting the session manager ([#3602](https://github.com/DataDog/browser-sdk/pull/3602)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- Extend masking cases to include aria-label and name ([#3961](https://github.com/DataDog/browser-sdk/pull/3961)) [RUM]
- ♻️ Route fetch, XHR, and console through bufferedDataObservable ([#4470](https://github.com/DataDog/browser-sdk/pull/4470)) [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- Merge pull request #74 from flashcatcloud/test/before-sampling-reentry
- test(rum-core): cover beforeSampling reaching back into the session [RUM] [RUM-REACT] [RUM-SLIM]
- Merge pull request #72 from flashcatcloud/docs/release-process
- Merge pull request #71 from flashcatcloud/docs/changelog-public-0.7
- docs(release): keep the version when preflight fails
- ci(release): read-only token by default and pin the DingTalk action
- ci(release): release only from the publish branch
- ci(release): stop yarn release without public notes and notify on Release failures
- docs(changelog): add the public changes of v0.7.0 and v0.7.1
- Merge pull request #70 from flashcatcloud/docs/agents-release-notes
- docs: add release notes rules to AGENTS.md
- Merge pull request #64 from flashcatcloud/feat/release-notes-from-changelog
- ci(release): keep the notes file out of the tree and survive long Internal sections
- ci(release): mark prerelease GitHub Releases and document the Public notes step
- Merge remote-tracking branch 'origin/publish' into feat/release-notes-from-changelog
- ci(release): publish the CHANGELOG public notes as the GitHub Release

## v0.7.1

**Public Changes:**

- 🐛 [RUM] stop resending events that were already delivered. Since v0.7.0, leaving a page through a link (when the page enters the back/forward cache), or while a `keepalive` request was still in flight, could leave a copy of delivered events behind, and the next page sent them again. Events from pages that crash or are killed are still recovered as before. [RUM] [RUM-REACT] [RUM-SLIM]

**Internal Changes:**

- Merge pull request #69 from flashcatcloud/feat/rum-backfill-keepalive-exit
- fix(core): keep keepalive payloads reportable and end leaving on comeback [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- fix(core): stop mirroring messages once the page is leaving [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- feat(core): count a keepalive fetch in flight on page exit as received [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]

## v0.7.0

**Public Changes:**

- ✨ [RUM] recover events lost when a page crashes or is killed. RUM events not yet sent, and requests waiting for a retry, are kept in IndexedDB (database `_fc_rum`) and sent by the next page of the same site and application, tagged `recovered:true`. Copies older than 7 days are dropped. Nothing changes where IndexedDB is unavailable, and withdrawing tracking consent deletes the stored copies. [RUM] [RUM-REACT] [RUM-SLIM]
- ✨ [RUM] add the session and view to browser crash reports. In browsers that support `window.crashReport` (Chromium 145+), the SDK writes `session_id`, `view_id`, `view_name`, `version`, `service`, `usr_id` and `usr_anonymous_id` into it, and the browser includes them in `body.crash_report_api` of the crash report sent to the endpoint declared by the page's `Reporting-Endpoints` header. Other browsers are not affected. [RUM] [RUM-REACT] [RUM-SLIM]

**Internal Changes:**

- Merge pull request #67 from flashcatcloud/feat/rum-crash-report-context
- fix(rum-core): address the review of the unsent events mirror [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- feat(core): keep the exit batch recoverable while the intake is failing [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- feat(rum-core): keep payloads held for retry in IndexedDB until the intake has them [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- feat(rum-core): keep unsent events recoverable until the intake answers [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- fix(rum-core): never take a live page's unsent events for a dead page's [RUM] [RUM-REACT] [RUM-SLIM]
- feat(rum-core): recover RUM events a page could not send before it died [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- Merge pull request #66 from flashcatcloud/fix/tag-release-pipeline
- ci(staging): trigger staging CDN deploys on push to staging branch
- ci(release): unify tag-triggered release pipeline for full and prerelease versions
- Merge pull request #65 from flashcatcloud/feat/rum-crash-report-context
- fix(rum-core): crash report keys review fixes [RUM] [RUM-REACT] [RUM-SLIM]
- fix(rum-core): clear crash report keys when the session ends [RUM] [RUM-REACT] [RUM-SLIM]
- feat(rum-core): attach session and view to browser crash reports [RUM] [RUM-REACT] [RUM-SLIM]

## v0.6.4

**Public Changes:**

- 🐛 [RUM] measure XHR and fetch durations with the monotonic clock (`performance.now()`), so long requests keep their resource timing (timing breakdown, `size`, `protocol`) when the system clock drifts against it during the request.

**Internal Changes:**

- Merge pull request #62 from flashcatcloud/fix/request-monotonic-duration

## v0.6.3

**Public Changes:**

- ✨ [RUM] report `session.ua_brands`: `navigator.userAgentData.brands` in the `Sec-CH-UA` header format (`"Brand";v="version", ...`), read once per page in Chromium browsers and left out where the API does not exist. Also sent with the active ping as `ua_brands`.
- ✨ [RUM] report the device screen as `display.screen.width` / `display.screen.height` (`screen.width` / `screen.height` in CSS pixels) on events and on the active ping, next to `display.viewport`.

**Internal Changes:**

- Merge pull request #61 from flashcatcloud/feat/report-ua-brands-screen
- style: format with prettier [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- fix(rum): keep the brand and screen specs runnable outside Chromium [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- feat(rum): send the brand list and the screen the page reads [RUM] [RUM-REACT] [RUM-SLIM]

## v0.6.2

**Internal Changes:**

- Merge pull request #59 from flashcatcloud/feat/report-automated-browsers
- feat(rum): collect from browsers driven by automation and mark them [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]

## v0.6.1

- ✨ RUM no longer starts in a browser driven by automation (`navigator.webdriver` is true:
  Selenium, Puppeteer, Playwright, headless crawlers). `init()` logs a warning and returns, so no
  session is created, no remote configuration is fetched, and nothing is sent, the active device
  report included. Such browsers often carry an ordinary browser user agent, so they cannot be told
  apart from real visitors after the fact. To collect from your own automated tests, set
  `navigator.webdriver` to false before the SDK loads.
- ✨ Each release is also published to `https://static.flashcat.cloud/browser-sdk/latest/`, which
  follows the highest release. Versioned paths are unchanged and never rewritten.

## v0.5.0

- ✨ RUM now reports the day's active device and logged-in user through a dedicated request
  (`POST /api/v2/rum/active`), sent as soon as the SDK starts in a visible page, again when a new
  user id is set, and again on the next local day. It is independent of `sessionSampleRate` and is
  not an event, so a short visit or a session the sampling draw did not keep still counts toward
  the day's unique visitors, which the console now answers from these reports merged with view
  events. Undelivered reports are kept (in the store `sessionPersistence` selects) and resent on a
  later page with their age; withdrawing tracking consent deletes them. Nothing is reported under
  an event bridge or in synthetics and CI sessions. Behind a `proxy`, the request travels inside
  `ddforward` like every other request, so an allow-listing proxy must be told about
  `/api/v2/rum/active`.
- 💥 `RumSessionManager` implementors: the interface gains a required `getAnonymousId()` method.

## v0.4.0

- ✨ With `remoteConfigurationEnabled`, a page that has no settings stored yet — a first visit, a
  private window, a browser that cleared its storage — now waits for the first settings before it
  starts collecting, for about a second at most, so that its first session is drawn on the delivered
  settings instead of the values passed to `init`. A page with settings stored never waits. This
  delays the start of such pages: uncaught errors and console errors raised during the wait are not
  collected, as before `init`.
- ✨ The wait is reported, in whole milliseconds, as `_dd.configuration.rc_wait` on the events of the
  session it preceded.
- 🐛 With `remoteConfigurationEnabled`, a session the page continued — from an earlier page or another
  subdomain — is now judged at start-up by the settings already in storage: an emergency stop
  (`sessionSampleRate: 0`) or a stricter `defaultPrivacyLevel` ends it right away instead of at its
  next renewal.
- 🐛 Tracking consent withdrawn before RUM started no longer lets a scheduled settings request go out.

## v0.3.2

- 🐛 The IE9-11 bundle (`fc-rum-legacy.js`) now sends `usr.id`, `usr.name`, `usr.email`,
  `account.id` and `account.name` as strings, as the modern bundle does. A numeric value, such as
  `setUser({ id: 12345 })`, used to go out as a number, and the intake rejected every event carrying
  it. Empty values and custom fields are sent unchanged.

## v0.3.1

- 🐛 With `remoteConfigurationEnabled`, settings stored by one release of a site are now read by
  the next. The stored settings used to be keyed by application version as well, so the first
  session a visitor started on a newly deployed release found nothing, was drawn on the init
  settings, and reported no remote configuration version. Entries left by earlier builds are no
  longer read and are swept after two days; the first session after upgrading the SDK uses the
  init settings once.

## v0.3.0

- 💥 **Breaking**: `startSessionReplayRecordingManually` no longer defaults to `true` on an init
  `sessionReplaySampleRate` of 0 when `remoteConfigurationEnabled` is on. The recorder now starts on
  its own, so a rate delivered from the console has something to withhold — and replays are uploaded
  and billed. A site that gates recording on consent by calling `startSessionReplayRecording()`
  itself must pass `startSessionReplayRecordingManually: true` explicitly; without it, a session
  starts recording before that call. The 🐛 entry below describes the same change.
- 💥 **Breaking for TypeScript code that calls our session APIs**:
  `SessionManager.updateSessionState`, exported from `@flashcatcloud/browser-core`, now takes an
  updater function `(state: SessionState) => Partial<SessionState> | undefined` instead of a
  `Partial<SessionState>`. Code that only uses the RUM entry points is unaffected; code that calls
  this method must wrap its patch in a function.
- ✨ Two new init options keep only the sessions that report an error, for customers who want every
  error investigated without storing and paying for every session. `sessionOnError` keeps the
  events of a session the plain `sessionSampleRate` draw missed: it records from the start, uploads
  nothing, and is never stored unless it reports an error — on the first error the withheld history,
  up to the last minute of it, is uploaded and collection continues. `sessionReplayOnError` does the
  same for the Session Replay of a session the plain `sessionReplaySampleRate` draw missed. Both are
  switches, default off, and apply only to what the plain rate did not already draw, so a session is
  never counted twice. Both can also be set from the console when `remoteConfigurationEnabled` is on.
  View events of such a session carry `sampled_for_error` / `sampled_for_error_replay` so a stored
  error session can be told apart from an ordinary one.

  Known limitations of the on-error switches:

  - A site that gates recording on consent by calling `startSessionReplayRecording()` itself must set
    `startSessionReplayRecordingManually: true` explicitly. With `remoteConfigurationEnabled` on and an
    init replay rate of 0, the recorder now starts on its own so a console-delivered rate has something
    to withhold — which would otherwise begin recording before the consent call.
  - On a single-page app, the released replay reaches back only to the start of the view the error
    happened in, while the released events reach back the full minute across views.
  - Leaving the page within a few seconds of a session's first error can lose part of a large release
    (roughly above 64 KiB, such as a busy minute of requests), compressed or not: a browser only
    guarantees a bounded amount of data at page exit. The views and the errors are sent first, so what
    is lost is the oldest of the other events, and possibly the page's final view update.
  - On a page with a very large DOM that changes constantly, a withheld replay re-takes a full snapshot
    each time its buffer overflows. Every visitor the plain replay rate did not draw pays that main
    thread cost, and the replay released before the error gets shorter. Prefer `sessionOnError` alone
    on such pages.
  - Withdrawing tracking consent after a session has reported its error still uploads what was withheld
    for it, all of which was collected while consent stood.

- 🐛 With `remoteConfigurationEnabled` on and an init `sessionReplaySampleRate` of 0 (or none), a Session
  Replay rate set in the console now takes effect: recording starts, and replays are uploaded and
  billed. Before, the rate was delivered but never started the recorder. Pass
  `startSessionReplayRecordingManually: true` to keep recording off until you start it yourself.

## v0.2.3

- ✨ A session sample rate published from the console that rises above 0 now ends the running
  session of a visitor whose session was drawn at 0, so collection starts at their next interaction
  instead of waiting for that session to end on its own — up to four hours. This is the case where
  waiting shows an operator who has just switched collection on nothing at all, which is
  indistinguishable from a broken integration. It joins the two changes that already did not wait:
  a stricter Session Replay privacy level, and a rate of 0. Nothing here happens without
  `remoteConfigurationEnabled: true`.
- 📝 Only a session drawn AT 0 is re-drawn, not every session that is not being collected. Those
  are different populations: a visitor who lost a draw at 30 had a coin flipped for them, and
  re-rolling the losers while the winners keep their sessions would put the real rate above the
  published one. While a rate of 0 is in force nothing is collected and no coin is flipped, so
  re-drawing everyone lands exactly on the new rate. A rate rising from one real value to another
  therefore still waits for the next session, as before.
- 📝 The rate a sampled-out session was drawn at is now recorded alongside the one a collected
  session was drawn at, in the same single `localStorage` entry this SDK already keeps for the
  draw. No new entry, no extra request. Without it a page that did not perform the draw — the
  second page of a visit, or another tab — could not tell the two populations above apart. The
  decision reads that record straight off storage rather than off what the page last saw of the
  draw: two sampled-out sessions look alike to the session store, so a tab can miss another tab
  ending one and drawing the next, and storage is the one place the current draw is always found.
- 📝 What you will see on the day you lift a rate off 0: visitors who were invisible start
  appearing within seconds of loading a page rather than at their next session, so collected volume
  climbs the same day rather than the next. That is the change taking effect, not a defect.

---

## v0.2.2

- 🐛 The settings cache no longer grows by one entry per release of your site. Entries are keyed by
  application version, because two releases served at the same time are entitled to different rates
  — but the entry a previous release used was never read or removed again, so on a site that
  deploys often they accumulated in the storage quota the page shares. New entries now record when
  they were refreshed, and one left untouched for two days is removed when the SDK starts. Entries
  written by older SDK builds are kept because they carry no refresh time, leaving a finite legacy
  residue while preventing the cache from growing without bound.

## v0.2.1

- ✨ Two changes published from the console now end the running session, so they reach the visitor
  at their next interaction instead of waiting for that session to end on its own: a stricter
  Session Replay privacy level, and a session sample rate of 0 — the emergency stop, which took up
  to four hours to stop anything before this. Both apply only while the visitor is being collected;
  one who is not records nothing and sends nothing, so neither change has anything to act on there.
  The session that ends is collected to its end as it began, so no recording is left masked in one
  half and plain in the other. Every other change still waits for the next session, including a
  loosening privacy level and a rate rising to 100 — for "collect this visitor now" there is
  `setForcedSession()`. Custom values wait on their own too, but not once `beforeSampling` turns
  them into a rate of 0. Nothing here happens without `remoteConfigurationEnabled: true`.
- 📝 How soon "does not wait" is depends on when this client next hears of the change, and it hears
  only at page load and at each new session — there is no timer. A visitor who keeps loading pages
  hears within seconds of the publish and their session ends there. A single tab that is never
  reloaded hears nothing until its session reaches the four-hour cap, so an always-on screen is the
  case this does least for; any other tab the same visitor loads ends the session they share.
- 📝 What you will see on the day you publish one of the two: session counts rise and average
  session length drops, because each affected visitor's running session is split at that moment,
  and a replay in progress ends at the split — the session that follows draws again, so it carries
  a new recording only if that draw keeps one. That is the change taking effect, not a defect.
- 📝 The two act on what actually changed, not on the activation mode recorded with the publish: a
  change the console files as "next session" still ends the running session if it is one of them.
- 📝 `beforeSampling` is now also consulted when settings arrive, away from any draw, to work out
  which rate would apply. It must stay free of side effects and answer the same way for the same
  input: a callback that draws its own lottery — answering 0 at random — can end a session that a
  steady answer would have left running.
- 📝 A session forced with `setForcedSession()` is not ended by a rate: forcing decides whether this
  visitor is collected, and every draw the page makes is collected whatever the console says, so
  ending it would only produce the same session again. A stricter privacy level still ends it,
  because forcing says nothing about how much of the page may be uploaded in the clear. The page
  forces the next session on its own, so the visit continues as two sessions.
- 📝 Turning remote configuration off is itself a change: the rates go back to the ones passed to
  `init`. On a site whose init rate is 0, switching it off stops collection at once rather than at
  the next session.

## v0.2.0

- 💥 **Breaking**: `remoteConfigurationId` is gone from `RumInitConfiguration`. It fetched a
  different endpoint under a different contract, and is replaced by `remoteConfigurationEnabled`.
  A site still passing it in JavaScript keeps working and gets the settings it passed to `init`;
  a TypeScript project passing it no longer compiles and should drop the option.
- 📝 Behind a `proxy`, the settings request travels to `/api/v2/rum/config`. A proxy that checks the
  forwarded path against a list of known intake paths must be told about this one, or the settings
  never arrive — the SDK keeps collecting with the values passed to `init`, so the only symptom is
  that the console appears to have no effect.
- 💥 **Breaking for TypeScript code that implements our interfaces**: `RumPublicApi` gains
  `setForcedSession` and `getRemoteConfig`, and `RumSessionManager` gains `setForcedSession`. Code
  that only calls these interfaces is unaffected; code that implements or hand-mocks them needs the
  new members. The two new methods are also absent from the legacy ES5 bundle, so feature-detect
  them if the same code runs against both.
- ✨ `remoteConfigurationEnabled` lets the sampling rates, the trace sample rate and the Session
  Replay privacy level be set from the console instead of only at `init`. Off by default: without
  it the SDK makes no extra request. A change applies to sessions created after it arrives, never
  to one already under way. `remoteConfigurationFetchTimeout` (default 3000 ms) bounds how long
  that request may take; an unusable value falls back to the default rather than refusing `init`.
- 📝 Withdrawing tracking consent now also removes the record of the sampling draw, which holds the
  session id. The session store was already rewritten without that id on withdrawal; this keeps the
  copy in `localStorage` from outliving it.
- 📝 This release reads `localStorage` on every site, not only those that opt into remote
  configuration: at start-up and at each new session it looks for the record of the sampling draw
  that session was created under, so that another tab on the same session, and the page load that
  restores it, report and trace it the same way. It only WRITES that record when a draw lands
  somewhere other than the values passed to `init` — which needs remote configuration,
  `beforeSampling`, or `setForcedSession()`; a site using none of them never writes. Sessions
  themselves are unaffected and stay in a cookie unless `sessionPersistence` says otherwise. Called
  out for privacy reviews.
- ✨ `beforeSampling` gives the application the last word on the rates at the moment a session is
  drawn, with the console's custom values in hand.
- ✨ `setForcedSession()` collects the current visitor regardless of the rates, and
  `getRemoteConfig()` returns the console's custom values verbatim.

## v0.1.1

Sessions on pages that stay open no longer run without end. A stored session whose state could not
say when it started was treated as still valid, and on a visible page the inactivity deadline is
pushed forward once a minute on its own — so the four hour cap was the only bound left, and it was
the one being skipped. Both bounds now collapse into a single deadline, whichever of the two comes
first, and a session that cannot produce one is ended rather than assumed young. A session that is
not sampled in is stamped and capped the same way; previously a sampled-out user on a long-lived
page never got to re-run the draw. The ES5 build follows the same rule, so a page that loads it
cannot revive a session the modern build has ended.

**What you may notice.** A screen left on and untouched — a wall dashboard, a monitoring view — now
ends its session at the four hour cap, and starts a new one when someone next interacts with the
page. If such a page had been holding a single session open for days, its data will appear to stop
four hours in. That is the cap working, not data being lost.

The ES5 build's verification page reports what went wrong when it cannot load the SDK, instead of
failing silently, and reloads by its own url so it works when served from a subdirectory.

Documentation now points at the SDK versions page for the version to use, and the ES5 build's CDN
examples point at paths that exist.

## v0.1.0

This release adds a separate ES5 build of the RUM Browser SDK for browsers without ES2015 support:
`fc-rum-legacy.js`, distributed through the CDN only. It was verified on real IE 9, 10 and 11, and
on IE 6 to IE 8 it loads and stays silent rather than disturbing the page it is on. See
`packages/rum-legacy/README.md` for how to load it, what it collects, and what it does not.

Releases now publish into a directory named for the release, `/browser-sdk/v0.1.0/`, rather than
one named for the major version. A url pins the version it names, and updating a self-hosted copy
means pointing at the next release. `scripts/deploy/sync-bundles.js` downloads a complete set.

**Internal Changes:**

- Merge pull request #27 from flashcatcloud/main
- Merge pull request #26 from flashcatcloud/chore/reconcile-publish-into-main
- test(rum-legacy): stop the time spent measurement drifting [RUM-LEGACY]
- test(rum-legacy): assert the view fields that reach the wire [RUM-LEGACY]
- fix(rum-legacy): survive the checks the merged CI actually runs [RUM-LEGACY]
- fix(deploy): duplicate whole expectations, not just their command line
- fix(deploy): teach the release tooling about the legacy bundle [RUM-LEGACY]
- Merge branch 'publish' into main
- Merge pull request #23 from flashcatcloud/feat/cdn-sync-and-delivery-docs
- Merge pull request #22 from flashcatcloud/feat/rum-legacy-es5
- chore(rum-legacy): satisfy the no-unsafe-return rule in the cookie spec [RUM-LEGACY]
- fix(rum-legacy): keep the session cookie as long as the modern bundle does [RUM-LEGACY]
- fix(rum-legacy): hold the session cookie contract across both builds [RUM-LEGACY]
- fix(deploy): close the paths where the sync gave up quietly
- refactor(deploy): leave the release path alone in the sync script
- fix(deploy): make the bundle sync keep the promise it prints
- fix(rum-legacy): rename the current view instead of starting a new one [RUM-LEGACY]
- fix(rum-legacy): keep stopSession and init to their public contracts [RUM-LEGACY]
- docs(rum-legacy): state what the page exit guard actually promises [RUM-LEGACY]
- docs(rum-legacy): confirm page load timings on IE9 [RUM-LEGACY]
- test(rum-legacy): make the harness answer the page load timing question [RUM-LEGACY]
- docs(rum-legacy): name the remaining divergences from the standard bundle [RUM-LEGACY]
- chore: keep the lockfile change to the dependency this adds
- fix(rum-legacy): make the documented loader route and parse correctly [RUM-LEGACY]
- fix(rum-legacy): stop losing consent, exits and view dates [RUM-LEGACY]
- fix(rum-legacy): write the session cookie the modern bundle can read [RUM-LEGACY]
- docs(rum-legacy): document bundle distribution and real-browser results [RUM-LEGACY]
- feat(deploy): add sync-bundles script to download deployed bundles
- fix(rum-legacy): survive the formatter and the pre-XHR engines in the harness [RUM-LEGACY]
- fix(rum-legacy): harden the verification harness on real Trident engines [RUM-LEGACY]
- feat(rum-legacy): guarantee silence on engines below the support floor [RUM-LEGACY]
- fix(rum-legacy): make the verification run fit a metered device session [RUM-LEGACY]
- feat(rum-legacy): add a real-browser verification harness [RUM-LEGACY]
- fix(rum-legacy): declare the content type the intake requires [RUM-LEGACY]
- fix(rum-legacy): reject a non-numeric sample rate, keep foreign cookie fields [RUM-LEGACY]
- fix(rum-legacy): copy context and configuration on the way in as well [RUM-LEGACY]
- fix(rum-legacy): recognise errors from other frames, stop leaking state [RUM-LEGACY]
- fix(rum-legacy): correct wall-clock durations, exit ordering and session reuse [RUM-LEGACY]
- fix(rum-legacy): guard browser callbacks and fix in-page referrer [RUM-LEGACY]
- fix(rum-legacy): apply sessionSampleRate and honour trackingConsent [RUM-LEGACY]
- fix(rum-legacy): send a closing view update when the page unloads [RUM-LEGACY]
- refactor(rum-legacy): remove duplicated object and error helpers [RUM-LEGACY]
- test(rum-legacy): verify behaviour without the modern browser APIs [RUM-LEGACY]
- feat(rum-legacy): expose the full public API surface [RUM-LEGACY]
- feat(rum-legacy): collect errors, page load timings and views [RUM-LEGACY]
- feat(rum-legacy): send batched events over XMLHttpRequest [RUM-LEGACY]
- feat(rum-legacy): add ES5 build target and compatibility gate [RUM-LEGACY]
- Merge pull request #21 from flashcatcloud/fix/tag-triggered-release
- fix(ci): make a pushed tag actually release again
- Merge pull request #16 from flashcatcloud/fix/replay-intake-hardcoded-ip
- fix(core): hardcode public staging intake host jira.flashcat.cloud [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- fix(core): remove hardcoded internal staging IP from intake sites [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]

## v0.0.7

**Internal Changes:**

- Merge pull request #19 from flashcatcloud/fix/ts7-compat-toolchain
- fix(ci): let package install scripts run again
- fix(ci): keep the yarn upgrade to the yarn path
- fix(ci): migrate the lockfile to the format the new yarn writes
- fix(ci): unblock releases from TypeScript 7
- Merge pull request #18 from flashcatcloud/feat/renderer-replay-direct-upload-publish
- fix(rum): stop collecting for the host while it has no session [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- docs: state what an empty host identifier means on the bridge [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- docs: make the FLASHCAT FORK markers name the right change [RUM] [RUM-REACT] [RUM-SLIM]
- fix(rum): keep intake credentials and stop backfilling usr.id under a host bridge [RUM] [RUM-REACT] [RUM-SLIM]
- feat(rum): keep collecting Session Replay in the page when a host bridge is present [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]

## v0.0.6

**Public Changes:**

- ✨ Add `trackWebVitals` configuration option to opt out of initial view (Web Vitals) metrics — FCP, LCP, FID and loading time. Disable it (`trackWebVitals: false`) for pages loaded in the background or pre-warmed (e.g. a hidden Electron window), where these metrics would otherwise be measured from an irrelevant navigation start and reported as abnormally large values. Defaults to `true`, so existing behavior is unchanged. ([#15](https://github.com/flashcatcloud/browser-sdk/pull/15)) [RUM] [RUM-REACT] [RUM-SLIM]

**Internal Changes:**

- Merge pull request #15 from flashcatcloud/feat/track-web-vitals

## v0.0.5

**Internal Changes:**

- Merge pull request #14 from flashcatcloud/fix/ci-baseline-followup
- test(e2e): use latest view update per view id in init scenario
- fix: CI baseline follow-up — replay focus misfire, BUILD_MODE leak, PATH precedence [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- Merge pull request #13 from flashcatcloud/chore/release-safety-automation
- test(logs): expect default usr.id from anonymous id in request spec [LOGS]
- Merge remote-tracking branch 'origin/publish' into chore/release-safety-automation
- Merge pull request #12 from flashcatcloud/feat/replay-resnapshot-on-reactivation
- chore: restore release safety baseline [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- test(replay): drive debounce test from REACTIVATE_DEBOUNCE constant [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- feat(replay): take a subsequent full snapshot on page re-activation [RUM]
- feat(replay): flush replay segment on page re-activation [RUM]
- feat(replay): add PAGE_REACTIVATED lifecycle event and bridge [RUM] [RUM-REACT] [RUM-SLIM]
- feat(replay): add createPageActivationObservable for inactive->active detection [FLAGGING] [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]
- Merge branch 'main' into publish
- feat: 跳过cdn发布

## v0.0.4-alpha.2

**Internal Changes:**

- Modified "Feat/session replay ([#8](https://github.com/DataDog/browser-sdk/pull/8))" ([#10](https://github.com/DataDog/browser-sdk/pull/10)) [RUM]

## v0.0.4-alpha.1

**Internal Changes:**

- chore: publish bugfix ([#9](https://github.com/DataDog/browser-sdk/pull/9))
- Feat/session replay ([#8](https://github.com/DataDog/browser-sdk/pull/8)) [RUM]

## v0.0.3-beta.2

**Internal Changes:**

- update v6.8.0

## v0.0.2

**Internal Changes:**

- rename flashcat [LOGS] [RUM] [RUM-REACT] [RUM-SLIM] [WORKER]

## v0.0.1

**Internal Changes:**

- init sdk
