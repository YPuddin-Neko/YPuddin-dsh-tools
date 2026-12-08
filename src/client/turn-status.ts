/**
 * 轮次状态条皮肤的 JS 半边:给官方运行条(0.2.0 起 ui-chat 在对话流末尾渲染的
 * `[data-chat-running]`,只在会话运行时挂载)里图标 + 文字那一行打上当前活动的
 * 标记——`data-yp-activity`(图标)和 `data-yp-label`(文案 + 官方耗时);外层的
 * 纵向布局和分隔线保持官方原样。已完成轮次的
 * `button[data-turn-process]` 不再代表运行状态,不碰。活动从 ActivityFeed 来,
 * 和宠物是同一份推导;样式在 theme-stardew.ts 的对应段落里,拿不到活动时不打标记、
 * 官方原文原样显示。只在星露谷皮开着时工作(和 themes.ts 用同一个判定),皮一关就摘掉标记。
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/turn-status
 */

import type { RemoteAccessStore } from './store.ts'
import { ActivityFeed, type ActivitySources, type ActivityState } from './activity.ts'

const ALL_ROWS_SELECTOR = "[data-chat-running] > [class*='_runningContent']"
const SELECTOR = "[data-chat-running]:not([data-holding]) > [class*='_runningContent']"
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

/** 官方运行文案「深度求索中，用时 7秒 ···」里的耗时部分;英文界面是 "Deep diving for 7s ···"。 */
function durationOf(el: Element): string | undefined {
  const text = el.querySelector("[class*='_runningText']")?.textContent ?? ''
  const suffix = text.replace(/\s*(?:···|…|\.{3})\s*$/, '').match(/(?:[，,]\s*|\s+(?:for|in)\s+)(.+)$/i)?.[1]?.trim()
  return suffix === undefined || suffix === '' ? undefined : suffix
}

function paint(el: Element, state: ActivityState): void {
  const key = keyOf(state)
  if (key === undefined) { clear(el); return }
  const label = LABELS[key] ?? ''
  const duration = durationOf(el)
  const displayLabel = duration === undefined ? label : `${label}，${duration}`
  if (!el.hasAttribute('data-yp-turn-status')) el.setAttribute('data-yp-turn-status', '')
  if (el.getAttribute(ACTIVITY_ATTR) !== key) el.setAttribute(ACTIVITY_ATTR, key)
  if (el.getAttribute(LABEL_ATTR) !== displayLabel) el.setAttribute(LABEL_ATTR, displayLabel)
}

function clear(el: Element): void {
  el.removeAttribute(ACTIVITY_ATTR)
  el.removeAttribute(LABEL_ATTR)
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

  const isSidebarChat = (el: Element): boolean => el.closest('[data-sidebar-right-session], [data-sidebar-chat]') !== null
  const elements = (): Element[] => Array.from(document.querySelectorAll(SELECTOR)).filter(el => !isSidebarChat(el))
  const allElements = (): Element[] => Array.from(document.querySelectorAll(ALL_ROWS_SELECTOR))
  const repaint = (): void => {
    const state = feed.getSnapshot()
    const rows = elements()
    const latest = rows.at(-1)
    for (const el of allElements()) {
      if (el === latest && (state.running || state.waiting)) paint(el, state)
      else clear(el)
    }
  }
  // 只有主对话流里的条子在场时才订阅推导(排除右侧栏子智能体对话流;轮次结束条子卸载,推导也跟着停)。
  const syncFeed = (): void => {
    const present = elements().length > 0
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
        if (target?.closest("[data-chat-running]") != null) { touched = true; break }
        for (const node of record.addedNodes) {
          if (node instanceof Element && (node.matches(ALL_ROWS_SELECTOR) || node.querySelector(ALL_ROWS_SELECTOR) !== null)) { touched = true; break }
        }
        if (touched) break
        for (const node of record.removedNodes) {
          if (node instanceof Element && (node.matches(ALL_ROWS_SELECTOR) || node.querySelector(ALL_ROWS_SELECTOR) !== null)) { touched = true; break }
        }
        if (touched) break
      }
      if (touched) { syncFeed(); repaint() }
    })
    observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['data-holding'] })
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
    for (const el of allElements()) clear(el)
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
