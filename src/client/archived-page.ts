/**
 * 会话归档 settings page: list DSH's archived sessions with their on-disk
 * footprint, release them back to the workspace (single / selected / all),
 * preview their content inline, and delete their files from disk — deletion is
 * two-step armed (first click arms the red confirm, second executes), single
 * and batch alike. Registered only while the feature is on.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/archived-page
 */

import { createElement as h, useCallback, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { putJson, ROW, GROW } from './manage-client.ts'

const ARCHIVED_ROUTE = '/ypuddin/archived'

/**
 * Narrow reconciliation fallback for DELETES the host could not announce.
 *
 * Deleting an in-memory session needs no client work at all: the host detaches
 * it, DSH emits `session/disposed`, and the api proxy pushes a
 * `host/session-removed` frame that drops the summary from EVERY connected
 * client's list store incrementally (release needs even less — an archived
 * session cannot run, so its pulled summary can never go stale, and row
 * visibility rides the workspace push). The one hole is deleting a session
 * that was NOT in memory: no Session object exists to dispose, so no removal
 * frame fires and this client's summary store would keep the dead entry until
 * reconnect — the old 「session-not-found」ghost. Only for that case (the host
 * answers `pushed: false`, or an old host predating the field answers nothing)
 * do we re-pull the list once via DSH's `sessions.refresh()`. index.ts wires
 * the hook; it is a no-op when that service is absent.
 */
let refreshSessionsHook: (() => void) | undefined

/** Install the DSH-session-list re-pull hook (called once from the client assembly). */
export function setArchivedSessionsRefresh(fn: () => void): void {
  refreshSessionsHook = fn
}

interface ArchivedItem {
  id: string
  title: string | null
  createdAt: number | null
  cwd: string | null
  sizeBytes: number | null
  missing: boolean
  live: boolean
  running: boolean
}
interface ListSnap { items: ArchivedItem[]; totalBytes: number }
interface DetailMessage { role: 'user' | 'assistant' | 'tool'; time: number | null; text: string }
interface DetailSnap { totalEvents: number; truncated: boolean; messages: DetailMessage[] }

/** Human-readable byte size. */
function fmtBytes(bytes: number | null): string {
  if (bytes === null) return '?'
  if (bytes < 1024) return `${String(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

/** Local-time stamp, minute precision. */
function fmtTime(ms: number | null): string {
  if (ms === null) return '时间未知'
  const d = new Date(ms)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** Last path segment (the workspace's display name). */
function lastSegment(path: string): string {
  const parts = path.split(/[\\/]/).filter(part => part.length > 0)
  return parts.length > 0 ? parts[parts.length - 1] : path
}

const BTN = { appearance: 'none', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '6px', padding: '3px 10px', font: 'inherit', fontSize: '12px', cursor: 'pointer', background: 'var(--dsw-alias-bg-layer-3)', color: 'var(--dsw-alias-label-primary)', whiteSpace: 'nowrap' } as const
const BTN_DANGER = { ...BTN, borderColor: 'var(--dsw-alias-label-error, #d54941)', color: 'var(--dsw-alias-label-error, #d54941)' } as const
const BTN_ARMED = { ...BTN, border: '1px solid var(--dsw-alias-label-error, #d54941)', background: 'var(--dsw-alias-label-error, #d54941)', color: '#fff' } as const
const META = { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } as const
const FLAG = { fontSize: '11px', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '4px', padding: '0 5px', color: 'var(--dsw-alias-label-tertiary)', whiteSpace: 'nowrap' } as const

/** The 会话归档 page. */
export function ArchivedPage(): ReactNode {
  const [snap, setSnap] = useState<ListSnap | undefined>(undefined)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  /** Two-step confirm state: a row id, or 'batch', or null (nothing armed). */
  const [armed, setArmed] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [detail, setDetail] = useState<DetailSnap | undefined>(undefined)

  const refresh = useCallback(() => {
    putJson<ListSnap>(ARCHIVED_ROUTE, { op: 'list' })
      .then((s) => {
        setSnap(s)
        setErr('')
        setSelected(prev => new Set([...prev].filter(id => s.items.some(item => item.id === id))))
      })
      .catch((e: unknown) => setErr(String(e)))
  }, [])
  useEffect(() => { refresh() }, [refresh])

  /** Run one mutation per id, sequentially; refresh afterwards either way. */
  const runOn = useCallback(async (op: 'unarchive' | 'delete', ids: readonly string[]) => {
    setBusy(true); setErr(''); setArmed(null)
    // Deletes the host announced over its live channel need no client work;
    // only an unannounced one (session not in memory, or an old host that
    // predates `pushed`) leaves this client's list store stale.
    let unannounced = false
    try {
      for (const sessionId of ids) {
        const result = await putJson<{ pushed?: boolean }>(ARCHIVED_ROUTE, { op, sessionId })
        if (op === 'delete' && result.pushed !== true) unannounced = true
      }
    } catch (e: unknown) {
      setErr(String(e))
      if (op === 'delete') unannounced = true
    } finally {
      setBusy(false)
      refresh()
      if (unannounced) refreshSessionsHook?.()
    }
  }, [refresh])

  const openDetail = useCallback((id: string) => {
    setExpanded(prev => (prev === id ? null : id))
    setDetail(undefined)
    putJson<DetailSnap>(ARCHIVED_ROUTE, { op: 'detail', sessionId: id })
      .then(setDetail)
      .catch((e: unknown) => setErr(String(e)))
  }, [])

  if (snap === undefined) {
    return h('section', { className: 'yp-section' },
      h('h2', { className: 'yp-heading' }, '会话归档'),
      h('p', { className: 'yp-intro', role: 'status' }, err.length > 0 ? err : '正在读取……'))
  }

  const items = snap.items
  const allSelected = items.length > 0 && items.every(item => selected.has(item.id))
  const selectedIds = items.filter(item => selected.has(item.id)).map(item => item.id)

  const toggleOne = (id: string): void => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return h('section', { className: 'yp-section' },
    h('h2', { className: 'yp-heading' }, '会话归档'),
    h('p', { className: 'yp-intro' },
      `已归档 ${String(items.length)} 个会话,磁盘占用 ${fmtBytes(snap.totalBytes)}。释放 = 回到原工作区;删除 = 从硬盘移除会话文件(不可恢复)。`),
    err.length > 0 ? h('p', { className: 'yp-notice', 'data-kind': 'error', role: 'alert' }, err) : null,
    items.length === 0
      ? h('p', { className: 'yp-hint' }, '没有已归档的会话。在会话列表里选择「归档」的会话会出现在这里。')
      : h('div', { className: 'yp-fields' },
          h('div', { style: { ...ROW, borderTop: 'none' } },
            h('label', { style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)', cursor: 'pointer' } },
              h('input', {
                type: 'checkbox', checked: allSelected, disabled: busy,
                onChange: () => setSelected(allSelected ? new Set() : new Set(items.map(item => item.id))),
              }),
              '全选'),
            h('span', { style: { flex: 1 } }),
            h('button', {
              type: 'button', style: BTN, disabled: busy || selectedIds.length === 0,
              onClick: () => { void runOn('unarchive', selectedIds) },
            }, `释放所选(${String(selectedIds.length)})`),
            h('button', {
              type: 'button', style: armed === 'batch' ? BTN_ARMED : BTN_DANGER, disabled: busy || selectedIds.length === 0,
              onClick: () => {
                if (armed === 'batch') void runOn('delete', selectedIds)
                else setArmed('batch')
              },
            }, armed === 'batch' ? `确认删除 ${String(selectedIds.length)} 个?` : '删除所选'),
            h('button', {
              type: 'button', style: BTN, disabled: busy || items.length === 0,
              onClick: () => { void runOn('unarchive', items.map(item => item.id)) },
            }, '全部释放'),
            h('button', { type: 'button', style: BTN, disabled: busy, onClick: refresh }, '刷新'),
          ),
          ...items.map(item => h('div', { key: item.id },
            h('div', { style: ROW },
              h('input', { type: 'checkbox', checked: selected.has(item.id), disabled: busy, onChange: () => toggleOne(item.id) }),
              h('div', { style: { ...GROW, display: 'flex', flexDirection: 'column', gap: '2px', whiteSpace: 'normal' } },
                h('button', {
                  type: 'button',
                  style: { appearance: 'none', border: 'none', background: 'none', padding: 0, font: 'inherit', fontSize: '13px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)', textAlign: 'left', cursor: 'pointer', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                  title: '点击预览会话内容',
                  onClick: () => openDetail(item.id),
                }, item.title ?? item.id),
                h('span', { style: META },
                  `${fmtTime(item.createdAt)} · ${item.cwd !== null ? lastSegment(item.cwd) : '目录未知'} · ${fmtBytes(item.sizeBytes)}`)),
              item.running ? h('span', { style: FLAG }, '运行中') : null,
              item.live ? h('span', { style: FLAG }, '内存中') : null,
              item.missing ? h('span', { style: FLAG }, '文件缺失') : null,
              h('button', {
                type: 'button', style: BTN, disabled: busy,
                onClick: () => { void runOn('unarchive', [item.id]) },
              }, '释放'),
              h('button', {
                type: 'button', style: armed === item.id ? BTN_ARMED : BTN_DANGER, disabled: busy || item.running,
                title: item.running ? '会话正在运行,无法删除' : '从硬盘删除会话文件',
                onClick: () => {
                  if (armed === item.id) void runOn('delete', [item.id])
                  else setArmed(item.id)
                },
              }, armed === item.id ? '确认删除?' : '删除'),
            ),
            expanded === item.id
              ? h('div', { style: { margin: '0 0 8px 26px', padding: '8px 10px', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '8px', background: 'var(--dsw-alias-bg-layer-3)', maxHeight: '320px', overflowY: 'auto' } },
                  detail === undefined
                    ? h('p', { className: 'yp-hint' }, '正在读取会话内容……')
                    : detail.messages.length === 0
                      ? h('p', { className: 'yp-hint' }, '没有可预览的消息。')
                      : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
                          ...detail.messages.map((msg, i) => h('div', { key: i, style: { fontSize: '12px', lineHeight: 1.6 } },
                            h('strong', { style: { color: msg.role === 'user' ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-label-tertiary)', marginRight: '6px' } },
                              msg.role === 'user' ? '用户' : msg.role === 'assistant' ? '助手' : '工具'),
                            h('span', { style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: 'var(--dsw-alias-label-secondary)' } },
                              msg.text.length > 600 ? msg.text.slice(0, 600) + '…' : msg.text))),
                          detail.truncated ? h('p', { className: 'yp-hint' }, `(仅展示前 ${String(detail.messages.length)} 条)`) : null))
              : null,
          )),
        ),
  )
}
