/**
 * 原生功能优化(client 半)— cosmetic patches for DSH UI annoyances, applied
 * entirely in the browser (no host hook). Each tweak follows the `uiOptimize`
 * master switch AND its own per-item toggle (设置页可单独启停):
 * 1. Stats-line widen (`optStatsWide`): the session stats line under the
 *    composer is capped to the narrow message-column width, so a long line
 *    truncates; this drops the cap.
 * 2. Official turn-rail polish (`optRailAnim`, 官方导航栏优化): the dock
 *    ripple, the unloaded-tick normalization, and the hover-card date line —
 *    see the RAIL_ANIM_CSS / RAIL_TIME_CSS docs below. (The plugin's own
 *    left-edge chat-nav rail retired in 0.56.0 — DSH's native rail plus this
 *    polish covers it.)
 * 3. Stats-line live figures (`optStatsLive`): DSH republishes the line only
 *    at step boundaries (token usage is settled per request), so during one
 *    long streaming request nothing moves. While the current session runs
 *    this ticks the figures live: LLM time = the settled projection baseline
 *    plus the running stopwatch; output tokens and tok/s are the baseline
 *    plus a CJK-aware estimate of the streamed text (marked `≈`), measured
 *    from the conversation container's mutations. On settle, DSH's own
 *    re-render restores every figure to the exact truth — the estimates
 *    self-heal.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/ui-optimize
 */

import type { RemoteAccessStore } from './store.ts'

const STYLE_TAG_ID = 'ypuddin-ui-optimize-style'

/** Class this feature stamps on the stats line so the overrides can target it. */
/** 与原生 ChatView 的 FOLLOW_THRESHOLD(24)对齐,判定"还算贴着底"。 */
const STICK_THRESHOLD = 25
/** 一次最多补这么多:再大就不是坞抖动那类几十上百像素的账本漂移了,不接手。 */
const STICK_MAX = 2000
const STATS_MARK = 'yp-statsopt'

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

/** DSH's own duration format (StatsLine.formatDuration): 45.2s under a minute, 2m42s beyond. */
function formatDuration(ms: number): string {
  const s = ms / 1_000
  if (s < 60) return `${String(Math.round(s * 10) / 10)}s`
  const whole = Math.round(s)
  return `${String(Math.floor(whole / 60))}m${String(whole % 60)}s`
}

/** DSH's own token format (StatsLine.formatTokens): 517 / 12.2K / 1.2M. */
function formatTokens(n: number): string {
  const scaled = (v: number): string =>
    v >= 100 ? String(Math.round(v)) : String(Math.round(v * 10) / 10)
  if (n < 1_000) return String(n)
  if (n < 1_000_000) return `${scaled(n / 1_000)}K`
  return `${scaled(n / 1_000_000)}M`
}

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

/**
 * CJK-aware streamed-token estimate. Roughly one token per 0.6 CJK chars'
 * worth and one per ~3.6 latin chars — close enough for a figure that is
 * marked `≈` and replaced by the settled truth seconds later.
 */
function estimateTokens(cjk: number, other: number): number {
  return Math.round(cjk * 0.6 + other / 3.6)
}

/** Count CJK vs other characters of a string into the accumulator. */
function countChars(text: string, acc: { cjk: number; other: number }): void {
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    if (code >= 0x2e80 && code <= 0x9fff || code >= 0xf900 && code <= 0xfaff || code >= 0xff00 && code <= 0xffef) acc.cjk += 1
    else if (code > 32) acc.other += 1
  }
}

/** The settled figures a run's live display adds onto (session projections). */
interface RunBaseline {
  llmMs: number
  decodeMs: number
  decodeTokens: number
  outputTokens: number
}

/** Where the live ticker reads the current session's identity and run state. */
export interface RunningSource {
  running(): boolean
  currentId(): string | undefined
  subscribe(callback: () => void): () => void
}

