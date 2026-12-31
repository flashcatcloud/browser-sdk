import { mockUnreadableCookies, registerCleanupTask } from '../../test'
import { display } from '../tools/display'
import {
  areCookiesAuthorized,
  deleteCookie,
  getCookie,
  getCurrentSite,
  getInitCookie,
  resetCurrentSiteCache,
  resetInitCookies,
  setCookie,
} from './cookie'

function mockUnwritableCookies() {
  Object.defineProperty(document, 'cookie', {
    get: () => '',
    set: () => {
      throw new DOMException('The object does not support the operation or argument.', 'InvalidAccessError')
    },
    configurable: true,
  })
  registerCleanupTask(() => {
    delete (document as any).cookie
  })
}

describe('cookie', () => {
  describe('setCookie', () => {
    it('returns true when writing document.cookie succeeds', () => {
      registerCleanupTask(() => {
        document.cookie = 'writable_cookie=;expires=Thu, 01 Jan 1970 00:00:00 GMT'
      })
      expect(setCookie('writable_cookie', 'bar', 1000)).toBe(true)
    })

    it('returns false without throwing when document.cookie is not accessible', () => {
      mockUnreadableCookies()
      expect(setCookie('foo', 'bar', 1000)).toBe(false)
    })

    it('returns false without throwing when writing document.cookie throws InvalidAccessError', () => {
      mockUnwritableCookies()
      expect(setCookie('foo', 'bar', 1000)).toBe(false)
    })

    it('rethrows unexpected errors so SDK telemetry can observe them', () => {
      Object.defineProperty(document, 'cookie', {
        get: () => '',
        set: () => {
          throw new Error('unexpected error')
        },
        configurable: true,
      })
      registerCleanupTask(() => {
        delete (document as any).cookie
      })

      expect(() => setCookie('foo', 'bar', 1000)).toThrowError('unexpected error')
    })
  })

  describe('deleteCookie', () => {
    it('returns true when deleting a cookie succeeds', () => {
      expect(deleteCookie('writable_cookie')).toBe(true)
    })

    it('returns false without throwing when writing document.cookie throws', () => {
      mockUnwritableCookies()
      expect(deleteCookie('foo')).toBe(false)
    })
  })

  describe('getCurrentSite', () => {
    beforeEach(() => {
      resetCurrentSiteCache()
      registerCleanupTask(resetCurrentSiteCache)
    })

    it('returns undefined when document.cookie is not accessible', () => {
      mockUnreadableCookies()
      expect(getCurrentSite()).toBeUndefined()
    })

    it('returns undefined when writing document.cookie throws', () => {
      mockUnwritableCookies()
      expect(getCurrentSite()).toBeUndefined()
    })
  })

  describe('getInitCookie', () => {
    beforeEach(() => {
      resetInitCookies()
      registerCleanupTask(resetInitCookies)
    })

    it('returns undefined when document.cookie is not accessible', () => {
      mockUnreadableCookies()
      expect(getInitCookie('foo')).toBeUndefined()
    })

    it('returns undefined when the cookie value is empty', () => {
      document.cookie = 'empty_init_cookie='
      registerCleanupTask(() => {
        document.cookie = 'empty_init_cookie=;expires=Thu, 01 Jan 1970 00:00:00 GMT'
      })
      expect(getInitCookie('empty_init_cookie')).toBeUndefined()
    })
  })

  describe('getCookie', () => {
    it('returns undefined when document.cookie is not accessible', () => {
      mockUnreadableCookies()
      expect(getCookie('foo')).toBeUndefined()
    })
  })

  describe('areCookiesAuthorized', () => {
    it('returns false and logs when document.cookie is not accessible', () => {
      const displayErrorSpy = spyOn(display, 'error')
      mockUnreadableCookies()

      expect(areCookiesAuthorized({})).toBe(false)
      expect(displayErrorSpy).toHaveBeenCalledOnceWith(jasmine.any(DOMException))
    })

    it('returns false without throwing when writing document.cookie throws', () => {
      mockUnwritableCookies()

      expect(areCookiesAuthorized({})).toBe(false)
    })
  })
})
