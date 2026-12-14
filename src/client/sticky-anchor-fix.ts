/**
 * Composer sticky-anchor positioning guard.
 *
 * In DSH 0.2.2+, `.composerSeat` is `position: sticky; bottom: 0` inside the
 * scrolling message viewport (`.scrollBody`). Portaled popovers anchored to
 * controls inside `.composerSeat` (`StatsPills`, `ContextMeter`, `Menu`,
 * `ModelSelect`) rely on CSS Anchor Positioning (`position-anchor: --dsh-*`).
 * In Chromium/Electron, when streaming messages grow `.viewArea` and advance
 * `.scrollBody.scrollTop`, Blink's `AnchorPositionScrollData` subtracts the
 * scroll delta from those `position: fixed` popovers even though the sticky
 * anchor itself stayed pinned at the bottom — making the dialogs drift upward
 * with the messages.
 *
 * This module detects `document.body`-portaled popovers whose CSS anchor lives
 * inside `[class*="_composerSeat"]`, disables Blink's broken anchor scroll
 * compensation on them, and pins them directly to the anchor's live viewport
 * rect (`getBoundingClientRect()`). Popovers anchored inside the scrolling
 * message stream (such as per-turn `TurnUsagePanel`) are left completely
 * untouched so they continue scrolling with their message row.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/sticky-anchor-fix
 */

const MANAGED_ATTR = 'data-yp-sticky-anchored'
const VIEWPORT_MARGIN = 12

interface TrackedPortal {
  el: HTMLElement
  anchor: HTMLElement
  seat: HTMLElement
  scrollBody: HTMLElement | null
  side: 'top' | 'bottom' | 'right'
  alignEnd: boolean
  gap: number
  matchAnchorWidth: boolean
  cssMaxHeight: number | null
  resizeObserver?: ResizeObserver
  rafId: number
  prevStyle: {
    positionAnchor: string
    positionArea: string
    positionTryFallbacks: string
    top: string
    bottom: string
    left: string
    right: string
    margin: string
    maxHeight: string
    minWidth: string
  }
  onScroll: () => void
  onWindowResize: () => void
}

function readOverlayTop(): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--dsh-frame-overlay-top')
  const parsed = Number.parseFloat(raw)
  if (Number.isFinite(parsed) && parsed > 0) return Math.max(VIEWPORT_MARGIN, Math.ceil(parsed))
  const chrome = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dsh-frame-chrome-top'))
  if (Number.isFinite(chrome) && chrome > 0) return Math.max(VIEWPORT_MARGIN, Math.ceil(chrome + 20))
  return VIEWPORT_MARGIN
}

function readCustomAnchorName(el: HTMLElement): string | null {
  const inline = el.style.getPropertyValue('position-anchor').trim()
  if (inline.startsWith('--')) return inline
  const computed = getComputedStyle(el).getPropertyValue('position-anchor').trim()
  if (computed.startsWith('--')) return computed
  return null
}

function findComposerAnchor(anchorName: string): { anchor: HTMLElement; seat: HTMLElement } | null {
  const seats = document.querySelectorAll<HTMLElement>('[class*="_composerSeat"]')
  for (const seat of seats) {
    const candidates = seat.querySelectorAll<HTMLElement>('[style*="anchor"]')
    for (const candidate of candidates) {
      if (candidate.style.getPropertyValue('anchor-name').trim() === anchorName) {
        return { anchor: candidate, seat }
      }
      if (getComputedStyle(candidate).getPropertyValue('anchor-name').trim() === anchorName) {
        return { anchor: candidate, seat }
      }
    }
  }
  return null
}

function setStyleIfChanged(el: HTMLElement, prop: string, value: string): void {
  if (el.style.getPropertyValue(prop) !== value) {
    el.style.setProperty(prop, value)
  }
}

