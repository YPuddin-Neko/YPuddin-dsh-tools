/**
 * 活动面板 —— 工作台角钮左边的「智能体 / 产物 / 进程 / 来源」快报抽屉。
 *
 * 角钮挂在会话顶栏 corner 槽(CornerPair 里排工作台钮的左边);抽屉 fixed 在右上、
 * 按钮正下方,开关带滑入/淡出过渡。数据来自 `/ypuddin/activity`(宿主把 jobs 注册表
 * 的实时状态和会话日志的产物/来源推导拼在一起)。
 *
 * 「智能的自动展示」:会话在跑时,出现第一个跑着的子代理/后台进程、或第一个产物,
 * 就自动弹开一次;用户手动关过就不再骚扰——直到这波活动全部平息(运行数归零)再
 * 武装。轮询节奏:开着 3s,关着但会话在跑 4s,空闲不轮询。
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/activity-panel
 */

import { createElement as h, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { isShellJobId } from '../job-identity.ts'
import type { ReactNode } from 'react'
import { useStore } from './store.ts'
import type { Props } from './store.ts'
import type { ActivityFeed, ActivityState } from './activity.ts'
import type { Obs } from './activity.ts'
import { WB_OPEN_PAGE_EVENT } from './workbench.ts'

/** 面板要吃的注入:插件设置 store + 会话活动源(和宠物同一份推导) + 原生右侧栏控制器。 */
export interface ActivityNativeSidebar {
  isExpanded(): boolean
  toggleExpanded(): void
  openResource?(address: string): void
}
export interface ActivityCornerProps extends Props {
  feed?: ActivityFeed
  nativeSidebar?: () => ActivityNativeSidebar | undefined
}

interface JobRow { id: string; callId?: string; label: string; status: string; detail: string | null; startedAt: number; finishedAt: number | null }
interface FileRow { path: string; rel: string | null; count?: number; lastTime?: number | null; exists?: boolean }
interface FeedResponse {
  agents: JobRow[]
  jobs: JobRow[]
  deliverables: FileRow[]
  sources: FileRow[]
  maxSeq: number
}

/** 订阅一个 Obs 源——用 React 官方的 useSyncExternalStore:它在每次渲染时重读
 *  getSnapshot、订阅源身份变化时重挂,手写的 useState+useEffect 版在"挂载时源还没
 *  解析出值、之后才补上"的场景里会把初始快照粘住(实测:角钮挂载早于会话解析,
 *  自写版一直显示空 sessionId)。 */
function useObs<T>(source: Obs<T> | undefined, fallback: T): T {
  return useSyncExternalStore(
    source === undefined ? () => () => undefined : (cb: () => void) => source.subscribe(cb),
    () => source?.getSnapshot() ?? fallback,
  )
}

const EMPTY_STATE: ActivityState = { sessionId: '', running: false, waiting: false, activity: undefined, toolName: undefined }

/** "3 分钟前 / 14:02 / 昨天 14:02" 式时间戳。 */
function timeLabel(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return ''
  const delta = Date.now() - ms
  if (delta < 60_000) return '刚刚'
  if (delta < 3_600_000) return `${String(Math.floor(delta / 60_000))} 分钟前`
  const d = new Date(ms)
  const today = new Date()
  const sameDay = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate()
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return sameDay ? hhmm : `${String(d.getMonth() + 1)}/${String(d.getDate())} ${hhmm}`
}

const STATUS_LABEL: Record<string, string> = {
  running: '运行中', stopping: '停止中', completed: '完成', killed: '已终止', failed: '失败',
}

function statusPill(status: string): ReactNode {
  return h('span', { className: `yp-act-pill yp-act-pill-${status}` }, STATUS_LABEL[status] ?? status)
}

function encodeSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/%3A/gi, ':')
}

function sessionFileAddress(sessionId: string, rel: string): string {
  const normalized = rel.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
  return `dsh-resource://file/session/${encodeSegment(sessionId)}/${normalized.split('/').map(encodeSegment).join('/')}`
}

