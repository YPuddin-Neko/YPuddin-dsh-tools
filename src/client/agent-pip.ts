/**
 * Agent browser picture-in-picture: a small always-on floating window that
 * pops up on its own whenever the model drives the headless browser, so you
 * can watch what it's doing (live screencast + its cursor) without opening the
 * workbench panel. Pure DOM, draggable.
 *
 * Closing is turn-aware: given a running-state source it closes ~1.2s after the
 * turn driving the browser ENDS (fast — the common "browse then answer" case),
 * while bridging inter-step think-gaps as long as the turn keeps running. With
 * no running source it falls back to a plain inactivity timeout.
 *
 * It listens on the global agent-activity channel (`op=agentStream`) to learn
 * which tab the model is operating, then streams that tab's frames
 * (`op=browserStream`) exactly like the panel — both can watch at once, the
 * host fans one screencast out to every subscriber. Cursor coordinates ride
 * the agent events (click/type), mapped onto the letterboxed image.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/agent-pip
 */

import type { RemoteAccessStore } from './store.ts'
import { openBrowserStream, type BrowserStream } from './browser-stream.ts'

/**
 * Minimal running-state face: is ANY agent turn active right now? The PiP uses
 * it to close promptly when the turn driving the browser ends, rather than
 * waiting out a fixed inactivity timeout (`running()` = "some session running";
 * `subscribe` fires on live status pushes).
 */
export interface PipRunningSource {
  running(): boolean
  subscribe(callback: () => void): () => void
}

const WORKBENCH_ROUTE = '/ypuddin/workbench'
const STYLE_ID = 'yp-pip-styles'
const POS_KEY = 'yp-pip-pos'
/** After the driving turn ENDS (running→false), close this soon — a short beat
 *  to show the final frame, then out of the way fast. */
const GRACE_AFTER_STOP_MS = 1_200
/** Turn still running but the browser's gone quiet (agent moved to other
 *  tools): retire only after this — long enough to bridge inter-step
 *  think-gaps so it never flickers off between two browser actions. */
const IDLE_WHILE_RUNNING_MS = 12_000
/** No running signal at all (sessions service absent, or activity outside a
 *  tracked turn): fall back to a plain inactivity timeout. */
const IDLE_HIDE_MS = 10_000

const PIP_CSS = `
.yp-pip { position: fixed; z-index: 2147482000; width: 480px;
  background: var(--dsw-alias-bg-layer-1, #1b1b1d); color: var(--dsw-alias-label-secondary, #e6e6e6);
  border: 1px solid var(--dsw-alias-border-l2, #3a3a3d); border-radius: 10px;
  box-shadow: 0 10px 34px rgba(0, 0, 0, 0.45); overflow: hidden; user-select: none;
  opacity: 0; visibility: hidden; transform: translateY(10px) scale(0.97);
  transition: opacity 0.18s ease, transform 0.18s ease, visibility 0s linear 0.18s; }
.yp-pip[data-show="1"] { opacity: 1; visibility: visible; transform: none;
  transition: opacity 0.18s ease, transform 0.18s ease, visibility 0s; }
@media (prefers-reduced-motion: reduce) { .yp-pip { transition: opacity 0.12s ease, visibility 0s linear 0.12s; transform: none; } }
.yp-pip-bar { display: flex; align-items: center; gap: 7px; height: 28px; padding: 0 8px;
  cursor: move; font-size: 12px; background: var(--dsw-alias-bg-layer-2, #2a2a2c); }
.yp-pip-dot { flex: 0 0 auto; width: 7px; height: 7px; border-radius: 50%; background: #22c55e; }
.yp-pip-dot[data-live="1"] { animation: yp-pip-pulse 1.6s infinite; }
@keyframes yp-pip-pulse { 0% { box-shadow: 0 0 0 0 rgba(34, 197, 94, 0.5); } 70% { box-shadow: 0 0 0 6px rgba(34, 197, 94, 0); } 100% { box-shadow: 0 0 0 0 rgba(34, 197, 94, 0); } }
.yp-pip-title { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.yp-pip-btn { flex: 0 0 auto; cursor: pointer; opacity: 0.65; font-size: 14px; line-height: 1; padding: 2px 4px; border-radius: 4px; }
.yp-pip-btn:hover { opacity: 1; background: rgba(127, 127, 127, 0.2); }
.yp-pip-screen { position: relative; width: 100%; aspect-ratio: 16 / 10; background: var(--dsw-alias-bg-layer-1, #1b1b1d); }
.yp-pip-resize { position: absolute; right: 2px; bottom: 2px; width: 12px; height: 12px; cursor: nwse-resize; z-index: 2; opacity: 0.5; }
.yp-pip-resize::after { content: ''; position: absolute; right: 1px; bottom: 1px; width: 7px; height: 7px; border-right: 2px solid currentColor; border-bottom: 2px solid currentColor; }
.yp-pip-shot { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; display: block; }
.yp-pip-cursor { position: absolute; width: 12px; height: 12px; margin: -6px 0 0 -6px; border-radius: 50%;
  background: rgba(37, 99, 235, 0.9); box-shadow: 0 0 0 2px #fff, 0 1px 4px rgba(0, 0, 0, 0.4);
  pointer-events: none; display: none; transition: left 0.15s ease, top 0.15s ease; }
.yp-pip-cursor::after { content: ''; position: absolute; inset: -4px; border-radius: 50%; border: 2px solid rgba(37, 99, 235, 0.6); opacity: 0; }
.yp-pip-cursor-click::after { animation: yp-pip-ripple 0.5s ease-out; }
@keyframes yp-pip-ripple { 0% { transform: scale(0.4); opacity: 0.9; } 100% { transform: scale(2.4); opacity: 0; } }
.yp-pip-hint { position: absolute; left: 0; right: 0; bottom: 0; z-index: 3; display: none;
  padding: 5px 8px; font-size: 11px; line-height: 1.35; color: #fff; text-align: center;
  background: rgba(180, 83, 9, 0.92); }
.yp-pip-hint[data-show="1"] { display: block; }
`

