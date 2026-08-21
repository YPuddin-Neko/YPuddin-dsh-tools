/**
 * 文件工作台 · 终端 — the browser half of the panel terminal: bundled
 * @xterm/xterm rendering over the plugin's `/ypuddin/terminal` route (PUT
 * keystrokes in, SSE base64 chunks out). Multiple terminals ride a small tab
 * strip; each shell starts in the CURRENT session's workspace, and panel
 * resizes reach the pty live (`op=resize` over the host's fd-3 control pipe).
 *
 * Prompt glyphs (powerlevel10k / Nerd Font icons) need a Nerd Font in the
 * browser: the font stack prefers locally installed ones by name, and an
 * `@font-face` fallback downloads the HOST's installed font over
 * `?op=font` — so remote browsers (phones etc.) render the same prompt
 * instead of tofu boxes. Terminal creation awaits that font load (bounded)
 * so xterm measures cell metrics against the real font.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/workbench-term
 */

import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { XTERM_CSS } from './xterm-css.ts'

const TERMINAL_ROUTE = '/ypuddin/terminal'
const XTERM_STYLE_ID = 'ypuddin-xterm-style'
const TERMFONT_STYLE_ID = 'ypuddin-termfont-style'

/**
 * Terminal font stack: the host-served face first, then common locally
 * installed Nerd Fonts by name (per-glyph fallback fills icons any of them
 * carries), then the plain monospace tail.
 */
const TERM_FONT_STACK = "'YPTermNF', 'MesloLGS NF', 'MesloLGS Nerd Font', 'JetBrainsMono Nerd Font', 'FiraCode Nerd Font', 'Hack Nerd Font', 'Symbols Nerd Font Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"

let termFontReady: Promise<void> | undefined

/**
 * Register the `YPTermNF` face once and wait (bounded) for it to resolve —
 * `local()` first so a machine that already has the font skips the download,
 * then the host's `?op=font` file. A 404 (host has no Nerd Font) or a slow
 * download degrades to the named-font stack; never blocks terminal creation
 * beyond the cap.
 */
function ensureTermFont(): Promise<void> {
  termFontReady ??= (async () => {
    if (document.getElementById(TERMFONT_STYLE_ID) === null) {
      const style = document.createElement('style')
      style.id = TERMFONT_STYLE_ID
      style.textContent = `@font-face { font-family: 'YPTermNF'; src: local('MesloLGS NF'), url('${TERMINAL_ROUTE}?op=font') format('truetype'); font-display: swap; }`
      document.head.appendChild(style)
    }
    try {
      await Promise.race([
        document.fonts.load("12px 'YPTermNF'"),
        new Promise<void>((resolve) => { setTimeout(resolve, 2500) }),
      ])
    } catch { /* an unparseable/failed face falls through to the named stack */ }
  })()
  return termFontReady
}

/** Panel factory result: element, visible-hook, live font-size apply, teardown. */
export interface TermPanel { el: HTMLElement; onShow(): void; setFontSize(size: number): void; dispose(): void }

interface TermInstance {
  id: string
  title: string
  term: Terminal
  fit: FitAddon
  container: HTMLDivElement
  tab: HTMLButtonElement
  stream: EventSource | undefined
  alive: boolean
}

/** Decode one SSE base64 payload into terminal bytes. */
function b64Bytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

/** Resolve one CSS custom property with a fallback. */
function cssVar(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value.length > 0 ? value : fallback
}