function readChromeTop(): number {
  const raw = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dsh-frame-chrome-top'))
  return Number.isFinite(raw) && raw > 0 ? raw : 0
}

interface PanelGeom {
  top: number
  left: number
  width: number
  maxHeight: number
  suppressed: boolean
}

function visibleOpenRightbars(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-sidebar-right-panel][data-sidebar-right-open]'))
    .filter(el => el.closest('[hidden]') === null)
}

function hasFullscreenRightbar(): boolean {
  if (document.querySelector('[data-rightbar-fullscreen]') !== null) return true
  return visibleOpenRightbars().some(el => el.getAttribute('data-sidebar-right-panel') === 'fullscreen')
}

function computePanelGeom(btn: HTMLElement | null): PanelGeom {
  const vw = window.innerWidth
  const vh = window.innerHeight
  const chromeTop = readChromeTop()
  const fallback: PanelGeom = {
    top: Math.round(chromeTop + 56),
    left: Math.max(8, vw - 352),
    width: Math.min(340, Math.max(220, vw - 16)),
    maxHeight: Math.max(160, Math.round(vh - chromeTop - 90)),
    suppressed: false,
  }
  if (btn === null || !btn.isConnected) return { ...fallback, suppressed: true }
  const fullscreenRightbar = hasFullscreenRightbar()
  const rect = btn.getBoundingClientRect()
  if (fullscreenRightbar || rect.width <= 0 || rect.height <= 0 || rect.right <= 0 || rect.left >= vw) {
    return { ...fallback, suppressed: true }
  }
  const corner = btn.closest<HTMLElement>('[class*="_headerCorner"]') ?? btn.parentElement
  const rawCornerRight = corner !== null ? corner.getBoundingClientRect().right : rect.right
  // Keep the anchor close to the trigger button even if an outer corner container widens.
  const cornerRight = Math.min(rawCornerRight, rect.right + 48)
  let maxRight = vw - 12
  const centerCol = btn.closest<HTMLElement>('[class*="_centerCol"]')
  if (centerCol !== null) {
    const centerRect = centerCol.getBoundingClientRect()
    if (centerRect.width > 0 && centerRect.right > rect.left) {
      maxRight = Math.min(maxRight, Math.floor(centerRect.right) - 12)
    }
  }
  const rightCol = document.querySelector<HTMLElement>('[data-rightbar-col]')
  if (rightCol !== null && rightCol.closest('[hidden]') === null) {
    const colRect = rightCol.getBoundingClientRect()
    if (colRect.width > 1 && colRect.left > rect.left) {
      maxRight = Math.min(maxRight, Math.floor(colRect.left) - 12)
    }
  }
  for (const rightbar of visibleOpenRightbars()) {
    const rb = rightbar.getBoundingClientRect()
    if (rb.width > 0 && rb.left > rect.left) maxRight = Math.min(maxRight, Math.floor(rb.left) - 12)
  }
  const wb = document.querySelector<HTMLElement>('.yp-wb[data-open="true"]')
  if (wb !== null) {
    const wbRect = wb.getBoundingClientRect()
    if (wbRect.width > 0 && wbRect.left > rect.left) maxRight = Math.min(maxRight, Math.floor(wbRect.left) - 12)
  }
  const anchorRight = Math.min(maxRight, Math.max(Math.round(rect.right), Math.round(cornerRight)))
  const maxWidth = maxRight >= 240 ? Math.min(340, maxRight - 8, vw - 16) : Math.min(340, vw - 16)
  const width = Math.max(220, maxWidth)
  const left = Math.max(8, Math.min(anchorRight - width, maxRight >= width + 8 ? maxRight - width : vw - width - 8, vw - width - 8))
  const top = Math.max(Math.round(chromeTop + 8), Math.round(rect.bottom + 8))
  const maxHeight = Math.max(160, Math.round(vh - top - 16))
  return { top, left, width, maxHeight, suppressed: false }
}

