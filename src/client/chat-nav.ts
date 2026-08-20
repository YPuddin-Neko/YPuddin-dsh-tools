/**
 * 对话快捷导航栏 — a thin vertical rail hugging the LEFT EDGE OF THE CHAT
 * SCROLLPORT (not the window: the sidebar lives there), one marker per user
 * message currently loaded. Click a marker to scroll to that turn; hover for a
 * text preview. The viewport range is highlighted. Integrates into the
 * `uiOptimize` toggle.
 *
 * The rail's box is re-derived from the scroller's bounding rect on every
 * scroll/rebuild/resize, so it follows sidebar collapse and window resizes and
 * never overlaps the header. DSH pages history in lazily — markers cover the
 * LOADED turns and grow as older pages arrive (scrolling up loads more).
 *
 * Detection relies on DSH's stable `data-chat-flow-kind` attribute stamped on
 * every chat flow item by `ChatNodeSeat` (user messages carry `kind="user"`),
 * inside the `[data-chat-flow]` column.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/chat-nav
 */

/** Maximum characters extracted from a user bubble for the tooltip preview. */
const PREVIEW_LEN = 180
/** Attribute DSH stamps on every chat flow item with its node kind. */
const KIND_ATTR = 'data-chat-flow-kind'
/** The flow column container attribute. */
const FLOW_ATTR = 'data-chat-flow'
/** Debounce ms for mutation-driven rescans. */
const DEBOUNCE_MS = 200
/** Tick pitch (px): tight Codex-style stack, compressed when turns overflow the band. */
const STEP = 12
/** Rail inset from the scrollport's top/bottom edges (px). */
const BAND_INSET = 16

const STYLE_ID = 'ypuddin-chat-nav-style'

const CSS = `
.yp-chatnav {
  position: fixed;
  width: 22px;
  z-index: 90;
  pointer-events: none;
}
.yp-chatnav-mark {
  pointer-events: auto;
  position: absolute;
  left: 6px;
  width: 9px;
  height: 2.5px;
  border-radius: 1.5px;
  cursor: pointer;
  transition: background .18s, width .18s cubic-bezier(.2,.8,.3,1), opacity .18s;
  background: var(--dsw-alias-label-dimmed, rgba(128,128,128,.45));
  opacity: 0.55;
}
.yp-chatnav-mark::after {
  /* Fat invisible hit area — a 2.5px line is unhoverable on its own. */
  content: '';
  position: absolute;
  left: -6px;
  right: -6px;
  top: -5px;
  bottom: -5px;
}
.yp-chatnav-mark:hover {
  opacity: 1;
  background: var(--dsw-alias-brand-primary, #3370ff);
}
.yp-chatnav-mark[data-active="true"] {
  background: var(--dsw-alias-brand-primary, #3370ff);
  opacity: 0.9;
}
.yp-chatnav-tip {
  pointer-events: none;
  position: fixed;
  width: max-content;
  max-width: 340px;
  padding: 10px 13px 8px;
  border-radius: 11px;
  z-index: 95;
  box-shadow: 0 6px 24px rgba(0,0,0,.2);
  background: var(--dsw-alias-bg-layer-1, #fff);
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.16));
  opacity: 0;
  transform: translateX(-10px);
  transition: opacity .16s ease, transform .2s cubic-bezier(.2,.8,.3,1);
}
.yp-chatnav-tip[data-show="true"] { opacity: 1; transform: translateX(0); }
.yp-chatnav-tip-title {
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.5;
  word-break: break-all;
  color: var(--dsw-alias-label-primary, #1f2329);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.yp-chatnav-tip-body {
  margin-top: 5px;
  font-size: 12px;
  line-height: 1.6;
  word-break: break-all;
  color: var(--dsw-alias-label-secondary, rgba(31,35,41,.72));
  display: -webkit-box;
  -webkit-line-clamp: 4;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.yp-chatnav-tip-body:empty { display: none; }
.yp-chatnav-tip-time {
  margin-top: 7px;
  font-size: 11px;
  color: var(--dsw-alias-label-dimmed, rgba(128,128,128,.6));
}
.yp-chatnav-tip-time:empty { display: none; }
`

interface TurnEntry {
  /** The DOM element of this user message flow item. */
  el: Element
  /** The marker element in the rail. */
  marker: HTMLDivElement
}

/** Find the chat flow column currently mounted in the DOM. */
function findFlow(): HTMLElement | null {
  return document.querySelector(`[${FLOW_ATTR}]`)
}

/** Find the scroll container (nearest overflowing ancestor of the flow column). */
function findScroller(flow: HTMLElement): HTMLElement | null {
  let el: HTMLElement | null = flow.parentElement
  while (el !== null) {
    const ov = getComputedStyle(el).overflowY
    if (ov === 'auto' || ov === 'scroll') return el
    el = el.parentElement
  }
  return null
}

/** Timestamp DSH renders inside a message row (zh locale), e.g. "8月19日 09:08". */
const TIME_RE = /(?:\d{4}年)?\d{1,2}月\d{1,2}日\s*\d{1,2}:\d{2}|昨天\s*\d{1,2}:\d{2}|今天\s*\d{1,2}:\d{2}/

