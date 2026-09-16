/**
 * 文件工作台 · 终端 — the browser half of the panel terminal: bundled
 * @xterm/xterm rendering over the plugin's `/ypuddin/terminal` route (PUT
 * keystrokes in, SSE base64 chunks out). Multiple terminals ride a small tab
 * strip; each shell starts in the CURRENT session's workspace, and panel
 * resizes reach the pty live (`op=resize` over the host's fd-3 control pipe).
 *
 * Shells belong to the host, not to this page: closing the workbench or
 * reloading only detaches the viewer, and the next visit asks `?op=list` and
 * re-attaches every live shell (the host ring replays its screen). Only the
 * tab's × kills the process. The 「+」 button offers the host's installed
 * shells (`?op=shells`); double-clicking a tab renames it (kept host-side, so
 * the name survives reloads too).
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
  newBtn.title = '在当前会话的工作区开一个 shell;点开选 shell,双击页签改名'
  strip.appendChild(newBtn)
  // shell 选单:挂在面板上的小浮层,列表来自宿主 ?op=shells(只在第一次点开时拉一次)
  const menu = document.createElement('div')
  menu.className = 'yp-wb-termmenu'
  menu.hidden = true
  let shells: { path: string; name: string; default: boolean }[] | undefined
  const body = document.createElement('div')
  body.className = 'yp-wb-termbody'
  const empty = document.createElement('div')
  empty.className = 'yp-wb-empty'
  empty.textContent = '还没有终端。点「+ 新终端」在当前会话的工作区开一个 shell。'
  body.appendChild(empty)
  el.append(strip, menu, body)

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

  /** Inline rename: the label becomes an input; Enter / blur commits, Escape cancels. */
  const beginRename = (inst: TermInstance, label: HTMLSpanElement): void => {
    if (!inst.alive || inst.tab.querySelector('input') !== null) return
    const input = document.createElement('input')
    input.className = 'yp-wb-termrename'
    input.value = inst.title
    input.maxLength = 60
    input.setAttribute('aria-label', '终端名')
    label.replaceWith(input)
    input.focus()
    input.select()
    let done = false
    const finish = (commit: boolean): void => {
      if (done) return
      done = true
      const next = input.value.trim()
      input.replaceWith(label)
      if (!commit || next.length === 0 || next === inst.title) return
      inst.title = next
      label.textContent = next
      void tput({ op: 'rename', id: inst.id, title: next }).catch((err: unknown) => {
        deps.setStatus(err instanceof Error ? err.message : String(err))
      })
    }
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true) }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false) }
      e.stopPropagation()
    })
    input.addEventListener('blur', () => { finish(true) })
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

  /** Wire the SSE viewer of a host shell into an instance (ring replays the screen first). */
  const attachStream = (inst: TermInstance): void => {
    inst.stream?.close()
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
  }

  /**
   * Build the xterm + tab for a host-side shell (freshly created or re-attached
   * after a reload). No stream yet — callers attach once the id is final.
   */
  const mount = (id: string, title: string, fontSize: number): TermInstance => {
    empty.remove()
    const container = document.createElement('div')
    container.className = 'yp-wb-termhost'
    body.appendChild(container)
    const term = new Terminal({
      fontSize,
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
    try { fit.fit() } catch { /* hidden container; refit on activation */ }
    const inst: TermInstance = { id, title, term, fit, container, tab: document.createElement('button'), stream: undefined, alive: true }
    inst.tab.type = 'button'
    inst.tab.className = 'yp-wb-termtab'
    inst.tab.title = '双击改名'
    const label = document.createElement('span')
    label.className = 'yp-wb-termlabel'
    label.textContent = inst.title
    const close = document.createElement('span')
    close.className = 'yp-wb-termclose'
    close.textContent = '×'
    close.title = '关闭终端(结束进程)'
    inst.tab.append(label, close)
    inst.tab.addEventListener('click', (e) => {
      if (e.target === close) { closeOne(inst, true); return }
      activate(inst)
    })
    inst.tab.addEventListener('dblclick', (e) => {
      if (e.target === close) return
      beginRename(inst, label)
    })
    strip.insertBefore(inst.tab, newBtn)
    instances.push(inst)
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
    return inst
  }

  const create = async (shell?: string): Promise<void> => {
    const sessionId = deps.getSessionId()
    if (sessionId === undefined) { deps.setStatus('没有活跃会话,无法开终端'); return }
    newBtn.disabled = true
    try {
      // Resolve the Nerd Font BEFORE xterm measures its cell metrics — a font
      // swap after open would leave stale glyph widths.
      await ensureTermFont()
      // Mount first so the pty is sized from a real fit of this panel; the id is
      // provisional until the host answers.
      const inst = mount('pending', '…', deps.getFontSize?.() ?? 12.5)
      let created: { id: string; title: string; shell: string }
      try {
        created = await tput<{ id: string; title: string; shell: string }>({
          op: 'create', sessionId, cols: inst.term.cols, rows: inst.term.rows, ...(shell === undefined ? {} : { shell }),
        })
      } catch (err) {
        closeOne(inst, false)
        throw err
      }
      inst.id = created.id
      inst.title = created.title
      const label = inst.tab.querySelector<HTMLSpanElement>('.yp-wb-termlabel')
      if (label !== null) label.textContent = created.title
      attachStream(inst)
      activate(inst)
      deps.setStatus('')
    } catch (err) {
      deps.setStatus(err instanceof Error ? err.message : String(err))
    } finally {
      newBtn.disabled = false
    }
  }

  /** Re-attach every live host shell not already mounted (first show, and after a reload). */
  const attachExisting = async (): Promise<number> => {
    let rows: { id: string; title: string; shell: string }[] = []
    try {
      const res = await fetch(`${TERMINAL_ROUTE}?op=list`, { credentials: 'same-origin' })
      if (res.ok) rows = ((await res.json()) as { terminals: typeof rows }).terminals
    } catch { /* host unreachable: behave like "no terminals" */ }
    if (rows.length === 0) return 0
    await ensureTermFont()
    const size = deps.getFontSize?.() ?? 12.5
    for (const row of rows) {
      if (instances.some(inst => inst.id === row.id)) continue
      attachStream(mount(row.id, row.title, size))
    }
    return rows.length
  }

  const showMenu = async (): Promise<void> => {
    if (shells === undefined) {
      try {
        const res = await fetch(`${TERMINAL_ROUTE}?op=shells`, { credentials: 'same-origin' })
        shells = res.ok ? ((await res.json()) as { shells: typeof shells }).shells ?? [] : []
      } catch {
        shells = []
      }
    }
    if (shells === undefined || shells.length <= 1) { void create(); return }
    menu.replaceChildren(...shells.map((one) => {
      const item = document.createElement('button')
      item.type = 'button'
      item.className = 'yp-wb-termmenu-item'
      item.textContent = one.default ? `${one.name}(默认)` : one.name
      item.title = one.path
      item.addEventListener('click', () => { menu.hidden = true; void create(one.path) })
      return item
    }))
    menu.hidden = false
    const away = (e: MouseEvent): void => {
      if (menu.contains(e.target as Node) || e.target === newBtn) return
      menu.hidden = true
      document.removeEventListener('mousedown', away, true)
    }
    document.addEventListener('mousedown', away, true)
  }

  newBtn.addEventListener('click', () => { if (menu.hidden) void showMenu(); else menu.hidden = true })

  return {
    el,
    onShow: () => {
      // First visit auto-opens one shell; later visits refocus and refit
      // (the panel may have been resized while another page was showing).
      if (!shown) {
        shown = true
        // Reload / reopen: pick up the shells still running on the host; only
        // when there is none does the first visit open a fresh one.
        void attachExisting().then((n) => {
          if (n === 0 && instances.length === 0) return create()
          activate(instances[instances.length - 1])
          return undefined
        })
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
      // Detach only: shells stay alive on the host (the tab's × is what kills),
      // so closing the workbench or reloading the page keeps commands running.
      if (refitTimer !== undefined) clearTimeout(refitTimer)
      resizeWatch?.disconnect()
      for (const inst of [...instances]) closeOne(inst, false)
      el.remove()
    },
  }
}
