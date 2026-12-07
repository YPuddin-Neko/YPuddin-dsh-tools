/**
 * 真实无头浏览器 — the workbench browser's new engine. Launches the machine's
 * own Chrome/Edge/Chromium with `--headless=new`, drives it over raw CDP
 * (node ≥21 native WebSocket, zero dependencies), and exposes the operations
 * the workbench route serves to the panel: tab management, navigation,
 * viewport screenshots, and input injection (mouse / wheel / keys / text).
 *
 * One browser per DSH host, lazy-launched on first use, killed on dispose.
 * The profile lives under `$DSH_HOME/ypuddin-browser` so logins persist across
 * restarts — and an isolated test instance (DSH_HOME=/tmp/...) automatically
 * gets its own throwaway profile. The debugging endpoint binds to 127.0.0.1
 * (Chrome's default for --remote-debugging-port) and is never exposed.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/browser-host
 */

import { spawn } from 'node:child_process'
import { AsyncLocalStorage } from 'node:async_hooks'
import type { ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Known Chromium-family installs, first hit wins in auto mode. */
const CANDIDATES: { name: string; path: string }[] = process.platform === 'darwin'
  ? [
      { name: 'Google Chrome', path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
      { name: 'Microsoft Edge', path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge' },
      { name: 'Chromium', path: '/Applications/Chromium.app/Contents/MacOS/Chromium' },
      { name: 'Brave', path: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser' },
      { name: 'Arc', path: '/Applications/Arc.app/Contents/MacOS/Arc' },
      { name: 'Vivaldi', path: '/Applications/Vivaldi.app/Contents/MacOS/Vivaldi' },
    ]
  : process.platform === 'win32'
    ? [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]
        .filter((root): root is string => typeof root === 'string' && root.length > 0)
        .flatMap(root => [
          { name: 'Google Chrome', path: join(root, 'Google', 'Chrome', 'Application', 'chrome.exe') },
          { name: 'Microsoft Edge', path: join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe') },
          { name: 'Brave', path: join(root, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe') },
        ])
    : [
        { name: 'Google Chrome', path: '/usr/bin/google-chrome' },
        { name: 'Chromium', path: '/usr/bin/chromium' },
        { name: 'Chromium', path: '/usr/bin/chromium-browser' },
        { name: 'Microsoft Edge', path: '/usr/bin/microsoft-edge' },
        { name: 'Brave', path: '/usr/bin/brave-browser' },
      ]

/** One detected install the settings dropdown offers. */
export interface DetectedBrowser { name: string; path: string }

/** Scan the candidate table for actually-installed browsers (dropdown source). */
export function detectBrowsers(): DetectedBrowser[] {
  return CANDIDATES.filter(candidate => existsSync(candidate.path))
}

/** Headless viewport default, replaced live by setViewport with the panel's
 *  own CSS size — the browser window IS the panel, exactly as a real browser
 *  resized to that shape: sites lay out to the real width, tall content
 *  scrolls, and the jpeg fills the panel with no letterbox or dead band. */
/** CSS cursor keywords the panel may mirror; anything else falls back to default. */
const SAFE_CURSORS = new Set([
  'default', 'pointer', 'text', 'move', 'grab', 'grabbing', 'crosshair', 'help',
  'wait', 'progress', 'not-allowed', 'no-drop', 'alias', 'copy', 'cell',
  'context-menu', 'vertical-text', 'col-resize', 'row-resize', 'n-resize',
  'e-resize', 's-resize', 'w-resize', 'ne-resize', 'nw-resize', 'se-resize',
  'sw-resize', 'ew-resize', 'ns-resize', 'nesw-resize', 'nwse-resize',
  'zoom-in', 'zoom-out', 'all-scroll', 'none',
])

const VIEW_W = 1280
const VIEW_H = 800
/** Screencast frame-size ceiling (px) — the live viewport varies under it. */
const MAX_CAST_W = 2560
const MAX_CAST_H = 4000
/**
 * Minimum gap between frames fanned out to subscribers (~11 fps). Chrome
 * captures on every visual change — an animating page would otherwise flood
 * the client with large JPEG frames (one big JSON.parse + base64 decode +
 * image decode each), freezing the main thread. We still ACK every capture so
 * Chrome keeps sending; we just throttle what we forward, keeping the latest.
 */
const MIN_FRAME_MS = 90
/** One CDP call's ceiling — a hung browser must not wedge the route. */
const CALL_TIMEOUT_MS = 15_000
/** Launch ceiling (cold start + profile migration can be slow once). */
const LAUNCH_TIMEOUT_MS = 15_000

/** Special keys the panel forwards; text goes through Input.insertText instead. */
const KEY_MAP: Record<string, { code: string; vk: number; text?: string }> = {
  Enter: { code: 'Enter', vk: 13, text: '\r' },
  Backspace: { code: 'Backspace', vk: 8 },
  Delete: { code: 'Delete', vk: 46 },
  Tab: { code: 'Tab', vk: 9, text: '\t' },
  Escape: { code: 'Escape', vk: 27 },
  ArrowUp: { code: 'ArrowUp', vk: 38 },
  ArrowDown: { code: 'ArrowDown', vk: 40 },
  ArrowLeft: { code: 'ArrowLeft', vk: 37 },
  ArrowRight: { code: 'ArrowRight', vk: 39 },
  PageUp: { code: 'PageUp', vk: 33 },
  PageDown: { code: 'PageDown', vk: 34 },
  Home: { code: 'Home', vk: 36 },
  End: { code: 'End', vk: 35 },
}

/** One workbench-facing tab row. */
export interface BrowserTab { id: string; url: string; title: string }

/** One interactive element in a page snapshot, addressable by `ref`. */
export interface PageElement {
  /** Stable index within this snapshot; the agent passes it back to click/type. */
  ref: number
  /** Lowercase tag name (a/button/input/…). */
  tag: string
  /** ARIA role if any, else ''. */
  role: string
  /** Accessible label (aria-label / text / placeholder / name / title), trimmed. */
  name: string
  /** Current field value for inputs, else ''. */
  value: string
}

/** A model-facing page snapshot: address, title, interactive elements, readable text. */
export interface PageSnapshot {
  url: string
  title: string
  text: string
  elements: PageElement[]
}

/** One viewport frame plus the navigation facts the panel bar renders. */
export interface BrowserFrame {
  /** base64 jpeg of the current viewport. */
  data: string
  /** CSS viewport size the jpeg maps onto (click coordinates scale to this). */
  width: number
  height: number
  url: string
  title: string
  canBack: boolean
  canForward: boolean
}

/** One push event on a target's live stream (SSE fan-out). */
export type StreamEvent =
  | { kind: 'frame'; data: string; width: number; height: number }
  | { kind: 'nav'; url: string; title: string; canBack: boolean; canForward: boolean }
  | { kind: 'gone' }

/**
 * One agent-driven browser action, broadcast on the global agent channel so
 * the panel can follow the tab the model is operating and animate a cursor at
 * the action point. `x`/`y` are viewport coordinates (present for click/type).
 */
export interface AgentActivity {
  tabId: string
  action: string
  x?: number
  y?: number
}

interface Pending { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }

/**
 * The headless browser handle: lazy single launch, raw CDP over one browser
 * WebSocket (flattened sessions), per-target attach cache, and the op surface
 * the route calls. Every op ensures the browser first — a crashed or
 * user-killed Chrome relaunches transparently on the next op.
 */
export class HeadlessBrowser {
  private readonly operationSignal = new AsyncLocalStorage<AbortSignal>()
  private nextSnapshotRef = 0

  /** Scope cancellation to this caller, including every subsequent CDP dispatch. */
  async withSignal<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
    signal.throwIfAborted()
    return this.operationSignal.run(signal, operation)
  }
  private proc: ChildProcess | undefined
  private ws: WebSocket | undefined
  private launching: Promise<void> | undefined
  private nextId = 1
  private readonly pending = new Map<number, Pending>()
  /** targetId → attached (flat) sessionId. */
  private readonly attached = new Map<string, string>()
  private readonly attaching = new Map<string, Promise<string>>()
  /** Chrome can list a target briefly after acknowledging its close request. */
  private readonly closedTargets = new Set<string>()
  /** De-headlessed User-Agent (real UA with "HeadlessChrome" → "Chrome"); '' until launch resolves it. */
  private userAgent = ''
  /** targetId → its own pinned viewport (the agent's tab), overriding the global one. */
  private readonly tabViewports = new Map<string, { width: number; height: number }>()
  /** targetId → live-stream subscribers (screencast runs while non-empty). */
  private readonly streams = new Map<string, Set<(event: StreamEvent) => void>>()
  /** Global subscribers to agent-driven activity (panel follow + cursor animation). */
  private readonly agentListeners = new Set<(event: AgentActivity) => void>()
  /** Per-target frame-rate throttle: last fan-out time + the latest held frame's flush timer. */
  private readonly lastFrameEmit = new Map<string, number>()
  private readonly pendingFrame = new Map<string, { event: StreamEvent; timer: ReturnType<typeof setTimeout> }>()
  /** Targets whose screencast is on, plus any pending grace-stop timers. */
  private readonly casting = new Set<string>()
  private readonly stopTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /** Live viewport applied to every target (panel-driven, so no letterbox). */
  private viewport = { width: VIEW_W, height: VIEW_H }

  constructor(private readonly executable: () => string) {}

  /** Resolve the executable: the user's dropdown pick first, else first detected. */
  private resolveExecutable(): string {
    const configured = this.executable().trim()
    if (configured.length > 0) {
      if (!existsSync(configured)) throw new Error(`所选浏览器已不存在: ${configured};请到工作台设置重新选择`)
      return configured
    }
    const detected = detectBrowsers()[0] as DetectedBrowser | undefined
    if (detected === undefined) throw new Error('未在主机上检测到 Chrome/Edge/Chromium 系浏览器')
    return detected.path
  }

  /** Kill the running instance so the next op relaunches (browser switch). */
  restart(): void {
    this.teardown()
  }

  private alive(): boolean {
    return this.ws !== undefined && this.ws.readyState === WebSocket.OPEN && this.proc !== undefined && this.proc.exitCode === null
  }

  /** Launch once; concurrent callers share the same in-flight launch. */
  private async ensure(): Promise<void> {
    if (this.launching === undefined && this.alive()) return
    this.operationSignal.getStore()?.throwIfAborted()
    this.launching ??= this.operationSignal.exit(() => this.launch().finally(() => { this.launching = undefined }))
    await this.launching
    this.operationSignal.getStore()?.throwIfAborted()
  }

  private async launch(): Promise<void> {
    this.teardown()
    const executable = this.resolveExecutable()
    const profile = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'ypuddin-browser')
    const proc = spawn(executable, [
      '--headless=new',
      '--remote-debugging-port=0',
      '--no-first-run',
      '--no-default-browser-check',
      `--user-data-dir=${profile}`,
      `--window-size=${String(VIEW_W)},${String(VIEW_H)}`,
      '--mute-audio',
      '--disable-background-networking',
      '--disable-sync',
      // Hide the automation tell: without this, --headless=new sets
      // navigator.webdriver=true (verified), which every anti-bot flags on
      // sight. This drops it (and removes the automation infobar). Paired
      // with the User-Agent override below (strips "HeadlessChrome"), it
      // clears the two signals that trivially trip "suspicious access".
      '--disable-blink-features=AutomationControlled',
    ], { stdio: ['ignore', 'ignore', 'pipe'] })
    this.proc = proc
    const wsUrl = await new Promise<string>((resolve, reject) => {
      let buf = ''
      const timer = setTimeout(() => { reject(new Error(`浏览器启动超时: ${buf.slice(-300)}`)) }, LAUNCH_TIMEOUT_MS)
      proc.stderr?.on('data', (chunk: Buffer) => {
        buf += String(chunk)
        const found = /DevTools listening on (ws:\/\/\S+)/.exec(buf)
        if (found !== null) { clearTimeout(timer); resolve(found[1]) }
      })
      proc.once('exit', (code) => { clearTimeout(timer); reject(new Error(`浏览器进程退出(code ${String(code)})`)) })
    })
    const ws = new WebSocket(wsUrl)
    await new Promise<void>((resolve, reject) => {
      ws.onopen = (): void => { resolve() }
      ws.onerror = (): void => { reject(new Error('无法连接浏览器调试通道')) }
    })
    ws.onmessage = (event): void => { this.onMessage(String(event.data)) }
    ws.onclose = (): void => { this.failAll(new Error('浏览器连接已断开')) }
    this.ws = ws
    // Target discovery feeds the live streams (url/title changes, closures).
    await this.call('Target.setDiscoverTargets', { discover: true }).catch(() => undefined)
    // Derive the de-headlessed UA from the real one — strips "HeadlessChrome"
    // while keeping the exact version/OS tokens (hand-built UA strings drift
    // out of date and mismatch the browser). Applied per session in session().
    const version = await this.call<{ userAgent?: string }>('Browser.getVersion').catch((): { userAgent?: string } => ({}))
    if (typeof version.userAgent === 'string' && version.userAgent.length > 0) {
      this.userAgent = version.userAgent.replace('HeadlessChrome', 'Chrome')
    }
    // The boot tab Chrome opens on its own would show up as a stray row;
    // close every pre-existing page target so the panel starts clean.
    const { targetInfos } = await this.call<{ targetInfos: { targetId: string; type: string }[] }>('Target.getTargets')
    for (const info of targetInfos) {
      if (info.type === 'page') {
        this.closedTargets.add(info.targetId)
        await this.call('Target.closeTarget', { targetId: info.targetId }).catch(() => undefined)
      }
    }
  }

  private onMessage(raw: string): void {
    let msg: {
      id?: number; result?: unknown; error?: { message?: string }
      method?: string; sessionId?: string
      params?: { sessionId?: number | string; targetId?: string; data?: string; metadata?: { deviceWidth?: number; deviceHeight?: number }; targetInfo?: { targetId: string; type: string; url: string; title: string } }
    }
    try { msg = JSON.parse(raw) as typeof msg } catch { return }
    if (msg.id !== undefined) {
      const entry = this.pending.get(msg.id)
      if (entry === undefined) return
      this.pending.delete(msg.id)
      clearTimeout(entry.timer)
      if (msg.error !== undefined) entry.reject(new Error(msg.error.message ?? 'CDP 调用失败'))
      else entry.resolve(msg.result)
      return
    }
    // Screencast frames: fan out to the target's subscribers and ack at once
    // (no ack = Chrome stops sending). The event's flat sessionId names the
    // target; params.sessionId is the frame's own ack token.
    if (msg.method === 'Page.screencastFrame' && msg.sessionId !== undefined) {
      const targetId = this.targetOf(msg.sessionId)
      const ackToken = msg.params?.sessionId
      if (typeof ackToken === 'number') {
        void this.call('Page.screencastFrameAck', { sessionId: ackToken }, msg.sessionId).catch(() => undefined)
      }
      if (targetId !== undefined && typeof msg.params?.data === 'string') {
        this.emitFrameThrottled(targetId, {
          kind: 'frame',
          data: msg.params.data,
          width: Math.round(msg.params.metadata?.deviceWidth ?? VIEW_W),
          height: Math.round(msg.params.metadata?.deviceHeight ?? VIEW_H),
        })
      }
      return
    }
    // Url/title changes push nav facts to the stream (discovery is on).
    if (msg.method === 'Target.targetInfoChanged') {
      const info = msg.params?.targetInfo
      if (info !== undefined && info.type === 'page' && this.streams.has(info.targetId)) {
        void this.navEventOf(info.targetId, info.url, info.title)
      }
      return
    }
    if (msg.method === 'Target.targetDestroyed') {
      const targetId = msg.params?.targetId
      if (targetId !== undefined) {
        this.attached.delete(targetId)
        this.attaching.delete(targetId)
        this.tabViewports.delete(targetId)
        this.emit(targetId, { kind: 'gone' })
        this.streams.delete(targetId)
        this.casting.delete(targetId)
        this.lastFrameEmit.delete(targetId)
        const pend = this.pendingFrame.get(targetId)
        if (pend !== undefined) { clearTimeout(pend.timer); this.pendingFrame.delete(targetId) }
        const timer = this.stopTimers.get(targetId)
        if (timer !== undefined) { clearTimeout(timer); this.stopTimers.delete(targetId) }
      }
      return
    }
    // Detached targets (tab closed by the page itself) drop from the cache.
    if (msg.method === 'Target.detachedFromTarget') {
      for (const [targetId, sessionId] of this.attached) {
        if (sessionId === msg.params?.sessionId) this.attached.delete(targetId)
      }
    }
  }

  private targetOf(sessionId: string): string | undefined {
    for (const [targetId, attached] of this.attached) if (attached === sessionId) return targetId
    return undefined
  }

  private emit(targetId: string, event: StreamEvent): void {
    const listeners = this.streams.get(targetId)
    if (listeners === undefined) return
    for (const listener of [...listeners]) listener(event)
  }

  /**
   * Fan out a frame under the {@link MIN_FRAME_MS} rate cap. Emits immediately
   * when the cap allows, else holds only the newest frame and schedules a
   * single trailing emit — so a burst collapses to a bounded rate and the
   * final (settled) frame is never dropped.
   */
  private emitFrameThrottled(targetId: string, event: StreamEvent): void {
    const now = Date.now()
    const wait = MIN_FRAME_MS - (now - (this.lastFrameEmit.get(targetId) ?? 0))
    if (wait <= 0) {
      const pend = this.pendingFrame.get(targetId)
      if (pend !== undefined) { clearTimeout(pend.timer); this.pendingFrame.delete(targetId) }
      this.lastFrameEmit.set(targetId, now)
      this.emit(targetId, event)
      return
    }
    const held = this.pendingFrame.get(targetId)
    if (held !== undefined) { held.event = event; return }
    const timer = setTimeout(() => {
      const p = this.pendingFrame.get(targetId)
      this.pendingFrame.delete(targetId)
      this.lastFrameEmit.set(targetId, Date.now())
      if (p !== undefined) this.emit(targetId, p.event)
    }, wait)
    this.pendingFrame.set(targetId, { event, timer })
  }

  /** Assemble and emit one nav event (history adds the back/forward bits). */
  private async navEventOf(targetId: string, url: string, title: string): Promise<void> {
    let canBack = false
    let canForward = false
    try {
      const sessionId = await this.session(targetId)
      const nav = await this.call<{ currentIndex: number; entries: unknown[] }>('Page.getNavigationHistory', {}, sessionId)
      canBack = nav.currentIndex > 0
      canForward = nav.currentIndex < nav.entries.length - 1
    } catch { /* a closing tab settles for url/title only */ }
    this.emit(targetId, { kind: 'nav', url, title, canBack, canForward })
  }

  private failAll(error: Error): void {
    for (const [, entry] of this.pending) { clearTimeout(entry.timer); entry.reject(error) }
    this.pending.clear()
    this.attached.clear()
    this.attaching.clear()
    this.closedTargets.clear()
  }

  private call<T = unknown>(method: string, params: object = {}, sessionId?: string): Promise<T> {
    const signal = this.operationSignal.getStore()
    signal?.throwIfAborted()
    const ws = this.ws
    if (ws === undefined || ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('浏览器未连接'))
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        cleanup()
        reject(new Error(`浏览器响应超时 (${method})`))
      }, CALL_TIMEOUT_MS)
      const cancel = (): void => {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(signal?.reason ?? new Error('浏览器操作已取消'))
      }
      const cleanup = (): void => { signal?.removeEventListener('abort', cancel) }
      signal?.addEventListener('abort', cancel, { once: true })
      this.pending.set(id, {
        resolve: (value) => { cleanup(); resolve(value as T) },
        reject: (error) => { cleanup(); reject(error) }, timer,
      })
      ws.send(JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }))
    })
  }

  /** Attach to a page target (flat session), cached per target. */
  private async session(targetId: string): Promise<string> {
    const cached = this.attached.get(targetId)
    if (cached !== undefined) return cached
    let pending = this.attaching.get(targetId)
    if (pending === undefined) {
      const attach = this.operationSignal.exit(async () => {
        const { sessionId } = await this.call<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true })
        await this.call('Page.enable', {}, sessionId).catch(() => undefined)
        await this.applyUserAgent(sessionId)
        await this.applyViewport(sessionId, targetId)
        await this.applyInitScript(sessionId)
        if (this.attaching.get(targetId) !== pending) throw new Error('浏览器标签连接已失效')
        this.attached.set(targetId, sessionId)
        return sessionId
      })
      pending = attach.finally(() => {
        if (this.attaching.get(targetId) === pending) this.attaching.delete(targetId)
      })
      this.attaching.set(targetId, pending)
    }
    const signal = this.operationSignal.getStore()
    if (signal === undefined) return pending
    signal.throwIfAborted()
    return new Promise<string>((resolve, reject) => {
      const abort = (): void => { reject(signal.reason) }
      signal.addEventListener('abort', abort, { once: true })
      void pending.then(
        value => { signal.removeEventListener('abort', abort); resolve(value) },
        error => { signal.removeEventListener('abort', abort); reject(error) },
      )
    })
  }

  /** Per-session flag so the WebAuthn override is only registered once. */
  private readonly initScripted = new Set<string>()

  /**
   * 无头浏览器没有平台通行密钥——Microsoft 登录页的「人脸、指纹、PIN 或安全密钥」
   * 会调 `navigator.credentials` 尝试弹原生安全窗口,而那个窗口在 headless 里永远
   * 不出现,用户就卡在看不见的地方。给新文档注入一段:让平台认证器探测直接返回
   * false、passkey 调用立即以 NotAllowedError 拒绝——登录页据此直接回退到
   * 密码 + 一次性验证码,不再去等那个不存在的窗口。对其它站点无副作用
   * (headless 反正也做不了平台 passkey)。
   */
  private async applyInitScript(sessionId: string): Promise<void> {
    if (this.initScripted.has(sessionId)) return
    this.initScripted.add(sessionId)
    const source = `(() => {
      if (window.PublicKeyCredential) {
        PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable = () => Promise.resolve(false)
      }
      if (navigator.credentials) {
        const origGet = navigator.credentials.get.bind(navigator.credentials)
        navigator.credentials.get = (options) => {
          if (options && options.publicKey) {
            return Promise.reject(new DOMException('platform passkey unavailable in this browser', 'NotAllowedError'))
          }
          return origGet(options)
        }
      }
    })()`
    await this.call('Page.addScriptToEvaluateOnNewDocument', { source }, sessionId).catch(() => undefined)
  }

  /**
   * Apply the de-headlessed User-Agent to one session. Set before the target
   * navigates (session() runs ahead of the navigate op), so the very first
   * document request already carries the clean UA. Chrome regenerates the
   * Client-Hints metadata (Sec-CH-UA / navigator.userAgentData) from this
   * string, so the "HeadlessChrome" brand drops from those too.
   */
  private async applyUserAgent(sessionId: string): Promise<void> {
    if (this.userAgent === '') return
    await this.call('Emulation.setUserAgentOverride', { userAgent: this.userAgent }, sessionId).catch(() => undefined)
  }

  /**
   * Apply a target's rendered viewport. A tab with its own override (the
   * agent's tab — a fixed landscape desktop size) keeps it regardless of the
   * panel; every other tab follows the panel-driven global viewport.
   */
  private async applyViewport(sessionId: string, targetId?: string): Promise<void> {
    const vp = (targetId !== undefined ? this.tabViewports.get(targetId) : undefined) ?? this.viewport
    await this.call('Emulation.setDeviceMetricsOverride', {
      width: vp.width, height: vp.height, deviceScaleFactor: 1, mobile: false,
    }, sessionId).catch(() => undefined)
  }

  /**
   * Pin one tab to its own viewport, independent of the panel's global one.
   * The agent's tab uses this so a page renders at a normal landscape desktop
   * size — not squeezed into the panel's narrow sidebar shape (which would
   * make the PiP and screenshots a tall thin strip). Applied at once if the
   * tab is already attached.
   */
  async setTabViewport(targetId: string, width: number, height: number): Promise<void> {
    const w = Math.round(Math.min(MAX_CAST_W, Math.max(320, width)))
    const h = Math.round(Math.min(MAX_CAST_H, Math.max(360, height)))
    const prev = this.tabViewports.get(targetId)
    this.tabViewports.set(targetId, { width: w, height: h })
    const sessionId = this.attached.get(targetId)
    // Re-applying identical metrics would be a needless CDP round-trip (and a
    // possible relayout) — the agent re-pins on every action, so skip the no-op.
    if (sessionId !== undefined && (prev === undefined || prev.width !== w || prev.height !== h)) {
      await this.applyViewport(sessionId, targetId)
    }
  }

  /**
   * Set the rendered viewport to the panel's OWN CSS box (width and height
   * both). The headless window then equals the panel exactly — a site lays
   * out to the real width, content taller than the panel scrolls for real,
   * and the frame's aspect ratio equals the panel's so it fills with no dead
   * band. Applied to every open target; the running screencast picks up the
   * new frame size without a restart (ceilings MAX_CAST_W/H). Idempotent.
   */
  async setViewport(width: number, height: number): Promise<void> {
    await this.ensure()
    const w = Math.round(Math.min(MAX_CAST_W, Math.max(320, width)))
    const h = Math.round(Math.min(MAX_CAST_H, Math.max(360, height)))
    if (w === this.viewport.width && h === this.viewport.height) return
    this.viewport = { width: w, height: h }
    for (const [targetId, sessionId] of this.attached) await this.applyViewport(sessionId, targetId)
  }

  // ---------- ops ----------

  async tabs(): Promise<BrowserTab[]> {
    await this.ensure()
    const { targetInfos } = await this.call<{ targetInfos: { targetId: string; type: string; url: string; title: string }[] }>('Target.getTargets')
    return targetInfos
      .filter(info => info.type === 'page' && !this.closedTargets.has(info.targetId))
      .map(info => ({ id: info.targetId, url: info.url, title: info.title }))
  }

  async newTab(url?: string): Promise<BrowserTab> {
    await this.ensure()
    const target = url === undefined || url.length === 0 ? 'about:blank' : url
    const { targetId } = await this.call<{ targetId: string }>('Target.createTarget', { url: target })
    return { id: targetId, url: target, title: '' }
  }

  async closeTab(targetId: string): Promise<void> {
    await this.ensure()
    this.attached.delete(targetId)
    this.attaching.delete(targetId)
    this.tabViewports.delete(targetId)
    this.closedTargets.add(targetId)
    try { await this.call('Target.closeTarget', { targetId }) }
    catch (error) { this.closedTargets.delete(targetId); throw error }
  }

  async navigate(targetId: string, url: string): Promise<void> {
    await this.ensure()
    await this.call('Page.navigate', { url }, await this.session(targetId))
  }

  async history(targetId: string, direction: 'back' | 'forward'): Promise<void> {
    await this.ensure()
    const sessionId = await this.session(targetId)
    const nav = await this.call<{ currentIndex: number; entries: { id: number }[] }>('Page.getNavigationHistory', {}, sessionId)
    const index = nav.currentIndex + (direction === 'back' ? -1 : 1)
    const entry = nav.entries[index]
    if (entry !== undefined) await this.call('Page.navigateToHistoryEntry', { entryId: entry.id }, sessionId)
  }

  async reload(targetId: string): Promise<void> {
    await this.ensure()
    await this.call('Page.reload', {}, await this.session(targetId))
  }

  /**
   * A model-facing snapshot of the page: it tags every visible interactive
   * element with `data-yp-ref="N"` (so click/type can find it again by number
   * even after the DOM shifts) and returns those elements plus the page's
   * readable text. Text and element count are capped so a huge page can't
   * blow the model's context.
   */
  async snapshotPage(targetId: string): Promise<PageSnapshot> {
    const sessionId = await this.session(targetId)
    const firstRef = this.nextSnapshotRef
    this.nextSnapshotRef += 250
    const expr = `(() => {
      const sel = 'a[href],button,input,textarea,select,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=combobox],[role=textbox],[role=switch],[onclick],[contenteditable=""],[contenteditable=true]'
      const seen = new Set()
      const els = []
      for (const old of document.querySelectorAll('[data-yp-ref]')) old.removeAttribute('data-yp-ref')
      let ref = ${firstRef}
      for (const el of document.querySelectorAll(sel)) {
        if (seen.has(el)) continue
        seen.add(el)
        const r = el.getBoundingClientRect()
        if (r.width < 2 || r.height < 2) continue
        const st = getComputedStyle(el)
        if (st.visibility === 'hidden' || st.display === 'none' || st.opacity === '0') continue
        el.setAttribute('data-yp-ref', String(ref))
        const tag = el.tagName.toLowerCase()
        const sensitive = el.type === 'password' || /^(?:current-password|new-password|one-time-code)$/.test(el.getAttribute('autocomplete') || '')
        const raw = el.getAttribute('aria-label') || el.innerText || (!sensitive && el.value) || el.getAttribute('placeholder') || el.getAttribute('name') || el.getAttribute('title') || ''
        const name = String(raw).replace(/\\s+/g, ' ').trim().slice(0, 160)
        const value = sensitive ? '[hidden]' : el.value !== undefined && el.value !== null ? String(el.value).slice(0, 100) : ''
        els.push({ ref, tag, role: el.getAttribute('role') || '', name, value })
        if (++ref >= ${firstRef + 250}) break
      }
      const text = (document.body ? document.body.innerText : '').replace(/\\n{3,}/g, '\\n\\n').trim().slice(0, 8000)
      return JSON.stringify({ url: location.href, title: document.title, text, elements: els })
    })()`
    const reply = await this.call<{ result?: { value?: unknown } }>('Runtime.evaluate', {
      returnByValue: true, expression: expr,
    }, sessionId)
    const raw = reply.result?.value
    if (typeof raw !== 'string') return { url: '', title: '', text: '', elements: [] }
    return JSON.parse(raw) as PageSnapshot
  }

  /**
   * Resolve one snapshot ref to its live centre point, scrolling it into view
   * first (a ref off-screen at snapshot time is still clickable). Returns
   * undefined when the element is gone (the page changed since the snapshot).
   */
  async refCenter(targetId: string, ref: number): Promise<{ x: number; y: number } | undefined> {
    const sessionId = await this.session(targetId)
    const expr = `(() => {
      const el = document.querySelector('[data-yp-ref="' + ${JSON.stringify(String(ref))} + '"]')
      if (!el) return ''
      el.scrollIntoView({ block: 'center', inline: 'center' })
      const r = el.getBoundingClientRect()
      return JSON.stringify({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) })
    })()`
    const reply = await this.call<{ result?: { value?: unknown } }>('Runtime.evaluate', {
      returnByValue: true, expression: expr,
    }, sessionId)
    const raw = reply.result?.value
    if (typeof raw !== 'string' || raw.length === 0) return undefined
    return JSON.parse(raw) as { x: number; y: number }
  }

  async frame(targetId: string): Promise<BrowserFrame> {
    await this.ensure()
    const sessionId = await this.session(targetId)
    const [shot, metrics, nav] = await Promise.all([
      this.call<{ data: string }>('Page.captureScreenshot', { format: 'jpeg', quality: 62 }, sessionId),
      this.call<{ cssVisualViewport?: { clientWidth: number; clientHeight: number } }>('Page.getLayoutMetrics', {}, sessionId),
      this.call<{ currentIndex: number; entries: { url: string; title: string }[] }>('Page.getNavigationHistory', {}, sessionId),
    ])
    const current = nav.entries[nav.currentIndex] as { url: string; title: string } | undefined
    return {
      data: shot.data,
      width: Math.round(metrics.cssVisualViewport?.clientWidth ?? VIEW_W),
      height: Math.round(metrics.cssVisualViewport?.clientHeight ?? VIEW_H),
      url: current?.url ?? '',
      title: current?.title ?? '',
      canBack: nav.currentIndex > 0,
      canForward: nav.currentIndex < nav.entries.length - 1,
    }
  }

  async click(targetId: string, x: number, y: number, double: boolean): Promise<void> {
    await this.ensure()
    const sessionId = await this.session(targetId)
    const clickCount = double ? 2 : 1
    const base = { x, y, button: 'left', clickCount } as const
    await this.call('Input.dispatchMouseEvent', { type: 'mousePressed', ...base }, sessionId)
    await this.call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...base }, sessionId)
  }

  /** Press the left button (drag start / first half of a real click). */
  async mouseDown(targetId: string, x: number, y: number, clickCount: number): Promise<void> {
    await this.ensure()
    await this.call('Input.dispatchMouseEvent', {
      type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount,
    }, await this.session(targetId))
  }

  /**
   * Move the pointer. `button` MUST be `none` on a move (it names the button
   * that CAUSED the event; a move has none) — sending `left` makes Chrome
   * ignore the drag, so text selection / slider captchas never register.
   * `buttons` is the held-state bitmask: 1 marks a live left-button drag,
   * 0 a plain hover (drives `:hover` styles, hover menus, tooltips).
   */
  async mouseMove(targetId: string, x: number, y: number, buttons: 0 | 1 = 1): Promise<void> {
    await this.ensure()
    await this.call('Input.dispatchMouseEvent', {
      type: 'mouseMoved', x, y, button: 'none', buttons,
    }, await this.session(targetId))
  }

  /**
   * Hover the pointer and report the effective CSS cursor under it, so the
   * panel can mirror the shape (text bar over inputs, hand over links). The
   * lookup runs in the page (`elementFromPoint` + computed style) — cheap, and
   * the only way: screencast frames never carry the cursor.
   * @returns a safe cursor keyword, `default` when unknown.
   */
  async hoverAt(targetId: string, x: number, y: number): Promise<string> {
    const sessionId = await this.session(targetId)
    await this.call('Input.dispatchMouseEvent', {
      type: 'mouseMoved', x, y, button: 'none', buttons: 0,
    }, sessionId)
    try {
      const reply = await this.call<{ result?: { value?: unknown } }>('Runtime.evaluate', {
        returnByValue: true,
        expression: `(() => {
          const el = document.elementFromPoint(${String(Math.round(x))}, ${String(Math.round(y))})
          if (!el) return 'default'
          let c = getComputedStyle(el).cursor
          if (c === 'auto') {
            const tag = el.tagName
            c = tag === 'INPUT' || tag === 'TEXTAREA' || el.isContentEditable ? 'text' : 'default'
          }
          return c
        })()`,
      }, sessionId)
      const value = reply.result?.value
      return typeof value === 'string' && SAFE_CURSORS.has(value) ? value : 'default'
    } catch {
      return 'default'
    }
  }

  /** Release the left button (drag end / second half of a click). */
  async mouseUp(targetId: string, x: number, y: number, clickCount: number): Promise<void> {
    await this.ensure()
    await this.call('Input.dispatchMouseEvent', {
      type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount,
    }, await this.session(targetId))
  }

  async scroll(targetId: string, x: number, y: number, deltaX: number, deltaY: number): Promise<void> {
    await this.ensure()
    // CDP mouseWheel deltas share the DOM WheelEvent sign (positive = scroll
    // down / right), so the panel's raw e.deltaX/Y pass straight through —
    // negating them (an earlier mistake) scrolled backwards and looked frozen
    // at the top of a page.
    await this.call('Input.dispatchMouseEvent', {
      type: 'mouseWheel', x, y, deltaX: Math.round(deltaX), deltaY: Math.round(deltaY),
    }, await this.session(targetId))
  }

  async typeText(targetId: string, text: string): Promise<void> {
    await this.ensure()
    await this.call('Input.insertText', { text }, await this.session(targetId))
  }

  /**
   * Evaluate an expression in a tab and return its JSON-serializable value.
   * The search provider uses it to read result HTML structure out of the page
   * (the snapshot op's element tagger is for interaction, not extraction).
   */
  async evaluate(targetId: string, expression: string): Promise<unknown> {
    await this.ensure()
    const reply = await this.call<{ result?: { value?: unknown } }>('Runtime.evaluate', {
      returnByValue: true, awaitPromise: true, expression,
    }, await this.session(targetId))
    return reply.result?.value
  }

  async key(targetId: string, name: string): Promise<void> {
    const spec = KEY_MAP[name]
    if (spec === undefined) throw new Error(`不支持的按键: ${name}`)
    await this.ensure()
    const sessionId = await this.session(targetId)
    const base = { key: name, code: spec.code, windowsVirtualKeyCode: spec.vk, nativeVirtualKeyCode: spec.vk }
    await this.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base }, sessionId)
    if (spec.text !== undefined) await this.call('Input.dispatchKeyEvent', { type: 'char', text: spec.text, ...base }, sessionId)
    await this.call('Input.dispatchKeyEvent', { type: 'keyUp', ...base }, sessionId)
  }

  /**
   * Broadcast one agent-driven action on the global agent channel. The panel
   * uses it to follow the tab the model is operating and to animate a cursor
   * at the action point. Silent when nothing is listening.
   */
  notifyAgentActivity(event: AgentActivity): void {
    for (const listener of this.agentListeners) {
      try { listener(event) } catch { /* a broken subscriber must not stop the tool */ }
    }
  }

  /**
   * Subscribe to the global agent-activity channel (one panel connection).
   * @returns the unsubscribe disposer.
   */
  subscribeAgent(listener: (event: AgentActivity) => void): () => void {
    this.agentListeners.add(listener)
    return () => { this.agentListeners.delete(listener) }
  }

  /**
   * Subscribe to a target's live stream: the first subscriber starts the
   * screencast (jpeg, viewport-capped — Chrome pushes a frame per visual
   * change and stays silent while idle), later ones share it. Emits an
   * initial nav event so the bar paints before the first frame.
   * @returns the unsubscribe disposer (the last one stops the screencast).
   */
  async subscribe(targetId: string, listener: (event: StreamEvent) => void): Promise<() => void> {
    await this.ensure()
    const sessionId = await this.session(targetId)
    let listeners = this.streams.get(targetId)
    if (listeners === undefined) {
      listeners = new Set()
      this.streams.set(targetId, listeners)
    }
    listeners.add(listener)
    // A tab switch races the old connection's teardown against the new one's
    // start: a stop landing AFTER the fresh start would freeze the stream for
    // good. The `casting` set makes start idempotent, and stops only run
    // after a grace delay with a live re-check (cancelled by any new joiner).
    const pendingStop = this.stopTimers.get(targetId)
    if (pendingStop !== undefined) {
      clearTimeout(pendingStop)
      this.stopTimers.delete(targetId)
    }
    if (!this.casting.has(targetId)) {
      this.casting.add(targetId)
      try {
        await this.call('Page.startScreencast', {
          format: 'jpeg', quality: 45, maxWidth: MAX_CAST_W, maxHeight: MAX_CAST_H, everyNthFrame: 1,
        }, sessionId)
      } catch (err) {
        this.casting.delete(targetId)
        throw err
      }
    }
    // Prime the bar (and give late joiners a picture) regardless of motion.
    const { targetInfos } = await this.call<{ targetInfos: { targetId: string; url: string; title: string }[] }>('Target.getTargets')
    const info = targetInfos.find(row => row.targetId === targetId)
    if (info !== undefined) void this.navEventOf(targetId, info.url, info.title)
    void this.frame(targetId).then((frame) => {
      listener({ kind: 'frame', data: frame.data, width: frame.width, height: frame.height })
    }).catch(() => undefined)
    return () => {
      const set = this.streams.get(targetId)
      if (set === undefined) return
      set.delete(listener)
      if (set.size > 0) return
      const timer = setTimeout(() => {
        this.stopTimers.delete(targetId)
        const current = this.streams.get(targetId)
        if (current !== undefined && current.size > 0) return
        this.streams.delete(targetId)
        if (this.casting.delete(targetId)) {
          void this.call('Page.stopScreencast', {}, sessionId).catch(() => undefined)
        }
      }, 120)
      this.stopTimers.set(targetId, timer)
    }
  }

  private teardown(): void {
    this.failAll(new Error('浏览器已重启'))
    for (const [targetId] of this.streams) this.emit(targetId, { kind: 'gone' })
    this.streams.clear()
    for (const [, timer] of this.stopTimers) clearTimeout(timer)
    this.stopTimers.clear()
    for (const [, p] of this.pendingFrame) clearTimeout(p.timer)
    this.pendingFrame.clear()
    this.lastFrameEmit.clear()
    this.casting.clear()
    try { this.ws?.close() } catch { /* already closed */ }
    this.ws = undefined
    if (this.proc !== undefined && this.proc.exitCode === null) this.proc.kill()
    this.proc = undefined
  }

  /** Kill the browser (plugin dispose / DSH shutdown). */
  dispose(): void {
    this.teardown()
  }
}
