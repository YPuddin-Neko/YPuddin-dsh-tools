/** Semantic icon hooks for native menus whose shared CSS classes carry no identity. */
const ICON_ATTR = 'data-yp-sv-icon'
const PRESET_ATTR = 'data-yp-sv-preset'
const PRESET_ROW = "button[role='menuitem']:has([class*='_itemName']):has([class*='_itemDesc'])"
const PRESET_SEAT = "button[aria-haspopup='menu']:has(> svg[class*='_seatIcon']):has(> [class*='_seatLabel'])"
const PRESET_LABEL = "[data-slot='conversation.session.header.actions'] span[class*='_label'][title]:has(> svg[class*='_icon'])"
const PERMISSION_SEAT = "button[aria-label^='访问模式，当前：'], button[aria-label^='Access mode, current:']"

const PERMISSIONS: Record<string, string> = {
  '仅可查看': 'perm-view', 'read only': 'perm-view',
  '工作区内修改': 'perm-write', 'workspace write': 'perm-write',
  '完全权限': 'perm-full', 'full access': 'perm-full',
  '自动审查': 'perm-auto', 'auto review': 'perm-auto',
}
const PRESETS: Record<string, string> = {
  '标准模式': 'deco-junimo', 'standard mode': 'deco-junimo',
  '聊天模式': 'deco-mail', 'chat mode': 'deco-mail',
  'ptc 模式': 'deco-gear', 'ptc mode': 'deco-gear',
  '轻量模式': 'preset-lite', 'lite mode': 'preset-lite',
  '极简模式': 'deco-chest', 'minimal mode': 'deco-chest',
  '创造模式': 'deco-command', 'creator mode': 'deco-command',
}
const MENU_ACTIONS: Record<string, string> = {
  '设置': 'deco-gear', 'settings': 'deco-gear',
  '意见反馈': 'deco-mail', 'feedback': 'deco-mail', '反馈': 'deco-mail',
  '联系我们': 'deco-mail', 'contact us': 'deco-mail',
  '登录': 'deco-star', 'sign in': 'deco-star',
  '退出登录': 'deco-stop', 'sign out': 'deco-stop',
  '浏览更多插件': 'deco-command', 'browse other plugins': 'deco-command',
  '创建你的插件': 'deco-plus', 'create your plugin': 'deco-plus',
  '插件': 'deco-command', 'plugins': 'deco-command',
  '自动化任务': 'deco-coffee', 'automation tasks': 'deco-coffee',
  '在会话中创建': 'deco-mail', 'create in a session': 'deco-mail',
  '手动创建': 'deco-hammer', 'create manually': 'deco-hammer',
  '代码评审': 'deco-search', 'code review': 'deco-search',
  '连接器': 'deco-mail', 'connectors': 'deco-mail',
  '安装第三方插件': 'deco-attach', 'install a third-party plugin': 'deco-attach',
  '让 agent 创建插件': 'deco-hammer', 'let the agent create a plugin': 'deco-hammer',
  '复制 session id': 'deco-attach', 'copy session id': 'deco-attach',
  '复制会话为 markdown': 'deco-attach', 'copy conversation as markdown': 'deco-attach',
  '下载 session 日志': 'deco-chest', 'download session log': 'deco-chest',
  '在应用中打开': 'deco-chest-open', 'open in app': 'deco-chest-open',
  '复制文件路径': 'deco-attach', 'copy file path': 'deco-attach',
  '复制文件夹路径': 'deco-attach', 'copy folder path': 'deco-attach',
  '重命名': 'deco-hammer', 'rename': 'deco-hammer',
  '编辑': 'deco-hammer', 'edit': 'deco-hammer',
  '分叉会话': 'deco-plus', 'fork session': 'deco-plus',
  '标为未读': 'deco-mail', 'mark as unread': 'deco-mail',
  '标为已读': 'deco-command', 'mark as read': 'deco-command',
  '归档会话': 'deco-chest', 'archive session': 'deco-chest',
  '取消归档': 'deco-chest-open', 'unarchive': 'deco-chest-open', 'unarchive session': 'deco-chest-open',
  '置顶会话': 'deco-star', 'pin session': 'deco-star',
  '取消置顶': 'deco-star', 'unpin': 'deco-star', 'unpin session': 'deco-star',
  '删除工作区': 'deco-stop', 'delete workspace': 'deco-stop',
  '删除任务': 'deco-stop', 'delete task': 'deco-stop',
  '删除': 'deco-stop', 'delete': 'deco-stop',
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
    for (const button of document.querySelectorAll("[data-team-action] > button[aria-haspopup='dialog'], [data-subagent-action] > button[aria-haspopup='dialog']:not([class*='_switcherTrigger'])")) {
      setIcon(button, 'deco-team')
    }
    for (const glyph of document.querySelectorAll("button:is([aria-label='自动化任务'], [aria-label='Automation tasks']) [class*='_panelGlyph']")) {
      setIcon(glyph, 'deco-coffee')
    }
    for (const glyph of document.querySelectorAll("button:is([aria-label='代码评审'], [aria-label='Code review']) [class*='_panelGlyph']")) {
      setIcon(glyph, 'deco-search')
    }
    for (const glyph of document.querySelectorAll("button:is([aria-label='连接器'], [aria-label='Connectors']) [class*='_panelGlyph']")) {
      setIcon(glyph, 'deco-mail')
    }
    for (const glyph of document.querySelectorAll("button[class*='_panelRow']:is([aria-label='更多'], [aria-label='More']) [class*='_panelGlyph']")) {
      setIcon(glyph, 'deco-nav-7')
    }
    for (const button of document.querySelectorAll("[data-slot='conversation.session.header.actions'] button:has([data-job-count])")) {
      const slot = button.querySelector("[class*='_activitySlot']")
      if (slot !== null) setIcon(slot, 'deco-hammer')
    }
    for (const control of document.querySelectorAll('[data-schedule-reminder-entry], [data-session-schedule-mark]')) {
      setIcon(control, 'deco-coffee')
    }
    for (const anchor of document.querySelectorAll('[data-composer-stat]')) {
      const pill = anchor.firstElementChild
      const stat = anchor.getAttribute('data-composer-stat')
      if (pill !== null && (stat === 'activity' || stat === 'usage')) setIcon(pill, stat === 'activity' ? 'deco-coffee' : 'deco-tokens')
    }
    for (const seat of document.querySelectorAll(PERMISSION_SEAT)) {
      const icon = PERMISSIONS[normalized(seat.querySelector("[class*='_triggerLabel']")?.textContent)]
      const glyph = seat.querySelector("[class*='_triggerIcon']")
      if (icon !== undefined) setIcon(glyph ?? seat, icon)
    }
    for (const row of document.querySelectorAll("[role='menuitem']:has([class*='_itemLabel'])")) {
      const label = row.querySelector("[class*='_optionLabelText']")
        ?? row.querySelector("[class*='_entryTitle']")
        ?? row.querySelector("[class*='_itemLabel']")
      const icon = PERMISSIONS[normalized(label?.textContent)]
        ?? MENU_ACTIONS[normalized(label?.textContent)]
        ?? MENU_ACTIONS[normalized(label?.firstElementChild?.firstElementChild?.textContent)]
      const glyph = row.querySelector("[class*='_itemIcon']")
      if (icon !== undefined && glyph !== null) setIcon(glyph, icon)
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
  let raf = 0
  const schedule = (records: MutationRecord[]): void => {
    // Ignore high-frequency streaming text/node churn inside chat messages;
    // Stardew icons only target sidebar chrome, menus, dialogs, and controls.
    let relevant = false
    for (const r of records) {
      const el = r.target.nodeType === 1 ? r.target as Element : r.target.parentElement
      if (el === null || el.closest("[data-slot='conversation.chat.flow']") === null) {
        relevant = true
        break
      }
    }
    if (!relevant || raf !== 0) return
    raf = requestAnimationFrame(() => {
      raf = 0
      scan()
    })
  }
  // Our own attributes are not observed. Text/child changes cover portalled
  // menus, locale changes and selected-preset updates without changing React nodes.
  const observer = new MutationObserver(schedule)
  observer.observe(document.body, { childList: true, subtree: true, characterData: true,
    attributes: true, attributeFilter: ['aria-label'] })
  scan()
  return () => {
    if (raf !== 0) { cancelAnimationFrame(raf); raf = 0 }
    observer.disconnect()
    for (const el of marked) {
      el.removeAttribute(ICON_ATTR)
      el.removeAttribute(PRESET_ATTR)
    }
    marked.clear()
  }
}