/** Read the desktop titlebar top inset (e.g. 40px on Windows Desktop, 0 on Web/fullscreen). */
function chromeTop(): number {
  const raw = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dsh-frame-chrome-top'))
  return Number.isFinite(raw) && raw > 0 ? raw : 0
}

function ensurePipStyles(): () => void {
  document.getElementById(STYLE_ID)?.remove()
  const node = document.createElement('style')
  node.id = STYLE_ID
  node.textContent = PIP_CSS
  document.head.append(node)
  return () => { if (node.isConnected) node.remove() }
}

/** The floating watch window. One instance while the feature gate is on. */
class PipWidget {
  private readonly root: HTMLElement
  private readonly bar: HTMLElement
  private readonly dot: HTMLElement
  private readonly titleEl: HTMLElement
  private readonly screenEl: HTMLElement
  private readonly img: HTMLImageElement
  private readonly cursor: HTMLElement
  private readonly hintEl: HTMLElement
  private agentStream: BrowserStream | undefined
  private tabStream: BrowserStream | undefined
  private streamTabId = ''
  private frameW = 1280
  private frameH = 800
  private idleTimer: ReturnType<typeof setInterval> | undefined
  private lastActivityAt = 0
  private lastFrameAt = 0
  private cursorTimer: ReturnType<typeof setTimeout> | undefined
  private shotScheduled = false
  private pendingShot: { data: string; width: number; height: number } | undefined
  private dismissed = false
  private disposed = false
  /** Seen `running===true` since this show cycle began (arms the fast close). */
  private sawRunning = false
  /** When `running` fell to false (0 = still running / not yet seen fall). */
  private runningFellAt = 0
  private runningUnsub: (() => void) | undefined

  constructor(private readonly running?: PipRunningSource) {
    this.root = document.createElement('div')
    this.root.className = 'yp-pip'
    this.bar = document.createElement('div')
    this.bar.className = 'yp-pip-bar'
    this.dot = document.createElement('span')
    this.dot.className = 'yp-pip-dot'
    this.titleEl = document.createElement('span')
    this.titleEl.className = 'yp-pip-title'
    this.titleEl.textContent = 'AI 浏览器'
    const close = document.createElement('span')
    close.className = 'yp-pip-btn'
    close.textContent = '×'
    close.title = '关闭(下次 AI 操作浏览器时会再出现)'
    close.addEventListener('click', () => { this.dismissed = true; this.hide() })
    this.bar.append(this.dot, this.titleEl, close)

    this.screenEl = document.createElement('div')
    this.screenEl.className = 'yp-pip-screen'
    this.img = document.createElement('img')
    this.img.className = 'yp-pip-shot'
    this.img.draggable = false
    this.cursor = document.createElement('div')
    this.cursor.className = 'yp-pip-cursor'
    // Shown only when a frame arrives PORTRAIT — which (the agent tab is always
    // pinned 1280×720 landscape by current host code) can only mean the running
    // DSH process predates that host code and needs a restart.
    this.hintEl = document.createElement('div')
    this.hintEl.className = 'yp-pip-hint'
    this.hintEl.textContent = '画面偏竖 = 主机在跑旧版插件,请重启 DSH 后生效横屏'
    this.screenEl.append(this.img, this.cursor, this.hintEl)

    const resize = document.createElement('div')
    resize.className = 'yp-pip-resize'
    resize.title = '拖动调整窗口大小'

    this.root.append(this.bar, this.screenEl, resize)
    document.body.append(this.root)
    this.restorePosition()
    this.installDrag()
    this.installResize(resize)
    this.openAgentStream()
    // Close fast when the driving turn ends; live status pushes arrive here.
    if (this.running !== undefined) this.runningUnsub = this.running.subscribe(() => { this.onRunningChange() })
  }

