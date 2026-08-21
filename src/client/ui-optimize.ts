/**
 * 原生功能优化(client 半)— cosmetic patches for DSH UI annoyances, applied
 * entirely in the browser (no host hook). Each tweak follows the `uiOptimize`
 * master switch AND its own per-item toggle (设置页可单独启停):
 * 1. Stats-line widen (`optStatsWide`): the session stats line under the
 *    composer is capped to the narrow message-column width, so a long line
 *    truncates; this drops the cap.
 * 2. Chat navigation rail (`optChatNav`): a thin vertical bar on the left edge
 *    showing one marker per user turn, with hover previews and click-to-scroll
 *    navigation.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/ui-optimize
 */

import type { RemoteAccessStore } from './store.ts'
import { installChatNav } from './chat-nav.ts'

const STYLE_TAG_ID = 'ypuddin-ui-optimize-style'

/** Class this feature stamps on the stats line so the override can target it. */
const STATS_MARK = 'yp-statsopt'

/**
 * Widen the marked stats line: drop the content-column cap and the large side
 * clearance so the full line fits on one row. `!important` beats the hashed
 * module rule (equal specificity, load-order-dependent otherwise).
 */
const CSS = `
.${STATS_MARK} {
  max-width: none !important;
  padding-left: 16px !important;
  padding-right: 16px !important;
}
`

/** The stats line always leads with the turn/step count: "N 轮 · N 步" (zh) or "N turns · N steps" (en). */
const STATS_LEAD = /\d+\s*(?:轮|turns?)\s*·\s*\d+\s*(?:步|steps?)/i

/**
 * Whether an element is DSH's composer stats line: a `<div>` whose children are
 * all `<span>` (the stat groups and separators) and whose text is the
 * pipe-separated stats leading with the turn/step count.
 * @param el - the candidate element.
 * @returns true when it is the stats line.
 */
function isStatsLine(el: Element): boolean {
  if (el.tagName !== 'DIV' || el.children.length === 0) return false
  for (const child of el.children) if (child.tagName !== 'SPAN') return false
  const text = el.textContent ?? ''
  return text.includes('|') && STATS_LEAD.test(text)
}

/** Stamp the mark on the stats line wherever it currently is (idempotent). */
function markStatsLine(): void {
  for (const el of document.querySelectorAll('div')) {
    if (!el.classList.contains(STATS_MARK) && isStatsLine(el)) el.classList.add(STATS_MARK)
  }
}

/**
 * Install the UI-optimization feature: while `uiOptimize` is on, inject the
 * override stylesheet, keep the stats line marked, and mount the chat navigation
 * rail; while off, remove all of them.
 * @param store - the settings store this reads the toggle from.
 * @returns the disposer tearing the feature down.
 */
export function installUiOptimize(store: RemoteAccessStore): () => void {
  let styleEl: HTMLStyleElement | undefined
  let observer: MutationObserver | undefined
  let chatNavDispose: (() => void) | undefined
  let scheduled = false

  const scan = (): void => { scheduled = false; markStatsLine() }
  const schedule = (): void => {
    if (scheduled) return
    scheduled = true
    // Coalesce mutation bursts (streaming appends fire many) into one scan.
    requestAnimationFrame(scan)
  }

  const enableStats = (): void => {
    if (styleEl === undefined) {
      styleEl = document.createElement('style')
      styleEl.id = STYLE_TAG_ID
      styleEl.textContent = CSS
      document.head.appendChild(styleEl)
    }
    if (observer === undefined && typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(schedule)
      observer.observe(document.body, { childList: true, subtree: true })
    }
    markStatsLine()
  }

  const disableStats = (): void => {
    observer?.disconnect()
    observer = undefined
    styleEl?.remove()
    styleEl = undefined
    for (const el of document.querySelectorAll(`.${STATS_MARK}`)) el.classList.remove(STATS_MARK)
  }

  // Each sub-tweak follows the master switch AND its own toggle. `!== false`
  // keeps an old host that predates the per-item fields behaving as "on" —
  // exactly the bundled behavior users had before the split.
  const sync = (): void => {
    const value = store.getSnapshot().value
    const master = value?.uiOptimize === true
    if (master && value?.optStatsWide !== false) enableStats()
    else disableStats()
    if (master && value?.optChatNav !== false) {
      if (chatNavDispose === undefined) chatNavDispose = installChatNav()
    } else {
      chatNavDispose?.()
      chatNavDispose = undefined
    }
  }
  const unsubscribe = store.subscribe(sync)
  sync()
  return () => {
    unsubscribe()
    disableStats()
    chatNavDispose?.()
    chatNavDispose = undefined
  }
}
