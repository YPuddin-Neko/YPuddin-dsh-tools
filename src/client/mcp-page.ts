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

interface McpServer { serverName: string; transport: 'stdio' | 'streamable-http'; command?: string; args?: string[]; env?: Record<string, string>; url?: string; headers?: Record<string, string> }
interface McpSnap { mcp: McpServer[] }

/** The MCP 管理 page: the owned servers, each with a delete, plus an add form. */
export function McpPage(): ReactNode {
  const [snap, setSnap] = useState<McpSnap | undefined>(undefined)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const [transport, setTransport] = useState<'stdio' | 'streamable-http'>('stdio')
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

  return h('section', { className: 'yp-section' },
    h('h2', { className: 'yp-heading' }, 'MCP 管理'),
    err.length > 0 ? h('p', { className: 'yp-notice', 'data-kind': 'error', role: 'status', style: { marginBottom: '4px' } }, err) : null,
    h('p', { className: 'yp-intro' }, '每个 MCP 服务器是 patch 层里一条 mcp-client 条目,增删即时热载,无需重启。'),
    h('div', { style: LABEL }, `已配置(${String(snap.mcp.length)})`),
    ...snap.mcp.map((s) => h('div', { key: s.serverName, style: ROW },
      h('span', { style: GROW, title: JSON.stringify(s) }, `${s.serverName} · ${s.transport} · ${s.command ?? s.url ?? ''}${(s.args ?? []).length > 0 ? ' ' + (s.args ?? []).join(' ') : ''}`),
      h('button', { className: 'yp-save', disabled: busy, onClick: () => op({ op: 'remove', serverName: s.serverName }) }, '删除'))),
    snap.mcp.length === 0 ? h('p', { className: 'yp-hint' }, '(暂无 MCP 服务器)') : null,
    h('div', { style: { display: 'flex', gap: '6px', marginTop: '8px', flexWrap: 'wrap', alignItems: 'center' } },
      h('input', { className: 'yp-input', placeholder: '名称', value: name, style: { flex: '0 0 100px' }, onChange: (e: ValueEvent) => setName(e.currentTarget.value) }),
      h('select', { className: 'yp-input', value: transport, style: { flex: '0 0 132px' }, onChange: (e: ValueEvent) => setTransport(e.currentTarget.value === 'streamable-http' ? 'streamable-http' : 'stdio') },
        h('option', { value: 'stdio' }, 'stdio'),
        h('option', { value: 'streamable-http' }, 'streamable-http')),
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
            ? { serverName: name, transport: 'stdio', command: cmd, args: argsStr.trim().length > 0 ? argsStr.trim().split(/\s+/) : [] }
            : { serverName: name, transport: 'streamable-http', url }
          op({ op: 'add', server }); setName(''); setCmd(''); setArgsStr(''); setUrl('')
        },
      }, '添加')),
  )
}