/** PUT one op to the terminal route; throws the host's error message. */
async function tput<T>(body: object): Promise<T> {
  const res = await fetch(TERMINAL_ROUTE, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const payload = await res.json().catch(() => undefined) as (T & { error?: string }) | undefined
  if (!res.ok) throw new Error(payload?.error ?? `HTTP ${String(res.status)}`)
  if (payload === undefined) throw new Error('响应解析失败')
  return payload
}

/**
 * Build the terminal panel.
 * @param deps - current-session accessor + shared status line.
 * @returns the element, a visible-hook (first show spawns the first shell), and the disposer.
 */
export function buildTermPanel(deps: {
  getSessionId(): string | undefined
  setStatus(message: string, kind?: 'info' | 'error'): void
  /** Configured terminal font size in px; read at shell creation, live-applied via setFontSize. */
  getFontSize?(): number
}): TermPanel {
  if (document.getElementById(XTERM_STYLE_ID) === null) {
    const style = document.createElement('style')
    style.id = XTERM_STYLE_ID
    style.textContent = XTERM_CSS
    document.head.appendChild(style)
  }

  const el = document.createElement('div')
  el.className = 'yp-wb-termpanel'
  const strip = document.createElement('div')
  strip.className = 'yp-wb-termstrip'
  const newBtn = document.createElement('button')
  newBtn.type = 'button'
  newBtn.className = 'yp-wb-btn'
  newBtn.textContent = '+ 新终端'
  newBtn.title = '在当前会话的工作区开一个 shell(尺寸取当前面板大小)'
  strip.appendChild(newBtn)
  const body = document.createElement('div')
  body.className = 'yp-wb-termbody'
  const empty = document.createElement('div')
  empty.className = 'yp-wb-empty'
  empty.textContent = '还没有终端。点「+ 新终端」在当前会话的工作区开一个 shell。'
  body.appendChild(empty)
  el.append(strip, body)

  const instances: TermInstance[] = []
  let active: TermInstance | undefined
  let counter = 0
  let shown = false

  /**
   * Refit one terminal to its container and push the new pty size to the host
   * (the fd-3 control pipe applies TIOCSWINSZ + SIGWINCH). Hidden containers
   * measure 0×0 and are skipped — they refit on activation.
   */
  const refit = (inst: TermInstance | undefined): void => {
    if (inst === undefined || !inst.alive || inst.container.offsetWidth === 0) return
    const before = `${String(inst.term.cols)}x${String(inst.term.rows)}`
    try {
      inst.fit.fit()
    } catch {
      return
    }
    if (`${String(inst.term.cols)}x${String(inst.term.rows)}` === before) return
    void tput({ op: 'resize', id: inst.id, cols: inst.term.cols, rows: inst.term.rows }).catch(() => undefined)
  }
  let refitTimer: ReturnType<typeof setTimeout> | undefined
  const refitSoon = (): void => {
    if (refitTimer !== undefined) clearTimeout(refitTimer)
    refitTimer = setTimeout(() => { refit(active) }, 300)
  }
  const resizeWatch = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(refitSoon) : undefined
  resizeWatch?.observe(body)

  const activate = (inst: TermInstance | undefined): void => {
    active = inst
    for (const one of instances) {
      one.container.style.display = one === inst ? '' : 'none'
      one.tab.dataset.active = String(one === inst)
    }
    if (inst !== undefined) {
      inst.term.focus()
      // The container just became visible — measure on the next frame.
      setTimeout(() => { refit(inst) }, 0)
    }
  }

  const closeOne = (inst: TermInstance, killRemote: boolean): void => {
    inst.stream?.close()
    inst.term.dispose()
    inst.container.remove()
    inst.tab.remove()
    const at = instances.indexOf(inst)
    if (at >= 0) instances.splice(at, 1)
    if (killRemote) void tput({ op: 'kill', id: inst.id }).catch(() => undefined)
    if (active === inst) activate(instances[instances.length - 1])
    if (instances.length === 0) body.appendChild(empty)
  }

  const create = async (): Promise<void> => {
    const sessionId = deps.getSessionId()
    if (sessionId === undefined) { deps.setStatus('没有活跃会话,无法开终端'); return }
    newBtn.disabled = true
    try {
      // Resolve the Nerd Font BEFORE xterm measures its cell metrics — a font
      // swap after open would leave stale glyph widths.
      await ensureTermFont()
      empty.remove()
      counter++
      const container = document.createElement('div')
      container.className = 'yp-wb-termhost'
      body.appendChild(container)
      const term = new Terminal({
        fontSize: deps.getFontSize?.() ?? 12.5,
        fontFamily: TERM_FONT_STACK,
        customGlyphs: true,
        cursorBlink: true,
        scrollback: 4000,
        theme: {
          background: cssVar('--dsw-alias-bg-layer-1', '#111418'),
          foreground: cssVar('--dsw-alias-label-primary', '#d7dae0'),
          cursor: cssVar('--dsw-alias-label-primary', '#d7dae0'),
        },
      })
      const fit = new FitAddon()
      term.loadAddon(fit)
      term.open(container)
      fit.fit()
      const created = await tput<{ id: string }>({ op: 'create', sessionId, cols: term.cols, rows: term.rows })
      const inst: TermInstance = { id: created.id, title: `终端 ${String(counter)}`, term, fit, container, tab: document.createElement('button'), stream: undefined, alive: true }
      inst.tab.type = 'button'
      inst.tab.className = 'yp-wb-termtab'
      const label = document.createElement('span')
      label.textContent = inst.title
      const close = document.createElement('span')
      close.className = 'yp-wb-termclose'
      close.textContent = '×'
      close.title = '关闭终端'
      inst.tab.append(label, close)
      inst.tab.addEventListener('click', (e) => {
        if (e.target === close) { closeOne(inst, true); return }
        activate(inst)
      })
      strip.insertBefore(inst.tab, newBtn)
      instances.push(inst)

      const stream = new EventSource(`${TERMINAL_ROUTE}?op=stream&id=${encodeURIComponent(inst.id)}`)
      inst.stream = stream
      stream.addEventListener('data', (event) => { inst.term.write(b64Bytes((event as MessageEvent<string>).data)) })
      stream.addEventListener('exit', () => {
        inst.alive = false
        inst.term.write('\r\n\x1b[2m[进程已退出,标签可关闭]\x1b[0m\r\n')
        stream.close()
      })
      stream.onerror = () => {
        if (inst.alive) inst.term.write('\r\n\x1b[2m[输出流断开,重连中…]\x1b[0m\r\n')
      }
      // Keystrokes coalesce for a frame so a paste is one PUT, not hundreds.
      let pending = ''
      let flushTimer: ReturnType<typeof setTimeout> | undefined
      const flush = (): void => {
        flushTimer = undefined
        const data = pending
        pending = ''
        if (data.length === 0 || !inst.alive) return
        void tput({ op: 'input', id: inst.id, data }).catch((err: unknown) => {
          deps.setStatus(err instanceof Error ? err.message : String(err))
        })
      }
      term.onData((data) => {
        pending += data
        flushTimer ??= setTimeout(flush, 8)
      })
      activate(inst)
      deps.setStatus('')
    } catch (err) {
      deps.setStatus(err instanceof Error ? err.message : String(err))
    } finally {
      newBtn.disabled = false
    }
  }

  newBtn.addEventListener('click', () => { void create() })

  return {
    el,
    onShow: () => {
      // First visit auto-opens one shell; later visits refocus and refit
      // (the panel may have been resized while another page was showing).
      if (!shown) {
        shown = true
        if (instances.length === 0) void create()
      } else {
        active?.term.focus()
        setTimeout(() => { refit(active) }, 0)
      }
    },
    setFontSize: (size: number) => {
      // Apply to every live terminal; only the visible one can refit now
      // (hidden containers measure 0×0), the rest refit on activation.
      for (const inst of instances) {
        if (!inst.alive) continue
        inst.term.options.fontSize = size
      }
      refit(active)
    },
    dispose: () => {
      if (refitTimer !== undefined) clearTimeout(refitTimer)
      resizeWatch?.disconnect()
      for (const inst of [...instances]) closeOne(inst, true)
      el.remove()
    },
  }
}