/** 文件行:名字 + 目录 + 时间。工作区内的文件点击拉到工作台或右侧栏打开;
 * 区外的(粘贴附件等)点击复制绝对路径并在行内短暂反馈。 */
function FileLine(props: { row: FileRow; openTarget?: 'workbench' | 'sidebar'; onOpenFile?: (rel: string) => boolean }): ReactNode {
  const { row } = props
  const [copied, setCopied] = useState(false)
  const shown = row.rel ?? row.path
  const cut = Math.max(shown.lastIndexOf('/'), shown.lastIndexOf('\\'))
  const name = cut >= 0 ? shown.slice(cut + 1) : shown
  const dir = row.rel !== null
    ? (cut >= 0 ? shown.slice(0, cut) : '')
    : (cut >= 0 ? row.path.slice(0, cut) : '')
  const openable = row.rel !== null && props.onOpenFile !== undefined
  const openHint = props.openTarget === 'sidebar' ? '点击在右侧栏打开' : '点击在工作台打开'
  return h('button', {
    type: 'button',
    className: 'yp-act-filerow',
    title: openable ? `${row.path}\n${openHint}` : `${row.path}\n${row.rel === null ? '不在工作区内,' : ''}点击复制绝对路径`,
    onClick: () => {
      if (openable && props.onOpenFile?.(row.rel as string) === true) return
      void navigator.clipboard?.writeText(row.path).then(() => {
        setCopied(true)
        window.setTimeout(() => { setCopied(false) }, 1200)
      }).catch(() => undefined)
    },
  },
    h('span', { className: 'yp-act-filename' }, name),
    h('span', { className: 'yp-act-filedir' }, copied ? '已复制' : dir),
    h('span', { className: 'yp-act-filetime' }, timeLabel(row.lastTime)),
    openable ? jumpHint() : null,
  )
}

/** 行内的「↗」:可跳转行(文件/终端)的右下角提示。 */
function jumpHint(): ReactNode {
  return h('svg', { className: 'yp-act-jump', width: 10, height: 10, viewBox: '0 0 12 12', 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' },
    h('path', { d: 'M3 9 L9 3 M4.5 3 H9 V7.5' }),
  )
}

function JobLine(props: { row: JobRow; onOpenTerm?: (row: JobRow) => void }): ReactNode {
  const { row } = props
  if (props.onOpenTerm !== undefined && row.callId !== undefined && isShellJobId(row.id)) {
    const jump = (): void => { props.onOpenTerm?.(row) }
    return h('button', { type: 'button', className: 'yp-act-jobrow', 'data-job-id': row.id, 'data-call-id': row.callId, title: `${row.detail ?? row.label}\n点击查看对应任务输出`, onClick: jump },
      h('span', { className: 'yp-act-joblabel' }, row.label),
      statusPill(row.status),
      h('span', { className: 'yp-act-filetime' }, timeLabel(row.finishedAt ?? row.startedAt)),
      jumpHint(),
    )
  }
  return h('div', { className: 'yp-act-jobrow', title: row.detail ?? row.label },
    h('span', { className: 'yp-act-joblabel' }, row.label),
    statusPill(row.status),
    h('span', { className: 'yp-act-filetime' }, timeLabel(row.finishedAt ?? row.startedAt)),
  )
}

/** 分区折叠状态(localStorage 持久;默认全展开)。 */
const COLLAPSE_KEY = 'yp-act-collapsed'

function readCollapsed(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(COLLAPSE_KEY)
    return raw === null ? {} : JSON.parse(raw) as Record<string, boolean>
  } catch { return {} }
}

function Section(props: { id: string; title: string; count: number; collapsed: boolean; onToggle: () => void; children?: ReactNode }): ReactNode {
  return h('section', { className: 'yp-act-section' },
    h('button', {
      type: 'button',
      className: 'yp-act-section-head',
      'aria-expanded': !props.collapsed,
      onClick: props.onToggle,
    },
      h('span', { className: 'yp-act-section-title' }, props.title),
      h('svg', { className: `yp-act-chev${props.collapsed ? ' is-collapsed' : ''}`, width: 11, height: 11, viewBox: '0 0 12 12', 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 2.2, strokeLinecap: 'round', strokeLinejoin: 'round' },
        h('path', { d: 'M2.5 4.5 L6 8 L9.5 4.5' })),
      h('span', { className: 'yp-act-count' }, String(props.count)),
    ),
    props.collapsed
      ? null
      : props.count === 0
        ? h('div', { className: 'yp-act-none' }, '无')
        : h('div', { className: 'yp-act-section-body' }, props.children),
  )
}

