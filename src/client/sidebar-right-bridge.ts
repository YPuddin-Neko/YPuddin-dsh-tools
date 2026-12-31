/**
 * DSH 0.3.0+ 原生右侧边栏融合桥接 — 优先保留原生 `ui-sidebar-right` 的
 * 文件树、多格式文档预览、真终端、改动审查、子智能体分栏与右上角原生按钮，
 * 把本插件独有的三项能力以一等原生 Tab 与工具栏动作无缝接入：
 *  1. `yp-browser`（「无头浏览器」Tab）：共享宿主机 Chrome 登录态，支持 Web/Desktop 与 Agent 联动；
 *  2. `yp-git`（「Git 工作区」Tab）：工作树暂存/提交/差异对比 + 提交图谱，接管顶部改动提示牌跳转；
 *  3. `yp-editor`（「编辑文件」Tab）+ 原生文档预览页顶栏「编辑」按钮：给只读预览补齐原子保存编辑能力。
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/sidebar-right-bridge
 */

import { createElement as h, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  ISidebarRight, SidebarRightNavigator, SidebarRightTabDefinition, UseSidebarRightTabInfo,
} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { RemoteAccessStore, Slots } from './store.ts'
import { installTerminalFont } from './terminal-font.ts'
import { buildGitPanel } from './workbench-git.ts'
import { buildWebPanel } from './workbench-web.ts'
import { WB_OPEN_PAGE_EVENT, ensureWorkbenchStyles } from './workbench.ts'

const WORKBENCH_ROUTE = '/ypuddin/workbench'
const BROWSER_TAB_ID = '@ypuddin-neko/ypuddin-dsh-tools/browser'
const GIT_TAB_ID = '@ypuddin-neko/ypuddin-dsh-tools/git'
const EDITOR_TAB_ID = '@ypuddin-neko/ypuddin-dsh-tools/editor'

const BRIDGE_STYLE_ID = 'ypuddin-sidebar-right-bridge-style'
const BRIDGE_CSS = `
.yp-sr-host {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  width: 100%;
  color: var(--dsw-alias-label-primary, #1f2329);
  font-size: 13px;
}
.yp-sr-host > .yp-wb-gitpanel,
.yp-sr-host > .yp-wb-webpanel {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.yp-sr-doc-edit {
  appearance: none;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.24));
  background: transparent;
  color: var(--dsw-alias-label-secondary, #5a5f66);
  border-radius: 6px;
  padding: 2px 8px;
  height: 24px;
  font: inherit;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.yp-sr-doc-edit:hover {
  color: var(--dsw-alias-label-primary, #1f2329);
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.1));
}
.yp-sr-ed-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.16));
  flex: none;
}
.yp-sr-ed-path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary, #5a5f66);
}
.yp-sr-ed-area {
  flex: 1;
  min-height: 0;
  width: 100%;
  box-sizing: border-box;
  border: none;
  outline: none;
  resize: none;
  padding: 12px 14px;
  background: var(--dsw-alias-bg-layer-1, transparent);
  color: var(--dsw-alias-label-primary, #1f2329);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12.5px;
  line-height: 1.55;
  tab-size: 2;
}
`

interface SidebarRightTabsLike {
  register(definition: SidebarRightTabDefinition): () => void
}

type SidebarRightControllerLike = Pick<ISidebarRight, 'openTab'> & Pick<SidebarRightNavigator, 'openResourceIn'>

interface TabSlotProps {
  sessionId: SessionId
  useTabInfo: UseSidebarRightTabInfo
}

function BrowserGuideIcon(): ReactNode {
  return h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
    h('circle', { cx: 8, cy: 8, r: 5.8, stroke: 'currentColor', strokeWidth: 1.35 }),
    h('ellipse', { cx: 8, cy: 8, rx: 2.7, ry: 5.8, stroke: 'currentColor', strokeWidth: 1.2 }),
    h('path', { d: 'M2.4 8h11.2', stroke: 'currentColor', strokeWidth: 1.2 }))
}

function GitGuideIcon(): ReactNode {
  return h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
    h('circle', { cx: 4.5, cy: 3.5, r: 1.6, stroke: 'currentColor', strokeWidth: 1.3 }),
    h('circle', { cx: 4.5, cy: 12.5, r: 1.6, stroke: 'currentColor', strokeWidth: 1.3 }),
    h('circle', { cx: 11.5, cy: 6.5, r: 1.6, stroke: 'currentColor', strokeWidth: 1.3 }),
    h('path', { d: 'M4.5 5.1v5.8M11.5 8.1c0 2.2-2.1 2.9-7 2.9', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }))
}