/** Compute fixed viewport placement for a composer-anchored portal without Blink scroll drift. */
export function computeStickyPortalPlacement(params: {
  anchor: { top: number; bottom: number; left: number; right: number; width: number }
  panel: { width: number; height: number }
  viewport: { width: number; height: number; topBound: number }
  side: 'top' | 'bottom' | 'right'
  alignEnd: boolean
  gap: number
  cssMaxHeight: number | null
}): { top: string; bottom: string; left: string; maxHeight: string } {
  const { anchor, panel, viewport, side, alignEnd, gap, cssMaxHeight } = params
  const vw = viewport.width
  const vh = viewport.height
  const topBound = Math.max(VIEWPORT_MARGIN, viewport.topBound)
  const cap = (available: number): number => {
    const floor = Math.max(120, Math.floor(available))
    return cssMaxHeight !== null && Number.isFinite(cssMaxHeight) && cssMaxHeight > 0
      ? Math.min(floor, Math.floor(cssMaxHeight))
      : floor
  }

  if (side === 'right') {
    const roomRight = vw - VIEWPORT_MARGIN - (anchor.right + gap)
    const desiredLeft = roomRight >= panel.width
      ? anchor.right + gap
      : anchor.left - gap - panel.width
    const left = Math.round(Math.max(VIEWPORT_MARGIN, Math.min(desiredLeft, vw - VIEWPORT_MARGIN - panel.width)))
    const top = Math.round(Math.max(topBound, Math.min(anchor.top, vh - VIEWPORT_MARGIN - panel.height)))
    const maxHeight = cap(vh - top - VIEWPORT_MARGIN)
    return { top: `${String(top)}px`, bottom: 'auto', left: `${String(left)}px`, maxHeight: `${String(maxHeight)}px` }
  }

  const availAbove = Math.floor(anchor.top - gap - topBound)
  const availBelow = Math.floor(vh - VIEWPORT_MARGIN - (anchor.bottom + gap))
  const placeAbove = side === 'top'
    ? (availAbove >= panel.height || availAbove >= availBelow)
    : (availBelow < panel.height && availAbove > availBelow)

  const desiredLeft = alignEnd ? anchor.right - panel.width : anchor.left
  const left = Math.round(Math.max(VIEWPORT_MARGIN, Math.min(desiredLeft, vw - VIEWPORT_MARGIN - panel.width)))

  if (placeAbove) {
    const bottom = Math.max(VIEWPORT_MARGIN, Math.round(vh - anchor.top + gap))
    const maxHeight = cap(vh - bottom - topBound)
    return { top: 'auto', bottom: `${String(bottom)}px`, left: `${String(left)}px`, maxHeight: `${String(maxHeight)}px` }
  }
  const top = Math.max(topBound, Math.round(anchor.bottom + gap))
  const maxHeight = cap(vh - top - VIEWPORT_MARGIN)
  return { top: `${String(top)}px`, bottom: 'auto', left: `${String(left)}px`, maxHeight: `${String(maxHeight)}px` }
}

/**
 * Watch `document.body` portals and neutralize Blink's sticky-anchor scroll drift
 * for popovers anchored inside `[class*="_composerSeat"]`.
 */
