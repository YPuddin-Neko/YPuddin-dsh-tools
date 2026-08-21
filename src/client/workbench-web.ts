/**
 * 文件工作台 · 内嵌浏览器 — multi-tab sandboxed browsing.
 *
 * Sandbox model (per TAB, default ON): the iframe carries a sandbox WITHOUT
 * `allow-same-origin` — the page runs in an opaque origin with no cookies, no
 * storage, and no way to reach the DSH panel's origin or APIs. That is safe
 * but breaks logins/anti-bot checks on many real sites, so a status bar shows
 * the state and offers 「临时解锁」: dropping the sandbox attribute lets the
 * site run on ITS OWN real origin with its own cookies (still cross-origin to
 * the DSH panel — it can never read the panel; the risk is that the site sees
 * the user's real logged-in identity). The unlock is per-tab and session-only.
 * `javascript:`/`data:`/`file:`/`blob:` addresses are refused at the bar.
 *
 * Before loading, the host probes the target's iframe-refusal headers
 * (X-Frame-Options / CSP frame-ancestors — the same signals the browser
 * enforces). Sites that forbid embedding render a reason panel with「在系统
 * 浏览器打开」plus「仍要加载」(the probe sees cookie-less headers and can be
 * wrong for some sites, so the user can always try the plain iframe anyway).
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/workbench-web
 */

const WORKBENCH_ROUTE = '/ypuddin/workbench'

/**
 * Sandbox tokens while sandboxed: NO allow-same-origin (opaque origin), NO
 * allow-top-navigation (a page must not hijack the panel);
 * forms/popups/downloads/modals keep login flows and file downloads working,
 * popups-to-escape-sandbox lets OAuth popups open as normal tabs.
 */
const FRAME_SANDBOX = 'allow-scripts allow-forms allow-popups allow-downloads allow-modals allow-popups-to-escape-sandbox'

/** Panel factory result: the mounted element plus its teardown. */
export interface WebPanel { el: HTMLElement; dispose(): void }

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

interface ProbeResult { reachable: boolean; forbidden?: boolean; status?: number; finalUrl?: string }

interface WebTab {
  title: string
  /** Panel navigation history and cursor. */
  stack: string[]
  at: number
  chip: HTMLButtonElement
  chipLabel: HTMLSpanElement
  host: HTMLDivElement
  /** Sandbox dropped for this tab (session-only; site runs with its real origin + cookies). */
  noSandbox: boolean
  /** URLs the user chose to iframe despite a blocked probe verdict. */
  forced: Set<string>
}

/**
 * Build the browser panel.
 * @param deps - current-session accessor (probe rides the session-scoped route).
 * @returns the element and its disposer.
 */
