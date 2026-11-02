import { mockUnreadableCookies, registerCleanupTask } from '../../test'
import { display } from '../tools/display'
import {
  areCookiesAuthorized,
  getCookie,
  getCurrentSite,
  getInitCookie,
  resetCurrentSiteCache,
  resetInitCookies,
} from './cookie'

describe('cookie', () => {
  describe('getCurrentSite', () => {
    beforeEach(() => {
      resetCurrentSiteCache()
      registerCleanupTask(resetCurrentSiteCache)
    })

    it('returns undefined when document.cookie is not accessible', () => {
      mockUnreadableCookies()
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
  })
})
