/**
 * 文件工作台 · 浏览器 — the host machine's REAL browser, headless, remote-
 * controlled from the panel. The old iframe embedding (proxy/direct/unlock
 * modes with all their refusing-sites / CORS / SPA holes) is gone: the host
 * launches Chrome/Edge/Chromium with `--headless=new` and this panel is its
 * screen — a polled viewport jpeg the user clicks, scrolls and types on, with
 * every event forwarded to the real page over CDP. Real rendering, real
 * cookies (profile persists under DSH_HOME), real logins, real SPAs.
 *
 * Tabs are real browser targets (server is the source of truth; the strip
 * reconciles on every show). The picture is a live SSE stream: the host runs
 * a CDP screencast per viewed tab — Chrome pushes a jpeg frame per visual
 * change and stays silent while idle — so typing echo, scrolling and clicks
 * paint at wire speed with no poll tick. The host viewport is kept at the
 * panel's own CSS size (pushViewport), so the browser window IS the panel:
 * sites lay out to the real width and tall content scrolls for real. Input
 * mapping: pointer coordinates scale from the displayed image to the CSS
 * viewport each frame reports; printable keys batch ~40ms into
 * `Input.insertText`, special keys go as key events; wheel deltas batch ~60ms.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/workbench-web
 */

import { openBrowserStream, type BrowserStream } from './browser-stream.ts'

const WORKBENCH_ROUTE = '/ypuddin/workbench'

