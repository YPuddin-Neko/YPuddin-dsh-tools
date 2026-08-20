/**
 * Git 工具 browser half — the branch selector bar above the composer and the
 * commit-graph overlay, talking to the host git route (`/ypuddin/git`).
 *
 * Built with plain DOM (no react-dom): the chip lives in a `position:fixed`
 * layer docked each animation frame into the DEAD SPACE of the composer's own
 * bottom control row (between the access-mode button and the model selector,
 * both found by stable aria-labels) — inside the card, so it can never cover
 * chat content, and DSH's React tree and layout are never touched. It mounts
 * only while the feature is on AND the current session's directory is a git
 * work tree, and hides when the row's free gap is too narrow.
 *
 * The UI names only the current SESSION (from the `sessions` client service);
 * the host resolves the directory from the session header itself, so no path
 * ever originates in the browser.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/git-ui
 */

import type { RemoteAccessStore } from './store.ts'
import { layoutGraph } from './git-graph.ts'
import type { GraphLayout } from './git-graph.ts'

const GIT_ROUTE = '/ypuddin/git'
/** Page size for the graph's incremental history loads. */
const LOG_PAGE = 200
/** Lane geometry: px per lane column and per row. */
const LANE_W = 10
const ROW_H = 30
/** Lanes beyond this clamp to the last column (keeps ancient wide history readable). */
const MAX_LANES = 20
/** Lanes from this index on render faded, so deep parallel history stops dominating the left edge. */
const FADE_LANE = 12
/** The trunk's fixed color (matches the brand blue of the HEAD badge). */
const TRUNK_COLOR = '#3b6ad4'
/** Side-branch palette (warm/muted, distinct from the trunk blue). */
const LANE_COLORS = ['#f28e2b', '#59a14f', '#e15759', '#b07aa1', '#76b7b2', '#c9a227', '#9c755f']

/** Where the current conversation's session id comes from. */
export interface GitSessionSource {
  /** The current session id, or undefined when no conversation is open. */
  get(): string | undefined
  /** Subscribe to changes (session/workspace switches); returns the unsubscriber. */
  subscribe(callback: () => void): () => void
}

interface GitBranch { name: string; remote: boolean; sha: string }
interface GitInfo {
  repo: boolean; repoName?: string; branch?: string; head?: string; dirty?: boolean
  changes?: number; ahead?: number; behind?: number; branches?: GitBranch[]; omittedBranches?: number; message?: string
}
interface GitCommit { sha: string; parents: string[]; author: string; time: number; refs: string[]; subject: string }

