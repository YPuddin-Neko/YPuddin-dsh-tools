/**
 * 工作台设置 settings page — the panel's user-tunable knobs: which host
 * browser the 浏览器 tab drives (auto-detected dropdown), the terminal font
 * size (live-applied to open shells), and a reset for the drag-remembered
 * panel width. Registered only while the 文件工作台 feature is on.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/workbench-page
 */

import { createElement as h, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { useStore, RemoteAccessStore } from './store.ts'
import type { Props } from './store.ts'
import { Toggle } from './ui.ts'
import { WB_WIDTH_RESET_EVENT } from './workbench.ts'

/** Change handler shape for the plain inputs below. */
type ValueEvent = { currentTarget: { value: string } }

const ROW = { display: 'flex', alignItems: 'center', gap: '12px', padding: '9px 0', borderTop: '1px solid var(--dsw-alias-border-l2)' } as const
const NAME = { flex: '0 0 130px', fontSize: '13px' } as const
const HINT = { margin: '0 0 0 142px', fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } as const

const WORKBENCH_ROUTE = '/ypuddin/workbench'

/** One host browser the detect op reported. */
interface DetectedBrowser { name: string; path: string }

/**
 * The host-browser picker: auto (first detected) plus every install the host
 * found. Switching restarts the headless browser so the next open uses it.
 */
function BrowserPickerRow(props: { store: RemoteAccessStore; onError: (message: string) => void }): ReactNode {
  const snapshot = useStore(props.store)
  const selected = snapshot.value?.browserExecutable ?? ''
  const [found, setFound] = useState<DetectedBrowser[]>([])
  useEffect(() => {
    let live = true
    void fetch(WORKBENCH_ROUTE, {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ op: 'browser', sessionId: '-', cmd: 'detect' }),
    })
      .then(res => res.ok ? res.json() as Promise<{ browsers?: DetectedBrowser[] }> : undefined)
      .then((body) => { if (live && body?.browsers !== undefined) setFound(body.browsers) })
      .catch(() => undefined)
    return () => { live = false }
  }, [])
  const pick = (e: ValueEvent): void => {
    void props.store.save({ browserExecutable: e.currentTarget.value })
      .then((message) => {
        props.onError(message ?? '')
        // Kill the running headless browser so the pick takes effect next open.
        return fetch(WORKBENCH_ROUTE, {
          method: 'PUT', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ op: 'browser', sessionId: '-', cmd: 'restart' }),
        }).catch(() => undefined)
      })
  }
  // The saved path may be one the auto-detect list doesn't contain (a browser
  // later uninstalled); surface it so the select still shows the real choice.
  const extra = selected.length > 0 && !found.some(b => b.path === selected)
    ? [{ name: selected, path: selected }]
    : []
  return h('div', { style: ROW },
    h('span', { style: NAME }, '浏览器程序'),
    found.length === 0 && extra.length === 0
      ? h('span', { style: { flex: 1, fontSize: '12px', opacity: 0.6 } }, '未检测到 Chrome / Edge / Chromium 系浏览器')
      : h('select', {
          className: 'yp-input', style: { flex: 1 }, value: selected,
          disabled: !snapshot.writable, onChange: pick,
        },
        h('option', { value: '' }, `自动(${found[0]?.name ?? '首个检测到的'})`),
        ...[...found, ...extra].map(b => h('option', { key: b.path, value: b.path }, `${b.name} — ${b.path}`))))
}

/** The terminal-font slider: local value while dragging, saved on release. */
/**
 * The agent-browser-tool switch: registers/unregisters the model-facing
 * `browser` tool (still gated under the workbench feature). An old host that
 * predates the field behaves as "on".
 */
function AgentToolRow(props: { store: RemoteAccessStore; onError: (message: string) => void }): ReactNode {
  const snapshot = useStore(props.store)
  const checked = snapshot.value?.agentBrowserEnabled !== false
  const [saving, setSaving] = useState(false)
  const flip = async (next: boolean): Promise<void> => {
    setSaving(true)
    try {
      const failure = await props.store.save({ agentBrowserEnabled: next })
      if (failure !== undefined) props.onError(failure)
    } finally {
      setSaving(false)
    }
  }
  return h('div', { style: ROW },
    h('span', { style: NAME }, '浏览器工具'),
    h('span', { style: { flex: 1, fontSize: '12px', opacity: 0.6 } }, '允许 AI 模型调用浏览器'),
    h(Toggle, { checked, disabled: saving, onChange: (v: boolean) => { void flip(v) } }))
}

/** The picture-in-picture switch: auto-pop a floating watch window while the agent browses. */
function PipRow(props: { store: RemoteAccessStore; onError: (message: string) => void }): ReactNode {
  const snapshot = useStore(props.store)
  const checked = snapshot.value?.agentBrowserPip !== false
  const [saving, setSaving] = useState(false)
  const flip = async (next: boolean): Promise<void> => {
    setSaving(true)
    try {
      const failure = await props.store.save({ agentBrowserPip: next })
      if (failure !== undefined) props.onError(failure)
    } finally {
      setSaving(false)
    }
  }
  return h('div', { style: ROW },
    h('span', { style: NAME }, '画中画'),
    h('span', { style: { flex: 1, fontSize: '12px', opacity: 0.6 } }, 'AI 操作浏览器时弹出悬浮小窗'),
    h(Toggle, { checked, disabled: saving, onChange: (v: boolean) => { void flip(v) } }))
}