/** Fetch the current session's settled projections as the live baseline. */
async function fetchBaseline(sessionId: string): Promise<RunBaseline | undefined> {
  try {
    const res = await fetch('/api/session.list', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: 'yp-statslive', method: 'session.list', payload: {} }),
    })
    const body = await res.json() as {
      result?: { value?: { items?: {
        sessionId?: string
        projections?: { values?: {
          sessionStats?: { llmMs?: number; decodeMs?: number; decodeTokens?: number }
          tokenUsage?: { outputTokens?: number }
        } }
      }[] } }
    }
    const item = body.result?.value?.items?.find(it => it.sessionId === sessionId)
    const stats = item?.projections?.values?.sessionStats
    const usage = item?.projections?.values?.tokenUsage
    if (stats === undefined) return undefined
    return {
      llmMs: stats.llmMs ?? 0,
      decodeMs: stats.decodeMs ?? 0,
      decodeTokens: stats.decodeTokens ?? 0,
      outputTokens: usage?.outputTokens ?? 0,
    }
  } catch {
    return undefined
  }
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
  let widenStyle: HTMLStyleElement | undefined
  let railAnimStyle: HTMLStyleElement | undefined
  let railTimeStyle: HTMLStyleElement | undefined
  let railTimeObserver: MutationObserver | undefined
  /** 已定位的统计行(缓存;见 markStatsLine 的注释)。 */
  let statsLineEl: HTMLElement | undefined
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

  // --- live-run state ---
  let liveTimer: ReturnType<typeof setInterval> | undefined
  let runStartedAt = 0
  let wasRunning = false
  /** Monotonic run marker so a slow baseline fetch cannot land on a later run. */
  let runToken = 0
  let baseline: RunBaseline | undefined
  /** Conversation-container character counts at run start (the streamed delta's zero). */
  let baseCounts: { cjk: number; other: number } | undefined
  /** Largest streamed delta seen this run (monotonic — paging shrink cannot walk it back). */
  const streamed = { cjk: 0, other: 0 }

  /** Stamp the locator mark on the stats line wherever it currently is (idempotent). */
  /**
   * 定位并标记统计行。挂在 rAF 扫描上=流式输出时每帧都跑,所以命中后缓存:
   * 只要那行还连着且标记在就直接返回,换会话/重挂时旧节点 isConnected 转
   * false,那时才重新扫。全文档 `querySelectorAll('div')` 在 38 轮会话上实测
   * 0.1–0.5ms(644 个 div),并不是瓶颈——缓存图的是别让它随会话长度线性涨。
   */
  const markStatsLine = (): void => {
    if (statsLineEl !== undefined && statsLineEl.isConnected && statsLineEl.classList.contains(STATS_MARK)) return
    statsLineEl = undefined
    // 统计行贴着 composer,优先在它的容器里找;找不到再退回全文档一次。
    const scope = document.querySelector('[data-composer-card]')?.parentElement ?? document
    for (const el of scope.querySelectorAll('div')) {
      if (!isStatsLine(el)) continue
      el.classList.add(STATS_MARK)
      statsLineEl = el
      return
    }
    for (const el of document.querySelectorAll('div')) {
      if (!isStatsLine(el)) continue
      el.classList.add(STATS_MARK)
      statsLineEl = el
      return
    }
  }

  /** Refresh the streamed-character delta from the conversation container (1Hz full recount — immune to React swapping text nodes wholesale per delta). */
  const measureStream = (): void => {
    const container = document.querySelector('[data-conversation-scroll]')
    if (container === null) return
    const now = { cjk: 0, other: 0 }
    countChars(container.textContent ?? '', now)
    if (baseCounts === undefined) {
      baseCounts = now
      return
    }
    streamed.cjk = Math.max(streamed.cjk, now.cjk - baseCounts.cjk)
    streamed.other = Math.max(streamed.other, now.other - baseCounts.other)
  }

  /**
   * Live-rewrite the settled figures inside DSH's own group spans: LLM time =
   * baseline + stopwatch; output tokens and tok/s = baseline + the streamed
   * estimate, all marked `≈`. Safe to mutate: the row deliberately does NOT
   * re-render on stream deltas (settled-node identity). Each span's pre-run
   * text is kept in `data-yp-orig` so the fall can undo a mutation React
   * leaves in place (it skips DOM writes when its own next text equals the
   * previous one — exactly then the `≈` remnant would otherwise survive).
   */
  const syncFigures = (line: Element): void => {
    if (baseline === undefined) return
    const extraMs = Math.max(0, Date.now() - runStartedAt)
    const estOut = estimateTokens(streamed.cjk, streamed.other)
    for (const span of line.querySelectorAll<HTMLElement>(':scope > span')) {
      if (span.textContent === null) continue
      const text = span.textContent
      const remember = (): void => { if (span.dataset.ypOrig === undefined) span.dataset.ypOrig = text }
      if (/^\s*LLM\s/.test(text)) {
        remember()
        span.textContent = text.replace(/LLM\s*≈?[^·|]+/, `LLM ≈${formatDuration(baseline.llmMs + extraMs)} `)
        continue
      }
      if (/tok\/s/.test(text) && estOut > 0) {
        const liveRate = (baseline.decodeTokens + estOut) / Math.max(0.001, (baseline.decodeMs + extraMs) / 1000)
        remember()
        span.textContent = text.replace(/≈?[^\s·|]+\s*tok\/s/, `≈${String(Math.round(liveRate))} tok/s`)
        continue
      }
      if (/(输出|out)\s*≈?\S+\s*tok/i.test(text) && estOut > 0) {
        remember()
        span.textContent = text.replace(/(输出|out)\s*≈?\S+(\s*tok)/i, (_m, lead: string, tail: string) =>
          `${lead} ≈${formatTokens(baseline === undefined ? estOut : baseline.outputTokens + estOut)}${tail}`)
      }
    }
  }

  /**
   * Undo live mutations the settle re-render left in place: only spans still
   * carrying `≈` (React skipped them — its next text equalled its previous
   * one, so the remembered pre-run text IS the truth) are restored; spans
   * React already rewrote lost their `≈` and keep the fresh exact values.
   */
  const restoreFigures = (): void => {
    for (const span of document.querySelectorAll<HTMLElement>('[data-yp-orig]')) {
      const original = span.dataset.ypOrig
      if (original !== undefined && (span.textContent ?? '').includes('≈')) span.textContent = original
      delete span.dataset.ypOrig
    }
  }

  /**
   * Refresh the live figures (LLM time / ≈tokens / ≈tok-s) in place while a run
   * streams. React re-renders replace the line's spans (they are DSH's); the
   * mutation observer lands right back here. During a session's very first step
   * no stats line exists yet — this attaches at the first mutation after it
   * appears, mid-run.
   */
  const refreshLive = (): void => {
    const line = document.querySelector(`.${STATS_MARK}`)
    if (line === null) return
    measureStream()
    syncFigures(line)
  }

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
    markStatsLine()
    bindRailTip()
    // 光靠 scroll 事件不够:内容在底下长高时 scrollTop 没变,浏览器不发事件。
    if (stickOn) stickSample()
    if (liveTimer !== undefined) refreshLive()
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
  const syncStyleTag = (widen: boolean): void => {
    if (widen && widenStyle === undefined) {
      widenStyle = document.createElement('style')
      widenStyle.id = STYLE_TAG_ID
      widenStyle.textContent = WIDEN_CSS
      document.head.appendChild(widenStyle)
    } else if (!widen && widenStyle !== undefined) {
      widenStyle.remove()
      widenStyle = undefined
    }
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
    const key = tooltip.style.getPropertyValue('--turn-natural-position')
    let turn: number | undefined
    if (key !== '') {
      for (const row of nav.querySelectorAll<HTMLElement>("[class*='_markPosition']")) {
        if (row.style.getPropertyValue('--turn-natural-position') !== key) continue
        const match = /\d+/.exec(row.querySelector('button')?.getAttribute('aria-label') ?? '')
        if (match !== null) turn = Number(match[0])
        break
      }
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

  const stopTicker = (): void => {
    if (liveTimer !== undefined) clearInterval(liveTimer)
    liveTimer = undefined
    baseline = undefined
    baseCounts = undefined
    restoreFigures()
  }

  /** Follow the running bit: start the ticker on a rise, tear down on fall. */
  const syncTicker = (active: boolean): void => {
    const isRunning = active && running !== undefined && running.running()
    if (isRunning && liveTimer === undefined) {
      // A page loaded mid-run counts from now — undercounting beats guessing.
      if (!wasRunning) runStartedAt = Date.now()
      streamed.cjk = 0
      streamed.other = 0
      baseline = undefined
      baseCounts = undefined
      measureStream()
      runToken += 1
      const token = runToken
      const sessionId = running.currentId()
      if (sessionId !== undefined) {
        void fetchBaseline(sessionId).then((value) => {
          if (token === runToken && liveTimer !== undefined) baseline = value
        })
      }
      liveTimer = setInterval(() => { refreshLive() }, 1000)
      refreshLive()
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
    syncStyleTag(widen)
    // 官方导航栏优化: one switch drives the ripple AND the hover-card date line.
    const rail = master && value?.optRailAnim !== false
    syncRailAnim(rail)
    syncRailTime(rail)
    const stick = master && value?.optStickBottom !== false
    syncStick(stick)
    // 扫描器还负责给 rail 重绑观察器、给贴底守卫补采样,所以两者单开也要它。
    if (widen || live || rail || stick) enableScanner()
    else disableScanner()
    syncTicker(live)
  }
  const unsubscribeStore = store.subscribe(sync)
  const unsubscribeRunning = running?.subscribe(sync) ?? ((): void => undefined)
  sync()
  return () => {
    unsubscribeStore()
    unsubscribeRunning()
    stopTicker()
    disableScanner()
    syncStyleTag(false)
    syncRailAnim(false)
    syncRailTime(false)
    syncStick(false)
  }
}
