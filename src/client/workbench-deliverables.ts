/**
 * 文件工作台 · 产物 — every file the current session's tool calls produced,
 * in one list. The host derives it by replaying the session event log through
 * DSH's own presenter registry (the same vocabulary as the conversation's
 * per-turn「产物」footer), so the list is tool-agnostic. Rows inside the
 * workspace open in the 文件 editor; rows outside it copy their absolute
 * path. Refreshed on every show (the session may have produced more since).
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/workbench-deliverables
 */

const WORKBENCH_ROUTE = '/ypuddin/workbench'

/** One produced file as the host reports it. */
interface DeliverableRow {
  path: string
  rel: string | null
  count: number
  lastSeq: number
  lastTime: number | null
  exists: boolean
}

/** Panel factory result: element, visible-hook, teardown. */
export interface DeliverablesPanel { el: HTMLElement; onShow(): void; dispose(): void }

async function dput<T>(body: object): Promise<T> {
  const res = await fetch(WORKBENCH_ROUTE, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const payload = await res.json().catch(() => undefined) as (T & { error?: string }) | undefined
  if (!res.ok) throw new Error(payload?.error ?? `HTTP ${String(res.status)}`)
  if (payload === undefined) throw new Error('响应解析失败')
  return payload
}

/** Compact "3 分钟前 / 14:02 / 昨天" stamp for a mutation time. */
function timeLabel(ms: number | null): string {
  if (ms === null) return ''
  const delta = Date.now() - ms
  if (delta < 60_000) return '刚刚'
  if (delta < 3_600_000) return `${String(Math.floor(delta / 60_000))} 分钟前`
  const d = new Date(ms)
  const today = new Date()
  const sameDay = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate()
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return sameDay ? hhmm : `${String(d.getMonth() + 1)}/${String(d.getDate())} ${hhmm}`
}

/**
 * Build the 产物 panel.
 * @param deps - current-session accessor, the 文件 editor opener for
 * workspace-relative rows, and the shared status line.
 */
export function buildDeliverablesPanel(deps: {
  getSessionId(): string | undefined
  openFile(rel: string): void
  setStatus(message: string, kind?: 'info' | 'error'): void
}): DeliverablesPanel {
  const el = document.createElement('div')
  el.className = 'yp-wb-dlvpanel'

  const strip = document.createElement('div')
  strip.className = 'yp-wb-termstrip'
  const hint = document.createElement('span')
  hint.className = 'yp-wb-dlvhint'
  hint.textContent = '本会话产出/修改过的文件'
  const refreshBtn = document.createElement('button')
  refreshBtn.type = 'button'
  refreshBtn.className = 'yp-wb-btn'
  refreshBtn.textContent = '刷新'
  strip.append(hint, refreshBtn)

  const scroll = document.createElement('div')
  scroll.className = 'yp-wb-dlvscroll'
  el.append(strip, scroll)

  let loadedFor: string | undefined
  let request = 0
  let disposed = false

  const render = (rows: readonly DeliverableRow[]): void => {
    scroll.textContent = ''
    if (rows.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'yp-wb-empty'
      empty.textContent = '本会话还没有产物。智能体写入或修改文件后会出现在这里。'
      scroll.appendChild(empty)
      return
    }
    for (const row of rows) {
      const item = document.createElement('button')
      item.type = 'button'
      item.className = 'yp-wb-dlvrow'
      item.dataset.gone = String(!row.exists)
      const name = document.createElement('span')
      name.className = 'yp-wb-dlvname'
      const shown = row.rel ?? row.path
      const cut = Math.max(shown.lastIndexOf('/'), shown.lastIndexOf('\\'))
      name.textContent = cut >= 0 ? shown.slice(cut + 1) : shown
      const dir = document.createElement('span')
      dir.className = 'yp-wb-dlvdir'
      dir.textContent = row.rel !== null
        ? (cut >= 0 ? row.rel.slice(0, cut) : '')
        : (cut >= 0 ? row.path.slice(0, cut) : row.path)
      const meta = document.createElement('span')
      meta.className = 'yp-wb-dlvmeta'
      const bits: string[] = []
      if (row.count > 1) bits.push(`${String(row.count)} 次`)
      const stamp = timeLabel(row.lastTime)
      if (stamp.length > 0) bits.push(stamp)
      if (!row.exists) bits.push('已删除')
      else if (row.rel === null) bits.push('工作区外')
      meta.textContent = bits.join(' · ')
      item.append(name, dir, meta)
      if (row.rel !== null && row.exists) {
        item.title = '在文件页打开'
        item.addEventListener('click', () => { deps.openFile(row.rel ?? '') })
      } else {
        item.title = row.exists ? '在工作区外,点击复制绝对路径' : '文件已不存在'
        if (row.exists) {
          item.addEventListener('click', () => {
            void navigator.clipboard?.writeText(row.path).then(
              () => { deps.setStatus('已复制绝对路径', 'info') },
              () => { deps.setStatus('复制失败') },
            )
          })
        } else {
          item.disabled = true
        }
      }
      scroll.appendChild(item)
    }
  }

  const load = (force: boolean): void => {
    if (disposed) return
    const sessionId = deps.getSessionId()
    const token = ++request
    if (sessionId === undefined) {
      loadedFor = undefined
      render([])
      return
    }
    if (!force && loadedFor === sessionId) return
    if (loadedFor !== sessionId) render([])
    dput<{ items: DeliverableRow[] }>({ op: 'deliverables', sessionId })
      .then((data) => {
        if (disposed || token !== request || deps.getSessionId() !== sessionId) return
        loadedFor = sessionId
        render(data.items)
      })
      .catch((err: unknown) => {
        if (!disposed && token === request && deps.getSessionId() === sessionId) deps.setStatus(err instanceof Error ? err.message : String(err))
      })
  }
  refreshBtn.addEventListener('click', () => { load(true) })

  return {
    el,
    // Re-pull on every show: cheap (one event-log replay host-side) and the
    // session usually produced more since the last look.
    onShow: () => { load(true) },
    dispose: () => { disposed = true; request++; el.remove() },
  }
}