function relFromAbsolute(absPath: string, cwd: string): string | undefined {
  const normAbs = absPath.replace(/\\/g, '/')
  const normCwd = cwd.replace(/\\/g, '/').replace(/\/+$/, '')
  if (normAbs === normCwd) return undefined
  if (normAbs.startsWith(`${normCwd}/`)) return normAbs.slice(normCwd.length + 1)
  return undefined
}

function NativeBrowserTabBody(props: TabSlotProps): ReactNode {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const panelRef = useRef<ReturnType<typeof buildWebPanel> | undefined>(undefined)
  const { visible } = props.useTabInfo().tab

  useEffect(() => {
    const host = hostRef.current
    if (host === null) return
    const panel = buildWebPanel()
    panelRef.current = panel
    host.appendChild(panel.el)
    panel.setActive(true)
    return () => {
      panel.setActive(false)
      panel.dispose()
      panel.el.remove()
      panelRef.current = undefined
    }
  }, [])

  useEffect(() => {
    panelRef.current?.setActive(visible)
  }, [visible])

  return h('div', { className: 'yp-sr-host', 'data-yp-native-tab': 'browser', ref: hostRef })
}

function NativeGitTabBody(props: TabSlotProps & { getDirectory: () => string | undefined }): ReactNode {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const panelRef = useRef<ReturnType<typeof buildGitPanel> | undefined>(undefined)
  const [status, setStatus] = useState<{ text: string; kind: 'info' | 'error' } | undefined>(undefined)
  const { visible, navigation: { revision } } = props.useTabInfo().tab

  useEffect(() => {
    const host = hostRef.current
    if (host === null) return
    const panel = buildGitPanel({
      getSessionId: () => props.sessionId,
      getDirectory: props.getDirectory,
      setStatus: (text, kind) => { setStatus(text ? { text, kind: kind ?? 'info' } : undefined) },
    })
    panelRef.current = panel
    host.appendChild(panel.el)
    panel.refresh()
    return () => {
      panel.dispose()
      panel.el.remove()
      panelRef.current = undefined
    }
  }, [props.sessionId, props.getDirectory])

  useEffect(() => {
    if (visible) panelRef.current?.refresh()
  }, [visible, revision])

  return h('div', { className: 'yp-sr-host', 'data-yp-native-tab': 'git' },
    h('div', { style: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }, ref: hostRef }),
    status !== undefined ? h('p', { className: 'yp-wb-status', 'data-kind': status.kind }, status.text) : null)
}

// DSH restores a tab's resource address after reload, but not navigation.params.
function editorPrefix(sessionId: SessionId): string {
  return `dsh-resource://yp-editor/root/${encodeURIComponent(sessionId)}/`
}

