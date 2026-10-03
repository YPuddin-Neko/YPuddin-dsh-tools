/** Semantic icon hooks for native menus whose shared CSS classes carry no identity. */
const ICON_ATTR = 'data-yp-sv-icon'
const PRESET_ATTR = 'data-yp-sv-preset'
const PRESET_ROW = "button[role='menuitem']:has([class*='_itemName']):has([class*='_itemDesc'])"
const PRESET_SEAT = "button[aria-haspopup='menu']:has(> svg[class*='_seatIcon']):has(> [class*='_seatLabel'])"
const PRESET_LABEL = "[data-slot='conversation.session.header.actions'] > span[class*='_label'][title]:has(> svg[class*='_icon'])"
const PERMISSION_SEAT = "button[aria-label^='访问模式，当前：'], button[aria-label^='Access mode, current:']"

const PERMISSIONS: Record<string, string> = {
  '仅可查看': 'perm-view', 'read only': 'perm-view',
  '工作区内修改': 'perm-write', 'workspace write': 'perm-write',
  '完全权限': 'perm-full', 'full access': 'perm-full',
  'auto review': 'perm-auto',
}
const PRESETS: Record<string, string> = {
  '标准模式': 'deco-junimo', 'standard mode': 'deco-junimo',
  'ptc 模式': 'deco-gear', 'ptc mode': 'deco-gear',
  '轻量模式': 'preset-lite', 'lite mode': 'preset-lite',
  '极简模式': 'deco-chest', 'minimal mode': 'deco-chest',
  '创造模式': 'deco-command', 'creator mode': 'deco-command',
}
const normalized = (value: string | null | undefined): string => value?.trim().toLowerCase() ?? ''

/** Only mark recognized controls; unknown menus keep their original glyphs. */
export function installStardewIcons(): () => void {
  const marked = new Set<Element>()
  const scan = (): void => {
    const next = new Set<Element>()
    const setIcon = (el: Element, icon: string, preset = false): void => {
      next.add(el)
      if (el.getAttribute(ICON_ATTR) !== icon) el.setAttribute(ICON_ATTR, icon)
      if (preset && !el.hasAttribute(PRESET_ATTR)) el.setAttribute(PRESET_ATTR, '')
    }
    for (const row of document.querySelectorAll(PRESET_ROW)) {
      const name = normalized(row.querySelector("[class*='_itemName']")?.textContent)
      if (PRESETS[name] !== undefined) setIcon(row, PRESETS[name], true)
    }
    for (const seat of document.querySelectorAll(PRESET_SEAT)) {
      const name = normalized(seat.querySelector("[class*='_seatLabel']")?.textContent)
      if (PRESETS[name] !== undefined) setIcon(seat, PRESETS[name], true)
    }
    for (const label of document.querySelectorAll(PRESET_LABEL)) {
      const icon = PRESETS[normalized(label.textContent)]
      if (icon !== undefined) setIcon(label, icon)
    }
    for (const button of document.querySelectorAll("[data-team-action] > button[aria-haspopup='dialog']")) {
      setIcon(button, 'deco-team')
    }
    for (const seat of document.querySelectorAll(PERMISSION_SEAT)) {
      const icon = PERMISSIONS[normalized(seat.querySelector("[class*='_triggerLabel']")?.textContent)]
      const glyph = seat.querySelector("[class*='_triggerIcon']")
      if (icon !== undefined) setIcon(glyph ?? seat, icon)
    }
    for (const row of document.querySelectorAll("[role='menuitem']:has([class*='_itemLabel'])")) {
      const label = row.querySelector("[class*='_optionLabelText']") ?? row.querySelector("[class*='_itemLabel']")
      const icon = PERMISSIONS[normalized(label?.textContent)]
      const glyph = row.querySelector("[class*='_itemIcon']")
      if (icon !== undefined) setIcon(glyph ?? row, icon)
    }
    for (const menu of document.querySelectorAll("[role='menu']")) {
      const rows = Array.from(menu.querySelectorAll("[role='menuitem']"))
      const add = rows.find(row => ['添加工作区', 'add workspace'].includes(
        normalized(row.querySelector("[class*='_itemLabel']")?.textContent).replace(/[.…]+$/, ''),
      ))
      if (add === undefined) continue
      for (const row of rows) {
        const glyph = row.querySelector("[class*='_itemIcon']")
        if (glyph !== null) setIcon(glyph, row === add ? 'deco-plus' : 'deco-chest')
      }
    }
    for (const el of marked) {
      if (next.has(el)) continue
      el.removeAttribute(ICON_ATTR)
      el.removeAttribute(PRESET_ATTR)
      marked.delete(el)
    }
    for (const el of next) marked.add(el)
  }
  // Our own attributes are not observed. Text/child changes cover portalled
  // menus, locale changes and selected-preset updates without changing React nodes.
  const observer = new MutationObserver(scan)
  observer.observe(document.body, { childList: true, subtree: true, characterData: true,
    attributes: true, attributeFilter: ['aria-label'] })
  scan()
  return () => {
    observer.disconnect()
    for (const el of marked) {
      el.removeAttribute(ICON_ATTR)
      el.removeAttribute(PRESET_ATTR)
    }
    marked.clear()
  }
}