/** Normalize one address-bar entry to a safe http(s) URL, or undefined. */
export function normalizeWebUrl(raw: string): string | undefined {
  const text = raw.trim()
  if (text.length === 0 || text.length > 2048) return undefined
  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(text) ? text : `https://${text}`
  let url: URL
  try {
    url = new URL(withScheme)
  } catch {
    return undefined
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  return url.href
}

/** Panel factory result: the mounted element, page-visibility hook, teardown. */
export interface WebPanel { el: HTMLElement; setActive(on: boolean): void; dispose(): void }

/** One real browser tab (a CDP page target) as the strip shows it. */
interface WebTab {
  id: string
  url: string
  title: string
  chip: HTMLButtonElement
  chipLabel: HTMLSpanElement
}

/** Keys forwarded as key events (everything printable rides insertText). */
const FORWARDED_KEYS = new Set(['Enter', 'Backspace', 'Delete', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End'])

/**
 * Build the browser panel (the headless browser's remote screen).
 * @returns the element, the visibility hook driving the frame poll, and the disposer.
 */
export function buildWebPanel(): WebPanel {
  const el = document.createElement('div')
  el.className = 'yp-wb-webpanel'

  const tabsbar = document.createElement('div')
  tabsbar.className = 'yp-wb-webtabs'

  const bar = document.createElement('div')
  bar.className = 'yp-wb-webbar'
  const mk = (label: string, tip: string): HTMLButtonElement => {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'yp-wb-btn yp-wb-icon'
    btn.textContent = label
    btn.title = tip
    return btn
  }
  const backBtn = mk('◀', '后退')
  const fwdBtn = mk('▶', '前进')
  const reloadBtn = mk('⟳', '刷新')
  const address = document.createElement('input')
  address.className = 'yp-wb-input'
  address.placeholder = '输入网址，回车访问'
  address.title = '在主机的无头浏览器中打开'
  address.setAttribute('aria-label', '浏览器地址')
  address.spellcheck = false
  const goBtn = document.createElement('button')
  goBtn.type = 'button'
  goBtn.className = 'yp-wb-btn'
  goBtn.textContent = '访问'
  const externalBtn = mk('↗', '在系统浏览器打开')
  const followBtn = mk('', '跟随 agent:自动切到 agent 正在操作的标签并显示它的光标')
  const zoomOut = mk('−', '缩小')
  const zoomLabel = document.createElement('button')
  zoomLabel.type = 'button'
  zoomLabel.className = 'yp-wb-btn yp-wb-zoomlabel'
  zoomLabel.title = '重置为 100%'
  const zoomIn = mk('+', '放大')
  bar.append(backBtn, fwdBtn, reloadBtn, address, goBtn, followBtn, zoomOut, zoomLabel, zoomIn, externalBtn)

  // The screen: one scaled jpeg of the real viewport; clicks/keys land on it.
  const screen = document.createElement('div')
  screen.className = 'yp-wb-webscreen'
  screen.tabIndex = 0
  screen.title = '点击聚焦后可直接滚动和输入;点击即点击真实页面'
  const img = document.createElement('img')
  img.className = 'yp-wb-webshot'
  img.draggable = false
  img.style.display = 'none'
  const hint = document.createElement('div')
  hint.className = 'yp-wb-empty'
  hint.textContent = '输入网址开始浏览——页面在主机的无头浏览器中真实运行,这里是它的屏幕。'
  // Agent cursor: a marker the panel drops where the agent clicks/types.
  const cursor = document.createElement('div')
  cursor.className = 'yp-wb-agentcursor'
  cursor.style.display = 'none'
  screen.append(img, hint, cursor)

  el.append(tabsbar, bar, screen)

  let tabs: WebTab[] = []
  let active: WebTab | undefined
  let visible = false
  /** Live SSE stream of the active tab (screencast frames + nav pushes). */
  let stream: BrowserStream | undefined
  let streamTabId = ''
  let frameW = 1280
  let frameH = 800
  let disposed = false
  /** Watchdog: a quiet stream still refreshes a keyframe every ~10s. */
  let lastFrameAt = 0
  let watchdog: ReturnType<typeof setInterval> | undefined

  /** One browser op against the host; throws the host's error message. */
  const bop = async <T = { ok?: boolean }>(cmd: string, extra: object = {}): Promise<T> => {
    const res = await fetch(WORKBENCH_ROUTE, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ op: 'browser', sessionId: '-', cmd, ...extra }),
    })
    const payload = await res.json().catch(() => undefined) as (T & { error?: string }) | undefined
    if (!res.ok) throw new Error(payload?.error ?? `HTTP ${String(res.status)}`)
    if (payload === undefined) throw new Error('响应解析失败')
    return payload
  }

  const showError = (message: string): void => {
    img.style.display = 'none'
    hint.textContent = message
    hint.style.display = ''
  }

  const chipText = (tab: WebTab): string => {
    if (tab.title.length > 0) return tab.title
    if (tab.url.length > 0 && tab.url !== 'about:blank') {
      try { return new URL(tab.url).host } catch { return tab.url }
    }
    return '新标签页'
  }

  const renderChips = (): void => {
    tabsbar.textContent = ''
    for (const tab of tabs) {
      tab.chip.dataset.active = String(tab === active)
      tab.chipLabel.textContent = chipText(tab)
      tabsbar.appendChild(tab.chip)
    }
    const add = document.createElement('button')
    add.type = 'button'
    add.className = 'yp-wb-webtab yp-wb-webtab-add'
    add.textContent = '+'
    add.title = '新标签页'
    add.addEventListener('click', () => { void newTab() })
    tabsbar.appendChild(add)
  }

  // Frames can arrive faster than the panel can decode/paint; keep only the
  // newest and hand it to the compositor once per animation frame.
  let pendingShot: { data: string; width: number; height: number } | undefined
  let shotScheduled = false
  const applyShot = (data: string, width: number, height: number): void => {
    lastFrameAt = Date.now()
    pendingShot = { data, width, height }
    if (shotScheduled) return
    shotScheduled = true
    requestAnimationFrame(() => {
      shotScheduled = false
      const shot = pendingShot
      pendingShot = undefined
      if (shot === undefined) return
      frameW = Math.max(1, shot.width)
      frameH = Math.max(1, shot.height)
      img.src = `data:image/jpeg;base64,${shot.data}`
      img.style.display = ''
      hint.style.display = 'none'
    })
  }

  /**
   * Screencast sends nothing while a page is visually still — correct, but it
   * also means a silently dead stream looks identical. Every ~10 quiet seconds
   * pull one keyframe by hand: cheap when healthy, self-healing when not.
   */
  const syncWatchdog = (): void => {
    const want = visible && !disposed
    if (want && watchdog === undefined) {
      watchdog = setInterval(() => {
        const tab = active
        if (document.visibilityState === 'hidden' || tab === undefined || Date.now() - lastFrameAt < 10_000) return
        void bop<{ data: string; width: number; height: number }>('frame', { id: tab.id })
          .then((frame) => { if (active?.id === tab.id) applyShot(frame.data, frame.width, frame.height) })
          .catch(() => undefined)
      }, 10_000)
    } else if (!want && watchdog !== undefined) {
      clearInterval(watchdog)
      watchdog = undefined
    }
  }

  const applyNav = (tab: WebTab, nav: { url: string; title: string; canBack: boolean; canForward: boolean }): void => {
    tab.url = nav.url
    tab.title = nav.title
    backBtn.disabled = !nav.canBack
    fwdBtn.disabled = !nav.canForward
    if (document.activeElement !== address) {
      address.value = nav.url === 'about:blank' ? '' : nav.url
    }
    renderChips()
  }

  /**
   * Point the live stream at the active tab: Chrome pushes a screencast frame
   * per visual change (plus nav events), so feedback is wire-speed — no poll
   * tick. Reopening on the same tab is a no-op; `gone` (tab closed under us)
   * resyncs the strip.
   */
  const syncStream = (): void => {
    const tab = active
    if (!visible || disposed || tab === undefined) {
      stream?.close()
      stream = undefined
      streamTabId = ''
      return
    }
    if (stream !== undefined && streamTabId === tab.id) return
    stream?.close()
    streamTabId = tab.id
    applyCursor('default')
    const es = openBrowserStream(`${WORKBENCH_ROUTE}?op=browserStream&id=${encodeURIComponent(tab.id)}`)
    stream = es
    es.addEventListener('frame', (event) => {
      if (stream !== es || active?.id !== tab.id) return
      const body = JSON.parse((event as MessageEvent).data as string) as { data: string; width: number; height: number }
      applyShot(body.data, body.width, body.height)
    })
    es.addEventListener('nav', (event) => {
      if (stream !== es || active?.id !== tab.id) return
      const body = JSON.parse((event as MessageEvent).data as string) as { url: string; title: string; canBack: boolean; canForward: boolean }
      applyNav(tab, body)
      applyCursor('default')
    })
    es.addEventListener('fail', (event) => {
      if (stream !== es) return
      const body = JSON.parse((event as MessageEvent).data as string) as { error?: string }
      showError(body.error ?? '浏览器不可用')
    })
    es.addEventListener('gone', () => {
      if (stream !== es) return
      stream.close()
      stream = undefined
      streamTabId = ''
      void syncTabs().then(() => { syncStream() }).catch(() => undefined)
    })
    // EventSource auto-reconnects on transient drops; nothing to do here.
  }

  /** Reconcile the strip with the server's real target list. */
  const syncTabs = async (): Promise<void> => {
    const { tabs: remote } = await bop<{ tabs: { id: string; url: string; title: string }[] }>('tabs')
    if (remote.length === 0) {
      const { tab: born } = await bop<{ tab: { id: string; url: string; title: string } }>('new')
      remote.push(born)
    }
    const byId = new Map(tabs.map(tab => [tab.id, tab]))
    tabs = remote.map((row) => {
      const existing = byId.get(row.id)
      if (existing !== undefined) {
        existing.url = row.url
        existing.title = row.title
        return existing
      }
      return makeTab(row)
    })
    if (active === undefined || !tabs.some(tab => tab.id === active?.id)) active = tabs[0]
    renderChips()
  }

  const makeTab = (row: { id: string; url: string; title: string }): WebTab => {
    const chip = document.createElement('button')
    chip.type = 'button'
    chip.className = 'yp-wb-webtab'
    const chipLabel = document.createElement('span')
    chipLabel.className = 'yp-wb-webtab-name'
    const close = document.createElement('span')
    close.className = 'yp-wb-webtab-close'
    close.textContent = '×'
    chip.append(chipLabel, close)
    const tab: WebTab = { id: row.id, url: row.url, title: row.title, chip, chipLabel }
    chip.addEventListener('click', (e) => {
      if (e.target === close) { void closeTab(tab); return }
      active = tab
      renderChips()
      syncStream()
    })
    return tab
  }

  const newTab = async (): Promise<void> => {
    try {
      const { tab: born } = await bop<{ tab: { id: string; url: string; title: string } }>('new')
      await syncTabs()
      active = tabs.find(tab => tab.id === born.id) ?? active
      renderChips()
      syncStream()
      address.focus()
    } catch (err) {
      showError(err instanceof Error ? err.message : String(err))
    }
  }

  const closeTab = async (tab: WebTab): Promise<void> => {
    try { await bop('close', { id: tab.id }) } catch { /* already gone */ }
    await syncTabs().catch(() => undefined)
    syncStream()
  }

  const navigate = (raw: string): void => {
    const url = normalizeWebUrl(raw)
    const tab = active
    if (tab === undefined) return
    if (url === undefined) {
      address.value = ''
      address.placeholder = '仅支持 http/https 网址'
      return
    }
    hint.textContent = '加载中…'
    if (img.style.display === 'none') hint.style.display = ''
    void bop('nav', { id: tab.id, url })
      .catch((err: unknown) => { showError(err instanceof Error ? err.message : String(err)) })
    screen.focus()
  }

  // ---------- viewport sizing + zoom ----------

  // Render at the panel's own CSS size DIVIDED BY the zoom: the headless
  // window becomes the panel, like a real browser resized to that shape and
  // zoomed. zoom>1 shrinks the viewport so content renders larger; zoom<1
  // grows it so more fits. The aspect ratio stays the panel's, so the image
  // shows with neither distortion nor a dead band. Debounced; skipped when the
  // computed viewport hasn't moved (zoom changes flow through the same path).
  const ZOOM_KEY = 'yp-wb-zoom'
  let zoom = 1
  try { const z = Number(localStorage.getItem(ZOOM_KEY)); if (z >= 0.5 && z <= 2) zoom = z } catch { /* storage may be blocked */ }
  let lastVpKey = ''
  const pushViewport = (): void => {
    const cw = screen.clientWidth
    const ch = screen.clientHeight
    if (cw < 50 || ch < 50) return
    const w = Math.round(cw / zoom)
    const h = Math.round(ch / zoom)
    const key = `${w}x${h}`
    if (key === lastVpKey) return
    lastVpKey = key
    void bop('viewport', { width: w, height: h }).catch(() => undefined)
  }
  const renderZoom = (): void => { zoomLabel.textContent = `${String(Math.round(zoom * 100))}%` }
  const setZoom = (next: number): void => {
    const clamped = Math.min(2, Math.max(0.5, Math.round(next * 100) / 100))
    if (clamped === zoom) return
    zoom = clamped
    try { localStorage.setItem(ZOOM_KEY, String(zoom)) } catch { /* storage may be blocked */ }
    renderZoom()
    pushViewport()
  }
  renderZoom()
  zoomOut.addEventListener('click', () => { setZoom(zoom - 0.1) })
  zoomIn.addEventListener('click', () => { setZoom(zoom + 0.1) })
  zoomLabel.addEventListener('click', () => { setZoom(1) })
  let vpTimer: ReturnType<typeof setTimeout> | undefined
  const resizeObs = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => {
    if (vpTimer !== undefined) clearTimeout(vpTimer)
    vpTimer = setTimeout(pushViewport, 200)
  })

  // ---------- input forwarding ----------

  // The image is `object-fit: contain` (never distorted). When the frame's
  // aspect ratio differs from the element box, the content is scaled to fit
  // and centered, leaving letterbox bands; pointer mapping must reverse that —
  // subtract the band offset and divide by the fitted display size, not the
  // element box. (Aspect matches the panel in the steady state, so bands are
  // usually ~0.)
  const contentBox = (): { left: number; top: number; w: number; h: number } | undefined => {
    const rect = img.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0 || img.style.display === 'none') return undefined
    const frameAspect = frameW / frameH
    const boxAspect = rect.width / rect.height
    let dispW = rect.width
    let dispH = rect.height
    if (frameAspect > boxAspect) dispH = rect.width / frameAspect
    else dispW = rect.height * frameAspect
    return { left: rect.left + (rect.width - dispW) / 2, top: rect.top + (rect.height - dispH) / 2, w: dispW, h: dispH }
  }

  /** Map a pointer event on the displayed image to CSS-viewport coordinates (undefined = outside the picture). */
  const mapPoint = (e: MouseEvent): { x: number; y: number } | undefined => {
    const box = contentBox()
    if (box === undefined) return undefined
    const x = (e.clientX - box.left) / box.w * frameW
    const y = (e.clientY - box.top) / box.h * frameH
    if (x < 0 || y < 0 || x > frameW || y > frameH) return undefined
    return { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 }
  }

  /** Same mapping but clamped into the viewport — a live drag may overshoot the picture. */
  const mapPointClamped = (e: MouseEvent): { x: number; y: number } => {
    const box = contentBox()
    if (box === undefined) return { x: 0, y: 0 }
    const x = (e.clientX - box.left) / box.w * frameW
    const y = (e.clientY - box.top) / box.h * frameH
    return {
      x: Math.round(Math.min(frameW, Math.max(0, x)) * 10) / 10,
      y: Math.round(Math.min(frameH, Math.max(0, y)) * 10) / 10,
    }
  }

  // Real pointer forwarding: press / (throttled) moves / release, so drags —
  // slider captchas, text selection, drag-and-drop — work and a plain click
  // emerges naturally from press+release at one spot. A promise chain keeps
  // strict event order over HTTP; queued moves coalesce to the latest point,
  // preserving the user's actual (human) trajectory at wire pace.
  let mouseChain: Promise<void> = Promise.resolve()
  const enqueueMouse = (op: () => Promise<unknown>): void => {
    mouseChain = mouseChain.then(op).then(() => undefined, () => undefined)
  }
  let dragTabId = ''
  let dragMove: { x: number; y: number } | undefined
  let dragMoveQueued = false
  let lastDownAt = 0
  let lastDownPos = { x: 0, y: 0 }
  /** clickCount of the in-flight press — the release must carry the same. */
  let downClickCount = 1

  screen.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    const tab = active
    const point = mapPoint(e)
    screen.focus()
    if (tab === undefined || point === undefined) return
    e.preventDefault()
    screen.setPointerCapture(e.pointerId)
    dragTabId = tab.id
    // Double-click = a second press landing fast and close (the page needs
    // matching clickCount on the press/release pair).
    const now = Date.now()
    const near = Math.abs(point.x - lastDownPos.x) < 8 && Math.abs(point.y - lastDownPos.y) < 8
    downClickCount = now - lastDownAt < 400 && near ? 2 : 1
    lastDownAt = now
    lastDownPos = point
    enqueueMouse(() => bop('down', { id: tab.id, ...point, clickCount: downClickCount }))
  })
  // Plain hovers are forwarded too (throttled, coalesced to the newest spot):
  // they drive `:hover` styles, hover menus and tooltips, and the host answers
  // each with the CSS cursor under the pointer so the panel can mirror the
  // shape (text bar over inputs, hand over links).
  const SAFE_CURSORS = new Set([
    'default', 'pointer', 'text', 'move', 'grab', 'grabbing', 'crosshair', 'help',
    'wait', 'progress', 'not-allowed', 'no-drop', 'alias', 'copy', 'cell',
    'context-menu', 'vertical-text', 'col-resize', 'row-resize', 'n-resize',
    'e-resize', 's-resize', 'w-resize', 'ne-resize', 'nw-resize', 'se-resize',
    'sw-resize', 'ew-resize', 'ns-resize', 'nesw-resize', 'nwse-resize',
    'zoom-in', 'zoom-out', 'all-scroll', 'none',
  ])
  let shownCursor = 'default'
  const applyCursor = (cursor: unknown): void => {
    const next = typeof cursor === 'string' && SAFE_CURSORS.has(cursor) ? cursor : 'default'
    if (next === shownCursor) return
    shownCursor = next
    screen.style.cursor = next
  }
  let hoverPoint: { x: number; y: number } | undefined
  let hoverQueued = false
  let lastHoverAt = 0
  const HOVER_MS = 70

  screen.addEventListener('pointermove', (e) => {
    if (dragTabId.length > 0) {
      if (active?.id !== dragTabId) return
      dragMove = mapPointClamped(e)
      if (dragMoveQueued) return
      dragMoveQueued = true
      enqueueMouse(async () => {
        dragMoveQueued = false
        const point = dragMove
        dragMove = undefined
        if (point === undefined || dragTabId.length === 0) return
        await bop('move', { id: dragTabId, ...point })
      })
      return
    }
    const tab = active
    if (tab === undefined) return
    const point = mapPoint(e)
    if (point === undefined) { applyCursor('default'); return }
    hoverPoint = point
    if (hoverQueued) return
    hoverQueued = true
    setTimeout(() => {
      enqueueMouse(async () => {
        hoverQueued = false
        const p = hoverPoint
        hoverPoint = undefined
        if (p === undefined || dragTabId.length > 0 || active?.id !== tab.id) return
        lastHoverAt = Date.now()
        const reply = await bop<{ cursor?: string }>('hover', { id: tab.id, ...p })
        if (dragTabId.length === 0 && active?.id === tab.id) applyCursor(reply.cursor)
      })
    }, Math.max(0, HOVER_MS - (Date.now() - lastHoverAt)))
  })
  screen.addEventListener('pointerleave', () => {
    hoverPoint = undefined
    applyCursor('default')
  })
  const endDrag = (e: PointerEvent): void => {
    if (dragTabId.length === 0) return
    const tabId = dragTabId
    dragTabId = ''
    const point = mapPointClamped(e)
    enqueueMouse(() => bop('up', { id: tabId, ...point, clickCount: downClickCount }))
  }
  screen.addEventListener('pointerup', (e) => {
    if (e.button !== 0) return
    endDrag(e)
  })
  screen.addEventListener('pointercancel', endDrag)

  // Wheel deltas batch per ~60ms window, anchored at the latest pointer spot
  // (the screencast pushes the scrolled frames back on its own).
  let wheelDX = 0
  let wheelDY = 0
  let wheelAt: { x: number; y: number } | undefined
  let wheelTimer: ReturnType<typeof setTimeout> | undefined
  screen.addEventListener('wheel', (e) => {
    const point = mapPoint(e)
    if (point === undefined) return
    e.preventDefault()
    wheelDX += e.deltaX
    wheelDY += e.deltaY
    wheelAt = point
    wheelTimer ??= setTimeout(() => {
      wheelTimer = undefined
      const tab = active
      const at = wheelAt
      const dx = wheelDX
      const dy = wheelDY
      wheelDX = 0
      wheelDY = 0
      if (tab === undefined || at === undefined || (dx === 0 && dy === 0)) return
      void bop('scroll', { id: tab.id, ...at, dx, dy }).catch(() => undefined)
    }, 60)
  }, { passive: false })

  // Printable keys batch into one insertText (~40ms — echo rides the
  // screencast); special keys forward as events.
  let typeBuf = ''
  let typeTimer: ReturnType<typeof setTimeout> | undefined
  const flushType = (): void => {
    typeTimer = undefined
    const tab = active
    const text = typeBuf
    typeBuf = ''
    if (tab === undefined || text.length === 0) return
    void bop('type', { id: tab.id, text }).catch(() => undefined)
  }
  screen.addEventListener('keydown', (e) => {
    const tab = active
    if (tab === undefined) return
    if ((e.metaKey || e.ctrlKey) && (e.key === 'v' || e.key === 'V')) {
      e.preventDefault()
      void navigator.clipboard.readText()
        .then((text) => { if (text.length > 0) return bop('type', { id: tab.id, text }) })
        .catch(() => undefined)
      return
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return
    if (e.key.length === 1) {
      e.preventDefault()
      typeBuf += e.key
      typeTimer ??= setTimeout(flushType, 40)
      return
    }
    if (FORWARDED_KEYS.has(e.key)) {
      e.preventDefault()
      if (typeTimer !== undefined) { clearTimeout(typeTimer); flushType() }
      void bop('key', { id: tab.id, key: e.key }).catch(() => undefined)
    }
  })

  address.addEventListener('keydown', (e) => { if (e.key === 'Enter') navigate(address.value) })
  goBtn.addEventListener('click', () => { navigate(address.value) })
  backBtn.addEventListener('click', () => {
    const tab = active
    if (tab !== undefined) void bop('back', { id: tab.id }).catch(() => undefined)
  })
  fwdBtn.addEventListener('click', () => {
    const tab = active
    if (tab !== undefined) void bop('forward', { id: tab.id }).catch(() => undefined)
  })
  reloadBtn.addEventListener('click', () => {
    const tab = active
    if (tab !== undefined) void bop('reload', { id: tab.id }).catch(() => undefined)
  })
  externalBtn.addEventListener('click', () => {
    const tab = active
    if (tab !== undefined && tab.url.length > 0 && tab.url !== 'about:blank') {
      window.open(tab.url, '_blank', 'noopener,noreferrer')
    }
  })

  // ── Follow the agent: switch to the tab it drives, animate its cursor ──
  let agentStream: BrowserStream | undefined
  let cursorTimer: ReturnType<typeof setTimeout> | undefined
  const FOLLOW_KEY = 'yp-wb-follow'
  // Monochrome inline icons (currentColor) — matches the toolbar's other glyph
  // buttons; the eye/eye-off shapes read the follow state without a color cue.
  const EYE_ON = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>'
  const EYE_OFF = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>'
  let followAgent = localStorage.getItem(FOLLOW_KEY) !== '0'
  const renderFollow = (): void => {
    followBtn.dataset.active = String(followAgent)
    followBtn.innerHTML = followAgent ? EYE_ON : EYE_OFF
    followBtn.title = followAgent
      ? '跟随 agent:已开(自动切到 agent 操作的标签并显示光标);点击关闭'
      : '跟随 agent:已关(agent 在后台标签操作,不打扰当前浏览);点击开启'
  }
  followBtn.addEventListener('click', () => {
    followAgent = !followAgent
    localStorage.setItem(FOLLOW_KEY, followAgent ? '1' : '0')
    renderFollow()
  })
  renderFollow()

  /** Drop the agent-cursor marker at one viewport point (mapped to the displayed image). */
  const showAgentCursor = (vx: number, vy: number): void => {
    const box = contentBox()
    if (box === undefined) return
    const sRect = screen.getBoundingClientRect()
    const px = (box.left - sRect.left) + Math.min(frameW, Math.max(0, vx)) / frameW * box.w
    const py = (box.top - sRect.top) + Math.min(frameH, Math.max(0, vy)) / frameH * box.h
    cursor.style.left = `${String(Math.round(px))}px`
    cursor.style.top = `${String(Math.round(py))}px`
    cursor.style.display = ''
    cursor.classList.remove('yp-wb-agentcursor-click')
    void cursor.offsetWidth // reflow so the ripple animation restarts
    cursor.classList.add('yp-wb-agentcursor-click')
    if (cursorTimer !== undefined) clearTimeout(cursorTimer)
    cursorTimer = setTimeout(() => { cursor.style.display = 'none' }, 2600)
  }

  /** Make the panel show the tab the agent is operating (syncing tab list if it's new). */
  const followTab = async (tabId: string): Promise<void> => {
    if (!tabs.some(t => t.id === tabId)) await syncTabs()
    const target = tabs.find(t => t.id === tabId)
    if (target !== undefined && active?.id !== target.id) {
      active = target
      renderChips()
      syncStream()
    }
  }

  const syncAgentStream = (): void => {
    const want = visible && !disposed
    if (want && agentStream === undefined) {
      const es = openBrowserStream(`${WORKBENCH_ROUTE}?op=agentStream`)
      agentStream = es
      es.addEventListener('agent', (event) => {
        if (agentStream !== es || !followAgent) return
        const ev = JSON.parse((event as MessageEvent).data as string) as { tabId: string; action: string; x?: number; y?: number }
        void followTab(ev.tabId).then(() => {
          if (typeof ev.x === 'number' && typeof ev.y === 'number') {
            const x = ev.x; const y = ev.y
            requestAnimationFrame(() => { showAgentCursor(x, y) })
          }
        }).catch(() => undefined)
      })
    } else if (!want && agentStream !== undefined) {
      agentStream.close()
      agentStream = undefined
    }
  }

  return {
    el,
    setActive: (on: boolean) => {
      if (on === visible) return
      visible = on
      syncWatchdog()
      syncAgentStream()
      if (on) {
        resizeObs?.observe(screen)
        // Match the viewport to the panel BEFORE streaming, so the first frame
        // already has the right shape (rAF lets the just-shown panel lay out).
        requestAnimationFrame(() => {
          pushViewport()
          void syncTabs().then(() => { syncStream() }).catch((err: unknown) => {
            showError(err instanceof Error ? err.message : String(err))
          })
        })
      } else {
        resizeObs?.disconnect()
        syncStream()
      }
    },
    dispose: () => {
      disposed = true
      resizeObs?.disconnect()
      syncStream()
      syncWatchdog()
      syncAgentStream()
      if (cursorTimer !== undefined) clearTimeout(cursorTimer)
      if (vpTimer !== undefined) clearTimeout(vpTimer)
      if (wheelTimer !== undefined) clearTimeout(wheelTimer)
      if (typeTimer !== undefined) clearTimeout(typeTimer)
      el.remove()
    },
  }
}