export function buildWebPanel(deps: { getSessionId(): string | undefined }): WebPanel {
  const el = document.createElement('div')
  el.className = 'yp-wb-webpanel'

  const tabsbar = document.createElement('div')
  tabsbar.className = 'yp-wb-webtabs'

  const bar = document.createElement('div')
  bar.className = 'yp-wb-webbar'
  const mk = (label: string, tip: string): HTMLButtonElement => {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'yp-wb-btn'
    btn.textContent = label
    btn.title = tip
    return btn
  }
  const backBtn = mk('◀', '后退')
  const fwdBtn = mk('▶', '前进')
  const reloadBtn = mk('⟳', '刷新')
  for (const b of [backBtn, fwdBtn, reloadBtn]) b.classList.add('yp-wb-icon')
  const address = document.createElement('input')
  address.className = 'yp-wb-input'
  address.placeholder = '输入网址,回车访问(仅 http/https)'
  address.spellcheck = false
  const goBtn = mk('访问', '打开网址')
  const externalBtn = mk('↗', '在系统浏览器打开')
  bar.append(backBtn, fwdBtn, reloadBtn, address, goBtn, externalBtn)

  // Per-tab sandbox state line: green = sandboxed (safe, anonymous), red =
  // unlocked (the site runs with its real origin/cookies). The action toggles
  // the ACTIVE tab and re-renders its current page.
  const sbx = document.createElement('div')
  sbx.className = 'yp-wb-sbx'
  const sbxDot = document.createElement('span')
  sbxDot.className = 'yp-wb-sbx-dot'
  const sbxText = document.createElement('span')
  sbxText.className = 'yp-wb-sbx-text'
  const sbxAct = document.createElement('button')
  sbxAct.type = 'button'
  sbxAct.className = 'yp-wb-sbx-act'
  sbx.append(sbxDot, sbxText, sbxAct)

  const stage = document.createElement('div')
  stage.className = 'yp-wb-webstage'

  el.append(tabsbar, bar, sbx, stage)

  const tabs: WebTab[] = []
  let active: WebTab | undefined
  let counter = 0

  const hostOf = (tab: WebTab): string => {
    if (tab.at < 0) return ''
    try {
      return new URL(tab.stack[tab.at]).host
    } catch {
      return tab.stack[tab.at]
    }
  }

  const renderChips = (): void => {
    tabsbar.textContent = ''
    for (const tab of tabs) {
      tab.chip.dataset.active = String(tab === active)
      tab.chipLabel.textContent = tab.at >= 0 ? hostOf(tab) : '新标签页'
      tabsbar.appendChild(tab.chip)
    }
    const add = document.createElement('button')
    add.type = 'button'
    add.className = 'yp-wb-webtab yp-wb-webtab-add'
    add.textContent = '+'
    add.title = '新标签页'
    add.addEventListener('click', () => { openTab() })
    tabsbar.appendChild(add)
  }

  const syncBar = (): void => {
    const tab = active
    backBtn.disabled = tab === undefined || tab.at <= 0
    fwdBtn.disabled = tab === undefined || tab.at >= (tab?.stack.length ?? 0) - 1
    reloadBtn.disabled = tab === undefined || tab.at < 0
    externalBtn.disabled = tab === undefined || tab.at < 0
    address.value = tab !== undefined && tab.at >= 0 ? tab.stack[tab.at] : ''
    const off = tab?.noSandbox === true
    sbx.dataset.off = String(off)
    sbxText.textContent = off
      ? '沙箱已解锁:本标签页内的网站以真实身份运行(带它自己的 Cookie / 登录态)。'
      : '沙箱模式:已启用 · 网页以匿名隔离源运行,无法访问面板与登录态,部分网站会因此受限。'
    sbxAct.textContent = off ? '恢复沙箱' : '临时解锁(不安全)'
    sbxAct.title = off
      ? '重新以匿名隔离沙箱加载本标签页'
      : '去掉沙箱属性:网站将以它的真实源运行(可用登录态/下载/人机验证),依旧无法读取 DSH 面板'
  }

  const activate = (tab: WebTab | undefined): void => {
    active = tab
    for (const one of tabs) one.host.style.display = one === tab ? '' : 'none'
    renderChips()
    syncBar()
  }

  /** Render `url` into a tab: probe first, then either iframe it or show why not. */
  const render = async (tab: WebTab, url: string): Promise<void> => {
    tab.host.textContent = ''
    const loading = document.createElement('div')
    loading.className = 'yp-wb-empty'
    loading.textContent = '正在检查该网站能否嵌入…'
    tab.host.appendChild(loading)

    let probe: ProbeResult = { reachable: false }
    const sessionId = deps.getSessionId()
    if (sessionId !== undefined) {
      try {
        const res = await fetch(WORKBENCH_ROUTE, {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ op: 'probe', sessionId, url }),
        })
        if (res.ok) probe = await res.json() as ProbeResult
      } catch { /* probe best-effort; fall through to a plain iframe attempt */ }
    }
    if (active !== tab || tab.stack[tab.at] !== url) return
    tab.host.textContent = ''

    if (probe.reachable && probe.forbidden === true && !tab.forced.has(url)) {
      tab.host.appendChild(reasonPanel(tab, url,
        '该网站声明拒绝被嵌入(X-Frame-Options / CSP frame-ancestors)。',
        '大多数大型网站(搜索引擎、社交、代码托管等)都禁止在 iframe 中打开——这是浏览器强制的安全策略。可以在系统浏览器打开;也可以「仍要加载」试试(探测是匿名请求,部分站点对真实访问其实放行)。'))
      return
    }
    const frame = document.createElement('iframe')
    frame.className = 'yp-wb-webframe'
    // Sandboxed (default): opaque origin, anonymous. Unlocked: no sandbox
    // attribute — the site runs on its own real origin with its cookies (it
    // still cannot touch the DSH panel: normal cross-origin isolation).
    if (!tab.noSandbox) frame.setAttribute('sandbox', FRAME_SANDBOX)
    frame.setAttribute('referrerpolicy', 'no-referrer')
    frame.src = url
    tab.host.appendChild(frame)
  }

  /** The "cannot embed" panel: open-externally + load-anyway actions. */
  const reasonPanel = (tab: WebTab, url: string, headline: string, detail: string): HTMLElement => {
    const wrap = document.createElement('div')
    wrap.className = 'yp-wb-webreason'
    const h = document.createElement('div')
    h.className = 'yp-wb-webreason-h'
    h.textContent = headline
    const p = document.createElement('div')
    p.className = 'yp-wb-webreason-p'
    p.textContent = detail
    const acts = document.createElement('div')
    acts.className = 'yp-wb-webreason-acts'
    const open = document.createElement('button')
    open.type = 'button'
    open.className = 'yp-wb-btn yp-wb-btn-primary'
    open.textContent = '在系统浏览器打开 ↗'
    open.addEventListener('click', () => { window.open(url, '_blank', 'noopener,noreferrer') })
    const anyway = document.createElement('button')
    anyway.type = 'button'
    anyway.className = 'yp-wb-btn'
    anyway.textContent = '仍要加载'
    anyway.title = '忽略探测结论,直接用 iframe 加载(若站点确实拒绝,会显示浏览器的空白拒绝页)'
    anyway.addEventListener('click', () => {
      tab.forced.add(url)
      void render(tab, url)
    })
    acts.append(open, anyway)
    const u = document.createElement('div')
    u.className = 'yp-wb-webreason-u'
    u.textContent = url
    wrap.append(h, p, acts, u)
    return wrap
  }

  const navigate = (raw: string): void => {
    const url = normalizeWebUrl(raw)
    if (active === undefined) return
    if (url === undefined) {
      address.value = ''
      address.placeholder = '仅支持 http/https 网址'
      return
    }
    const tab = active
    tab.stack.splice(tab.at + 1)
    tab.stack.push(url)
    tab.at = tab.stack.length - 1
    renderChips()
    syncBar()
    void render(tab, url)
  }

  const openTab = (): void => {
    counter++
    const chip = document.createElement('button')
    chip.type = 'button'
    chip.className = 'yp-wb-webtab'
    const chipLabel = document.createElement('span')
    chipLabel.className = 'yp-wb-webtab-name'
    const close = document.createElement('span')
    close.className = 'yp-wb-webtab-close'
    close.textContent = '×'
    chip.append(chipLabel, close)
    const host = document.createElement('div')
    host.className = 'yp-wb-webhost'
    const blank = document.createElement('div')
    blank.className = 'yp-wb-empty'
    blank.textContent = '输入网址开始浏览。内容运行在隔离沙箱里;拒绝被嵌入的站点会显示原因并提供「在系统浏览器打开」。'
    host.appendChild(blank)
    stage.appendChild(host)
    const tab: WebTab = { title: `标签 ${String(counter)}`, stack: [], at: -1, chip, chipLabel, host, noSandbox: false, forced: new Set() }
    chip.addEventListener('click', (e) => {
      if (e.target === close) { closeTab(tab); return }
      activate(tab)
    })
    tabs.push(tab)
    activate(tab)
  }

  const closeTab = (tab: WebTab): void => {
    const at = tabs.indexOf(tab)
    if (at < 0) return
    tab.host.remove()
    tabs.splice(at, 1)
    if (tabs.length === 0) { openTab(); return }
    if (active === tab) activate(tabs[Math.min(at, tabs.length - 1)])
    else renderChips()
  }

  const show = (url: string): void => {
    if (active === undefined) return
    void render(active, url)
  }

  sbxAct.addEventListener('click', () => {
    if (active === undefined) return
    active.noSandbox = !active.noSandbox
    syncBar()
    if (active.at >= 0) void render(active, active.stack[active.at])
  })
  address.addEventListener('keydown', (e) => { if (e.key === 'Enter') navigate(address.value) })
  goBtn.addEventListener('click', () => { navigate(address.value) })
  backBtn.addEventListener('click', () => {
    if (active !== undefined && active.at > 0) { active.at--; syncBar(); renderChips(); show(active.stack[active.at]) }
  })
  fwdBtn.addEventListener('click', () => {
    if (active !== undefined && active.at < active.stack.length - 1) { active.at++; syncBar(); renderChips(); show(active.stack[active.at]) }
  })
  reloadBtn.addEventListener('click', () => { if (active !== undefined && active.at >= 0) show(active.stack[active.at]) })
  externalBtn.addEventListener('click', () => {
    if (active !== undefined && active.at >= 0) window.open(active.stack[active.at], '_blank', 'noopener,noreferrer')
  })

  openTab()
  return {
    el,
    dispose: () => { el.remove() },
  }
}
