/**
 * MCP 管理 settings page: list, add, and remove MCP servers through the
 * plugin's own `/ypuddin/mcp` route (which edits the HMR-hot-reloaded profile
 * patch layer). Registered only while the feature is on.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/mcp-page
 */

import { createElement as h, useCallback, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { getJson, putJson, LABEL, ROW, GROW } from './manage-client.ts'
import type { ValueEvent } from './manage-client.ts'

const MCP_ROUTE = '/ypuddin/mcp'

interface McpServer {
  serverName: string
  transport: 'stdio' | 'streamable-http'
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
  enabled?: boolean
  toolLoading?: 'eager' | 'on-demand'
  source?: 'native' | 'plugin' | 'legacy'
  state?: string
  toolCount?: number
  error?: string
}
interface McpSnap { mcp: McpServer[]; native?: boolean }

const STATE_LABEL: Record<string, string> = {
  connected: '已连接',
  connecting: '连接中',
  disabled: '已停用',
  failed: '连接失败',
  reconnecting: '重连中',
  disconnected: '已断开',
}

/** The MCP 管理 page: synced with DSH 0.3.0 native mcp-manager, with enable/toolLoading/restart/add/remove. */
export function McpPage(): ReactNode {
  const [snap, setSnap] = useState<McpSnap | undefined>(undefined)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const [transport, setTransport] = useState<'stdio' | 'streamable-http'>('stdio')
  const [toolLoading, setToolLoading] = useState<'eager' | 'on-demand'>('eager')
  const [cmd, setCmd] = useState('')
  const [argsStr, setArgsStr] = useState('')
  const [url, setUrl] = useState('')

  const refresh = useCallback(() => {
    getJson<McpSnap>(MCP_ROUTE).then((s) => { setSnap(s); setErr('') }).catch((e: unknown) => setErr(String(e)))
  }, [])
  useEffect(() => { refresh() }, [refresh])

  const op = useCallback((body: object) => {
    setBusy(true); setErr('')
    putJson<McpSnap>(MCP_ROUTE, body).then((s) => setSnap(s)).catch((e: unknown) => setErr(String(e))).finally(() => setBusy(false))
  }, [])

  if (snap === undefined) {
    return h('section', { className: 'yp-section' },
      h('h2', { className: 'yp-heading' }, 'MCP 管理'),
      h('p', { className: 'yp-intro', role: 'status' }, err.length > 0 ? err : '正在读取……'))
  }

  const hasLegacy = snap.native === true && snap.mcp.some(s => s.source === 'legacy')

  return h('section', { className: 'yp-section' },
    h('h2', { className: 'yp-heading' }, 'MCP 管理'),
    err.length > 0 ? h('p', { className: 'yp-notice', 'data-kind': 'error', role: 'status', style: { marginBottom: '4px' } }, err) : null,
    h('p', { className: 'yp-intro' }, snap.native === true
      ? '直接读写 DSH 原生 mcp-manager 配置，支持热重载、启停、按需加载工具与重启。'
      : '增删 MCP 服务器,即时热载。'),
    hasLegacy
      ? h('div', { style: { ...ROW, justifyContent: 'space-between' } },
          h('span', { style: { fontSize: '12px' } }, '检测到旧版补丁行 MCP 条目，可一键迁移至原生 mcp-manager。'),
          h('button', { className: 'yp-save', disabled: busy, onClick: () => op({ op: 'migrate' }) }, '迁移至原生'))
      : null,
    h('div', { style: { ...LABEL, display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
      h('span', null, `已配置(${String(snap.mcp.length)})`),
      h('button', { className: 'yp-input', style: { cursor: 'pointer', padding: '2px 8px' }, disabled: busy, onClick: refresh }, '刷新状态')),
    ...snap.mcp.map((s) => {
      const stateText = s.state !== undefined ? (STATE_LABEL[s.state] ?? s.state) : ''
      const toolsText = typeof s.toolCount === 'number' ? ` · ${String(s.toolCount)} 工具` : ''
      const tag = s.source === 'plugin' ? ' [插件注册]' : s.source === 'legacy' ? ' [旧补丁]' : ''
      const summary = `${s.serverName}${tag} · ${s.transport}${s.command || s.url ? ` · ${s.command ?? s.url ?? ''}` : ''}${(s.args ?? []).length > 0 ? ' ' + (s.args ?? []).join(' ') : ''}${stateText ? ` (${stateText}${toolsText})` : ''}`
      return h('div', { key: s.serverName, style: { ...ROW, flexWrap: 'wrap', gap: '6px' } },
        h('span', { style: GROW, title: s.error ?? JSON.stringify(s) }, summary),
        s.source === 'native'
          ? h('button', {
              className: 'yp-input',
              style: { cursor: 'pointer', padding: '2px 8px' },
              disabled: busy,
              title: s.toolLoading === 'on-demand' ? '当前按需加载工具，点击切换为立即加载' : '当前立即加载工具，点击切换为按需加载',
              onClick: () => op({ op: 'toolLoading', serverName: s.serverName, toolLoading: s.toolLoading === 'on-demand' ? 'eager' : 'on-demand' }),
            }, s.toolLoading === 'on-demand' ? '按需' : '立即')
          : null,
        s.source === 'native'
          ? h('button', {
              className: 'yp-input',
              style: { cursor: 'pointer', padding: '2px 8px' },
              disabled: busy,
              onClick: () => op({ op: 'toggle', serverName: s.serverName, enabled: s.enabled === false }),
            }, s.enabled === false ? '启用' : '停用')
          : null,
        s.source === 'native' && s.enabled !== false
          ? h('button', {
              className: 'yp-input',
              style: { cursor: 'pointer', padding: '2px 8px' },
              disabled: busy,
              onClick: () => op({ op: 'restart', serverName: s.serverName }),
            }, '重启')
          : null,
        s.source !== 'plugin'
          ? h('button', { className: 'yp-save', disabled: busy, onClick: () => op({ op: 'remove', serverName: s.serverName }) }, '删除')
          : null)
    }),
    snap.mcp.length === 0 ? h('p', { className: 'yp-hint' }, '(暂无 MCP 服务器)') : null,
    h('div', { style: { display: 'flex', gap: '6px', marginTop: '8px', flexWrap: 'wrap', alignItems: 'center' } },
      h('input', { className: 'yp-input', placeholder: '名称', value: name, style: { flex: '0 0 100px' }, onChange: (e: ValueEvent) => setName(e.currentTarget.value) }),
      h('select', { className: 'yp-input', value: transport, style: { flex: '0 0 132px' }, onChange: (e: ValueEvent) => setTransport(e.currentTarget.value === 'streamable-http' ? 'streamable-http' : 'stdio') },
        h('option', { value: 'stdio' }, 'stdio'),
        h('option', { value: 'streamable-http' }, 'streamable-http')),
      snap.native === true
        ? h('select', { className: 'yp-input', value: toolLoading, title: '工具加载方式', style: { flex: '0 0 96px' }, onChange: (e: ValueEvent) => setToolLoading(e.currentTarget.value === 'on-demand' ? 'on-demand' : 'eager') },
            h('option', { value: 'eager' }, '立即加载'),
            h('option', { value: 'on-demand' }, '按需加载'))
        : null,
      transport === 'stdio'
        ? h('input', { key: 'cmd', className: 'yp-input', placeholder: '命令 (如 npx)', value: cmd, style: { flex: '0 0 140px' }, onChange: (e: ValueEvent) => setCmd(e.currentTarget.value) })
        : h('input', { key: 'url', className: 'yp-input', placeholder: 'URL (如 https://…)', value: url, style: { flex: 1, minWidth: '160px' }, onChange: (e: ValueEvent) => setUrl(e.currentTarget.value) }),
      transport === 'stdio'
        ? h('input', { key: 'args', className: 'yp-input', placeholder: '参数 (空格分隔)', value: argsStr, style: { flex: 1, minWidth: '120px' }, onChange: (e: ValueEvent) => setArgsStr(e.currentTarget.value) })
        : null,
      h('button', {
        className: 'yp-save',
        disabled: busy || name.length === 0 || (transport === 'stdio' ? cmd.length === 0 : url.length === 0),
        onClick: () => {
          const server: McpServer = transport === 'stdio'
            ? { serverName: name, transport: 'stdio', toolLoading, command: cmd, args: argsStr.trim().length > 0 ? argsStr.trim().split(/\s+/) : [] }
            : { serverName: name, transport: 'streamable-http', toolLoading, url }
          op({ op: 'add', server }); setName(''); setCmd(''); setArgsStr(''); setUrl('')
        },
      }, '添加')),
  )
}
