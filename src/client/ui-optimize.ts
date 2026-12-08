/**
 * 原生功能优化(client 半)— cosmetic patches for DSH UI annoyances, applied
 * entirely in the browser (no host hook). Each tweak follows the `uiOptimize`
 * master switch AND its own per-item toggle (设置页可单独启停):
 * 1. Official turn-rail polish (`optRailAnim`, 官方导航栏优化): the dock
 *    ripple, the unloaded-tick normalization, and the hover-card date line —
 *    see the RAIL_ANIM_CSS / RAIL_TIME_CSS docs below. (The plugin's own
 *    left-edge chat-nav rail retired in 0.56.0 — DSH's native rail plus this
 *    polish covers it.)
 *
 * 退役记录:统计行加宽(`optStatsWide`)与统计行实时走字(`optStatsLive`)在插件
 * 0.76.0 删除。DSH 0.1.5 把 StatsLine 重做成 StatsPills(药丸按钮 + 点开弹面板,
 * 定位钩子 `[data-composer-stats]`),两项功能的旧定位器一个都匹配不到;而新增的
 * 宿主包 `session/session-stats` 通过 `sessionStats` 投影提供**全量日志**的轮次/
 * 步数/耗时(分页无关、事件到就更新),正是这两项当初要补的洞。要恢复得整个重写,
 * 而原生已经做得更好,故不重写。
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/ui-optimize
 */

import type { RemoteAccessStore } from './store.ts'

/** Style tag id for the official turn-rail animation enhancement. */
const RAIL_ANIM_TAG_ID = 'ypuddin-rail-anim-style'

/** DSH 0.1.7 direct virtual marks: 12px rest, 15/20px neighbours, 32px
 * preview. Animate scale on a fixed-width glyph, including the return to rest.
 * The native aria-describedby identifies mouse and keyboard preview alike.
 */
const RAIL_ANIM_CSS = `
/* Reserve enough width inside the native scrolling rail for a 32px tick. */
nav:has([class*='_marks'] > button[data-index]) { width: 36px; }
[class*='_marks'] > button[class*='_mark']::before {
  width: 32px;
  transform: translateY(-50%) scaleX(.375);
  transition: transform .18s cubic-bezier(.2,.8,.3,1), background-color .18s ease;
}
[class*='_marks'] > button[class*='_markUnloaded']::before { opacity: .82; }
[class*='_marks'] > button[aria-current='true']::before { transform: translateY(-50%) scaleX(.625); }
[class*='_marks'] > button[aria-describedby]::before {
  transform: translateY(-50%) scaleX(1);
  background: var(--dsw-alias-brand-primary);
}
[class*='_marks'] > button[aria-describedby] + button::before,
[class*='_marks'] > button:has(+ button[aria-describedby])::before {
  transform: translateY(-50%) scaleX(.625);
}
[class*='_marks'] > button[aria-describedby] + button + button:not([aria-current='true'])::before,
[class*='_marks'] > button:has(+ button + button[aria-describedby]):not([aria-current='true'])::before {
  transform: translateY(-50%) scaleX(.46875);
}
@media (prefers-reduced-motion: reduce) {
  [class*='_marks'] > button[class*='_mark']::before { transition: none; }
}
`

/** Style tag id for the turn-rail hover-card time line. */
const RAIL_TIME_TAG_ID = 'ypuddin-rail-time-style'

/**
 * Date line appended into DSH's own turn-rail hover card (part of the
 * `optRailAnim` 官方导航栏优化 bundle) — the look the retired chat-nav's
 * tip-time had. `:empty` hides the row while the turn's time is unknown
 * (fetch in flight / timeless stored event).
 * The stock card budgets `--turn-preview-height: 100px` with overflow:hidden,
 * which the stock content fills EXACTLY (1 prompt line + 3 response lines) —
 * without the wider budget the date line is born clipped, or worse, pushes the
 * response's last line halfway off the card edge. The card's top-clamp math
 * reads the same variable, so overriding it on the tooltip keeps centering
 * consistent (stock itself uses the fixed budget for variable-height cards).
 */
const RAIL_TIME_CSS = `
nav:has([class*='_marks']) > [role='tooltip'] {
  --turn-preview-height: 124px;
}
.yp-rail-tip-time {
  margin-top: 7px;
  font-size: 11px;
  line-height: 15px;
  color: var(--dsw-alias-label-dimmed, rgba(128,128,128,.6));
}
.yp-rail-tip-time:empty { display: none; }
`

