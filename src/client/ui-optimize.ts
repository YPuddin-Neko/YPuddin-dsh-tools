/**
 * 原生功能优化(client 半)— cosmetic patches for DSH UI annoyances, applied
 * entirely in the browser (no host hook). Each tweak follows the `uiOptimize`
 * master switch AND its own per-item toggle (设置页可单独启停):
 * 1. Official turn-rail polish (`optRailAnim`, 官方导航栏优化): the dock
 *    ripple, the unloaded-tick normalization, and the hover-card date line —
 *    see the RAIL_ANIM_CSS / RAIL_TIME_CSS docs below. (The plugin's own
 *    left-edge chat-nav rail retired in 0.56.0 — DSH's native rail plus this
 *    polish covers it.)
 * 2. Bottom-follow guard (`optStickBottom`): re-pin the conversation to the
 *    tail when native follow lets go — see stickSample's doc.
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

/** 与原生 ChatView 的 FOLLOW_THRESHOLD(24)对齐,判定"还算贴着底"。 */
const STICK_THRESHOLD = 25
/** 一次最多补这么多:再大就不是坞抖动那类几十上百像素的账本漂移了,不接手。 */
const STICK_MAX = 2000
/** Style tag id for the official turn-rail animation enhancement. */
const RAIL_ANIM_TAG_ID = 'ypuddin-rail-anim-style'

/**
 * Dock-ripple animation for DSH's OWN turn navigation rail (`optRailAnim`).
 * The rail's marks are `pointer-events: none` — hover is computed by DSH's JS,
 * which stamps `markPreview` on the hovered mark. That class is the anchor:
 * the hovered tick swells and takes the brand color, and sibling `markPosition`
 * rows (±1/±2) follow with distance falloff via `:has()` — the ripple the
 * retired plugin chat-nav had, its bouncy curve replacing the stock
 * `140ms ease`. Everything scopes under the rail's `_marks` container (which
 * never substring-matches `_markdown`), so no other `_mark*` button is touched.
 * No resting tick ever shrinks: ±1 (20px) matches the active width, and the
 * ±2 step (15px, above the stock resting 12px) excludes `markActive` outright
 * so the current-turn tick never dips below its own 20px.
 * Unloaded turns keep stock behavior EXCEPT their resting look: stock renders
 * them 8px at 60% — a long session reads as two mismatched rails until every
 * turn is visited. Normalized to the loaded width with a whisper of dimming
 * (.82) so "not loaded yet" stays legible without the two-tier jolt. Same
 * specificity as the preview rule, so source order (this rule FIRST) lets the
 * hover swell win.
 * DSH never stamps `markPreview` on the ACTIVE mark (else-if in
 * TurnNavigator) — hovering it would leave a dead spot in the sweep. But the
 * hover tooltip still mounts as the nav's direct child, so "tooltip up + no
 * markPreview anywhere in the nav" can only mean the pointer (or focus) sits
 * on the active tick: that guard drives the same swell + neighbor falloff
 * keyed off `markActive` instead.
 * `prefers-reduced-motion` restores the stock no-transition rule.
 */
