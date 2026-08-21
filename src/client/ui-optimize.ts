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
 * 3. Stats-line live ticker (`optStatsLive`): DSH republishes the line's
 *    figures only at step boundaries (token usage exists only when a request
 *    settles), so during one long LLM request nothing on it moves; while the
 *    current session runs this appends a pulsing 「运行中 Xs」stopwatch that
 *    ticks every second and vanishes when the run settles.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/ui-optimize
 */

import type { RemoteAccessStore } from './store.ts'
import { installChatNav } from './chat-nav.ts'

const STYLE_TAG_ID = 'ypuddin-ui-optimize-style'

/** Class this feature stamps on the stats line so the overrides can target it. */
const STATS_MARK = 'yp-statsopt'
/** The live stopwatch chip's class (one instance, appended to the stats line). */
const LIVE_MARK = 'yp-statslive'

/**
 * Widen the marked stats line (`optStatsWide` only): drop the content-column
 * cap and the large side clearance so the full line fits on one row.
 * `!important` beats the hashed module rule (equal specificity,
 * load-order-dependent otherwise).
 */
const WIDEN_CSS = `
.${STATS_MARK} {
  max-width: none !important;
  padding-left: 16px !important;
  padding-right: 16px !important;
}
`

/** The live chip: DSH-sep lookalike divider, pulsing dot, ticking seconds. */
const LIVE_CSS = `
.${LIVE_MARK} { white-space: nowrap; margin-left: 4px; }
.${LIVE_MARK}::before { content: '|'; opacity: .35; margin-right: 8px; }
.${LIVE_MARK}-dot {
  display: inline-block; width: 6px; height: 6px; border-radius: 50%;
  background: var(--dsw-alias-button-primary-fill, #3b6ad4);
  margin-right: 5px; vertical-align: 0;
  animation: ${LIVE_MARK}-pulse 1.2s ease-in-out infinite;
}
@keyframes ${LIVE_MARK}-pulse { 0%, 100% { opacity: .3 } 50% { opacity: 1 } }
@media (prefers-reduced-motion: reduce) { .${LIVE_MARK}-dot { animation: none } }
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
  for (const child of el.children) {
    if (child.tagName !== 'SPAN') return false
  }
  const text = el.textContent ?? ''
  return text.includes('|') && STATS_LEAD.test(text)
}

/** Compact seconds label for the stopwatch: 45s under a minute, 2m42s beyond. */
function elapsedLabel(startedAt: number): string {
  const s = Math.max(0, Math.round((Date.now() - startedAt) / 1000))
  if (s < 60) return `${String(s)}s`
  return `${String(Math.floor(s / 60))}m${String(s % 60)}s`
}

/** Where the live ticker reads "is the current session running" from. */
export interface RunningSource {
  running(): boolean
  subscribe(callback: () => void): () => void
}

/**
 * Install the UI-optimization feature. Each sub-tweak follows the master
 * switch AND its own toggle; `!== false` keeps an old host that predates the
 * per-item fields behaving as "on" — exactly the bundled behavior users had
 * before the split.
 * @param store - the settings store the toggles are read from.
 * @param running - current-session running source (absent = no live ticker).
 * @returns the disposer tearing the feature down.
 */
export function installUiOptimize(store: RemoteAccessStore, running?: RunningSource): () => void {
  let widenStyle: HTMLStyleElement | undefined
  let liveStyle: HTMLStyleElement | undefined
  let observer: MutationObserver | undefined
  let chatNavDispose: (() => void) | undefined
  let scheduled = false

  // --- live stopwatch state ---
  let liveTimer: ReturnType<typeof setInterval> | undefined
  let runStartedAt = 0
  let wasRunning = false

  /** Stamp the locator mark on the stats line wherever it currently is (idempotent). */
  const markStatsLine = (): void => {
    for (const el of document.querySelectorAll('div')) {
      if (!el.classList.contains(STATS_MARK) && isStatsLine(el)) el.classList.add(STATS_MARK)
    }
  }

  const chipOf = (line: Element): HTMLSpanElement | null => line.querySelector(`.${LIVE_MARK}`)

  /**
   * Ensure the ticking chip sits at the end of the stats line and shows the
   * current elapsed label. React re-renders drop it (the line's children are
   * DSH's); the mutation observer lands right back here. During a session's
   * very first step no stats line exists yet — the chip simply attaches at the
   * first mutation after the line appears, mid-run.
   */
  const syncChip = (): void => {
    const line = document.querySelector(`.${STATS_MARK}`)
    if (line === null) return
    let chip = chipOf(line)
    if (chip === null) {
      chip = document.createElement('span')
      chip.className = LIVE_MARK
      const dot = document.createElement('span')
      dot.className = `${LIVE_MARK}-dot`
      chip.append(dot, document.createTextNode(''))
      line.appendChild(chip)
    }
    if (chip.lastChild !== null) chip.lastChild.textContent = `运行中 ${elapsedLabel(runStartedAt)}`
  }

  const removeChip = (): void => {
    for (const el of document.querySelectorAll(`.${LIVE_MARK}`)) el.remove()
  }

  const scan = (): void => {
    scheduled = false
    markStatsLine()
    if (liveTimer !== undefined) syncChip()
  }
  const schedule = (): void => {
    if (scheduled) return
    scheduled = true
    // Coalesce mutation bursts (streaming appends fire many) into one scan.
    requestAnimationFrame(scan)
  }

  /** The observer + locator mark serve both stats tweaks; on while either is. */
  const enableScanner = (): void => {
    if (observer === undefined && typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(schedule)
      observer.observe(document.body, { childList: true, subtree: true })
    }
    markStatsLine()
  }

  const disableScanner = (): void => {
    observer?.disconnect()
    observer = undefined
    for (const el of document.querySelectorAll(`.${STATS_MARK}`)) el.classList.remove(STATS_MARK)
  }

  // Each tweak owns its style tag — sharing one would leak the widen rules
  // into a live-only configuration (both target the same locator mark).
  const syncStyleTag = (widen: boolean, live: boolean): void => {
    if (widen && widenStyle === undefined) {
      widenStyle = document.createElement('style')
      widenStyle.id = STYLE_TAG_ID
      widenStyle.textContent = WIDEN_CSS
      document.head.appendChild(widenStyle)
    } else if (!widen && widenStyle !== undefined) {
      widenStyle.remove()
      widenStyle = undefined
    }
    if (live && liveStyle === undefined) {
      liveStyle = document.createElement('style')
      liveStyle.id = `${STYLE_TAG_ID}-live`
      liveStyle.textContent = LIVE_CSS
      document.head.appendChild(liveStyle)
    } else if (!live && liveStyle !== undefined) {
      liveStyle.remove()
      liveStyle = undefined
    }
  }

  const stopTicker = (): void => {
    if (liveTimer !== undefined) clearInterval(liveTimer)
    liveTimer = undefined
    removeChip()
  }

  /** Follow the running bit: start the 1s ticker on a rise, tear down on fall. */
  const syncTicker = (active: boolean): void => {
    const isRunning = active && running !== undefined && running.running()
    if (isRunning && liveTimer === undefined) {
      // A page loaded mid-run counts from now — undercounting beats guessing.
      if (!wasRunning) runStartedAt = Date.now()
      liveTimer = setInterval(() => { syncChip() }, 1000)
      syncChip()
    } else if (!isRunning && liveTimer !== undefined) {
      stopTicker()
    }
    wasRunning = isRunning
  }

  const sync = (): void => {
    const value = store.getSnapshot().value
    const master = value?.uiOptimize === true
    const widen = master && value?.optStatsWide !== false
    const live = master && value?.optStatsLive !== false
    syncStyleTag(widen, live)
    if (widen || live) enableScanner()
    else disableScanner()
    syncTicker(live)
    if (master && value?.optChatNav !== false) {
      if (chatNavDispose === undefined) chatNavDispose = installChatNav()
    } else {
      chatNavDispose?.()
      chatNavDispose = undefined
    }
  }
  const unsubscribeStore = store.subscribe(sync)
  const unsubscribeRunning = running?.subscribe(sync) ?? ((): void => undefined)
  sync()
  return () => {
    unsubscribeStore()
    unsubscribeRunning()
    stopTicker()
    disableScanner()
    syncStyleTag(false, false)
    chatNavDispose?.()
    chatNavDispose = undefined
  }
}