  /** Subscribe to the global agent channel — the trigger for showing the window. */
  private openAgentStream(): void {
    const es = openBrowserStream(`${WORKBENCH_ROUTE}?op=agentStream`)
    this.agentStream = es
    es.addEventListener('agent', (event) => {
      if (this.agentStream !== es || this.disposed) return
      const ev = JSON.parse((event as MessageEvent).data as string) as { tabId: string; action: string; x?: number; y?: number }
      this.onAgentActivity(ev)
    })
  }

  private onAgentActivity(ev: { tabId: string; action: string; x?: number; y?: number }): void {
    this.lastActivityAt = Date.now()
    this.dismissed = false
    this.show()
    if (ev.tabId !== this.streamTabId) this.watchTab(ev.tabId)
    if (typeof ev.x === 'number' && typeof ev.y === 'number') {
      const x = ev.x; const y = ev.y
      requestAnimationFrame(() => { this.showCursor(x, y) })
    }
  }

  /** (Re)subscribe the tab-frame stream to the tab the agent is now driving. */
  private watchTab(tabId: string): void {
    this.tabStream?.close()
    this.streamTabId = tabId
    const es = openBrowserStream(`${WORKBENCH_ROUTE}?op=browserStream&id=${encodeURIComponent(tabId)}`)
    this.tabStream = es
    es.addEventListener('frame', (event) => {
      if (this.tabStream !== es) return
      const body = JSON.parse((event as MessageEvent).data as string) as { data: string; width: number; height: number }
      this.applyShot(body.data, body.width, body.height)
    })
    es.addEventListener('nav', (event) => {
      if (this.tabStream !== es) return
      const body = JSON.parse((event as MessageEvent).data as string) as { title: string; url: string }
      this.titleEl.textContent = body.title.length > 0 ? body.title : (body.url || 'AI 浏览器')
    })
    es.addEventListener('gone', () => { if (this.tabStream === es) { es.close(); this.tabStream = undefined; this.streamTabId = '' } })
    // A screencast pushes a frame only on a visual change, so subscribing to an
    // already-still page yields nothing. Pull ONE keyframe now, and one more
    // shortly after (in case the page was mid-load and no frame has landed) —
    // then rely on the screencast. No repeating poll: a 2s `captureScreenshot`
    // loop was a persistent host+client cost that jammed the main thread.
    void this.pullFrame(tabId)
    setTimeout(() => {
      if (this.streamTabId === tabId && Date.now() - this.lastFrameAt > 500) void this.pullFrame(tabId)
    }, 700)
  }

