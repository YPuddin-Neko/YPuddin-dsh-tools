/**
 * 插件管理 settings page: enable/disable the profile's plugins (through the
 * plugin's own `/ypuddin/plugins` route, which writes a `{ id, disabled }`
 * override into the HMR-hot-reloaded patch layer) and install/remove packages.
 * A search box tames the long list. Registered only while the feature is on.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/plugins-page
 */

import { createElement as h, useCallback, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { Toggle } from './ui.ts'
import { getJson, putJson, LABEL, ROW, GROW } from './manage-client.ts'
import type { ValueEvent } from './manage-client.ts'

const PLUGINS_ROUTE = '/ypuddin/plugins'

interface PluginInfo { id: string; name: string; disabled: boolean; loaded: boolean }
interface PluginSnap { plugins: PluginInfo[]; note?: string }

/** The 插件管理 page: a searchable list of toggles plus an install/remove row. */
export function PluginsPage(): ReactNode {
  const [snap, setSnap] = useState<PluginSnap | undefined>(undefined)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [filter, setFilter] = useState('')
  const [pkg, setPkg] = useState('')

  const refresh = useCallback(() => {
    getJson<PluginSnap>(PLUGINS_ROUTE).then((s) => { setSnap(s); setErr('') }).catch((e: unknown) => setErr(String(e)))
  }, [])
  useEffect(() => { refresh() }, [refresh])

  const op = useCallback((body: object) => {
    setBusy(true); setErr('')
    putJson<PluginSnap>(PLUGINS_ROUTE, body).then((s) => setSnap(s)).catch((e: unknown) => setErr(String(e))).finally(() => setBusy(false))
  }, [])

  if (snap === undefined) {
    return h('section', { className: 'yp-section' },
      h('h2', { className: 'yp-heading' }, '插件管理'),
      h('p', { className: 'yp-intro', role: 'status' }, err.length > 0 ? err : '正在读取……'))
  }

  const q = filter.trim().toLowerCase()
  const shown = q.length === 0 ? snap.plugins : snap.plugins.filter((p) => p.id.toLowerCase().includes(q) || p.name.toLowerCase().includes(q))

  return h('section', { className: 'yp-section' },
    h('h2', { className: 'yp-heading' }, '插件管理'),
    err.length > 0 ? h('p', { className: 'yp-notice', 'data-kind': 'error', role: 'status', style: { marginBottom: '4px' } }, err) : null,
    snap.note !== undefined ? h('p', { className: 'yp-hint', role: 'status' }, snap.note) : null,
    h('p', { className: 'yp-intro' }, 'DSH 0.3.0 已原生内置「插件」管理页；此页仅保留给需要按底层 Cordis 行 ID 细粒度开关的高级场景。'),
    h('div', { style: LABEL }, `插件(${String(shown.length)} / ${String(snap.plugins.length)})`),
    h('input', { className: 'yp-input', placeholder: '搜索插件…', value: filter, style: { width: '100%', marginBottom: '2px' }, onChange: (e: ValueEvent) => setFilter(e.currentTarget.value) }),
    ...shown.map((p) => h('div', { key: p.id, style: ROW },
      h('span', { style: GROW, title: p.name !== p.id ? `${p.id} · ${p.name}` : p.id }, `${p.id}${p.disabled ? ' · 已禁用' : ''}`),
      h(Toggle, { checked: !p.disabled, disabled: busy, onChange: (on) => op({ op: 'disabled', id: p.id, disabled: !on }) }))),
    shown.length === 0 ? h('p', { className: 'yp-hint' }, '(没有匹配的插件)') : null,
    h('div', { style: { display: 'flex', gap: '6px', marginTop: '8px' } },
      h('input', { className: 'yp-input', placeholder: 'npm 包名 (安装 / 卸载)', value: pkg, style: { flex: 1 }, onChange: (e: ValueEvent) => setPkg(e.currentTarget.value) }),
      h('button', { className: 'yp-save', disabled: busy || pkg.length === 0, onClick: () => op({ op: 'install', pkg }) }, '安装'),
      h('button', { className: 'yp-input', style: { cursor: 'pointer' }, disabled: busy || pkg.length === 0, onClick: () => op({ op: 'remove', pkg }) }, '卸载')),
    h('p', { className: 'yp-hint' }, '开关即时热载(本工具箱不在列);安装新插件可能需重启 DSH。'),
  )
}