/** PUT one git op to the host route; throws the host's error message. */
async function gitOp<T>(body: object): Promise<T> {
  const res = await fetch(GIT_ROUTE, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const parsed = await res.json().catch(() => ({})) as T & { error?: string }
  if (!res.ok) {
    // An op this client sends but the running host predates answers `unknown
    // op` — that is a stale host, not a git failure.
    if (parsed.error === 'unknown op') throw new Error('运行中的 DSH 还是旧版插件(缺少该操作),重启 DSH 后再试。')
    throw new Error(parsed.error ?? `git 请求失败 (${String(res.status)})`)
  }
  return parsed
}

const STYLE_ID = 'ypuddin-git-style'

/** The git UI stylesheet: ghost chip in the composer row, refined graph panel. */
const GIT_CSS = `
.yp-gitcard {
  display: flex; align-items: center; gap: 9px; box-sizing: border-box;
  margin: 0 auto -14px; padding: 6px 16px 20px; font-size: 12px; line-height: 1.4;
  border-radius: 14px 14px 0 0; cursor: pointer; user-select: none;
  background: var(--dsw-alias-bg-layer-2, #f1f2f5); color: var(--dsw-alias-label-secondary, #565d68);
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.16)); border-bottom: none;
}
.yp-gitcard:hover { background: var(--dsw-alias-bg-layer-3, #e9ebef); }
.yp-gitcard-name { font-weight: 700; max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-primary, #1f2329); }
.yp-gitcard-branch { display: inline-flex; align-items: center; gap: 5px; font-weight: 500; min-width: 0; }
.yp-gitcard-branch > span { max-width: 160px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.yp-gitcard-spacer { flex: 1; }
.yp-gitcard-changes { font-size: 11px; color: #c8862d; flex: 0 0 auto; font-weight: 600; }
.yp-gitcommit {
  border: none; cursor: pointer; border-radius: 999px; padding: 3px 13px; font-size: 11px;
  background: var(--dsw-alias-button-primary-fill, #3b6ad4); color: var(--dsw-alias-label-primary-foreground, #fff); flex: 0 0 auto; font-weight: 500;
}
.yp-gitcommit:hover { filter: brightness(1.1); }
.yp-gitcommit[disabled] { opacity: .55; cursor: default; }
.yp-gitpush {
  border: 1px solid var(--dsw-alias-brand-primary, #3b6ad4); cursor: pointer; border-radius: 999px;
  padding: 2px 12px; font-size: 11px; background: transparent;
  color: var(--dsw-alias-brand-primary, #3b6ad4); flex: 0 0 auto; font-weight: 500;
}
.yp-gitpush:hover { background: rgba(59,106,212,.08); }
.yp-gitpush[disabled] { opacity: .55; cursor: default; }
.yp-gitcard-hint { font-size: 11px; opacity: .45; flex: 0 0 auto; }
.yp-gitpop {
  position: fixed; width: 340px; z-index: 5000; border-radius: 12px; padding: 12px; display: none;
  background: var(--dsw-alias-bg-base, #fff); color: var(--dsw-alias-label-primary, #1f2329);
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.18));
  box-shadow: 0 12px 40px rgba(0,0,0,.18); box-sizing: border-box;
}
.yp-gitpop .yp-input { width: 100%; box-sizing: border-box; display: block; }
.yp-gitpop-row { display: flex; gap: 8px; margin-top: 10px; align-items: center; }
.yp-gitpop-err { color: #e15759; font-size: 11px; flex: 1; overflow-wrap: anywhere; }
.yp-gitbar-sha { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; opacity: .55; font-weight: 400; }
.yp-gitbar-dirty { width: 6px; height: 6px; border-radius: 50%; background: #e15759; flex: 0 0 auto; }
.yp-gitmenu {
  position: fixed; width: 320px; max-height: 380px; box-sizing: border-box;
  overflow: auto; display: none; border-radius: 12px; padding: 6px; z-index: 5000;
  background: var(--dsw-alias-bg-base, #fff); color: var(--dsw-alias-label-primary, #1f2329);
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.18));
  box-shadow: 0 12px 40px rgba(0,0,0,.18);
}
.yp-gitmenu-sep { height: 1px; background: var(--dsw-alias-border-l2, rgba(128,128,128,.16)); margin: 5px 8px; }
.yp-gitmenu-title { font-size: 10px; opacity: .5; padding: 7px 10px 3px; letter-spacing: .05em; }
.yp-gitmenu-filter {
  width: calc(100% - 12px); margin: 4px 6px; box-sizing: border-box;
  padding: 6px 9px; border-radius: 8px; font-size: 12.5px; outline: none;
  background: var(--dsw-alias-bg-layer-3, rgba(128,128,128,.08));
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.22));
  color: var(--dsw-alias-label-primary, #1f2329);
}
.yp-gitmenu-note { font-size: 11px; opacity: .5; padding: 7px 10px; }
.yp-gitmenu-item { display: flex; gap: 8px; align-items: center; padding: 6px 10px; border-radius: 8px; cursor: pointer; font-size: 12.5px; }
.yp-gitmenu-item:hover { background: rgba(128,128,128,.10); }
.yp-gitmenu-item[data-current] { font-weight: 700; cursor: default; }
.yp-gitmenu-item[data-current]:hover { background: transparent; }
.yp-gitmenu-item[data-remote] { opacity: .62; }
.yp-gitmenu-err {
  color: #e15759; font-size: 11px; line-height: 1.55; padding: 6px 10px;
  white-space: normal; overflow-wrap: anywhere; word-break: break-word;
  max-height: 110px; overflow: auto;
}
.yp-gitmask { position: fixed; inset: 0; z-index: 2147483000; background: rgba(15,18,25,.5); backdrop-filter: blur(2px); }
.yp-gitpanel {
  position: fixed; z-index: 2147483001; left: 50%; top: 50%; transform: translate(-50%, -50%);
  width: min(1080px, 93vw); height: 85vh; display: flex; flex-direction: column; overflow: hidden;
  background: var(--dsw-alias-bg-base, #fff); color: var(--dsw-alias-label-primary, #1f2329);
  border-radius: 18px; border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.16));
  box-shadow: 0 32px 90px rgba(0,0,0,.32);
}
.yp-githead {
  display: flex; align-items: center; gap: 12px; padding: 16px 20px 13px; flex: 0 0 auto;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.14));
}
.yp-githead-title { font-size: 15px; font-weight: 700; letter-spacing: .01em; }
.yp-githead-count { font-size: 11px; opacity: .45; margin-left: auto; flex: 0 0 auto; }
.yp-githead-sub { font-size: 11px; opacity: .4; flex: 0 0 auto; }
.yp-gitclose {
  border: none; background: transparent; color: inherit; cursor: pointer;
  font-size: 15px; width: 30px; height: 30px; border-radius: 50%; flex: 0 0 auto;
}
.yp-gitclose:hover { background: rgba(128,128,128,.13); }
.yp-gitlist { flex: 1; overflow: auto; padding: 8px 14px; }
.yp-gitrow {
  display: flex; align-items: center; gap: 10px; height: ${String(ROW_H)}px;
  white-space: nowrap; border-radius: 8px; padding: 0 8px;
}
.yp-gitrow:hover { background: rgba(128,128,128,.08); }
.yp-gitrow-sha {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px;
  opacity: .45; flex: 0 0 66px;
}
.yp-gitrow-subject { overflow: hidden; text-overflow: ellipsis; flex: 1; min-width: 90px; font-size: 12.8px; }
.yp-gitrow[data-merge] .yp-gitrow-subject { opacity: .5; }
.yp-gitrow-meta { opacity: .38; flex: 0 0 auto; font-size: 11px; }
.yp-gitbody { display: flex; align-items: flex-start; }
.yp-gitbody > svg { flex: 0 0 auto; display: block; }
.yp-gitrows { flex: 1; min-width: 0; }
.yp-gitbadge {
  font-size: 10px; padding: 1.5px 8px; border-radius: 999px; white-space: nowrap;
  flex: 0 0 auto; font-weight: 500;
}
.yp-gitbadge[data-kind="head"] { background: var(--dsw-alias-button-primary-fill, #3b6ad4); color: var(--dsw-alias-label-primary-foreground, #fff); }
.yp-gitbadge[data-kind="tag"] { background: rgba(232,163,61,.16); color: #a2740f; }
.yp-gitbadge[data-kind="branch"] { background: rgba(100,116,139,.13); opacity: .9; }
.yp-gitfoot {
  flex: 0 0 auto; text-align: center; font-size: 11px; opacity: .5; padding: 8px;
  border-top: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.12));
}
`

/** Inject the git stylesheet once; returns the remover (last consumer removes it). */
function ensureGitStyles(): () => void {
  let node = document.getElementById(STYLE_ID)
  if (node === null) {
    node = document.createElement('style')
    node.id = STYLE_ID
    node.textContent = GIT_CSS
    document.head.append(node)
  }
  const owned = node
  return () => { owned.remove() }
}

/** Create one element with a class, attributes, and children. */
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className.length > 0) node.className = className
  node.append(...children)
  return node
}