  /** Fetch one keyframe on demand (initial paint + watchdog self-heal). */
  private async pullFrame(tabId: string): Promise<void> {
    try {
      const res = await fetch(WORKBENCH_ROUTE, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ op: 'browser', sessionId: '-', cmd: 'frame', id: tabId }),
      })
      if (!res.ok) return
      const body = await res.json() as { data?: string; width?: number; height?: number }
      if (typeof body.data === 'string' && this.streamTabId === tabId) {
        this.applyShot(body.data, body.width ?? 1280, body.height ?? 800)
      }
    } catch { /* keyframe is best-effort */ }
  }

  private applyShot(data: string, width: number, height: number): void {
    this.lastFrameAt = Date.now()
    this.pendingShot = { data, width, height }
    if (this.shotScheduled) return
    this.shotScheduled = true
    requestAnimationFrame(() => {
      this.shotScheduled = false
      const shot = this.pendingShot
      this.pendingShot = undefined
      if (shot === undefined) return
      this.frameW = Math.max(1, shot.width)
      this.frameH = Math.max(1, shot.height)
      // Match the window's picture area to the frame's real shape so the page
      // fills it edge to edge — no letterbox strips around a mismatched ratio.
      this.screenEl.style.aspectRatio = `${String(this.frameW)} / ${String(this.frameH)}`
      this.img.src = `data:image/jpeg;base64,${shot.data}`
      // A portrait frame is impossible with current host code (agent tab pinned
      // landscape) — surface it as the stale-host restart hint it really is.
      this.hintEl.dataset.show = this.frameH > this.frameW ? '1' : '0'
    })
  }

  /** Contain-fitted display rect of the frame inside the img box (for cursor mapping). */
  private contentBox(): { left: number; top: number; w: number; h: number } | undefined {
    const rect = this.img.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return undefined
    const frameAspect = this.frameW / this.frameH
    const boxAspect = rect.width / rect.height
    let dispW = rect.width
    let dispH = rect.height
    if (frameAspect > boxAspect) dispH = rect.width / frameAspect
    else dispW = rect.height * frameAspect
    return { left: rect.left + (rect.width - dispW) / 2, top: rect.top + (rect.height - dispH) / 2, w: dispW, h: dispH }
  }

  private showCursor(vx: number, vy: number): void {
    const box = this.contentBox()
    if (box === undefined) return
    // Cursor lives inside the screen div (its containing block), so map into
    // the screen's box — NOT the whole window root (that would add the title bar).
    const sRect = this.screenEl.getBoundingClientRect()
    const px = (box.left - sRect.left) + Math.min(this.frameW, Math.max(0, vx)) / this.frameW * box.w
    const py = (box.top - sRect.top) + Math.min(this.frameH, Math.max(0, vy)) / this.frameH * box.h
    this.cursor.style.left = `${String(Math.round(px))}px`
    this.cursor.style.top = `${String(Math.round(py))}px`
    // Must be an explicit value: '' would revert to the stylesheet's display:none.
    this.cursor.style.display = 'block'
    this.cursor.classList.remove('yp-pip-cursor-click')
    void this.cursor.offsetWidth
    this.cursor.classList.add('yp-pip-cursor-click')
    if (this.cursorTimer !== undefined) clearTimeout(this.cursorTimer)
    this.cursorTimer = setTimeout(() => { this.cursor.style.display = 'none' }, 2600)
  }

  private show(): void {
    if (this.dismissed || this.disposed) return
    const wasHidden = this.root.dataset.show !== '1'
    this.root.dataset.show = '1'
    this.dot.dataset.live = '1'
    if (wasHidden) {
      // Fresh show cycle: arm the fast close only once we've actually seen the
      // turn running (so a stray pre-`running` activity can't close it early).
      this.sawRunning = this.running?.running() === true
      this.runningFellAt = 0
    }
    if (this.idleTimer === undefined) {
      this.idleTimer = setInterval(() => { this.evaluateHide() }, 600)
    }
  }

  /**
   * Decide whether to retire the window now. Turn-aware when a running source
   * is present: patient while the turn runs (bridges think-gaps), then fast
   * once it ends; a plain inactivity timeout otherwise.
   */
  private evaluateHide(): void {
    if (this.root.dataset.show !== '1') return
    const now = Date.now()
    const state = this.running?.running()
    if (state === true) {
      this.sawRunning = true
      this.runningFellAt = 0
      if (now - this.lastActivityAt >= IDLE_WHILE_RUNNING_MS) this.hide()
      return
    }
    if (state === false && this.sawRunning) {
      if (this.runningFellAt === 0) this.runningFellAt = now
      if (now - this.runningFellAt >= GRACE_AFTER_STOP_MS) this.hide()
      return
    }
    if (now - this.lastActivityAt >= IDLE_HIDE_MS) this.hide()
  }

  /** React to a live running-state push: note the fall, let the tick close it. */
  private onRunningChange(): void {
    if (this.root.dataset.show !== '1') return
    if (this.running?.running() === true) { this.sawRunning = true; this.runningFellAt = 0 }
    else { if (this.sawRunning && this.runningFellAt === 0) this.runningFellAt = Date.now(); this.evaluateHide() }
  }

  private hide(): void {
    this.root.dataset.show = '0'
    this.dot.dataset.live = '0'
    this.tabStream?.close()
    this.tabStream = undefined
    this.streamTabId = ''
    this.sawRunning = false
    this.runningFellAt = 0
    if (this.idleTimer !== undefined) { clearInterval(this.idleTimer); this.idleTimer = undefined }
  }

  private restorePosition(): void {
    let saved: { left: number; top: number; width?: number } | undefined
    try {
      const raw = localStorage.getItem(POS_KEY)
      if (raw !== null) saved = JSON.parse(raw) as { left: number; top: number; width?: number }
    } catch { /* default corner */ }
    if (typeof saved?.width === 'number') {
      this.root.style.width = `${String(Math.min(720, Math.max(220, saved.width)))}px`
    }
    const w = saved?.width ?? 480
    const left = saved?.left ?? (window.innerWidth - w - 20)
    const top = saved?.top ?? (window.innerHeight - 340)
    this.root.style.left = `${String(Math.max(0, left))}px`
    this.root.style.top = `${String(Math.max(chromeTop(), top))}px`
  }

  private persist(): void {
    try {
      const r = this.root.getBoundingClientRect()
      localStorage.setItem(POS_KEY, JSON.stringify({ left: r.left, top: r.top, width: r.width }))
    } catch { /* position/size just won't persist */ }
  }

  /** Drag the corner grip to resize width; height follows the frame's aspect ratio. */
  private installResize(handle: HTMLElement): void {
    let start: { x: number; width: number } | undefined
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault()
      start = { x: e.clientX, width: this.root.getBoundingClientRect().width }
      handle.setPointerCapture(e.pointerId)
    })
    handle.addEventListener('pointermove', (e) => {
      if (start === undefined) return
      const width = Math.min(720, Math.max(220, start.width + (e.clientX - start.x)))
      this.root.style.width = `${String(Math.round(width))}px`
    })
    const end = (): void => { if (start !== undefined) { start = undefined; this.persist() } }
    handle.addEventListener('pointerup', end)
    handle.addEventListener('pointercancel', end)
  }

  private installDrag(): void {
    let start: { x: number; y: number; left: number; top: number } | undefined
    this.bar.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).classList.contains('yp-pip-btn')) return
      const r = this.root.getBoundingClientRect()
      start = { x: e.clientX, y: e.clientY, left: r.left, top: r.top }
      this.bar.setPointerCapture(e.pointerId)
    })
    this.bar.addEventListener('pointermove', (e) => {
      if (start === undefined) return
      const left = Math.min(window.innerWidth - 60, Math.max(0, start.left + (e.clientX - start.x)))
      const top = Math.min(window.innerHeight - 30, Math.max(chromeTop(), start.top + (e.clientY - start.y)))
      this.root.style.left = `${String(left)}px`
      this.root.style.top = `${String(top)}px`
    })
    const end = (): void => {
      if (start === undefined) return
      start = undefined
      this.persist()
    }
    this.bar.addEventListener('pointerup', end)
    this.bar.addEventListener('pointercancel', end)
  }

  dispose(): void {
    this.disposed = true
    this.runningUnsub?.()
    this.agentStream?.close()
    this.tabStream?.close()
    if (this.idleTimer !== undefined) clearInterval(this.idleTimer)
    if (this.cursorTimer !== undefined) clearTimeout(this.cursorTimer)
    this.root.remove()
  }
}

/**
 * Mount the PiP watch window while the browser tool + PiP switch are on.
 * @param store - the toolbox settings store (gate source).
 * @param running - optional running-state source; enables the turn-aware fast
 *   close (close ~1.2s after the driving turn ends). Absent = idle timeout.
 * @returns disposer removing the widget and its styles.
 */
export function installAgentPip(store: RemoteAccessStore, running?: PipRunningSource): () => void {
  const removeStyles = ensurePipStyles()
  let pip: PipWidget | undefined
  const sync = (): void => {
    const v = store.getSnapshot().value
    // Only when the agent can actually drive the browser AND PiP is enabled.
    const on = v?.workbenchEnabled === true && v.agentBrowserEnabled !== false && v.agentBrowserPip !== false
    if (on && pip === undefined) pip = new PipWidget(running)
    else if (!on && pip !== undefined) { pip.dispose(); pip = undefined }
  }
  const unsubscribe = store.subscribe(sync)
  sync()
  return () => {
    unsubscribe()
    pip?.dispose()
    pip = undefined
    removeStyles()
  }
}
