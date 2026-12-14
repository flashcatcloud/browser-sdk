import {
  NodePrivacyLevel,
  PRIVACY_ATTR_NAME,
  CENSORED_STRING_MARK,
  CENSORED_IMG_MARK,
  STABLE_ATTRIBUTES,
  isLongDataUrl,
  sanitizeDataUrl,
} from '@flashcatcloud/browser-rum-core'
import type { RumConfiguration } from '@flashcatcloud/browser-rum-core'
import { censoredImageForSize } from './serializationUtils'

export function serializeAttribute(
  element: Element,
  nodePrivacyLevel: NodePrivacyLevel,
  attributeName: string,
  configuration: RumConfiguration
): string | number | boolean | null {
  if (nodePrivacyLevel === NodePrivacyLevel.HIDDEN) {
    // dup condition for direct access case
    return null
  }
  const attributeValue = element.getAttribute(attributeName)
  if (
    nodePrivacyLevel === NodePrivacyLevel.MASK &&
    attributeName !== PRIVACY_ATTR_NAME &&
    !STABLE_ATTRIBUTES.includes(attributeName) &&
    attributeName !== configuration.actionNameAttribute
  ) {
    const tagName = element.tagName

    switch (attributeName) {
      // Mask Attribute text content
      case 'title':
      case 'alt':
      case 'placeholder':
      case 'aria-label':
        return CENSORED_STRING_MARK
      case 'name':
        if (tagName !== 'SLOT') {
          return CENSORED_STRING_MARK
        }
    }

    // mask image URLs
    if (tagName === 'IMG' && (attributeName === 'src' || attributeName === 'srcset')) {
      // generate image with similar dimension than the original to have the same rendering behaviour
      const image = element as HTMLImageElement
      if (image.naturalWidth > 0) {
        return censoredImageForSize(image.naturalWidth, image.naturalHeight)
      }
      const { width, height } = element.getBoundingClientRect()
      if (width > 0 || height > 0) {
        return censoredImageForSize(width, height)
      }
      // if we can't get the image size, fallback to the censored image
      return CENSORED_IMG_MARK
    }

    // mask source URLs
    if (tagName === 'SOURCE' && (attributeName === 'src' || attributeName === 'srcset')) {
      return CENSORED_IMG_MARK
    }
    // The `poster` is the image shown in the video's box before playback; replace it with a
    // placeholder sized to the video so the replay keeps the same layout and rendering.
    if (tagName === 'VIDEO' && attributeName === 'poster') {
      const video = element as HTMLVideoElement
      if (video.videoWidth > 0) {
        return censoredImageForSize(video.videoWidth, video.videoHeight)
      }
      const { width, height } = element.getBoundingClientRect()
      if (width > 0 || height > 0) {
        return censoredImageForSize(width, height)
      }
      return CENSORED_IMG_MARK
    }

    // mask <a> URLs
    if (tagName === 'A' && attributeName === 'href') {
      return CENSORED_STRING_MARK
    }

    // mask data-* attributes, unless the page styles this exact name/value pair: the value is then
    // already part of the recorded stylesheets, and replaying it is required for the rule to match
    // (e.g. `[data-orientation="horizontal"]` emitted by Tailwind `data-[...]` variants).
    if (
      attributeValue &&
      attributeName.startsWith('data-') &&
      !isStyledAttributeValue(element, attributeName, attributeValue)
    ) {
      return CENSORED_STRING_MARK
    }

    // mask iframe srcdoc
    if (tagName === 'IFRAME' && attributeName === 'srcdoc') {
      return CENSORED_STRING_MARK
    }
  }

  if (!attributeValue || typeof attributeValue !== 'string') {
    return attributeValue
  }

  // Minimum Fix for customer.
  if (isLongDataUrl(attributeValue)) {
    return sanitizeDataUrl(attributeValue)
  }

  return attributeValue
}

// Matches `[data-foo="bar"]` style exact-value attribute selectors (with an optional `i`/`s` flag),
// as serialized by the CSSOM.
const DATA_ATTRIBUTE_SELECTOR_REGEX =
  /\[\s*(data-[\w-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([\w-]+))\s*(?:[is]\s*)?\]/gi

interface StyleSheetSelectorCache {
  ruleCount: number
  pairs: Set<string>
}

const styleSheetSelectorCaches = new WeakMap<CSSStyleSheet, StyleSheetSelectorCache>()

function isStyledAttributeValue(element: Element, attributeName: string, attributeValue: string) {
  // A detached element is its own root and has no stylesheets
  const root = element.getRootNode() as Partial<DocumentOrShadowRoot>
  const pair = `${attributeName}=${attributeValue}`
  const styleSheets = Array.from(root.styleSheets || []).concat(root.adoptedStyleSheets || [])
  return styleSheets.some((styleSheet) => getStyleSheetSelectorPairs(styleSheet).has(pair))
}

const UNREADABLE_STYLESHEET_CACHE: StyleSheetSelectorCache = { ruleCount: -1, pairs: new Set() }

// Pairs are recomputed when the top-level rule count changes. Rules inserted inside a grouping
// rule (e.g. `@layer`) are not picked up until then: their values stay masked.
function getStyleSheetSelectorPairs(styleSheet: CSSStyleSheet): Set<string> {
  let cache = styleSheetSelectorCaches.get(styleSheet)
  if (cache === UNREADABLE_STYLESHEET_CACHE) {
    return cache.pairs
  }
  let rules: CSSRuleList
  try {
    rules = styleSheet.cssRules
  } catch {
    // cross-origin stylesheets can't be read; remember it to avoid throwing on every attribute
    styleSheetSelectorCaches.set(styleSheet, UNREADABLE_STYLESHEET_CACHE)
    return UNREADABLE_STYLESHEET_CACHE.pairs
  }
  if (!cache || cache.ruleCount !== rules.length) {
    cache = { ruleCount: rules.length, pairs: new Set() }
    collectSelectorPairs(rules, cache.pairs)
    styleSheetSelectorCaches.set(styleSheet, cache)
  }
  return cache.pairs
}

function collectSelectorPairs(rules: CSSRuleList, pairs: Set<string>) {
  for (const rule of Array.from(rules)) {
    const selectorText = (rule as CSSStyleRule).selectorText
    if (selectorText && selectorText.includes('[data-')) {
      DATA_ATTRIBUTE_SELECTOR_REGEX.lastIndex = 0
      let match: RegExpExecArray | null
      while ((match = DATA_ATTRIBUTE_SELECTOR_REGEX.exec(selectorText))) {
        const value = match[2] ?? match[3] ?? match[4]
        pairs.add(`${match[1].toLowerCase()}=${value.replace(/\\(.)/g, '$1')}`)
      }
    }
    // grouping rules (@media, @layer, @supports...) and nested style rules
    const childRules = (rule as CSSGroupingRule).cssRules
    if (childRules) {
      collectSelectorPairs(childRules, pairs)
    }
  }
}
