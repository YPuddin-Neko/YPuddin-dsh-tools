/**
 * 轮次状态条皮肤的 JS 半边:给官方「深度求索中...」那条(ui-chat 的 `_turnStatus`,
 * `running` 期间整轮常驻)打上当前活动的标记——`data-yp-activity`(图标)和
 * `data-yp-label`(文案)。活动从 ActivityFeed 来,和宠物是同一份推导;样式在
 * theme-stardew.ts 的对应段落里,拿不到活动时不打标记、官方原文原样显示。
 * 只在星露谷皮开着时工作(和 themes.ts 用同一个判定),皮一关就摘掉标记。
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/turn-status
 */

import type { RemoteAccessStore } from './store.ts'
import { ActivityFeed, type ActivitySources, type ActivityState } from './activity.ts'

const SELECTOR = "[class*='_turnStatus'][role='status'], button[data-turn-process]"
const ACTIVITY_ATTR = 'data-yp-activity'
const LABEL_ATTR = 'data-yp-label'

/** 文案按活动走;比官方那句多说一层"在干什么",图标在 CSS 里按同一个键换。 */
const LABELS: Record<string, string> = {
  'waiting': '等你回话…',
  'thinking': '思考中…',
  'answering': '落笔中…',
  'tool-read': '翻找中…',
  'tool-edit': '敲打中…',
  'tool-run': '施工中…',
  'tool-web': '取信中…',
  'tool-agent': '叫帮手…',
  'tool': '干活中…',
}

function keyOf(state: ActivityState): string | undefined {
  if (state.waiting) return 'waiting'
  return state.activity
}

function paint(el: Element, state: ActivityState): void {
  const key = keyOf(state)
  if (key === undefined) { clear(el); return }
  const label = LABELS[key] ?? ''
  // 0.1.7 disclosures own duration text and collapse state. Keep the
  // duration, but replace the stock sentence with the same activity copy as
  // the legacy status row. The duration is rendered by the theme so the
  // whole control keeps one visual language.
  if (el.hasAttribute('data-turn-process')) {
    el.setAttribute('data-yp-turn-status', '')
    el.setAttribute(ACTIVITY_ATTR, key)
    const official = el.querySelector<HTMLElement>("[class*='_label']")?.textContent ?? ''
    const suffix = official.match(/(?:[，,]\s*|\s+(?:for|in)\s+)(.+)$/i)?.[1]
    const displayLabel = suffix === undefined || suffix === '' ? label : `${label}，${suffix}`
    if (suffix !== undefined && suffix !== '') el.setAttribute('data-yp-duration', `，${suffix}`)
    else el.removeAttribute('data-yp-duration')
    if (el.getAttribute(LABEL_ATTR) !== displayLabel) el.setAttribute(LABEL_ATTR, displayLabel)
    return
  }
  if (el.getAttribute(ACTIVITY_ATTR) !== key) el.setAttribute(ACTIVITY_ATTR, key)
  if (el.getAttribute(LABEL_ATTR) !== label) el.setAttribute(LABEL_ATTR, label)
}

function clear(el: Element): void {
  el.removeAttribute(ACTIVITY_ATTR)
  el.removeAttribute(LABEL_ATTR)
  el.removeAttribute('data-yp-duration')
  el.removeAttribute('data-yp-turn-status')
}

/**
 * Install the status-line skin driver.
 * @param store - settings store (themeEnabled / themeActive decide activity).
 * @param sources - the same service accessors the pet uses.
 * @returns disposer.
 */
export function installTurnStatusSkin(store: RemoteAccessStore, sources: ActivitySources): () => void {
  const feed = new ActivityFeed(sources)
  let feedUnsub: (() => void) | undefined
  let observer: MutationObserver | undefined
  let active = false

  const elements = (): Element[] => Array.from(document.querySelectorAll(SELECTOR))
  const repaint = (): void => {
    const state = feed.getSnapshot()
    const rows = elements()
    const latest = rows.at(-1)
    for (const el of rows) {
      if (el === latest && (state.running || state.waiting)) paint(el, state)
      else clear(el)
    }
  }
  // 只有条子在场时才订阅推导(轮次结束条子卸载,推导也跟着停)。
  const syncFeed = (): void => {
    const present = document.querySelector(SELECTOR) !== null
    if (present && feedUnsub === undefined) {
      feedUnsub = feed.subscribe(repaint)
      repaint()
    } else if (!present && feedUnsub !== undefined) {
      feedUnsub()
      feedUnsub = undefined
    }
  }

  const start = (): void => {
    if (active) return
    active = true
    observer = new MutationObserver((records) => {
      let touched = false
      for (const record of records) {
        const target = record.target instanceof Element ? record.target : record.target.parentElement
        if (target?.closest(SELECTOR) != null) { touched = true; break }
        for (const node of record.addedNodes) {
          if (node instanceof Element && (node.matches(SELECTOR) || node.querySelector(SELECTOR) !== null)) { touched = true; break }
        }
        if (touched) break
        for (const node of record.removedNodes) {
          if (node instanceof Element && (node.matches(SELECTOR) || node.querySelector(SELECTOR) !== null)) { touched = true; break }
        }
        if (touched) break
      }
      if (touched) { syncFeed(); repaint() }
    })
    observer.observe(document.body, { childList: true, subtree: true, characterData: true })
    syncFeed()
    repaint()
  }
  const stop = (): void => {
    if (!active) return
    active = false
    observer?.disconnect()
    observer = undefined
    feedUnsub?.()
    feedUnsub = undefined
    for (const el of elements()) clear(el)
  }

  const sync = (): void => {
    const value = store.getSnapshot().value
    const on = value?.themeEnabled === true && value.themeActive === 'stardew'
    if (on) start()
    else stop()
  }
  const unsubStore = store.subscribe(sync)
  sync()
  return () => {
    unsubStore()
    stop()
  }
}
