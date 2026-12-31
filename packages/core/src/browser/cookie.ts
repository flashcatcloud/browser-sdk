import { display } from '../tools/display'
import { ONE_MINUTE, ONE_SECOND } from '../tools/utils/timeUtils'
import { findCommaSeparatedValue, findCommaSeparatedValues, generateUUID } from '../tools/utils/stringUtils'

export interface CookieOptions {
  secure?: boolean
  crossSite?: boolean
  partitioned?: boolean
  domain?: string
}

export function setCookie(name: string, value: string, expireDelay: number = 0, options?: CookieOptions): boolean {
  const date = new Date()
  date.setTime(date.getTime() + expireDelay)
  const expires = `expires=${date.toUTCString()}`
  const sameSite = options && options.crossSite ? 'none' : 'strict'
  const domain = options && options.domain ? `;domain=${options.domain}` : ''
  const secure = options && options.secure ? ';secure' : ''
  const partitioned = options && options.partitioned ? ';partitioned' : ''
  // Writing document.cookie can throw SecurityError (opaque origins) or InvalidAccessError
  // (e.g. restricted WebViews) even after initial cookie authorization succeeded.
  // Only suppress these expected DOM errors so unexpected errors still reach SDK telemetry.
  try {
    document.cookie = `${name}=${value};${expires};path=/;samesite=${sameSite}${domain}${secure}${partitioned}`
    return true
  } catch (error) {
    if (isExpectedCookieWriteError(error)) {
      return false
    }
    throw error
  }
}

function isExpectedCookieWriteError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false
  }
  const name = (error as { name?: unknown }).name
  return name === 'SecurityError' || name === 'InvalidAccessError'
}

export function getCookie(name: string) {
  const value = findCommaSeparatedValue(readDocumentCookie(), name)

  if (value === '') {
    return
  }

  return value
}

let initCookieParsed: Map<string, string> | undefined

/**
 * Returns a cached value of the cookie. Use this during SDK initialization (and whenever possible)
 * to avoid accessing document.cookie multiple times.
 */
export function getInitCookie(name: string) {
  if (!initCookieParsed) {
    initCookieParsed = findCommaSeparatedValues(readDocumentCookie())
  }
  const value = initCookieParsed.get(name)
  if (value === '') {
    return
  }
  return value
}

/**
 * Accessing document.cookie throws a SecurityError in opaque-origin documents (ex: sandboxed iframes
 * without `allow-same-origin`). Treat them as having no cookies.
 */
function readDocumentCookie(): string {
  try {
    return document.cookie
  } catch {
    return ''
  }
}

export function resetInitCookies() {
  initCookieParsed = undefined
}

export function deleteCookie(name: string, options?: CookieOptions): boolean {
  return setCookie(name, '', 0, options)
}

export function areCookiesAuthorized(options: CookieOptions): boolean {
  try {
    if (document.cookie === undefined || document.cookie === null) {
      return false
    }
    // Use a unique cookie name to avoid issues when the SDK is initialized multiple times during
    // the test cookie lifetime
    const testCookieName = `dd_cookie_test_${generateUUID()}`
    const testCookieValue = 'test'
    if (!setCookie(testCookieName, testCookieValue, ONE_MINUTE, options)) {
      return false
    }
    const isCookieCorrectlySet = getCookie(testCookieName) === testCookieValue
    deleteCookie(testCookieName, options)
    return isCookieCorrectlySet
  } catch (error) {
    display.error(error)
    return false
  }
}

/**
 * No API to retrieve it, number of levels for subdomain and suffix are unknown
 * strategy: find the minimal domain on which cookies are allowed to be set
 * https://web.dev/same-site-same-origin/#site
 */
let getCurrentSiteCache: string | undefined
export function getCurrentSite() {
  if (getCurrentSiteCache === undefined) {
    // Use a unique cookie name to avoid issues when the SDK is initialized multiple times during
    // the test cookie lifetime
    const testCookieName = `dd_site_test_${generateUUID()}`
    const testCookieValue = 'test'

    const domainLevels = window.location.hostname.split('.')
    let candidateDomain = domainLevels.pop()!
    while (domainLevels.length && !getCookie(testCookieName)) {
      candidateDomain = `${domainLevels.pop()!}.${candidateDomain}`
      if (!setCookie(testCookieName, testCookieValue, ONE_SECOND, { domain: candidateDomain })) {
        return undefined
      }
    }
    if (!deleteCookie(testCookieName, { domain: candidateDomain })) {
      return undefined
    }
    getCurrentSiteCache = candidateDomain
  }
  return getCurrentSiteCache
}

export function resetCurrentSiteCache() {
  getCurrentSiteCache = undefined
}
