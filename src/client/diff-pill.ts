/**
 * 改动提示牌(diff pill)— Codex 式浮签:一枚小胶囊浮在输入框卡片正上方
 * 居中,显示当前会话工作区的改动统计「N 个文件已更改 +A -D」,点击打开
 * 工作台并直达 Git 页签({@link WB_OPEN_PAGE_EVENT})。
 *
 * 数据走 `/ypuddin/git` 的 `numstat`(只报当前会话目录;非仓库 / 无改动 /
 * 功能关闭时整牌隐藏)。固定层按帧贴位 + MutationObserver 复检——和 GitBar
 * 同一个模式:绝不往 DSH 的 React 树里挂节点。轮询 4s,后台标签页暂停。
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/diff-pill
 */

import type { RemoteAccessStore } from './store.ts'
import type { GitSessionSource } from './git-ui.ts'
import { findComposerCard } from './git-ui.ts'
import { WB_OPEN_PAGE_EVENT } from './workbench.ts'

const GIT_ROUTE = '/ypuddin/git'
/** Poll cadence while mounted (numstat is two cheap git invocations). */
const POLL_MS = 4000

const STYLE_ID = 'ypuddin-diffpill-style'
const PILL_CSS = `
.yp-diffpill{position:fixed;z-index:15;display:none;align-items:center;gap:6px;padding:4px 12px;border-radius:999px;font-size:12px;line-height:1.5;white-space:nowrap;cursor:pointer;user-select:none;background:var(--dsw-alias-bg-layer-3,#fff);border:1px solid var(--dsw-alias-border-l2);box-shadow:0 2px 10px rgba(0,0,0,.1);color:var(--dsw-alias-label-secondary);transition:opacity .12s}
.yp-diffpill:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.12));color:var(--dsw-alias-label-primary)}
body:has(.yp-seat-pop, [data-trigger-menu], [data-slot='conversation.input.overlay'] [data-menu-material], .yp-gitpop[style*='block'], .yp-gitmenu[style*='block']) .yp-diffpill{opacity:0;pointer-events:none}
.yp-diffpill-add{color:#2ea043;font-weight:600;font-variant-numeric:tabular-nums}
.yp-diffpill-del{color:#e5534b;font-weight:600;font-variant-numeric:tabular-nums}
`

function ensureStyles(): () => void {
  document.getElementById(STYLE_ID)?.remove()
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = PILL_CSS
  document.head.append(style)
  return () => { if (style.isConnected) style.remove() }
}

interface Numstat { repo: boolean; files?: number; additions?: number; deletions?: number }

/** The floating chip; one instance per current session (re-created on switch). */
class DiffPill {
  private readonly root: HTMLElement
  private readonly label: HTMLElement
  private readonly add: HTMLElement
  private readonly del: HTMLElement
  private readonly observer: MutationObserver
  private readonly resizeObserver: ResizeObserver | undefined
  private observedHost: HTMLElement | undefined
  private readonly poll: number
  private stat: Numstat = { repo: false }
  private disposed = false
  private ensureRaf = 0
  private followRaf = 0
  private followUntil = 0
  /** Skip DOM churn when nothing visible changed. */
  private lastShown = ''