export function installStickyAnchorFix(): () => void {
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return () => {}
  const tracked = new Map<HTMLElement, TrackedPortal>()

  const reposition = (item: TrackedPortal): void => {
    const { el, anchor } = item
    if (!el.isConnected || !anchor.isConnected) return
    const rect = anchor.getBoundingClientRect()
    if (rect.width <= 0 && rect.height <= 0) return

    const vw = window.innerWidth
    const vh = window.innerHeight
    const topBound = readOverlayTop()

    if (item.matchAnchorWidth) {
      setStyleIfChanged(el, 'min-width', `${String(Math.round(Math.min(rect.width, vw - VIEWPORT_MARGIN * 2)))}px`)
    }
    setStyleIfChanged(el, 'right', 'auto')

    const panelWidth = Math.max(el.offsetWidth, Math.ceil(el.getBoundingClientRect().width))
    const panelHeight = Math.max(el.offsetHeight, Math.ceil(el.getBoundingClientRect().height))
    const placed = computeStickyPortalPlacement({
      anchor: { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, width: rect.width },
      panel: { width: panelWidth, height: panelHeight },
      viewport: { width: vw, height: vh, topBound },
      side: item.side,
      alignEnd: item.alignEnd,
      gap: item.gap,
      cssMaxHeight: item.cssMaxHeight,
    })
    setStyleIfChanged(el, 'top', placed.top)
    setStyleIfChanged(el, 'bottom', placed.bottom)
    setStyleIfChanged(el, 'left', placed.left)
    setStyleIfChanged(el, 'max-height', placed.maxHeight)
  }

  const scheduleReposition = (item: TrackedPortal): void => {
    if (item.rafId !== 0) return
    item.rafId = requestAnimationFrame(() => {
      item.rafId = 0
      reposition(item)
    })
  }

  const detach = (el: HTMLElement, restoreInline: boolean): void => {
    const item = tracked.get(el)
    if (item === undefined) return
    tracked.delete(el)
    if (item.rafId !== 0) cancelAnimationFrame(item.rafId)
    item.resizeObserver?.disconnect()
    item.scrollBody?.removeEventListener('scroll', item.onScroll)
    window.removeEventListener('resize', item.onWindowResize)
    if (restoreInline && el.isConnected) {
      el.removeAttribute(MANAGED_ATTR)
      const prev = item.prevStyle
      const restore = (prop: string, val: string): void => {
        if (val.length > 0) el.style.setProperty(prop, val)
        else el.style.removeProperty(prop)
      }
      restore('position-anchor', prev.positionAnchor)
      restore('position-area', prev.positionArea)
      restore('position-try-fallbacks', prev.positionTryFallbacks)
      restore('top', prev.top)
      restore('bottom', prev.bottom)
      restore('left', prev.left)
      restore('right', prev.right)
      restore('margin', prev.margin)
      restore('max-height', prev.maxHeight)
      restore('min-width', prev.minWidth)
    }
  }

  const inspectPortal = (node: Node): void => {
    if (!(node instanceof HTMLElement)) return
    if (tracked.has(node) || node.getAttribute('aria-hidden') === 'true') return
    const cs = getComputedStyle(node)
    if (cs.position !== 'fixed') return
    const anchorName = readCustomAnchorName(node)
    if (anchorName === null) return
    const hit = findComposerAnchor(anchorName)
    if (hit === null) return

    const sideAttr = node.getAttribute('data-anchor-side')
    const side: 'top' | 'bottom' | 'right' = sideAttr === 'right'
      ? 'right'
      : sideAttr === 'top' || (sideAttr === null && cs.alignSelf.includes('end'))
        ? 'top'
        : 'bottom'
    const alignEnd = node.getAttribute('data-anchor-align') === 'end' || cs.justifySelf.includes('end')
    const gap = node.getAttribute('role') === 'menu' && !anchorName.startsWith('--dsh-model-') ? 4 : 8
    const matchAnchorWidth = node.hasAttribute('data-match-anchor-width')
    const parsedMaxH = Number.parseFloat(cs.maxHeight)
    const cssMaxHeight = Number.isFinite(parsedMaxH) && parsedMaxH > 0 ? parsedMaxH : null

    const prevStyle = {
      positionAnchor: node.style.getPropertyValue('position-anchor'),
      positionArea: node.style.getPropertyValue('position-area'),
      positionTryFallbacks: node.style.getPropertyValue('position-try-fallbacks'),
      top: node.style.getPropertyValue('top'),
      bottom: node.style.getPropertyValue('bottom'),
      left: node.style.getPropertyValue('left'),
      right: node.style.getPropertyValue('right'),
      margin: node.style.getPropertyValue('margin'),
      maxHeight: node.style.getPropertyValue('max-height'),
      minWidth: node.style.getPropertyValue('min-width'),
    }

    node.setAttribute(MANAGED_ATTR, 'true')
    // Disable Blink's AnchorPositionScrollData so sticky-composer scroll deltas cannot shift the fixed layer.
    node.style.setProperty('position-anchor', 'none')
    node.style.setProperty('position-area', 'none')
    node.style.setProperty('position-try-fallbacks', 'none')
    node.style.setProperty('margin', '0')
    node.style.setProperty('right', 'auto')

    const scrollBody = hit.seat.closest<HTMLElement>('[class*="_scrollBody"]')
    const item: TrackedPortal = {
      el: node,
      anchor: hit.anchor,
      seat: hit.seat,
      scrollBody,
      side,
      alignEnd,
      gap,
      matchAnchorWidth,
      cssMaxHeight,
      rafId: 0,
      prevStyle,
      onScroll: () => { scheduleReposition(item) },
      onWindowResize: () => { scheduleReposition(item) },
    }
    tracked.set(node, item)

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => { scheduleReposition(item) })
      ro.observe(hit.anchor)
      ro.observe(hit.seat)
      ro.observe(node)
      ro.observe(document.documentElement)
      item.resizeObserver = ro
    }
    scrollBody?.addEventListener('scroll', item.onScroll, { passive: true })
    window.addEventListener('resize', item.onWindowResize)

    reposition(item)
    // One catch-up frame after React/fonts finish measuring the newly mounted portal.
    scheduleReposition(item)
  }

  const portalWrappers = new Map<HTMLElement, MutationObserver>()

  const unwatchWrapper = (wrapper: HTMLElement): void => {
    const sub = portalWrappers.get(wrapper)
    if (sub === undefined) return
    sub.disconnect()
    portalWrappers.delete(wrapper)
    for (const child of Array.from(wrapper.children)) {
      if (child instanceof HTMLElement) detach(child, false)
    }
  }

  const handleBodyNode = (node: Node): void => {
    if (!(node instanceof HTMLElement)) return
    // DSH 0.3.0+ wraps DocumentPortal content in `<div data-document-portal style="display:contents">`,
    // appending the empty wrapper to document.body before createPortal inserts the fixed dialog inside it.
    if (node.hasAttribute('data-document-portal')) {
      if (!portalWrappers.has(node)) {
        const sub = new MutationObserver((records) => {
          for (const record of records) {
            for (const removed of Array.from(record.removedNodes)) {
              if (removed instanceof HTMLElement) detach(removed, false)
            }
            for (const added of Array.from(record.addedNodes)) {
              inspectPortal(added)
            }
          }
        })
        sub.observe(node, { childList: true })
        portalWrappers.set(node, sub)
      }
      for (const child of Array.from(node.children)) inspectPortal(child)
      return
    }
    inspectPortal(node)
  }

  for (const child of Array.from(document.body.children)) handleBodyNode(child)

  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const removed of Array.from(record.removedNodes)) {
        if (removed instanceof HTMLElement) {
          unwatchWrapper(removed)
          detach(removed, false)
        }
      }
      for (const added of Array.from(record.addedNodes)) {
        handleBodyNode(added)
      }
    }
  })
  observer.observe(document.body, { childList: true })

  return () => {
    observer.disconnect()
    for (const sub of portalWrappers.values()) sub.disconnect()
    portalWrappers.clear()
    for (const el of Array.from(tracked.keys())) detach(el, true)
  }
}
