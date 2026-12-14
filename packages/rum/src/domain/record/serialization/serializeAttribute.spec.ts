import type { RumConfiguration } from '@flashcatcloud/browser-rum-core'
import {
  STABLE_ATTRIBUTES,
  DEFAULT_PROGRAMMATIC_ACTION_NAME_ATTRIBUTE,
  MAX_ATTRIBUTE_VALUE_CHAR_LENGTH,
  NodePrivacyLevel,
  PRIVACY_ATTR_NAME,
} from '@flashcatcloud/browser-rum-core'
import { serializeAttribute } from './serializeAttribute'

const DEFAULT_CONFIGURATION = {} as RumConfiguration

describe('serializeAttribute', () => {
  it('truncates "data:" URIs after long string length', () => {
    const node = document.createElement('p')

    const longString = new Array(MAX_ATTRIBUTE_VALUE_CHAR_LENGTH - 5).join('a')
    const maxAttributeValue = `data:,${longString}`
    const exceededAttributeValue = `data:,${longString}aa`
    const dataUrlAttributeValue = `data:,${longString}a`
    const truncatedValue = 'data:,[...]'
    const ignoredAttributeValue = `foos:,${longString}`

    node.setAttribute('test-okay', maxAttributeValue)
    node.setAttribute('test-truncate', exceededAttributeValue)
    node.setAttribute('test-truncate', dataUrlAttributeValue)
    node.setAttribute('test-ignored', ignoredAttributeValue)

    expect(serializeAttribute(node, NodePrivacyLevel.ALLOW, 'test-okay', DEFAULT_CONFIGURATION)).toBe(maxAttributeValue)
    expect(serializeAttribute(node, NodePrivacyLevel.MASK, 'test-okay', DEFAULT_CONFIGURATION)).toBe(maxAttributeValue)

    expect(serializeAttribute(node, NodePrivacyLevel.MASK, 'test-ignored', DEFAULT_CONFIGURATION)).toBe(
      ignoredAttributeValue
    )

    expect(serializeAttribute(node, NodePrivacyLevel.ALLOW, 'test-truncate', DEFAULT_CONFIGURATION)).toBe(
      truncatedValue
    )
    expect(serializeAttribute(node, NodePrivacyLevel.MASK, 'test-truncate', DEFAULT_CONFIGURATION)).toBe(truncatedValue)
    expect(serializeAttribute(node, NodePrivacyLevel.MASK, 'test-truncate', DEFAULT_CONFIGURATION)).toBe(truncatedValue)
  })

  it('does not mask the privacy attribute', () => {
    const node = document.createElement('div')
    node.setAttribute(PRIVACY_ATTR_NAME, NodePrivacyLevel.MASK)
    expect(serializeAttribute(node, NodePrivacyLevel.MASK, PRIVACY_ATTR_NAME, DEFAULT_CONFIGURATION)).toBe('mask')
  })

  it('masks data attributes', () => {
    const node = document.createElement('div')
    node.setAttribute('data-foo', 'bar')
    expect(serializeAttribute(node, NodePrivacyLevel.MASK, 'data-foo', DEFAULT_CONFIGURATION)).toBe('***')
  })

  describe('data attributes matched by a stylesheet selector', () => {
    let style: HTMLStyleElement
    let node: HTMLElement

    beforeEach(() => {
      style = document.createElement('style')
      document.head.appendChild(style)
      node = document.createElement('div')
      document.body.appendChild(node)
    })

    afterEach(() => {
      style.remove()
      node.remove()
    })

    function serializeMasked(attributeName: string, attributeValue: string) {
      node.setAttribute(attributeName, attributeValue)
      return serializeAttribute(node, NodePrivacyLevel.MASK, attributeName, DEFAULT_CONFIGURATION)
    }

    it('keeps the value when the exact name/value pair is styled', () => {
      style.textContent = '.a[data-orientation="horizontal"] { flex-direction: column; }'
      expect(serializeMasked('data-orientation', 'horizontal')).toBe('horizontal')
    })

    it('masks other values of a styled attribute', () => {
      style.textContent = '.a[data-orientation="horizontal"] { flex-direction: column; }'
      expect(serializeMasked('data-orientation', 'vertical')).toBe('***')
    })

    it('masks attributes that are only styled by presence or partial match', () => {
      style.textContent = '[data-user] { color: red; } [data-email^="john"] { color: red; }'
      expect(serializeMasked('data-user', 'john')).toBe('***')
      expect(serializeMasked('data-email', 'john@example.com')).toBe('***')
    })

    it('finds selectors nested in grouping rules', () => {
      style.textContent = '@layer utilities { @media (min-width: 0px) { .b[data-side="right"] { translate: 10px; } } }'
      expect(serializeMasked('data-side', 'right')).toBe('right')
    })

    it('handles case-sensitivity flags and upper-case attribute names', () => {
      style.textContent = '[data-Align="start" i] { color: red; }'
      expect(serializeMasked('data-align', 'start')).toBe('start')
    })

    it('handles escaped values', () => {
      style.textContent = '[data-label="a\\"b"] { color: red; }'
      expect(serializeMasked('data-label', 'a"b')).toBe('a"b')
    })

    it('picks up rules inserted after a previous serialization', () => {
      style.textContent = '.c { color: red; }'
      expect(serializeMasked('data-state', 'open')).toBe('***')
      style.sheet!.insertRule('[data-state="open"] { color: blue; }')
      expect(serializeMasked('data-state', 'open')).toBe('open')
    })

    it('looks at adopted stylesheets', () => {
      if (!('adoptedStyleSheets' in document)) {
        pending('adoptedStyleSheets not supported')
      }
      const sheet = new CSSStyleSheet()
      sheet.replaceSync('[data-variant="underline"] { color: red; }')
      document.adoptedStyleSheets = [sheet]
      try {
        expect(serializeMasked('data-variant', 'underline')).toBe('underline')
      } finally {
        document.adoptedStyleSheets = []
      }
    })

    it('does not unmask on allow-listed pairs when the privacy level is hidden', () => {
      style.textContent = '[data-orientation="horizontal"] { color: red; }'
      node.setAttribute('data-orientation', 'horizontal')
      expect(serializeAttribute(node, NodePrivacyLevel.HIDDEN, 'data-orientation', DEFAULT_CONFIGURATION)).toBeNull()
    })
  })

  describe('attributes used to generate CSS selectors', () => {
    it('does not mask the default programmatic action name attributes', () => {
      const node = document.createElement('div')
      node.setAttribute(DEFAULT_PROGRAMMATIC_ACTION_NAME_ATTRIBUTE, 'foo')
      expect(
        serializeAttribute(
          node,
          NodePrivacyLevel.MASK,
          DEFAULT_PROGRAMMATIC_ACTION_NAME_ATTRIBUTE,
          DEFAULT_CONFIGURATION
        )
      ).toBe('foo')
    })

    it('does not mask the user-supplied programmatic action name attributes when it is a data attribute', () => {
      const node = document.createElement('div')
      node.setAttribute('data-my-custom-action-name', 'foo')
      expect(
        serializeAttribute(node, NodePrivacyLevel.MASK, 'data-my-custom-action-name', {
          ...DEFAULT_CONFIGURATION,
          actionNameAttribute: 'data-my-custom-action-name',
        })
      ).toBe('foo')
    })

    it('does not mask the user-supplied programmatic action name attributes when it not a data attribute', () => {
      const node = document.createElement('div')
      node.setAttribute('my-custom-action-name', 'foo')
      expect(
        serializeAttribute(node, NodePrivacyLevel.MASK, 'my-custom-action-name', {
          ...DEFAULT_CONFIGURATION,
          actionNameAttribute: 'my-custom-action-name',
        })
      ).toBe('foo')
    })

    it('does not mask other attributes used to generate CSS selectors', () => {
      const node = document.createElement('div')
      node.setAttribute(STABLE_ATTRIBUTES[0], 'foo')
      expect(serializeAttribute(node, NodePrivacyLevel.MASK, STABLE_ATTRIBUTES[0], DEFAULT_CONFIGURATION)).toBe('foo')
    })
  })

  describe('image masking', () => {
    let image: Partial<Element> & { width: number; height: number; naturalWidth: number; naturalHeight: number }

    beforeEach(() => {
      image = {
        width: 0,
        height: 0,
        naturalWidth: 0,
        naturalHeight: 0,
        tagName: 'IMG',
        getAttribute() {
          return 'http://foo.bar/image.png'
        },
        getBoundingClientRect() {
          return { width: this.width, height: this.height } as DOMRect
        },
      }
    })

    it('should use an image with same natural dimension than the original one', () => {
      image.naturalWidth = 2000
      image.naturalHeight = 1000
      expect(serializeAttribute(image as Element, NodePrivacyLevel.MASK, 'src', DEFAULT_CONFIGURATION)).toBe(
        "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='2000' height='1000' style='background-color:silver'%3E%3C/svg%3E"
      )
    })

    it('should use an image with same rendering dimension than the original one', () => {
      image.width = 200
      image.height = 100
      expect(serializeAttribute(image as Element, NodePrivacyLevel.MASK, 'src', DEFAULT_CONFIGURATION)).toBe(
        "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='100' style='background-color:silver'%3E%3C/svg%3E"
      )
    })

    it("should use the censored image when original image size can't be computed", () => {
      expect(serializeAttribute(image as Element, NodePrivacyLevel.MASK, 'src', DEFAULT_CONFIGURATION)).toBe(
        'data:image/gif;base64,R0lGODlhAQABAIAAAMLCwgAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw=='
      )
    })
  })

  it('masks the name attribute but not the name of a slot', () => {
    const input = document.createElement('input')
    input.setAttribute('name', 'value')
    expect(serializeAttribute(input, NodePrivacyLevel.MASK, 'name', DEFAULT_CONFIGURATION)).toBe('***')

    // The name attribute of slots is structural shadow DOM metadata and should always be unmasked.
    const slot = document.createElement('slot')
    slot.setAttribute('name', 'value')
    expect(serializeAttribute(slot, NodePrivacyLevel.MASK, 'name', DEFAULT_CONFIGURATION)).toBe('value')
  })

  describe('video poster masking', () => {
    it('should replace the poster with a censored image', () => {
      const node = document.createElement('video')
      node.setAttribute('poster', 'data:image/gif;base64,R0lGODlhAQABAAAAACw=')
      expect(serializeAttribute(node, NodePrivacyLevel.MASK, 'poster', DEFAULT_CONFIGURATION)).toBe(
        'data:image/gif;base64,R0lGODlhAQABAIAAAMLCwgAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw=='
      )
      expect(serializeAttribute(node, NodePrivacyLevel.ALLOW, 'poster', DEFAULT_CONFIGURATION)).toBe(
        'data:image/gif;base64,R0lGODlhAQABAAAAACw='
      )
    })

    it('should not mask a poster attribute on other elements', () => {
      const node = document.createElement('div')
      node.setAttribute('poster', 'value')
      expect(serializeAttribute(node, NodePrivacyLevel.MASK, 'poster', DEFAULT_CONFIGURATION)).toBe('value')
    })
  })

  describe('iframe srcdoc masking', () => {
    it('should mask the srcdoc when privacy override set to mask', () => {
      const node = document.createElement('iframe')
      node.srcdoc = '<html><body>data-foo</body></html>">'
      node.setAttribute(PRIVACY_ATTR_NAME, 'mask')
      expect(serializeAttribute(node, NodePrivacyLevel.MASK, 'srcdoc', DEFAULT_CONFIGURATION)).toBe('***')
    })
  })
})