/** Rail hover-card date line, DSH message-row style: 今天/昨天 HH:mm, else M月D日 (+年 across years). */
function formatTurnTime(ms: number): string {
  const date = new Date(ms)
  const now = new Date()
  const sameDay = (a: Date, b: Date): boolean =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
  const hm = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  if (sameDay(date, now)) return `今天 ${hm}`
  if (sameDay(date, new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return `昨天 ${hm}`
  const monthDay = `${String(date.getMonth() + 1)}月${String(date.getDate())}日 ${hm}`
  return date.getFullYear() === now.getFullYear() ? monthDay : `${String(date.getFullYear())}年${monthDay}`
}

/** Per-session turn→start-time cache behind the rail hover-card date line. */
interface TurnTimeCache {
  sid: string | undefined
  times: Map<number, number | null>
  fetchedAt: number
  inflight: boolean
}

/** Where the rail hover-card reads the current session id (for the turn-times route). */
export interface RunningSource {
  currentId(): string | undefined
}

/**
 * Install the UI-optimization feature. Each sub-tweak follows the master
 * switch AND its own toggle; `!== false` keeps an old host that predates the
 * per-item fields behaving as "on" — exactly the bundled behavior users had
 * before the split.
 * @param store - the settings store the toggles are read from.
 * @param running - current-session run source (absent = no live figures).
 * @returns the disposer tearing the feature down.
 */
export function installUiOptimize(store: RemoteAccessStore, running?: RunningSource): () => void {
  let railAnimStyle: HTMLStyleElement | undefined
  let railTimeStyle: HTMLStyleElement | undefined
  let railTimeObserver: MutationObserver | undefined
  /** rail tooltip 观察器当前绑住的导航栏(缓存;见 bindRailTip)。 */
  let railNav: HTMLElement | undefined
  const timeCache: TurnTimeCache = { sid: undefined, times: new Map(), fetchedAt: 0, inflight: false }

  let observer: MutationObserver | undefined
  let scheduled = false

  const scan = (): void => {
    scheduled = false
    bindRailTip()
  }
  const schedule = (): void => {
    if (scheduled) return
    scheduled = true
    // Coalesce mutation bursts (streaming appends fire many) into one scan.
    requestAnimationFrame(scan)
  }

  /** rAF-coalesced body watcher: re-binds the rail observer. */
  const enableScanner = (): void => {
    if (observer === undefined && typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(schedule)
      observer.observe(document.body, { childList: true, subtree: true })
    }
  }

  const disableScanner = (): void => {
    observer?.disconnect()
    observer = undefined
  }

  /**
   * Look up one turn's start time in the per-session cache; a miss (first view
   * of the session, or a turn started after the last fetch) kicks a throttled
   * refetch whose completion re-renders the visible tooltip.
   */
  const lookupTurnTime = (turn: number): number | null | undefined => {
    const sid = running?.currentId()
    if (sid === undefined) return undefined
    if (timeCache.sid !== sid) {
      timeCache.sid = sid
      timeCache.times = new Map()
      timeCache.fetchedAt = 0
      timeCache.inflight = false
    }
    const hit = timeCache.times.get(turn)
    if (hit !== undefined) return hit
    if (!timeCache.inflight && Date.now() - timeCache.fetchedAt > 4_000) {
      timeCache.inflight = true
      const requestSid = sid
      void fetch(`/ypuddin/turn-times?session=${encodeURIComponent(sid)}`)
        .then(async res => res.ok ? await res.json() as { turns?: { turn: number; time: number | null }[] } : undefined)
        .then((body) => {
          if (timeCache.sid !== requestSid) return
          timeCache.inflight = false
          timeCache.fetchedAt = Date.now()
          if (body?.turns === undefined) return
          for (const entry of body.turns) timeCache.times.set(entry.turn, entry.time)
          updateRailTip()
        })
        .catch(() => {
          if (timeCache.sid !== requestSid) return
          timeCache.inflight = false
          timeCache.fetchedAt = Date.now()
        })
    }
    return undefined
  }

  const findMainRailNav = (): HTMLElement | undefined => {
    for (const marks of document.querySelectorAll("[class*='_marks']")) {
      if (marks.closest('[data-sidebar-right-session], [data-sidebar-chat]') !== null) continue
      const nav = marks.closest('nav')
      if (nav instanceof HTMLElement) return nav
    }
    return undefined
  }

  /** Link the live preview to its native mark; no geometry or private positions. */
  const updateRailTip = (): void => {
    if (railTimeStyle === undefined) return
    const nav = findMainRailNav()
    const tooltip = nav?.querySelector<HTMLElement>(":scope > [role='tooltip']")
    if (nav === undefined || tooltip === undefined || tooltip === null) return
    const button = Array.from(nav.querySelectorAll<HTMLButtonElement>("button[aria-describedby]"))
      .find(mark => mark.getAttribute('aria-describedby') === tooltip.id)
    const match = /\d+/.exec(button?.getAttribute('aria-label') ?? '')
    const turn = match === null ? undefined : Number(match[0])
    let line = tooltip.querySelector<HTMLElement>('.yp-rail-tip-time')
    if (line === null) {
      line = document.createElement('div')
      line.className = 'yp-rail-tip-time'
      tooltip.appendChild(line)
    } else if (line.nextSibling !== null) {
      // React appends its own late children (a response preview mounting after
      // this line landed on a response-less card) — pin the date back to the
      // bottom or it ends up wedged mid-card.
      tooltip.appendChild(line)
    }
    const time = turn === undefined ? undefined : lookupTurnTime(turn)
    const next = typeof time === 'number' ? formatTurnTime(time) : ''
    // Only write on change: our own mutation re-triggers the observer, and an
    // unconditional write would ping-pong at rAF rate forever.
    if (line.textContent !== next) line.textContent = next
  }

  /**
   * 把 tooltip 观察器绑到**导航栏本体**而不是 document.body:tooltip 本来就挂在
   * nav 里(`:scope > [role=tooltip]`),而观察 body 的 style 属性意味着宿主每次
   * 写 `--dsh-composer-height` 这类内联样式都要同步跑一遍 updateRailTip。
   * 同步执行的理由不变(遮挡标签页里 rAF/timer 被节流到爬,见下方原注)。
   * nav 随会话重挂,所以每次 rAF 扫描顺带校验一次绑定。
   */
  const bindRailTip = (): void => {
    if (railTimeStyle === undefined || typeof MutationObserver === 'undefined') return
    const nav = findMainRailNav()
    if (nav === railNav && (nav === undefined || nav.isConnected)) return
    railTimeObserver?.disconnect()
    railTimeObserver = undefined
    railNav = nav
    if (railNav === undefined) return
    railTimeObserver = new MutationObserver(() => { updateRailTip() })
    railTimeObserver.observe(railNav, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'aria-describedby', 'class'] })
    updateRailTip()
  }

  /** The hover-card date line: style tag + a tooltip-watching observer, both toggle-scoped. */
  const syncRailTime = (on: boolean): void => {
    if (on && railTimeStyle === undefined) {
      railTimeStyle = document.createElement('style')
      railTimeStyle.id = RAIL_TIME_TAG_ID
      railTimeStyle.textContent = RAIL_TIME_CSS
      document.head.appendChild(railTimeStyle)
      bindRailTip()
    } else if (!on && railTimeStyle !== undefined) {
      railNav = undefined
      railTimeObserver?.disconnect()
      railTimeObserver = undefined
      railTimeStyle.remove()
      railTimeStyle = undefined
      for (const el of document.querySelectorAll('.yp-rail-tip-time')) el.remove()
    }
  }

  /** The turn-rail ripple is pure CSS riding DSH's own hover class — tag in, tag out. */
  const syncRailAnim = (on: boolean): void => {
    if (on && railAnimStyle === undefined) {
      railAnimStyle = document.createElement('style')
      railAnimStyle.id = RAIL_ANIM_TAG_ID
      railAnimStyle.textContent = RAIL_ANIM_CSS
      document.head.appendChild(railAnimStyle)
    } else if (!on && railAnimStyle !== undefined) {
      railAnimStyle.remove()
      railAnimStyle = undefined
    }
  }

  const sync = (): void => {
    const value = store.getSnapshot().value
    const master = value?.uiOptimize === true
    // 官方导航栏优化: one switch drives the ripple AND the hover-card date line.
    const rail = master && value?.optRailAnim !== false
    syncRailAnim(rail)
    syncRailTime(rail)
    if (rail) enableScanner()
    else disableScanner()
  }
  const unsubscribeStore = store.subscribe(sync)
  sync()
  return () => {
    unsubscribeStore()
    disableScanner()
    syncRailAnim(false)
    syncRailTime(false)
  }
}
