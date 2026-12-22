import { getCookie, setCookie } from '../src/browser/cookie'
import { toSessionState } from '../src/domain/session/sessionState'
import { SESSION_STORE_KEY } from '../src/domain/session/storeStrategies/sessionStoreStrategy'
import { ONE_MINUTE } from '../src/tools/utils/timeUtils'
import { registerCleanupTask } from './registerCleanupTask'

export function expireCookie() {
  setCookie(SESSION_STORE_KEY, 'isExpired=1', ONE_MINUTE)
}

export function getSessionState(sessionStoreKey: string) {
  return toSessionState(getCookie(sessionStoreKey))
}

/**
 * Simulates an opaque-origin document (ex: a sandboxed iframe without `allow-same-origin`), where
 * reading or writing document.cookie throws a SecurityError.
 */
export function mockUnreadableCookies() {
  const throwSecurityError = () => {
    throw new DOMException('Access is denied', 'SecurityError')
  }
  Object.defineProperty(document, 'cookie', {
    get: throwSecurityError,
    set: throwSecurityError,
    configurable: true,
  })

  registerCleanupTask(() => {
    delete (document as any).cookie
  })
}