function NativeEditorTabBody(props: TabSlotProps): ReactNode {
  const { address } = props.useTabInfo().tab.navigation
  const prefix = editorPrefix(props.sessionId)
  const [encodedRoot, ...segments] = address.startsWith(prefix) ? address.slice(prefix.length).split('/') : []
  const expectedRoot = decodeURIComponent(encodedRoot ?? '')
  const rel = segments.map(decodeURIComponent).join('/')
  const [content, setContent] = useState('')
  const [savedContent, setSavedContent] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState<{ text: string; kind: 'info' | 'error' } | undefined>(undefined)

  const loadSeqRef = useRef(0)

  const load = useCallback(async () => {
    if (!rel) return
    const seq = ++loadSeqRef.current
    setLoading(true)
    setStatus(undefined)
    try {
      const res = await fetch(WORKBENCH_ROUTE, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ op: 'read', sessionId: props.sessionId, rel, expectedRoot }),
      })
      const data = await res.json().catch(() => ({})) as { kind?: string; content?: string; error?: string }
      if (seq !== loadSeqRef.current) return
      if (!res.ok) throw new Error(data.error ?? `HTTP ${String(res.status)}`)
      if (data.kind !== 'text') throw new Error('该文件不是可编辑的纯文本文件')
      const text = data.content ?? ''
      setContent(text)
      setSavedContent(text)
    } catch (error) {
      if (seq !== loadSeqRef.current) return
      setStatus({ text: error instanceof Error ? error.message : String(error), kind: 'error' })
    } finally {
      if (seq === loadSeqRef.current) setLoading(false)
    }
  }, [props.sessionId, expectedRoot, rel])

  useEffect(() => { void load() }, [load])

  const save = useCallback(async () => {
    if (!rel || saving) return
    setSaving(true)
    setStatus(undefined)
    try {
      const res = await fetch(WORKBENCH_ROUTE, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ op: 'write', sessionId: props.sessionId, rel, expectedRoot, content }),
      })
      const data = await res.json().catch(() => ({})) as { error?: string }
      if (!res.ok) throw new Error(data.error ?? `HTTP ${String(res.status)}`)
      setSavedContent(content)
      setStatus({ text: '已保存', kind: 'info' })
    } catch (error) {
      setStatus({ text: error instanceof Error ? error.message : String(error), kind: 'error' })
    } finally {
      setSaving(false)
    }
  }, [props.sessionId, expectedRoot, rel, content, saving])

  const dirty = content !== savedContent

  if (!rel) {
    return h('div', { className: 'yp-sr-host', 'data-yp-native-tab': 'editor', 'data-dirty': dirty ? 'true' : 'false' },
      h('div', { className: 'yp-wb-empty' }, '请从原生文件预览顶栏点击「编辑」打开工作区文本文件。'))
  }

  return h('div', { className: 'yp-sr-host', 'data-yp-native-tab': 'editor', 'data-dirty': dirty ? 'true' : 'false' },
    h('div', { className: 'yp-sr-ed-bar' },
      h('span', { className: 'yp-sr-ed-path', title: rel }, `${rel}${dirty ? ' •' : ''}`),
      h('button', {
        type: 'button',
        className: 'yp-wb-btn',
        disabled: loading || saving,
        onClick: () => { void load() },
      }, '重载'),
      h('button', {
        type: 'button',
        className: 'yp-wb-btn yp-wb-btn-primary',
        disabled: loading || saving || !dirty,
        onClick: () => { void save() },
      }, saving ? '保存中…' : '保存')),
    h('textarea', {
      className: 'yp-sr-ed-area',
      spellCheck: false,
      value: content,
      disabled: loading,
      onChange: (event: { currentTarget: { value: string } }) => { setContent(event.currentTarget.value) },
      onKeyDown: (event: { key: string; metaKey: boolean; ctrlKey: boolean; preventDefault(): void }) => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
          event.preventDefault()
          void save()
        }
      },
    }),
    status !== undefined ? h('p', { className: 'yp-wb-status', 'data-kind': status.kind }, status.text) : null)
}

function DocumentEditAction(props: {
  absolutePath?: string
  hostId?: string
  sessionId?: SessionId
  getDirectory: () => string | undefined
  openEditor: (sessionId: SessionId, root: string, rel: string) => void
}): ReactNode {
  const { absolutePath, sessionId, hostId } = props
  if (hostId !== undefined || !absolutePath || !sessionId) return null
  const root = props.getDirectory()
  if (!root) return null
  const rel = relFromAbsolute(absolutePath, root)
  if (!rel) return null
  return h('button', {
    type: 'button',
    className: 'yp-sr-doc-edit',
    'data-yp-doc-edit': '',
    title: '在右侧栏编辑并保存此文件',
    onClick: () => { props.openEditor(sessionId, root, rel) },
  }, '编辑')
}

/**
 * Mount the native Right-Sidebar bridge while `ctx.sidebarRightTabs` & `ctx.sidebarRight` exist.
 * Returns a disposer cleanly unregistering all tabs, actions, styles, and event listeners.
 */