/** Collapse whitespace and clamp to `n` characters. */
function clip(text: string, n: number): string {
  const trimmed = text.replace(/\s+/g, ' ').trim()
  return trimmed.length > n ? trimmed.slice(0, n) + '…' : trimmed
}

/** What the hover card shows for one turn: the question, a reply excerpt, the time. */
interface TurnCard { title: string; reply: string; time: string }

/**
 * Build the card from a user flow item: its own text is the title (timestamp
 * split out), and the reply excerpt is the LONGEST text among the next few
 * non-user siblings — tool rows are one-liners, assistant prose dominates.
 */
function extractCard(flowItem: Element): TurnCard {
  const raw = (flowItem.textContent ?? '').replace(/\s+/g, ' ').trim()
  const timeMatch = TIME_RE.exec(raw)
  const time = timeMatch === null ? '' : timeMatch[0]
  const title = clip(timeMatch === null ? raw : raw.replace(timeMatch[0], ' '), PREVIEW_LEN)
  // Walk the whole reply chain up to the next user turn: tool rows are
  // one-liners, so the longest text is the assistant's actual prose even when
  // dozens of tool calls precede it.
  let reply = ''
  let sibling = flowItem.nextElementSibling
  for (let hops = 0; sibling !== null && hops < 80; hops++) {
    if (sibling.getAttribute(KIND_ATTR) === 'user') break
    const text = (sibling.textContent ?? '').replace(/\s+/g, ' ').trim()
    if (text.length > reply.length) reply = text
    sibling = sibling.nextElementSibling
  }
  return { title, reply: clip(reply.replace(TIME_RE, ' '), 150), time }
}

/**
 * Install the chat navigation rail. While active, a thin bar on the chat's
 * left edge shows one marker per loaded user turn, hover previews, and
 * click-to-scroll. @returns the disposer tearing everything down.
 */
