/**
 * 工作台设置 settings page — the panel's user-tunable knobs: the browser's
 * default load mode for NEW tabs (per-tab switches still win), the terminal
 * font size (live-applied to open shells), and a reset for the drag-remembered
 * panel width. Registered only while the 文件工作台 feature is on.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/workbench-page
 */

import { createElement as h, useState } from 'react'
import type { ReactNode } from 'react'
import { useStore, RemoteAccessStore } from './store.ts'
import type { Props, ToolsSettings } from './store.ts'
import { WB_WIDTH_RESET_EVENT } from './workbench.ts'

/** Change handler shape for the plain inputs below. */
type ValueEvent = { currentTarget: { value: string } }

const ROW = { display: 'flex', alignItems: 'center', gap: '12px', padding: '9px 0', borderTop: '1px solid var(--dsw-alias-border-l2)' } as const
const NAME = { flex: '0 0 130px', fontSize: '13px' } as const
const HINT = { margin: '0 0 0 142px', fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } as const

type WebModeValue = ToolsSettings['workbenchWebMode']

const MODE_HINTS: Record<WebModeValue, string> = {
  proxy: '经本机代理加载,拒绝被嵌入的站点也能显示;复杂单页应用可能不完整。',
  direct: '沙箱 iframe 直连,还原度最高;拒绝被嵌入的站点会是空白。',
  unlock: '不带沙箱、以真实登录态运行;仅对新标签生效,请只用于信任的站点。',
}

/** The terminal-font slider: local value while dragging, saved on release. */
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
  const mode: WebModeValue = snapshot.value?.workbenchWebMode ?? 'proxy'
  const setMode = (e: ValueEvent): void => {
    const next = e.currentTarget.value
    if (next !== 'proxy' && next !== 'direct' && next !== 'unlock') return
    void props.store.save({ workbenchWebMode: next }).then((message) => { setErr(message ?? '') })
  }
  return h('section', { className: 'yp-section' },
    h('h2', { className: 'yp-heading' }, '工作台设置'),
    h('p', { className: 'yp-intro' }, '会话右侧的文件 / Git / 浏览器 / 终端 / 产物面板。'),
    snapshot.hint === 'restart' ? h('p', { className: 'yp-notice', 'data-kind': 'error', role: 'status' }, '运行中的 DSH 还是旧版插件,重启 DSH 后这些设置才能保存。') : null,
    err.length > 0 ? h('p', { className: 'yp-notice', 'data-kind': 'error', role: 'status' }, `保存失败:${err}`) : null,
    h('div', { style: ROW },
      h('span', { style: NAME }, '浏览器新标签模式'),
      h('select', {
        className: 'yp-input', style: { flex: 1 }, value: mode,
        disabled: !snapshot.writable, onChange: setMode,
      },
      h('option', { value: 'proxy' }, '代理(默认)'),
      h('option', { value: 'direct' }, '直连'),
      h('option', { value: 'unlock' }, '解锁'))),
    h('p', { style: HINT }, `${MODE_HINTS[mode]} 已打开的标签保持各自的模式。`),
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