export function installSidebarRightBridge(
  ctx: Context,
  store: RemoteAccessStore,
  getDirectory: () => string | undefined,
): () => void {
  const fiber = ctx.inject(['sidebarRightTabs', 'sidebarRight'], (scope: Context) => {
    const tabs = scope.get('sidebarRightTabs') as SidebarRightTabsLike | undefined
    const sidebarRight = scope.get('sidebarRight') as SidebarRightControllerLike | undefined
    const slots = scope.get('slots') as Slots | undefined
    if (tabs === undefined || sidebarRight === undefined || slots === undefined) return

    const removeTerminalFont = installTerminalFont(slots, store)
    const removeWbStyles = ensureWorkbenchStyles()
    document.getElementById(BRIDGE_STYLE_ID)?.remove()
    const styleEl = document.createElement('style')
    styleEl.id = BRIDGE_STYLE_ID
    styleEl.textContent = BRIDGE_CSS
    document.head.appendChild(styleEl)

    let wbDisposers: (() => void)[] = []
    let gitDisposers: (() => void)[] = []

    const clearWb = (): void => { for (const d of wbDisposers) d(); wbDisposers = [] }
    const clearGit = (): void => { for (const d of gitDisposers) d(); gitDisposers = [] }

    const openEditor = (sessionId: SessionId, root: string, rel: string): void => {
      const address = editorPrefix(sessionId) + encodeURIComponent(root) + '/' + rel.split('/').map(encodeURIComponent).join('/')
      sidebarRight.openResourceIn(sessionId, address, { kind: 'yp-editor' })
    }

    const sync = (): void => {
      const value = store.getSnapshot().value
      const wbOn = value?.workbenchEnabled === true
      const gitOn = value?.gitEnabled === true

      if (wbOn && wbDisposers.length === 0) {
        wbDisposers.push(
          tabs.register({
            id: BROWSER_TAB_ID,
            kind: 'yp-browser',
            keepMounted: true,
            title: () => '无头浏览器',
            guide: [{
              id: 'yp-browser',
              order: 55,
              title: () => '无头浏览器',
              description: () => '共享宿主机 Chrome 登录态，支持 AI 联动与必应搜索',
              icon: BrowserGuideIcon,
            }],
          }),
          slots.inject('sidebar.right.pane.tab', () => slots.register({
            name: 'sidebar.right.pane.tab',
            key: BROWSER_TAB_ID,
          }, NativeBrowserTabBody)),
          tabs.register({
            id: EDITOR_TAB_ID,
            kind: 'yp-editor',
            keepMounted: true,
            title: address => `编辑 ${decodeURIComponent(address.slice(address.lastIndexOf('/') + 1))}`,
          }),
          slots.inject('sidebar.right.pane.tab', () => slots.register({
            name: 'sidebar.right.pane.tab',
            key: EDITOR_TAB_ID,
          }, NativeEditorTabBody)),
          slots.inject('sidebar.right.tab.document.actions', () => slots.register({
            name: 'sidebar.right.tab.document.actions',
            id: 'ypuddin-edit-file',
            inject: () => ({ getDirectory, openEditor }),
          }, DocumentEditAction)),
        )
      } else if (!wbOn && wbDisposers.length > 0) {
        clearWb()
      }

      if (gitOn && gitDisposers.length === 0) {
        gitDisposers.push(
          tabs.register({
            id: GIT_TAB_ID,
            kind: 'yp-git',
            title: () => 'Git 工作区',
            guide: [{
              id: 'yp-git',
              order: 50,
              title: () => 'Git 工作区',
              description: () => '查看改动、暂存提交与提交泳道图谱',
              icon: GitGuideIcon,
            }],
          }),
          slots.inject('sidebar.right.pane.tab', () => slots.register({
            name: 'sidebar.right.pane.tab',
            key: GIT_TAB_ID,
            inject: () => ({ getDirectory }),
          }, NativeGitTabBody)),
        )
      } else if (!gitOn && gitDisposers.length > 0) {
        clearGit()
      }
    }

    const onOpenPage = (event: Event): void => {
      const detail = (event as CustomEvent<unknown>).detail
      const page = typeof detail === 'string' ? detail : ''
      try {
        if (page === 'git' && store.getSnapshot().value?.gitEnabled === true) {
          sidebarRight.openTab('yp-git')
        } else if (page === 'web' && store.getSnapshot().value?.workbenchEnabled === true) {
          sidebarRight.openTab('yp-browser')
        } else if (page === 'files') {
          sidebarRight.openTab('files')
        } else if (page === 'term') {
          sidebarRight.openTab('terminal')
        }
      } catch {
        // Ignore when no session is currently mounted on screen.
      }
    }

    window.addEventListener(WB_OPEN_PAGE_EVENT, onOpenPage)
    const unsub = store.subscribe(sync)
    sync()

    return () => {
      window.removeEventListener(WB_OPEN_PAGE_EVENT, onOpenPage)
      unsub()
      clearWb()
      clearGit()
      if (styleEl.isConnected) styleEl.remove()
      removeTerminalFont()
      removeWbStyles()
    }
  })

  return () => { void fiber.dispose() }
}