/** 必应网页搜索开关:web_search 后端从无头 Chrome 开 bing.com(免费+微软账户积分)。 */
function BingRow(props: { store: RemoteAccessStore; onError: (message: string) => void }): ReactNode {
  const snapshot = useStore(props.store)
  const checked = snapshot.value?.bingSearchEnabled === true
  const [saving, setSaving] = useState(false)
  const flip = async (next: boolean): Promise<void> => {
    setSaving(true)
    try {
      const failure = await props.store.save({ bingSearchEnabled: next })
      if (failure !== undefined) props.onError(failure)
    } finally {
      setSaving(false)
    }
  }
  return h('div', { style: ROW },
    h('span', { style: NAME }, '必应搜索'),
    h('span', { style: { flex: 1, fontSize: '12px', opacity: 0.6 } }, '网络搜索改用必应(免费;登过微软账户还累计积分)'),
    h(Toggle, { checked, disabled: saving, onChange: (v: boolean) => { void flip(v) } }))
}

/** 活动面板开关:工作台角钮左边的「智能体/产物/进程/来源」快报抽屉。 */
function ActivityRow(props: { store: RemoteAccessStore; onError: (message: string) => void }): ReactNode {
  const snapshot = useStore(props.store)
  const checked = snapshot.value?.activityEnabled !== false
  const [saving, setSaving] = useState(false)
  const flip = async (next: boolean): Promise<void> => {
    setSaving(true)
    try {
      const failure = await props.store.save({ activityEnabled: next })
      if (failure !== undefined) props.onError(failure)
    } finally {
      setSaving(false)
    }
  }
  return h('div', { style: ROW },
    h('span', { style: NAME }, '活动面板'),
    h('span', { style: { flex: 1, fontSize: '12px', opacity: 0.6 } }, '顶栏快报钮:智能体/产物/进程/来源,有活动时自动弹出'),
    h(Toggle, { checked, disabled: saving, onChange: (v: boolean) => { void flip(v) } }))
}

function FontSizeRow(props: { store: RemoteAccessStore; onError: (message: string) => void }): ReactNode {
  const snapshot = useStore(props.store)
  const saved = snapshot.value?.workbenchTermFontSize
  const [local, setLocal] = useState<number | undefined>(undefined)
  const value = local ?? (typeof saved === 'number' ? saved : 12.5)
  const commit = (): void => {
    if (local === undefined) return
    const next = local
    setLocal(undefined)
    void props.store.save({ workbenchTermFontSize: next }).then((message) => { props.onError(message ?? '') })
  }
  return h('div', { style: ROW },
    h('span', { style: NAME }, '终端字号'),
    h('input', {
      type: 'range', min: 9, max: 22, step: 0.5, value,
      style: { flex: 1 }, disabled: !snapshot.writable,
      onChange: (e: ValueEvent) => setLocal(Number(e.currentTarget.value)),
      onMouseUp: commit, onTouchEnd: commit, onKeyUp: commit, onBlur: commit,
    }),
    h('span', { style: { flex: '0 0 64px', fontSize: '12px', opacity: 0.7, textAlign: 'right' } }, `${String(value)}px`))
}

/** The 工作台设置 page. */
export function WorkbenchPage(props: Props): ReactNode {
  const snapshot = useStore(props.store)
  const [err, setErr] = useState('')
  return h('section', { className: 'yp-section' },
    h('h2', { className: 'yp-heading' }, '工作台设置'),
    h('p', { className: 'yp-intro' }, '会话右侧的文件 / Git / 浏览器 / 终端 / 产物面板。'),
    snapshot.hint === 'restart' ? h('p', { className: 'yp-notice', 'data-kind': 'error', role: 'status' }, '运行中的 DSH 还是旧版插件,重启 DSH 后这些设置才能保存。') : null,
    err.length > 0 ? h('p', { className: 'yp-notice', 'data-kind': 'error', role: 'status' }, `保存失败:${err}`) : null,
    h(BrowserPickerRow, { store: props.store, onError: setErr }),
    h('p', { style: HINT }, '以所选程序无头运行、画面回传面板;切换后下次打开生效。'),
    h(AgentToolRow, { store: props.store, onError: setErr }),
    h('p', { style: HINT }, '给模型注册 browser 工具(开网页/点击/输入/截图),「浏览器」分页可实时观看。'),
    h(PipRow, { store: props.store, onError: setErr }),
    h('p', { style: HINT }, 'AI 操作浏览器时自动弹出悬浮小窗直播画面与指针;可拖动,轮次结束自动隐藏。'),
    h(BingRow, { store: props.store, onError: setErr }),
    h('p', { style: HINT }, '开启后,模型的 web_search 改用这台无头浏览器开 bing.com 搜索,不再走 DeepSeek 付费搜索。想拿微软积分:先在「浏览器」分页打开 bing.com 登录一次微软账户(登录态长期保留),之后每次搜索都累计。必应偶尔弹真人验证的话,在同一分页手动过一次即可。'),
    h(ActivityRow, { store: props.store, onError: setErr }),
    h('p', { style: HINT }, '工作台角钮左边的快报抽屉:当前会话的子代理、后台进程、产物文件、读过的文件。会话有活动时自动弹出一次,关掉后不打扰。'),
    h(FontSizeRow, { store: props.store, onError: setErr }),
    h('p', { style: HINT }, '对已打开的终端即时生效。'),
    h('div', { style: { ...ROW, borderBottom: '1px solid var(--dsw-alias-border-l2)' } },
      h('span', { style: NAME }, '面板宽度'),
      h('span', { style: { flex: 1, fontSize: '12px', opacity: 0.6 } }, '拖动面板左缘调整的宽度会被记住'),
      h('button', {
        className: 'yp-save',
        onClick: () => { window.dispatchEvent(new Event(WB_WIDTH_RESET_EVENT)) },
      }, '重置为默认宽度')),
  )
}