/** 活动角钮 + 抽屉。 */
export function ActivityCorner(props: ActivityCornerProps): ReactNode {
  const snapshot = useStore(props.store)
  const activity = useObs<ActivityState>(props.feed, EMPTY_STATE)
  const sessionId = activity.sessionId
  const running = activity.running
  // 'closed' → 'open'(rAF 后 data-open=true 进过渡) → 'closing'(摘属性出过渡) → closed
  const [view, setView] = useState<'closed' | 'open' | 'closing'>('closed')
  const [response, setResponse] = useState<{ sessionId: string; value: FeedResponse } | undefined>(undefined)
  // A newly selected session must never render or open paths from the old one,
  // including the render before its fetch effect runs.
  const feed = response?.sessionId === sessionId ? response.value : undefined
  const [pulse, setPulse] = useState(false)
  const closeTimer = useRef<number | undefined>(undefined)
  const pulseTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => { window.clearTimeout(closeTimer.current); window.clearTimeout(pulseTimer.current) }, [])
  // 分区折叠状态(localStorage 持久)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(readCollapsed)
  const btnRef = useRef<HTMLButtonElement | null>(null)
  const enabled = snapshot.value?.activityEnabled !== false
  // 按触发按钮的实际视口坐标锚定抽屉,同时避让原生右侧栏、工作台与全屏右侧栏;
  // 展开或关闭侧栏/拖拽分栏手柄时由 ResizeObserver + 短时 rAF 紧贴按钮移动。
  const [geom, setGeom] = useState<PanelGeom>(() => computePanelGeom(null))
  useLayoutEffect(() => {
    if (!enabled || view === 'closed') return
    let rafId = 0
    let followUntil = 0
    const apply = (): void => {
      const next = computePanelGeom(btnRef.current)
      setGeom(prev => (
        prev.top === next.top
        && prev.left === next.left
        && prev.width === next.width
        && prev.maxHeight === next.maxHeight
        && prev.suppressed === next.suppressed
      ) ? prev : next)
    }
    const tick = (): void => {
      rafId = 0
      apply()
      if (performance.now() < followUntil) rafId = requestAnimationFrame(tick)
    }
    const follow = (ms: number): void => {
      followUntil = Math.max(followUntil, performance.now() + ms)
      if (rafId === 0) rafId = requestAnimationFrame(tick)
    }
    const observed = new Set<Element>()
    const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => { apply() })
    const syncObservers = (): void => {
      if (resize === undefined) return
      const targets = new Set<Element>([document.documentElement])
      if (btnRef.current !== null && btnRef.current.isConnected) {
        targets.add(btnRef.current)
        const header = btnRef.current.closest('header')
        if (header !== null) targets.add(header)
        const centerCol = btnRef.current.closest('[class*="_centerCol"]')
        if (centerCol !== null) targets.add(centerCol)
      }
      const rightCol = document.querySelector('[data-rightbar-col]')
      if (rightCol !== null) targets.add(rightCol)
      for (const rightbar of visibleOpenRightbars()) targets.add(rightbar)
      const wb = document.querySelector('.yp-wb')
      if (wb !== null) targets.add(wb)
      for (const el of observed) {
        if (!targets.has(el) || !el.isConnected) {
          resize.unobserve(el)
          observed.delete(el)
        }
      }
      for (const el of targets) {
        if (!observed.has(el)) {
          resize.observe(el)
          observed.add(el)
        }
      }
    }
    apply()
    syncObservers()
    const mutations = typeof MutationObserver === 'undefined' ? undefined : new MutationObserver(() => {
      syncObservers()
      apply()
      follow(650)
    })
    mutations?.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [
        'hidden',
        'data-open',
        'data-sidebar-right-open',
        'data-sidebar-right-panel',
        'data-rightbar-fullscreen',
        'data-rightbar-collapsed',
        'data-sidebar-collapsed',
        'data-fullscreen',
        'data-windows-titlebar',
        'data-animating',
        'data-dragging',
        'data-yp-wb-dragging',
      ],
    })
    const onResize = (): void => { syncObservers(); apply() }
    window.addEventListener('resize', onResize)
    window.addEventListener('transitionend', onResize, true)
    return () => {
      if (rafId !== 0) cancelAnimationFrame(rafId)
      resize?.disconnect()
      observed.clear()
      mutations?.disconnect()
      window.removeEventListener('resize', onResize)
      window.removeEventListener('transitionend', onResize, true)
    }
  }, [view, enabled, sessionId])
  const dismissedRef = useRef('')
  const burstArmedRef = useRef(true)
  const prevActivityRef = useRef('')
  const previousRunningRef = useRef(false)
  const previousJobsRef = useRef(0)
  const viewRef = useRef(view)
  viewRef.current = view

  // 拉取:会话存在才拉。节奏:开着 3s;关着但"会话在跑或有后台任务在跑"4s
  // (后台任务比轮次活得久,轮次结束后它们仍是角钮徽标和自动弹出的依据);全静不轮询。
  const runningCount = (feed?.agents.filter(a => a.status === 'running').length ?? 0)
    + (feed?.jobs.filter(j => j.status === 'running').length ?? 0)
  const runningCountRef = useRef(runningCount)
  runningCountRef.current = runningCount
  const lastSigRef = useRef('')
  useEffect(() => {
    if (!enabled || sessionId.length === 0) { setResponse(undefined); lastSigRef.current = ''; return }
    let dead = false
    let timer: number | undefined
    const tick = (): void => {
      if (dead) return
      void fetch(`/ypuddin/activity?session=${encodeURIComponent(sessionId)}`)
        .then(async res => res.ok ? await res.json() as FeedResponse : undefined)
        .then((data) => {
          if (dead || data === undefined) return
          const sig = `${sessionId}|${JSON.stringify(data)}`
          if (sig === lastSigRef.current) return
          lastSigRef.current = sig
          setResponse({ sessionId, value: data })
        })
        .catch(() => undefined)
        .finally(() => {
          if (dead) return
          const gap = viewRef.current === 'open' ? 3000 : (running || runningCountRef.current > 0) ? 4000 : 0
          if (gap > 0) timer = window.setTimeout(tick, gap)
        })
    }
    tick()
    return () => { dead = true; if (timer !== undefined) window.clearTimeout(timer) }
    // 轮询节奏只看开关/会话/running;feed 内容变化不重启循环(签名 ref 负责比对,
    // runningCount 走 ref——拿它进依赖会让每次任务起落都重开一条轮询链)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, sessionId, running, view === 'open'])

  // 会话切换:活动基线清零,自动弹出重新武装。
  useEffect(() => {
    prevActivityRef.current = ''
    previousJobsRef.current = 0
    previousRunningRef.current = false
    burstArmedRef.current = true
    dismissedRef.current = ''
    recentActiveRef.current = 0
  }, [sessionId])

  // 自动弹出:运行中的任务或产物版本变化时弹出一次。门槛三选一——
  // 会话在跑(轮次内);有"新鲜"的运行中任务(3 分钟内起跑的——更老的运行中行是
  // 宿主崩溃/中断留下的残迹,打开老会话不该被它们弹一脸);轮次刚结束 15s 内(mock
  // 这种三四秒的快轮次,产物信号到达时轮次刚完结,也算"活动中")。
  // 老会话打开不会弹:它的产物信号到来时这三个门槛一个都不满足。
  const recentActiveRef = useRef(0)
  useEffect(() => {
    if (running || previousRunningRef.current) recentActiveRef.current = Date.now()
    if (running && !previousRunningRef.current) { burstArmedRef.current = true; dismissedRef.current = '' }
    previousRunningRef.current = running
  }, [sessionId, running])
  useEffect(() => {
    if (!enabled) return
    const signature = JSON.stringify([
      [...feed?.agents ?? [], ...feed?.jobs ?? []].filter(row => row.status === 'running').map(row => row.id),
      feed?.deliverables.map(row => [row.path, row.count, row.lastTime]) ?? [],
    ])
    const rose = prevActivityRef.current !== signature && (runningCount > 0 || (feed?.deliverables.length ?? 0) > 0)
    prevActivityRef.current = signature
    if (runningCount > 0 && previousJobsRef.current === 0) {
      burstArmedRef.current = true
      dismissedRef.current = ''
    }
    previousJobsRef.current = runningCount
    if (runningCount === 0 && !running) {
      // 这波平息后重新武装；手动关闭的压制等下一轮开始时解除。
      // 下一波活动(新一轮任务起跑)照样自动弹出。
      burstArmedRef.current = true
    }
    if (dismissedRef.current === sessionId) return
    const freshRunning = [...(feed?.agents ?? []), ...(feed?.jobs ?? [])]
      .some(row => row.status === 'running' && Date.now() - row.startedAt < 180_000)
    const live = running || freshRunning || Date.now() - recentActiveRef.current < 15_000
    if (rose && live && burstArmedRef.current && viewRef.current === 'closed') {
      burstArmedRef.current = false
      setView('open')
      setPulse(true)
      window.clearTimeout(pulseTimer.current)
      pulseTimer.current = window.setTimeout(() => { setPulse(false) }, 1600)
    }
  }, [enabled, running, runningCount, feed, sessionId])

  const close = (dismiss: boolean): void => {
    if (dismiss) dismissedRef.current = sessionId
    setView('closing')
    window.clearTimeout(closeTimer.current)
    closeTimer.current = window.setTimeout(() => { setView('closed') }, 260)
  }
  const toggle = (): void => {
    if (view === 'open') { close(true); return }
    if (view === 'closing') return
    setView('open')
  }

  // 开合过渡需要 data-open 先 false 再 true 才有变化:开启时面板先以 false 挂载,
  // 下一帧翻 true,CSS 过渡才跑(从上往下掉);关闭时翻回 false(从下往上收)。
  const [dataReady, setDataReady] = useState(false)
  useEffect(() => {
    if (view !== 'open') { setDataReady(false); return }
    const raf = requestAnimationFrame(() => { setDataReady(true) })
    return () => { cancelAnimationFrame(raf) }
  }, [view])

  const toggleSection = (id: string): void => {
    setCollapsed(prev => {
      const next = { ...prev, [id]: !(prev[id] === true) }
      try { localStorage.setItem(COLLAPSE_KEY, JSON.stringify(next)) } catch { /* private mode */ }
      return next
    })
  }
  const isCollapsed = (id: string): boolean => collapsed[id] === true

  // 行点击 → 拉起侧边工作台并直达目标(文件页签 / 终端页);未开启工作台时尝试走原生
  // 右侧栏打开文件,不可用时退回行内复制路径。跳转即"已读",抽屉按手动关闭处理。
  const workbenchEnabled = snapshot.value?.workbenchEnabled === true
  const canOpenNativeFile = !workbenchEnabled && sessionId.length > 0 && typeof props.nativeSidebar?.()?.openResource === 'function'
  const jumpTo = (page: 'files' | 'term', rel?: string): void => {
    window.dispatchEvent(new CustomEvent(WB_OPEN_PAGE_EVENT, { detail: rel === undefined ? { page } : { page, rel } }))
    close(true)
  }
  const openFile = workbenchEnabled
    ? (rel: string): boolean => { jumpTo('files', rel); return true }
    : canOpenNativeFile
      ? (rel: string): boolean => {
          try {
            props.nativeSidebar?.()?.openResource?.(sessionFileAddress(sessionId, rel))
            close(true)
            return true
          } catch {
            return false
          }
        }
      : undefined
  const openTarget: 'workbench' | 'sidebar' | undefined = workbenchEnabled ? 'workbench' : canOpenNativeFile ? 'sidebar' : undefined
  const openTerm = workbenchEnabled
    ? (row: JobRow): void => {
        window.dispatchEvent(new CustomEvent(WB_OPEN_PAGE_EVENT, { detail: { page: 'term', jobId: row.id, callId: row.callId, sessionId } }))
        close(true)
      }
    : undefined

  if (!enabled) return null
  const open = view === 'open'
  const dataOpen = (open && dataReady) ? 'true' : 'false'
  const panel = view === 'closed' ? null : h('div', {
    className: 'yp-act-panel',
    'data-open': dataOpen,
    'data-suppressed': geom.suppressed ? 'true' : undefined,
    role: 'group',
    'aria-label': '会话活动',
    style: {
      top: `${String(geom.top)}px`,
      left: `${String(geom.left)}px`,
      right: 'auto',
      width: `${String(geom.width)}px`,
      maxHeight: `${String(geom.maxHeight)}px`,
      boxSizing: 'border-box',
      visibility: geom.suppressed ? 'hidden' : undefined,
      pointerEvents: geom.suppressed ? 'none' : undefined,
    },
  },
    h('div', { className: 'yp-act-head' },
      h('span', { className: 'yp-act-title' }, '活动'),
      h('button', { type: 'button', className: 'yp-act-close', 'aria-label': '关闭活动面板', onClick: () => { close(true) } }, '×'),
    ),
    feed === undefined
      ? h('div', { className: 'yp-act-none' }, sessionId.length === 0 ? '开始对话后,这里的智能体、产物、进程、来源会实时出现。' : '加载中…')
      : h('div', { className: 'yp-act-body' },
          h(Section, { id: 'agents', title: '智能体', count: feed.agents.length, collapsed: isCollapsed('agents'), onToggle: () => { toggleSection('agents') } }, feed.agents.map(row => h(JobLine, { key: row.id, row }))),
          h(Section, { id: 'jobs', title: '进程', count: feed.jobs.length, collapsed: isCollapsed('jobs'), onToggle: () => { toggleSection('jobs') } }, feed.jobs.map(row => h(JobLine, { key: row.callId ?? row.id, row, onOpenTerm: openTerm }))),
          h(Section, { id: 'deliverables', title: '产物', count: feed.deliverables.length, collapsed: isCollapsed('deliverables'), onToggle: () => { toggleSection('deliverables') } }, feed.deliverables.map(row => h(FileLine, { key: row.path, row, openTarget, onOpenFile: openFile }))),
          h(Section, { id: 'sources', title: '来源', count: feed.sources.length, collapsed: isCollapsed('sources'), onToggle: () => { toggleSection('sources') } }, feed.sources.map(row => h(FileLine, { key: row.path, row, openTarget, onOpenFile: openFile }))),
        ),
  )
  return h('span', { className: 'yp-act' },
    h('button', {
      ref: btnRef,
      type: 'button',
      className: `yp-act-btn${open ? ' is-open' : ''}${pulse ? ' is-pulse' : ''}`,
      'aria-label': open ? '收起活动面板' : '活动面板',
      'aria-pressed': open,
      title: '活动面板(智能体 / 产物 / 进程 / 来源)',
      onClick: toggle,
    },
      pulseIcon(),
      runningCount > 0 ? h('span', { className: 'yp-act-badge' }, String(runningCount)) : null,
    ),
    panel !== null && typeof document !== 'undefined' && document.body !== null
      ? createPortal(panel, document.body)
      : panel,
  )
}

/** 脉搏线图标(默认皮;星露谷皮里 ::before 会换成任务感叹号)。 */
function pulseIcon(): ReactNode {
  return h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' },
    h('path', { d: 'M1.5 8.5h3l1.8-4.8 3.2 9.4 2-5.2h3' }),
  )
}