export function installChatNav(): () => void {
  let styleEl: HTMLStyleElement | null = document.getElementById(STYLE_ID) as HTMLStyleElement | null
  if (styleEl === null) {
    styleEl = document.createElement('style')
    styleEl.id = STYLE_ID
    styleEl.textContent = CSS
    document.head.appendChild(styleEl)
  }

  const rail = document.createElement('div')
  rail.className = 'yp-chatnav'
  rail.style.display = 'none'
  document.body.appendChild(rail)

  const tooltip = document.createElement('div')
  tooltip.className = 'yp-chatnav-tip'
  const tipTitle = document.createElement('div')
  tipTitle.className = 'yp-chatnav-tip-title'
  const tipBody = document.createElement('div')
  tipBody.className = 'yp-chatnav-tip-body'
  const tipTime = document.createElement('div')
  tipTime.className = 'yp-chatnav-tip-time'
  tooltip.append(tipTitle, tipBody, tipTime)
  document.body.appendChild(tooltip)

  let entries: TurnEntry[] = []
  let scroller: HTMLElement | null = null
  let debounceTimer: ReturnType<typeof setTimeout> | undefined
  let rafId: number | undefined

  function onScroll(): void {
    if (rafId !== undefined) return
    rafId = requestAnimationFrame(() => {
      rafId = undefined
      positionMarkers()
    })
  }

  // Sidebar collapse/expand animates layout without childList mutations —
  // track the scroller's box directly, and re-measure once transitions settle.
  const resizeWatch = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onScroll) : undefined
  let settleTimer: ReturnType<typeof setTimeout> | undefined
  function settleSoon(): void {
    if (settleTimer !== undefined) clearTimeout(settleTimer)
    settleTimer = setTimeout(() => { positionMarkers() }, 380)
  }

  /** Point the scroll listener at the current scroller (React swaps it on session switch). */
  function bindScroller(next: HTMLElement | null): void {
    if (next === scroller) return
    scroller?.removeEventListener('scroll', onScroll)
    if (scroller !== null) resizeWatch?.unobserve(scroller)
    scroller = next
    scroller?.addEventListener('scroll', onScroll, { passive: true })
    if (scroller !== null) resizeWatch?.observe(scroller)
  }

  /** Rebuild the marker set from the currently loaded flow items. */
  function rebuild(): void {
    const flow = findFlow()
    bindScroller(flow === null ? null : findScroller(flow))
    if (flow === null || scroller === null) {
      for (const e of entries) e.marker.remove()
      entries = []
      rail.style.display = 'none'
      return
    }

    const userItems = Array.from(flow.querySelectorAll(`[${KIND_ATTR}="user"]`))
    if (userItems.length === 0) {
      for (const e of entries) e.marker.remove()
      entries = []
      rail.style.display = 'none'
      return
    }
    // Same turn set → keep the existing markers (no teardown, no CSS
    // transition restarts — rebuilding on every stream tick reads as flicker).
    if (entries.length === userItems.length && entries.every((e, i) => e.el === userItems[i])) {
      rail.style.display = ''
      positionMarkers()
      return
    }
    for (const e of entries) e.marker.remove()
    entries = []
    rail.style.display = ''

    // Codex-style dock ripple: the hovered tick stretches wide and its
    // neighbours lean in with falloff; everything returns to base on leave.
    const rippleFrom = (center: number): void => {
      for (let j = 0; j < entries.length; j++) {
        const d = Math.abs(j - center)
        const w = d === 0 ? 36 : d === 1 ? 20 : d === 2 ? 13 : 0
        entries[j].marker.style.width = w > 0 ? `${String(w)}px` : ''
      }
    }
    const rippleClear = (): void => {
      for (const e of entries) e.marker.style.width = ''
    }

    for (const el of userItems) {
      const marker = document.createElement('div')
      marker.className = 'yp-chatnav-mark'
      const myIndex = entries.length
      marker.addEventListener('mouseenter', () => {
        rippleFrom(myIndex)
        // Recomputed per hover: the reply may still be streaming in.
        const card = extractCard(el)
        tipTitle.textContent = card.title.length > 0 ? card.title : '(空消息)'
        tipBody.textContent = card.reply
        tipTime.textContent = card.time
        tooltip.dataset.show = 'true'
        const markRect = marker.getBoundingClientRect()
        tooltip.style.left = `${String(Math.round(markRect.right + 14))}px`
        // Center the card on the tick (the Codex look), clamped into view.
        const h = tooltip.offsetHeight
        const top = Math.round(markRect.top + markRect.height / 2 - h / 2)
        tooltip.style.top = `${String(Math.min(Math.max(8, top), window.innerHeight - h - 8))}px`
      })
      marker.addEventListener('mouseleave', () => {
        rippleClear()
        tooltip.dataset.show = 'false'
      })
      marker.addEventListener('click', () => {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' })
      })
      rail.appendChild(marker)
      entries.push({ el, marker })
    }
    positionMarkers()
  }

  /** Re-derive the rail box from the scrollport and lay markers proportionally. */
  function positionMarkers(): void {
    if (scroller === null || entries.length === 0) return
    const scrollH = scroller.scrollHeight
    if (scrollH <= 0) return
    const box = scroller.getBoundingClientRect()
    if (box.height <= 0) return

    // The rail hugs the scrollport's left edge — never the window's (sidebar).
    rail.style.left = `${String(Math.round(box.left + 2))}px`
    rail.style.top = `${String(Math.round(box.top))}px`
    rail.style.height = `${String(Math.round(box.height))}px`

    const bandH = Math.max(0, box.height - BAND_INSET * 2)
    const viewTop = scroller.scrollTop
    const viewBottom = viewTop + scroller.clientHeight

    // Codex-style stack: tight pitch, anchored on the band's vertical CENTER
    // and growing outward both ways as turns accumulate.
    const step = entries.length > 1 ? Math.min(STEP, bandH / (entries.length - 1)) : 0
    const clusterH = step * (entries.length - 1)
    const startY = BAND_INSET + Math.max(0, (bandH - clusterH) / 2)
    // Single current turn: the LAST one whose top has crossed a FIXED reading
    // line near the viewport top. A viewport-relative line (40%) made the
    // highlight depend on window height — tall windows saw turn 2 selected
    // while pinned at the very top. Scrolled to the bottom, the last turn wins.
    const readingLine = viewTop + 80
    let current = 0
    for (let i = 0; i < entries.length; i++) {
      const r = entries[i].el.getBoundingClientRect()
      if (r.top - box.top + scroller.scrollTop <= readingLine) current = i
    }
    if (viewBottom >= scrollH - 2) current = entries.length - 1
    for (let i = 0; i < entries.length; i++) {
      entries[i].marker.style.top = `${String(Math.round(startY + i * step))}px`
      entries[i].marker.dataset.active = String(i === current)
    }
  }

  const observer = new MutationObserver((mutations) => {
    // Our own marker/tooltip writes land in document.body too — reacting to
    // them re-runs rebuild forever (the flicker loop). Only foreign changes count.
    let foreign = false
    for (const m of mutations) {
      if (!rail.contains(m.target) && !tooltip.contains(m.target)) { foreign = true; break }
    }
    if (!foreign) return
    if (debounceTimer !== undefined) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(rebuild, DEBOUNCE_MS)
    settleSoon()
  })
  observer.observe(document.body, { childList: true, subtree: true })
  window.addEventListener('resize', onScroll)

  // Defer the first build until DSH mounts its conversation view.
  const initTimer = setTimeout(rebuild, 500)

  return () => {
    clearTimeout(initTimer)
    if (debounceTimer !== undefined) clearTimeout(debounceTimer)
    if (settleTimer !== undefined) clearTimeout(settleTimer)
    if (rafId !== undefined) cancelAnimationFrame(rafId)
    observer.disconnect()
    resizeWatch?.disconnect()
    window.removeEventListener('resize', onScroll)
    scroller?.removeEventListener('scroll', onScroll)
    for (const e of entries) e.marker.remove()
    entries = []
    rail.remove()
    tooltip.remove()
    styleEl?.remove()
  }
}
