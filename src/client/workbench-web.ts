/**
 * 文件工作台 · 内嵌浏览器 — a sandboxed iframe with an address bar and its own
 * back/forward stack. Content renders in an OPAQUE origin (no
 * `allow-same-origin`, `no-referrer`), so an embedded page can never reach the
 * DSH panel's origin, cookies, or APIs. `javascript:` / `data:` / `file:` /
 * `blob:` addresses are refused at the bar. In-page navigation inside the
 * iframe is invisible to the panel (cross-origin), so back/forward walk the
 * PANEL's navigation history — sites that refuse embedding (X-Frame-Options /
 * frame-ancestors) show as a blank frame; the ↗ button opens the real browser.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/workbench-web
 */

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

/**
 * Build the browser panel.
 * @returns the element and its disposer.
 */
export function buildWebPanel(): WebPanel {
  const el = document.createElement('div')
  el.className = 'yp-wb-webpanel'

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
  const address = document.createElement('input')
  address.className = 'yp-wb-input'
  address.placeholder = '输入网址,回车访问(仅 http/https)'
  address.spellcheck = false
  const externalBtn = mk('↗', '在系统浏览器打开')
  bar.append(backBtn, fwdBtn, reloadBtn, address, externalBtn)

  const host = document.createElement('div')
  host.className = 'yp-wb-webhost'
  const empty = document.createElement('div')
  empty.className = 'yp-wb-empty'
  empty.textContent = '输入网址开始浏览。内容运行在隔离沙箱里;拒绝被嵌入的站点(如 github.com)会显示空白,可用 ↗ 在系统浏览器打开。'
  host.appendChild(empty)

  let frame: HTMLIFrameElement | null = null
  const stack: string[] = []
  let at = -1

  const syncButtons = (): void => {
    backBtn.disabled = at <= 0
    fwdBtn.disabled = at >= stack.length - 1
    reloadBtn.disabled = at < 0
    externalBtn.disabled = at < 0
  }

  const show = (url: string): void => {
    if (frame === null) {
      empty.remove()
      frame = document.createElement('iframe')
      frame.className = 'yp-wb-webframe'
      // Opaque origin: scripts and forms run, but nothing of the panel's
      // origin (cookies, storage, APIs) is reachable from the content.
      frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox')
      frame.setAttribute('referrerpolicy', 'no-referrer')
      host.appendChild(frame)
    }
    frame.src = url
    address.value = url
    syncButtons()
  }

  const navigate = (raw: string): void => {
    const url = normalizeWebUrl(raw)
    if (url === undefined) {
      address.value = ''
      address.placeholder = '仅支持 http/https 网址'
      return
    }
    stack.splice(at + 1)
    stack.push(url)
    at = stack.length - 1
    show(url)
  }

  address.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') navigate(address.value)
  })
  backBtn.addEventListener('click', () => {
    if (at > 0) { at--; show(stack[at]) }
  })
  fwdBtn.addEventListener('click', () => {
    if (at < stack.length - 1) { at++; show(stack[at]) }
  })
  reloadBtn.addEventListener('click', () => {
    if (frame !== null && at >= 0) frame.src = stack[at]
  })
  externalBtn.addEventListener('click', () => {
    if (at >= 0) window.open(stack[at], '_blank', 'noopener,noreferrer')
  })
  syncButtons()

  el.append(bar, host)
  return {
    el,
    dispose: () => { el.remove() },
  }
}