/** A 14px git-branch icon (inline SVG, currentColor). */
function branchIcon(): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('width', '14')
  svg.setAttribute('height', '14')
  svg.setAttribute('fill', 'currentColor')
  svg.style.opacity = '0.75'
  svg.style.flex = '0 0 auto'
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', 'M9.5 3.25a2.25 2.25 0 1 1 3 2.122V6A2.5 2.5 0 0 1 10 8.5H6a1 1 0 0 0-1 1v1.128a2.251 2.251 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.5 0v1.836A2.493 2.493 0 0 1 6 7h4a1 1 0 0 0 1-1v-.628A2.25 2.25 0 0 1 9.5 3.25Zm-6 0a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Zm8.25-.75a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5ZM4.25 12a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Z')
  svg.append(path)
  return svg
}

/** Relative time label for a unix-seconds stamp. */
function timeAgo(unix: number): string {
  const s = Math.max(0, Math.floor(Date.now() / 1000 - unix))
  if (s < 3600) return `${String(Math.max(1, Math.floor(s / 60)))} 分钟前`
  if (s < 86400) return `${String(Math.floor(s / 3600))} 小时前`
  if (s < 86400 * 30) return `${String(Math.floor(s / 86400))} 天前`
  const d = new Date(unix * 1000)
  return `${String(d.getFullYear())}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Find the composer textbox: textarea first, contenteditable/role=textbox fallback. */
function findComposer(): HTMLElement | undefined {
  for (const box of document.querySelectorAll<HTMLTextAreaElement>('textarea')) {
    const hint = `${box.placeholder} ${box.getAttribute('aria-label') ?? ''}`
    if (/发消息|message/i.test(hint)) return box
  }
  for (const box of document.querySelectorAll<HTMLElement>('[contenteditable="true"], [role="textbox"]')) {
    const hint = `${box.getAttribute('aria-label') ?? ''} ${box.getAttribute('data-placeholder') ?? ''} ${box.getAttribute('placeholder') ?? ''}`
    if (/发消息|message/i.test(hint)) return box
  }
  return undefined
}

/**
 * The composer CARD: the nearest rounded ancestor of the textbox. The git card
 * is inserted as its in-flow previous sibling, so it takes real layout space
 * above the composer and pushes the conversation up instead of covering it.
 */
function findComposerCard(): HTMLElement | undefined {
  const composer = findComposer()
  if (composer === undefined) return undefined
  let node: HTMLElement | null = composer.parentElement
  for (let depth = 0; depth < 8 && node !== null; depth++, node = node.parentElement) {
    const radius = Number.parseFloat(getComputedStyle(node).borderTopLeftRadius)
    if (Number.isFinite(radius) && radius >= 10 && node.getBoundingClientRect().width >= composer.getBoundingClientRect().width) {
      return node
    }
  }
  return undefined
}


const SVG_NS = 'http://www.w3.org/2000/svg'

/**
 * Render the WHOLE loaded graph as one continuous SVG column (height =
 * rows × ROW_H). A single surface keeps every lane an unbroken line — per-row
 * cells leave hairline seams at row boundaries.
 */
function graphSvg(layout: GraphLayout): SVGSVGElement {
  const laneCount = Math.min(layout.laneCount, MAX_LANES)
  const width = laneCount * LANE_W + 8
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('width', String(width))
  svg.setAttribute('height', String(layout.rows.length * ROW_H))
  const x = (lane: number): number => (Math.min(lane, MAX_LANES - 1) + 0.5) * LANE_W + 2
  // The trunk (the lane carrying the most commits) is always brand blue; each
  // side line gets one warm color — color = which line, blue = the main line.
  const dotsPerLane = new Map<number, number>()
  for (const row of layout.rows) dotsPerLane.set(row.lane, (dotsPerLane.get(row.lane) ?? 0) + 1)
  let trunkLane = 0
  let best = -1
  for (const [lane, count] of dotsPerLane) if (count > best) { best = count; trunkLane = lane }
  const color = (lane: number): string => (lane === trunkLane ? TRUNK_COLOR : LANE_COLORS[lane % LANE_COLORS.length])
  const line = (x1: number, y1: number, x2: number, y2: number, stroke: string, faded: boolean): void => {
    const p = document.createElementNS(SVG_NS, 'path')
    p.setAttribute('d', x1 === x2
      ? `M${String(x1)} ${String(y1)} L${String(x2)} ${String(y2)}`
      : `M${String(x1)} ${String(y1)} C${String(x1)} ${String((y1 + y2) / 2)} ${String(x2)} ${String((y1 + y2) / 2)} ${String(x2)} ${String(y2)}`)
    p.setAttribute('stroke', stroke)
    p.setAttribute('stroke-width', '1.8')
    p.setAttribute('fill', 'none')
    // Deep lanes fade so ancient parallel history stops dominating the left edge.
    if (faded) p.setAttribute('stroke-opacity', '0.32')
    svg.append(p)
  }
  layout.rows.forEach((row, i) => {
    const top = i * ROW_H
    const mid = top + ROW_H / 2
    for (const lane of row.through) line(x(lane), top, x(lane), top + ROW_H, color(lane), lane >= FADE_LANE)
    for (const seg of row.into) line(x(seg.fromLane), top, x(seg.toLane), mid, color(seg.colorLane), Math.min(seg.fromLane, seg.toLane) >= FADE_LANE)
    for (const seg of row.outof) line(x(seg.fromLane), mid, x(seg.toLane), top + ROW_H, color(seg.colorLane), Math.min(seg.fromLane, seg.toLane) >= FADE_LANE)
  })
  layout.rows.forEach((row, i) => {
    const dot = document.createElementNS(SVG_NS, 'circle')
    dot.setAttribute('cx', String(x(row.lane)))
    dot.setAttribute('cy', String(i * ROW_H + ROW_H / 2))
    dot.setAttribute('r', '3.4')
    dot.setAttribute('fill', color(row.lane))
    svg.append(dot)
  })
  return svg
}

/** Badge kind for a decoration ref. */
function badgeKind(ref: string): 'head' | 'tag' | 'branch' {
  if (ref.includes('HEAD')) return 'head'
  if (ref.startsWith('tag: ')) return 'tag'
  return 'branch'
}

/** The graph overlay: dim backdrop + centered panel, incrementally-loaded lane graph. */
class GraphOverlay {
  private readonly mask: HTMLElement
  private readonly panel: HTMLElement
  private readonly list: HTMLElement
  private readonly foot: HTMLElement
  private readonly count: HTMLElement
  private readonly onKey: (e: KeyboardEvent) => void
  private commits: GitCommit[] = []
  private loading = false
  private done = false
  private disposed = false

  constructor(private readonly sessionId: string, title: string) {
    this.foot = el('div', 'yp-gitfoot', '加载中……')
    this.list = el('div', 'yp-gitlist')
    this.count = el('span', 'yp-githead-count', '')
    const close = el('button', 'yp-gitclose', '✕')
    close.addEventListener('click', () => { this.dispose() })
    const branchBadge = el('span', 'yp-gitbadge', title)
    branchBadge.setAttribute('data-kind', 'head')
    const header = el('div', 'yp-githead',
      el('span', 'yp-githead-title', 'Git 图谱'),
      branchBadge,
      this.count,
      close)
    this.panel = el('div', 'yp-gitpanel', header, this.list, this.foot)
    this.mask = el('div', 'yp-gitmask')
    this.mask.addEventListener('click', () => { this.dispose() })
    this.onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') this.dispose() }
    document.addEventListener('keydown', this.onKey)
    this.list.addEventListener('scroll', () => {
      if (this.list.scrollTop + this.list.clientHeight > this.list.scrollHeight - 400) void this.loadMore()
    })
    document.body.append(this.mask, this.panel)
    void this.loadMore()
  }

  private async loadMore(): Promise<void> {
    if (this.loading || this.done || this.disposed) return
    this.loading = true
    try {
      const page = await gitOp<{ commits: GitCommit[] }>({ op: 'log', sessionId: this.sessionId, skip: this.commits.length, count: LOG_PAGE })
      if (this.disposed) return
      if (page.commits.length < LOG_PAGE) this.done = true
      this.commits.push(...page.commits)
      this.render()
      this.count.textContent = `${String(this.commits.length)} 提交${this.done ? ' · 全部' : ''}`
      this.foot.style.display = this.done ? 'none' : ''
      this.foot.textContent = this.done ? '' : '下滑加载更早'
    } catch (err) {
      this.foot.textContent = String(err)
    } finally {
      this.loading = false
    }
  }

  /** Re-layout the whole loaded window and rebuild the graph + rows (12ms at 3000 commits — cheap). */
  private render(): void {
    const layout = layoutGraph(this.commits)
    const keep = this.list.scrollTop
    const rows = el('div', 'yp-gitrows')
    this.commits.forEach((c) => {
      // `origin/HEAD` mirrors the default branch — pure noise as a badge.
      const badges = c.refs.filter((r) => r !== 'origin/HEAD').map((r) => {
        const b = el('span', 'yp-gitbadge', r.replace(/^tag: /, ''))
        b.setAttribute('data-kind', badgeKind(r))
        b.title = r
        return b
      })
      const row = el('div', 'yp-gitrow',
        el('span', 'yp-gitrow-sha', c.sha.slice(0, 8)),
        ...badges,
        el('span', 'yp-gitrow-subject', c.subject),
        el('span', 'yp-gitrow-meta', c.author),
        el('span', 'yp-gitrow-meta', timeAgo(c.time)),
      )
      if (c.parents.length > 1 || c.subject.startsWith('Merge ')) row.setAttribute('data-merge', '')
      row.title = `${c.sha}\n${c.subject}`
      rows.append(row)
    })
    const body = el('div', 'yp-gitbody', graphSvg(layout), rows)
    this.list.textContent = ''
    this.list.append(body)
    this.list.scrollTop = keep
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    document.removeEventListener('keydown', this.onKey)
    this.mask.remove()
    this.panel.remove()
  }
}

/**
 * The branch card: an IN-FLOW sibling inserted above the composer card, so it
 * takes real layout space and pushes the conversation up — nothing is ever
 * covered. A MutationObserver re-inserts it if a React re-render drops it.
 * Clicking the card opens the menu (查看图谱 entry + local/remote branches).
 */
class GitBar {
  private readonly root: HTMLElement
  private readonly menu: HTMLElement
  /** Commit popover (message input + confirm). */
  private readonly pop: HTMLElement
  private overlay: GraphOverlay | undefined
  private info: GitInfo = { repo: false }
  private readonly observer: MutationObserver
  private readonly onDocDown: (e: MouseEvent) => void
  private readonly onWin: () => void
  private readonly poll: number
  private ensureQueued = false
  private disposed = false
  private busy = false
  /** Last failed switch's message, shown persistently at the menu top until dismissed. */
  private lastError = ''
  /** Branch filter typed into the dropdown (cleared on close). */
  private branchFilter = ''
  /** Snapshot of the last rendered info, so unchanged polls skip the DOM rebuild. */
  private lastRender = ''

  constructor(private readonly sessionId: string) {
    this.root = el('div', 'yp-gitcard')
    this.root.style.display = 'none'
    this.menu = el('div', 'yp-gitmenu')
    this.pop = el('div', 'yp-gitpop')
    this.root.addEventListener('click', () => { this.toggleMenu() })
    document.body.append(this.menu, this.pop)
    // Re-insert after React re-renders drop the card; debounced to one check
    // per mutation burst.
    this.observer = new MutationObserver(() => { this.queueEnsure() })
    this.observer.observe(document.body, { childList: true, subtree: true })
    this.onDocDown = (e: MouseEvent): void => {
      const target = e.target as Node
      if (!this.menu.contains(target) && !this.root.contains(target)) this.closeMenu()
      if (!this.pop.contains(target) && !this.root.contains(target)) this.closePop()
    }
    document.addEventListener('mousedown', this.onDocDown)
    this.onWin = (): void => { this.closeMenu(); this.closePop() }
    window.addEventListener('resize', this.onWin)
    // Keep the change count live while the agent edits files.
    this.poll = window.setInterval(() => { void this.refresh() }, 15_000)
    void this.refresh()
  }

  /** Debounced remount check (MutationObserver bursts collapse to one). */
  private queueEnsure(): void {
    if (this.ensureQueued || this.disposed) return
    this.ensureQueued = true
    queueMicrotask(() => {
      this.ensureQueued = false
      if (!this.disposed) this.ensureMounted()
    })
  }

  /** Keep the card inserted as the composer card's previous sibling (or detached when not a repo). */
  private ensureMounted(): void {
    if (!this.info.repo) {
      this.root.style.display = 'none'
      return
    }
    const host = findComposerCard()
    if (host === undefined || host.parentElement === null) {
      this.root.style.display = 'none'
      return
    }
    this.root.style.display = 'flex'
    if (this.root.nextElementSibling !== host || !this.root.isConnected) {
      host.parentElement.insertBefore(this.root, host)
    }
    // Slightly narrower than the composer card (10px inset per side), so the
    // shelf reads as tucked BEHIND the card that presses over its bottom edge.
    const width = `${String(Math.max(200, Math.round(host.getBoundingClientRect().width) - 20))}px`
    if (this.root.style.width !== width) this.root.style.width = width
  }

  private toggleMenu(): void {
    if (this.menu.style.display === 'block') { this.closeMenu(); return }
    this.rebuildMenu()
    void this.refresh()
    const rect = this.root.getBoundingClientRect()
    this.menu.style.display = 'block'
    this.menu.style.left = `${String(Math.round(rect.left))}px`
    this.menu.style.bottom = `${String(Math.round(window.innerHeight - rect.top + 8))}px`
    this.menu.style.maxHeight = `${String(Math.max(180, Math.round(rect.top - 24)))}px`
  }

  private closeMenu(): void {
    this.menu.style.display = 'none'
    this.branchFilter = ''
  }

  /** Re-read repo info and rebuild the card face + menu (skipped while unchanged or while a popup is open). */
  async refresh(): Promise<void> {
    try {
      this.info = await gitOp<GitInfo>({ op: 'info', sessionId: this.sessionId })
    } catch {
      this.info = { repo: false }
    }
    if (this.disposed) return
    // A background poll must not yank the DOM out from under an open popup,
    // and an unchanged snapshot needs no rebuild at all.
    const key = JSON.stringify(this.info) + this.lastError
    if (key === this.lastRender) { this.ensureMounted(); return }
    if (this.menu.style.display === 'block' || this.pop.style.display === 'block') return
    this.lastRender = key
    this.root.textContent = ''
    this.ensureMounted()
    if (!this.info.repo) { this.closeMenu(); this.closePop(); return }
    // Left: 项目名 · ⎇分支 · ↑ahead ↓behind (sha when the branch has no upstream).
    const branchLabel = el('span', 'yp-gitcard-branch', branchIcon(), el('span', '', this.info.branch ?? `detached@${this.info.head ?? ''}`))
    const hasPair = this.info.ahead !== undefined && this.info.behind !== undefined
    const pairEl = el('span', 'yp-gitbar-sha', hasPair
      ? `↑${String(this.info.ahead)} ↓${String(this.info.behind)}`
      : (this.info.head ?? ''))
    pairEl.title = hasPair
      ? '与上游(origin)对比的提交数:↑ 本地已提交未推送 · ↓ 远端有本地未拉取。未提交的改动不计入。'
      : 'HEAD 提交(当前分支未设置上游,无 ↑↓ 可比)'
    this.root.append(
      el('span', 'yp-gitcard-name', this.info.repoName ?? ''),
      branchLabel,
      pairEl,
      el('span', 'yp-gitcard-spacer'),
    )
    // Right: change count + commit while anything is uncommitted; push while
    // local commits are ahead of upstream. Both can show at once.
    const changes = this.info.changes ?? 0
    if (changes > 0) {
      const changesEl = el('span', 'yp-gitcard-changes', `${String(changes)} 处改动`)
      changesEl.title = '未提交的文件改动数(含新文件)。点「提交」后会计入 ↑。'
      const commitBtn = el('button', 'yp-gitcommit', '提交')
      commitBtn.addEventListener('click', (e) => { e.stopPropagation(); this.togglePop() })
      this.root.append(changesEl, commitBtn)
    }
    if ((this.info.ahead ?? 0) > 0) {
      const pushBtn = el('button', 'yp-gitpush', `推送 ↑${String(this.info.ahead ?? 0)}`)
      pushBtn.title = '把本地提交推送到 origin'
      pushBtn.addEventListener('click', (e) => { e.stopPropagation(); void this.doPush(pushBtn) })
      this.root.append(pushBtn)
    }
    this.root.append(el('span', 'yp-gitcard-hint', '▾'))
    this.rebuildMenu()
  }

  /** Open/close the commit popover (message input + confirm), anchored above the card's right edge. */
  private togglePop(): void {
    if (this.pop.style.display === 'block') { this.closePop(); return }
    this.closeMenu()
    this.pop.textContent = ''
    const input = el('input', 'yp-input')
    input.placeholder = '提交信息(必填)'
    const err = el('span', 'yp-gitpop-err', '')
    const confirm = el('button', 'yp-gitcommit', `提交 ${String(this.info.changes ?? 0)} 处改动`)
    const submit = (): void => {
      const message = input.value.trim()
      if (message.length === 0) { err.textContent = '请填写提交信息'; return }
      confirm.setAttribute('disabled', '')
      confirm.textContent = '提交中……'
      err.textContent = ''
      void gitOp<GitInfo>({ op: 'commit', sessionId: this.sessionId, message })
        .then((info) => {
          this.info = info
          this.closePop()
          void this.refresh()
        })
        .catch((e: unknown) => {
          err.textContent = e instanceof Error ? e.message : String(e)
          confirm.removeAttribute('disabled')
          confirm.textContent = `提交 ${String(this.info.changes ?? 0)} 处改动`
        })
    }
    confirm.addEventListener('click', submit)
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit() })
    this.pop.append(input, el('div', 'yp-gitpop-row', err, confirm))
    const rect = this.root.getBoundingClientRect()
    this.pop.style.display = 'block'
    this.pop.style.left = `${String(Math.round(Math.max(8, rect.right - 340)))}px`
    this.pop.style.bottom = `${String(Math.round(window.innerHeight - rect.top + 8))}px`
    input.focus()
  }

  private closePop(): void {
    this.pop.style.display = 'none'
  }

  /** Push local commits to origin; failures open the popover with git's message. */
  private async doPush(button: HTMLButtonElement): Promise<void> {
    if (this.busy) return
    this.busy = true
    const label = button.textContent
    button.setAttribute('disabled', '')
    button.textContent = '推送中……'
    try {
      this.info = await gitOp<GitInfo>({ op: 'push', sessionId: this.sessionId })
      this.lastRender = ''
    } catch (err) {
      // The open popover suppresses card rebuilds, so restore the button first.
      button.removeAttribute('disabled')
      button.textContent = label
      this.pop.textContent = ''
      this.pop.append(el('div', 'yp-gitpop-err', err instanceof Error ? err.message : String(err)))
      const rect = this.root.getBoundingClientRect()
      this.pop.style.display = 'block'
      this.pop.style.left = `${String(Math.round(Math.max(8, rect.right - 340)))}px`
      this.pop.style.bottom = `${String(Math.round(window.innerHeight - rect.top + 8))}px`
    } finally {
      this.busy = false
      await this.refresh()
    }
  }

  /** Menu: a persistent error (if the last switch failed), the 查看图谱 entry, then branch sections. */
  private rebuildMenu(): void {
    this.menu.textContent = ''
    if (this.lastError.length > 0) {
      const note = el('div', 'yp-gitmenu-err', this.lastError)
      note.title = '点击关闭'
      note.style.cursor = 'pointer'
      note.addEventListener('click', (e) => { e.stopPropagation(); this.lastError = ''; note.remove() })
      this.menu.append(note, el('div', 'yp-gitmenu-sep'))
    }
    const graphItem = el('div', 'yp-gitmenu-item', el('span', 'yp-gitrow-subject', '查看 Git 图谱'))
    graphItem.addEventListener('click', () => {
      this.closeMenu()
      this.overlay?.dispose()
      this.overlay = new GraphOverlay(this.sessionId, this.info.branch ?? this.info.head ?? '')
    })
    this.menu.append(graphItem, el('div', 'yp-gitmenu-sep'))
    const branches = this.info.branches ?? []
    // Many branches: a filter box keeps the capped 380px window findable.
    if (branches.length > 12) {
      const input = document.createElement('input')
      input.className = 'yp-gitmenu-filter'
      input.type = 'text'
      input.placeholder = '筛选分支…'
      input.value = this.branchFilter
      input.addEventListener('click', (e) => { e.stopPropagation() })
      input.addEventListener('input', () => {
        this.branchFilter = input.value
        renderSections()
      })
      this.menu.append(input)
    }
    const box = el('div', 'yp-gitmenu-sections')
    this.menu.append(box)
    const renderSections = (): void => {
      box.textContent = ''
      const q = this.branchFilter.trim().toLowerCase()
      const section = (title: string, items: GitBranch[]): void => {
        if (items.length === 0) return
        box.append(el('div', 'yp-gitmenu-title', title))
        for (const b of items) {
          const current = b.name === this.info.branch
          const row = el('div', 'yp-gitmenu-item',
            el('span', 'yp-gitrow-subject', b.name),
            el('span', 'yp-gitbar-sha', b.sha))
          if (current) row.setAttribute('data-current', '')
          if (b.remote) row.setAttribute('data-remote', '')
          if (!current) row.addEventListener('click', () => { void this.switchTo(b.name) })
          box.append(row)
        }
      }
      const match = (b: GitBranch): boolean => q.length === 0 || b.name.toLowerCase().includes(q)
      section('本地分支', branches.filter((b) => !b.remote && match(b)))
      section('远程分支', branches.filter((b) => b.remote && match(b)))
      if (box.childElementCount === 0) box.append(el('div', 'yp-gitmenu-note', '没有匹配的分支'))
      const omitted = this.info.omittedBranches ?? 0
      if (omitted > 0) box.append(el('div', 'yp-gitmenu-note', `另有 ${String(omitted)} 条不活跃分支未列出(按最近提交各取前 100)`))
    }
    renderSections()
  }

  private async switchTo(branch: string): Promise<void> {
    if (this.busy) return
    this.busy = true
    this.root.style.opacity = '0.55'
    try {
      this.info = await gitOp<GitInfo>({ op: 'switch', sessionId: this.sessionId, branch })
      this.lastError = ''
      this.closeMenu()
    } catch (err) {
      // Kept in `lastError` and rendered NOW: the menu stays open on failure,
      // and background refreshes skip rebuilding while it is open.
      this.lastError = err instanceof Error ? err.message : String(err)
      this.rebuildMenu()
    } finally {
      this.busy = false
      this.root.style.opacity = '1'
      await this.refresh()
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    window.clearInterval(this.poll)
    this.observer.disconnect()
    document.removeEventListener('mousedown', this.onDocDown)
    window.removeEventListener('resize', this.onWin)
    this.overlay?.dispose()
    this.menu.remove()
    this.pop.remove()
    this.root.remove()
  }
}

/**
 * Install the git UI: while `gitEnabled` is on and a conversation is open,
 * keep one {@link GitBar} mounted for the current session (remounted when the
 * session changes; removed when the feature turns off). The bar itself stays
 * hidden while the session's directory is not a git work tree.
 * @param store - the toolbox settings store (gitEnabled gate).
 * @param sessionSource - where the current session id comes from.
 * @returns the effect disposer.
 */
export function installGitUi(store: RemoteAccessStore, sessionSource: GitSessionSource): () => void {
  const removeStyles = ensureGitStyles()
  let bar: GitBar | undefined
  let barSession: string | undefined
  const sync = (): void => {
    const on = store.getSnapshot().value?.gitEnabled === true
    const session = on ? sessionSource.get() : undefined
    if (session === barSession) return
    bar?.dispose()
    bar = undefined
    barSession = session
    if (session !== undefined) bar = new GitBar(session)
  }
  const unStore = store.subscribe(sync)
  const unSession = sessionSource.subscribe(sync)
  sync()
  return () => {
    unStore()
    unSession()
    bar?.dispose()
    bar = undefined
    barSession = undefined
    removeStyles()
  }
}