  constructor(private readonly sessionId: string) {
    this.label = document.createElement('span')
    this.add = document.createElement('span')
    this.add.className = 'yp-diffpill-add'
    this.del = document.createElement('span')
    this.del.className = 'yp-diffpill-del'
    this.root = document.createElement('div')
    this.root.className = 'yp-diffpill'
    this.root.title = '打开工作台 Git 页签'
    this.root.append(this.label, this.add, this.del)
    this.root.addEventListener('click', () => {
      window.dispatchEvent(new CustomEvent(WB_OPEN_PAGE_EVENT, { detail: 'git' }))
    })
    document.body.append(this.root)
    // React re-renders never own this node, but the composer card itself can
    // disappear or shift (view switch, sidebar slide, split drag, resize).
    // Ignore streaming chat-flow childList churn so we do not force synchronous
    // reflows every frame while the assistant is generating.
    this.observer = new MutationObserver((records) => {
      let hasAttr = false
      let relevant = false
      for (const r of records) {
        if (r.type === 'attributes') { hasAttr = true; relevant = true; break }
        const el = r.target.nodeType === 1 ? r.target as Element : r.target.parentElement
        if (el === null || el.closest("[data-slot='conversation.chat.flow']") === null) {
          relevant = true
        }
      }
      if (!relevant) return
      this.queueDock()
      if (hasAttr) this.follow(420)
    })
    this.observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['hidden', 'data-open', 'data-sidebar-right-open', 'data-sidebar-right-panel', 'data-rightbar-fullscreen', 'data-animating', 'data-dragging', 'data-yp-wb-dragging'],
    })
    this.resizeObserver = typeof ResizeObserver === 'undefined'
      ? undefined
      : new ResizeObserver(() => { this.queueDock() })
    this.resizeObserver?.observe(document.documentElement)
    window.addEventListener('resize', this.onResize)
    window.addEventListener('transitionend', this.onResize, true)
    this.poll = window.setInterval(() => {
      if (!document.hidden) void this.refresh()
    }, POLL_MS)
    document.addEventListener('visibilitychange', this.onVisible)
    void this.refresh()
  }

  private readonly onResize = (): void => { this.queueDock() }

  private readonly onVisible = (): void => {
    if (!document.hidden) void this.refresh()
  }

  private follow(ms: number): void {
    if (this.disposed) return
    this.followUntil = Math.max(this.followUntil, performance.now() + ms)
    if (this.followRaf !== 0) return
    const step = (): void => {
      this.followRaf = 0
      if (this.disposed) return
      this.dock()
      if (performance.now() < this.followUntil) this.followRaf = requestAnimationFrame(step)
    }
    this.followRaf = requestAnimationFrame(step)
  }

  private queueDock(): void {
    if (this.ensureRaf !== 0 || this.disposed) return
    this.ensureRaf = requestAnimationFrame(() => {
      this.ensureRaf = 0
      if (!this.disposed) this.dock()
    })
  }

  /** Keep the chip centered just above the composer card (and above .yp-gitcard if present). */
  private dock(): void {
    const files = this.stat.repo === true ? (this.stat.files ?? 0) : 0
    const fullscreenRightbar = document.querySelector('[data-rightbar-fullscreen]') !== null
      || Array.from(document.querySelectorAll<HTMLElement>('[data-sidebar-right-panel="fullscreen"][data-sidebar-right-open]')).some(el => el.closest('[hidden]') === null)
    const host = files > 0 && !fullscreenRightbar ? findComposerCard() : undefined
    if (host === undefined) {
      this.root.style.display = 'none'
      return
    }
    if (this.observedHost !== host) {
      if (this.observedHost !== undefined) this.resizeObserver?.unobserve(this.observedHost)
      this.observedHost = host
      this.resizeObserver?.observe(host)
    }
    const rect = host.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) {
      this.root.style.display = 'none'
      return
    }
    const gitCard = document.querySelector<HTMLElement>('.yp-gitcard')
    const gitRect = gitCard !== null && gitCard.offsetParent !== null ? gitCard.getBoundingClientRect() : undefined
    const anchorTop = gitRect !== undefined && gitRect.height > 0 && gitRect.left < rect.right && gitRect.right > rect.left
      ? Math.min(rect.top, gitRect.top)
      : rect.top
    // The pill measures itself; keep display on so offsetWidth is real.
    this.root.style.display = 'flex'
    const width = this.root.offsetWidth
    const height = this.root.offsetHeight
    const left = Math.max(8, Math.min(Math.round(rect.left + rect.width / 2 - width / 2), window.innerWidth - width - 8))
    this.root.style.left = `${String(left)}px`
    this.root.style.top = `${String(Math.max(8, Math.round(anchorTop - height - 8)))}px`
  }

  /** Re-read the working-tree totals and repaints only on actual change. */
  private async refresh(): Promise<void> {
    try {
      const res = await fetch(GIT_ROUTE, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ op: 'numstat', sessionId: this.sessionId }),
      })
      this.stat = res.ok ? await res.json() as Numstat : { repo: false }
    } catch {
      this.stat = { repo: false }
    }
    if (this.disposed) return
    const files = this.stat.repo === true ? (this.stat.files ?? 0) : 0
    const adds = this.stat.additions ?? 0
    const dels = this.stat.deletions ?? 0
    const key = `${String(files)}|${String(adds)}|${String(dels)}`
    if (key !== this.lastShown) {
      this.lastShown = key
      this.label.textContent = `${String(files)} 个文件已更改`
      this.add.textContent = `+${String(adds)}`
      this.del.textContent = `-${String(dels)}`
    }
    this.dock()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    clearInterval(this.poll)
    if (this.ensureRaf !== 0) { cancelAnimationFrame(this.ensureRaf); this.ensureRaf = 0 }
    if (this.followRaf !== 0) cancelAnimationFrame(this.followRaf)
    document.removeEventListener('visibilitychange', this.onVisible)
    window.removeEventListener('resize', this.onResize)
    window.removeEventListener('transitionend', this.onResize, true)
    this.observer.disconnect()
    this.resizeObserver?.disconnect()
    this.root.remove()
  }
}

/**
 * Install the pill: follows the same gitEnabled gate + current-session handle
 * as the branch bar — mounted while a conversation is open, swapped when the
 * session changes, gone when the switch turns off.
 * @param store - the toolbox settings store (gitEnabled gate).
 * @param sessionSource - where the current session id comes from.
 * @returns the effect disposer.
 */
export function installDiffPill(store: RemoteAccessStore, sessionSource: GitSessionSource): () => void {
  const removeStyles = ensureStyles()
  let pill: DiffPill | undefined
  let pillSession: string | undefined
  const sync = (): void => {
    const on = store.getSnapshot().value?.gitEnabled === true
    const session = on ? sessionSource.get() : undefined
    if (session === pillSession) return
    pill?.dispose()
    pill = undefined
    pillSession = session
    if (session !== undefined) pill = new DiffPill(session)
  }
  const unStore = store.subscribe(sync)
  const unSession = sessionSource.subscribe(sync)
  sync()
  return () => {
    unStore()
    unSession()
    pill?.dispose()
    pill = undefined
    pillSession = undefined
    removeStyles()
  }
}