const RAIL_ANIM_CSS = `
[class*='_marks'] button[class*='_mark']::before {
  transition: width .18s cubic-bezier(.2,.8,.3,1), background-color .18s ease;
}
[class*='_marks'] button[class*='_markUnloaded']::before {
  width: 12px;
  opacity: .82;
}
[class*='_marks'] button[class*='_markPreview']::before {
  width: 32px;
  background: var(--dsw-alias-brand-primary);
}
[class*='_marks'] [class*='_markPosition']:has(button[class*='_markPreview']) + [class*='_markPosition'] button::before,
[class*='_marks'] [class*='_markPosition']:has(+ [class*='_markPosition'] button[class*='_markPreview']) button::before {
  width: 20px;
}
[class*='_marks'] [class*='_markPosition']:has(button[class*='_markPreview']) + [class*='_markPosition'] + [class*='_markPosition'] button:not([class*='_markActive'])::before,
[class*='_marks'] [class*='_markPosition']:has(+ [class*='_markPosition'] + [class*='_markPosition'] button[class*='_markPreview']) button:not([class*='_markActive'])::before {
  width: 15px;
}
nav:has(> [role='tooltip']):not(:has(button[class*='_markPreview'])) [class*='_marks'] button[class*='_markActive']::before {
  width: 32px;
  background: var(--dsw-alias-brand-primary);
}
nav:has(> [role='tooltip']):not(:has(button[class*='_markPreview'])) [class*='_marks'] [class*='_markPosition']:has(button[class*='_markActive']) + [class*='_markPosition'] button::before,
nav:has(> [role='tooltip']):not(:has(button[class*='_markPreview'])) [class*='_marks'] [class*='_markPosition']:has(+ [class*='_markPosition'] button[class*='_markActive']) button::before {
  width: 20px;
}
nav:has(> [role='tooltip']):not(:has(button[class*='_markPreview'])) [class*='_marks'] [class*='_markPosition']:has(button[class*='_markActive']) + [class*='_markPosition'] + [class*='_markPosition'] button::before,
nav:has(> [role='tooltip']):not(:has(button[class*='_markPreview'])) [class*='_marks'] [class*='_markPosition']:has(+ [class*='_markPosition'] + [class*='_markPosition'] button[class*='_markActive']) button::before {
  width: 15px;
}
/* DSH 0.1.7 removed the _markPosition wrappers and changed the native mark
   geometry from a width-only tick to width + scaleX(.6/.4). Keep the legacy
   selectors above for older hosts, and explicitly cover the current direct
   button layout. Without the transform override, setting width:12/20/32
   still renders 4.8/12/19.2px and the advertised ripple appears absent. */
[class*='_marks'] > button[class*='_markUnloaded']::before {
  width: 12px;
  transform: translateY(-50%) scaleX(1);
  opacity: .82;
}
[class*='_marks'] > button[class*='_markPreview']::before {
  width: 32px;
  transform: translateY(-50%) scaleX(1);
  background: var(--dsw-alias-brand-primary);
}
[class*='_marks'] > button[class*='_markPreview'] + button[class*='_mark']::before,
[class*='_marks'] > button[class*='_mark']:has(+ button[class*='_markPreview'])::before {
  width: 20px;
  transform: translateY(-50%) scaleX(1);
}
[class*='_marks'] > button[class*='_markPreview'] + button[class*='_mark'] + button[class*='_mark']:not([class*='_markActive'])::before,
[class*='_marks'] > button[class*='_mark']:has(+ button[class*='_mark'] + button[class*='_markPreview']):not([class*='_markActive'])::before {
  width: 15px;
  transform: translateY(-50%) scaleX(1);
}
nav:has(> [role='tooltip']):not(:has(button[class*='_markPreview'])) [class*='_marks'] > button[class*='_markActive']::before {
  width: 32px;
  transform: translateY(-50%) scaleX(1);
  background: var(--dsw-alias-brand-primary);
}
nav:has(> [role='tooltip']):not(:has(button[class*='_markPreview'])) [class*='_marks'] > button[class*='_mark']:has(+ button[class*='_markActive'])::before,
nav:has(> [role='tooltip']):not(:has(button[class*='_markPreview'])) [class*='_marks'] > button[class*='_markActive'] + button[class*='_mark']::before {
  width: 20px;
  transform: translateY(-50%) scaleX(1);
}
nav:has(> [role='tooltip']):not(:has(button[class*='_markPreview'])) [class*='_marks'] > button[class*='_mark']:has(+ button[class*='_mark'] + button[class*='_markActive']):not([class*='_markActive'])::before,
nav:has(> [role='tooltip']):not(:has(button[class*='_markPreview'])) [class*='_marks'] > button[class*='_markActive'] + button[class*='_mark'] + button[class*='_mark']:not([class*='_markActive'])::before {
  width: 15px;
  transform: translateY(-50%) scaleX(1);
}
@media (prefers-reduced-motion: reduce) {
  [class*='_marks'] button[class*='_mark']::before { transition: none; }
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

  // --- 贴底守卫状态 ---
  let stickOn = false
  /** 当前盯着的滚动容器(随会话重挂而换)。 */
  let stickEl: HTMLElement | undefined
  /** 上一次采样时是否贴着底。 */
  let stickPinned = true
  /** 上一次采样的 scrollTop——用来区分"内容长高"和"读者往上滚"。 */
  let stickTop = 0
  let observer: MutationObserver | undefined
  let scheduled = false

  /**
   * 贴底跟随守卫。原生 ChatView 用一份 observedTop 账本判断"是不是读者自己滚
   * 的":任何偏离账本的 scrollTop 都算读者接管,于是放弃跟随流式尾巴。而提交
   * 瞬间队列坞(`[class*='_dock']`,40px)会在滚动容器内闪现再消失——内容先缩
   * 一口,浏览器把 scrollTop 夹回地板,内容长回来时滚动锚定又把它挪回去,这一
   * 挪就偏离了账本,于是原生撒手,视图停在新消息偏上百来像素等人手滑。实测
   * 38 轮会话上稳定复现 116/156px(把插件整个关掉也一样,是原生行为)。
   *
   * 补法:只在"上一采样还贴着底、scrollTop 没往上动、gap 却变大"时重新贴底。
   * 读者往上滚一定让 scrollTop 变小,所以这条规则天生不跟人抢;而贴着底时下
   * 方没有内容可跳,轮次导航跳转只会往上,同样落在规则之外。重贴一次也顺手
   * 把原生拉回跟随态:它看到偏离账本 → 按几何重算 → 正好在底 → atBottom 复位。
   */
  const stickSample = (): void => {
    const el = stickTarget()
    if (el === undefined) return
    const gap = el.scrollHeight - el.clientHeight - el.scrollTop
    const top = el.scrollTop
    if (stickPinned && gap > STICK_THRESHOLD && gap <= STICK_MAX && top >= stickTop - 1) {
      el.scrollTop = el.scrollHeight
      stickTop = el.scrollTop
      return
    }
    stickPinned = gap <= STICK_THRESHOLD
    stickTop = top
  }

  /** 解析并盯住滚动容器;换了一个就把监听搬过去,并按几何重置采样基准。 */
  const stickTarget = (): HTMLElement | undefined => {
    if (stickEl !== undefined && stickEl.isConnected) return stickEl
    const found = document.querySelector<HTMLElement>('[data-conversation-scroll]') ?? undefined
    if (found !== stickEl) {
      stickEl?.removeEventListener('scroll', stickSample)
      stickEl = found
      if (found !== undefined) {
        // 夹取/锚定都会发 scroll 事件,所以监听它能在同一拍里把底补回来。
        found.addEventListener('scroll', stickSample, { passive: true })
        stickPinned = found.scrollHeight - found.clientHeight - found.scrollTop <= STICK_THRESHOLD
        stickTop = found.scrollTop
      }
    }
    return stickEl
  }

  const syncStick = (on: boolean): void => {
    stickOn = on
    if (on) stickTarget()
    else if (stickEl !== undefined) {
      stickEl.removeEventListener('scroll', stickSample)
      stickEl = undefined
    }
  }

  const scan = (): void => {
    scheduled = false
    bindRailTip()
    // 光靠 scroll 事件不够:内容在底下长高时 scrollTop 没变,浏览器不发事件。
    if (stickOn) stickSample()
  }
  const schedule = (): void => {
    if (scheduled) return
    scheduled = true
    // Coalesce mutation bursts (streaming appends fire many) into one scan.
    requestAnimationFrame(scan)
  }

  /** rAF-coalesced body watcher: re-binds the rail observer and samples the guard. */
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
    }
    const hit = timeCache.times.get(turn)
    if (hit !== undefined) return hit
    if (!timeCache.inflight && Date.now() - timeCache.fetchedAt > 4_000) {
      timeCache.inflight = true
      const requestSid = sid
      void fetch(`/ypuddin/turn-times?session=${encodeURIComponent(sid)}`)
        .then(async res => res.ok ? await res.json() as { turns?: { turn: number; time: number | null }[] } : undefined)
        .then((body) => {
          timeCache.inflight = false
          timeCache.fetchedAt = Date.now()
          if (timeCache.sid !== requestSid || body?.turns === undefined) return
          for (const entry of body.turns) timeCache.times.set(entry.turn, entry.time)
          updateRailTip()
        })
        .catch(() => {
          timeCache.inflight = false
          timeCache.fetchedAt = Date.now()
        })
    }
    return undefined
  }

  /**
   * Maintain the date line inside DSH's own rail hover card. The tooltip and
   * its mark row carry the same inline `--turn-natural-position`, which pins
   * the previewed row even when the hovered mark is the active one (DSH stamps
   * no preview class there); the turn number is read from the row button's
   * aria-label ("跳转到第 N 轮" / "Jump to turn N"). The appended node is
   * React-invisible (trailing extra child) and dies with the tooltip.
   */
  const updateRailTip = (): void => {
    const nav = document.querySelector("[class*='_marks']")?.closest('nav')
    const tooltip = nav?.querySelector<HTMLElement>(":scope > [role='tooltip']")
    if (nav === undefined || nav === null || tooltip === undefined || tooltip === null) return
    let turn: number | undefined
    // DSH <=0.1.6 exposed a shared --turn-natural-position on each virtual
    // row. DSH 0.1.7 instead gives the tooltip --turn-preview-center and
    // points the hovered mark at it with aria-describedby. Support both so
    // the date line remains a real feature after the host migration.
    const key = tooltip.style.getPropertyValue('--turn-natural-position')
    if (key !== '') {
      for (const row of nav.querySelectorAll<HTMLElement>("[class*='_markPosition']")) {
        if (row.style.getPropertyValue('--turn-natural-position') !== key) continue
        const match = /\d+/.exec(row.querySelector('button')?.getAttribute('aria-label') ?? '')
        if (match !== null) turn = Number(match[0])
        break
      }
    }
    const describedId = tooltip.id
    const described = describedId.length === 0 ? null
      : Array.from(nav.querySelectorAll<HTMLButtonElement>("[class*='_mark']"))
          .find(button => button.getAttribute('aria-describedby') === describedId) ?? null
    const center = Number.parseFloat(tooltip.style.getPropertyValue('--turn-preview-center'))
    if (turn === undefined && described !== null) {
      const match = /\d+/.exec(described.getAttribute('aria-label') ?? '')
      if (match !== null) turn = Number(match[0])
    }
    // The active mark deliberately has no aria-describedby in the host. Its
    // tooltip still carries the visual center, so choose the nearest visible
    // direct mark as the fallback for that case.
    if (turn === undefined && Number.isFinite(center)) {
      const marks = Array.from(nav.querySelectorAll<HTMLButtonElement>("[class*='_marks'] > button[class*='_mark']"))
      const targetY = nav.getBoundingClientRect().top + center
      const nearest = marks
        .map(button => ({ button, distance: Math.abs(button.getBoundingClientRect().top + button.getBoundingClientRect().height / 2 - targetY) }))
        .sort((left, right) => left.distance - right.distance)[0]?.button
      const match = /\d+/.exec(nearest?.getAttribute('aria-label') ?? '')
      if (match !== null) turn = Number(match[0])
    }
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
    const nav = document.querySelector("[class*='_marks']")?.closest('nav') ?? undefined
    if (nav === railNav && (nav === undefined || nav.isConnected)) return
    railTimeObserver?.disconnect()
    railTimeObserver = undefined
    railNav = nav instanceof HTMLElement ? nav : undefined
    if (railNav === undefined) return
    railTimeObserver = new MutationObserver(() => { updateRailTip() })
    railTimeObserver.observe(railNav, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] })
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
    const stick = master && value?.optStickBottom !== false
    syncStick(stick)
    // 扫描器负责给 rail 重绑观察器、给贴底守卫补采样,所以两者单开也要它。
    if (rail || stick) enableScanner()
    else disableScanner()
  }
  const unsubscribeStore = store.subscribe(sync)
  sync()
  return () => {
    unsubscribeStore()
    disableScanner()
    syncRailAnim(false)
    syncRailTime(false)
    syncStick(false)
  }
}
