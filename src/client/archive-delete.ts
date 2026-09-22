/**
 * 原生功能优化 · 已归档会话可删除 (`optArchiveDelete`) — client graft onto DSH's
 * own Archived-sessions settings page (0.1.6 `ui-settings-unarchive-sessions`).
 * The native page lists the archive set (title + workspace · time) with one
 * Unarchive per row and nothing else; DSH has no session delete anywhere. This
 * module appends, to every native row, the on-disk size and a two-step 删除
 * button that calls the plugin's `/ypuddin/archived` route (which rm's the
 * session's own directory, detaches it from its workspace and prunes the
 * archive entry — see host `archive-delete.ts`).
 *
 * Row → id: the native rows carry no id. They are derived, in order, from
 * `[...archivedSessionIds].reverse()` filtered to ids with a loaded summary,
 * then filtered by the search box; the label is `summary.displayTitle`. The
 * plugin reads the same two client stores (`workspaces.list`, `sessions.list`)
 * and pairs rows with candidates by title IN ORDER — duplicates pair
 * positionally, which stays correct because the native search is a pure filter
 * (order-preserving). A row whose title matches no remaining candidate simply
 * gets no button (never a guess).
 *
 * Grafted nodes are appended after React's own children; React reconciles only
 * its own, so they ride along until the row unmounts. Each processed row is
 * stamped `data-yp-arch=<id>` so re-renders re-pair only the rows that changed.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/archive-delete
 */

import type { RemoteAccessStore } from './store.ts'

const ROUTE = '/ypuddin/archived'
const STYLE_ID = 'ypuddin-archive-delete-style'
/** Sizes are re-read from the host at most this often while the page is open. */
const SIZE_TTL_MS = 8_000
/** An armed 删除 disarms itself after this long without the confirming click. */
const ARM_MS = 4_000

const CSS = `
.yp-arch-size { margin-left: 6px; opacity: .75; white-space: nowrap; }
.yp-arch-del {
  appearance: none; margin-left: 6px; padding: 3px 9px; font: inherit; font-size: 12px; line-height: 1.2;
  border: 1px solid var(--dsw-alias-label-error, #d54941); border-radius: 6px; background: transparent;
  color: var(--dsw-alias-label-error, #d54941); cursor: pointer; white-space: nowrap; flex: none;
}
.yp-arch-del:hover { background: var(--dsw-alias-interactive-bg-hover-danger, rgba(213,73,65,.08)); }
.yp-arch-del[data-armed] { background: var(--dsw-alias-label-error, #d54941); color: #fff; }
.yp-arch-del:disabled { opacity: .5; cursor: default; }
`

export type ArchiveSessionsFace = { list?: { getSnapshot(): { byId: Record<string, { displayTitle: string } | undefined> }; subscribe(cb: () => void): () => void }; refresh?: () => void | Promise<void> }
export type ArchiveWorkspacesFace = { list?: { getSnapshot(): { archivedSessionIds: readonly string[] }; subscribe(cb: () => void): () => void } }

type Sizes = { at: number; bytes: Map<string, number | null> }

function fmtBytes(bytes: number | null): string {
  if (bytes === null) return '?'
  if (bytes < 1024) return `${String(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

async function put<T>(body: object): Promise<T> {
  const res = await fetch(ROUTE, { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const json = (await res.json().catch(() => ({}))) as { error?: string }
  if (!res.ok) throw new Error(json.error ?? `HTTP ${String(res.status)}`)
  return json as T
}

/**
 * Install the graft; active only while `uiOptimize && optArchiveDelete`.
 * @param store - plugin settings store.
 * @param sessions - lazy `ctx.get('sessions')` (may be undefined early in boot).
 * @param workspaces - lazy `ctx.get('workspaces')`.
 * @returns disposer.
 */
export function installArchiveDelete(
  store: RemoteAccessStore,
  sessions: () => ArchiveSessionsFace | undefined,
  workspaces: () => ArchiveWorkspacesFace | undefined,
): () => void {
  let observer: MutationObserver | undefined
  let sizes: Sizes | undefined
  let sizesInFlight: Promise<void> | undefined
  let scheduled = false

  const ensureStyle = (): void => {
    if (document.getElementById(STYLE_ID) !== null) return
    const style = document.createElement('style')
    style.id = STYLE_ID
    style.textContent = CSS
    document.head.appendChild(style)
  }

  /** Native rows of the archived page: `li` with an identity block holding a title span, inside the settings dialog. */
  const nativeRows = (): HTMLElement[] => {
    // 0.1.7 renders archived sessions in the workspace tree with an explicit id.
    const treeRows = Array.from(document.querySelectorAll<HTMLElement>('[data-row-key^="session:"]'))
    if (treeRows.length) {
      const archived = new Set(workspaces()?.list?.getSnapshot().archivedSessionIds ?? [])
      return treeRows.filter(row => row.dataset.ypArch !== undefined || archived.has(row.dataset.rowKey?.slice(8) ?? ''))
    }
    return Array.from(document.querySelectorAll<HTMLElement>("[role='dialog'] li[class*='_row']"))
      .filter(row => row.querySelector("[class*='_identity'] > [class*='_title']") !== null && row.querySelector('button') !== null)
  }

  const refreshSizes = (): void => {
    if (sizesInFlight !== undefined || (sizes !== undefined && Date.now() - sizes.at < SIZE_TTL_MS)) return
    sizesInFlight = put<{ items: { id: string; sizeBytes: number | null }[] }>({ op: 'list' })
      .then((snap) => {
        sizes = { at: Date.now(), bytes: new Map(snap.items.map(item => [item.id, item.sizeBytes])) }
        paintSizes()
      })
      .catch(() => undefined)
      .finally(() => { sizesInFlight = undefined })
  }

  const paintSizes = (): void => {
    if (sizes === undefined) return
    for (const row of nativeRows()) {
      const id = row.dataset.ypArch
      if (id === undefined) continue
      const meta = row.querySelector<HTMLElement>("[class*='_meta']")
      if (meta === null) {
        const button = row.querySelector<HTMLButtonElement>('.yp-arch-del')
        if (button) button.title = `从硬盘删除该会话目录并回收 ${fmtBytes(sizes.bytes.get(id) ?? null)}(不可恢复)`
        continue
      }
      let tag = meta.querySelector<HTMLElement>('.yp-arch-size')
      if (tag === null) {
        tag = document.createElement('span')
        tag.className = 'yp-arch-size'
        meta.appendChild(tag)
      }
      const bytes = sizes.bytes.get(id)
      const text = bytes === undefined ? '' : ` · ${fmtBytes(bytes)}`
      // Change guard: this runs from a body-wide MutationObserver, and setting an
      // identical textContent still emits a mutation — write only when it differs.
      if (tag.textContent !== text) tag.textContent = text
    }
  }

  const deleteOne = async (id: string, button: HTMLButtonElement): Promise<void> => {
    button.disabled = true
    button.textContent = '删除中…'
    try {
      const result = await put<{ deleted: boolean; sizeBytes: number }>({ op: 'delete', sessionId: id })
      button.textContent = result.deleted ? `已回收 ${fmtBytes(result.sizeBytes)}` : '已移除'
      sizes = undefined
      // The host pushes the archive-set change; the summary store needs a
      // re-pull so the row (joined on a loaded summary) goes away too.
      void sessions()?.refresh?.()
    } catch (err) {
      button.disabled = false
      button.textContent = err instanceof Error ? err.message : '删除失败'
      setTimeout(() => { if (button.isConnected) { button.textContent = '删除'; delete button.dataset.armed } }, 3000)
    }
  }

  const graftRow = (row: HTMLElement, id: string): void => {
    row.dataset.ypArch = id
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'yp-arch-del'
    button.textContent = '删除'
    button.title = '从硬盘删除该会话目录并回收磁盘(不可恢复)'
    let disarm: ReturnType<typeof setTimeout> | undefined
    button.addEventListener('click', (event) => {
      event.stopPropagation()
      if (button.dataset.armed === undefined) {
        button.dataset.armed = ''
        button.textContent = '确认删除?'
        disarm = setTimeout(() => { delete button.dataset.armed; button.textContent = '删除' }, ARM_MS)
        return
      }
      if (disarm !== undefined) clearTimeout(disarm)
      void deleteOne(id, button)
    })
    row.appendChild(button)
  }

  /** Pair every un-stamped native row with an archived id by title, in order. */
  const pass = (): void => {
    scheduled = false
    const rows = nativeRows()
    if (rows.length === 0) return
    const byId = sessions()?.list?.getSnapshot().byId
    const archived = workspaces()?.list?.getSnapshot().archivedSessionIds
    if (byId === undefined || archived === undefined) return
    ensureStyle()
    // Candidates in the native page's order (newest archive first), summaries only.
    const archivedSet = new Set(archived)
    const candidates = [...archived].reverse().filter(id => byId[id] !== undefined)
    const consumed = new Set<string>()
    for (const row of rows) {
      const stamped = row.dataset.ypArch
      if (stamped !== undefined && !archivedSet.has(stamped)) {
        row.querySelector('.yp-arch-del')?.remove()
        row.querySelector('.yp-arch-size')?.remove()
        delete row.dataset.ypArch
        continue
      }
      if (stamped !== undefined) {
        // Keep stamped rows out of the candidate pool so newcomers pair correctly.
        if (row.querySelector('.yp-arch-del') !== null) { consumed.add(stamped); continue }
        delete row.dataset.ypArch
      }
    }
    for (const row of rows) {
      if (row.dataset.ypArch !== undefined) continue
      const title = row.querySelector("[class*='_identity'] > [class*='_title']")?.textContent ?? ''
      const explicit = row.dataset.rowKey?.startsWith('session:') ? row.dataset.rowKey.slice(8) : undefined
      const id = explicit !== undefined
        ? (archivedSet.has(explicit) ? explicit : undefined)
        : candidates.find(candidate => !consumed.has(candidate) && byId[candidate]?.displayTitle === title)
      if (id === undefined) continue
      consumed.add(id)
      graftRow(row, id)
    }
    paintSizes()
    refreshSizes()
  }

  const schedule = (): void => {
    if (scheduled) return
    scheduled = true
    queueMicrotask(pass)
  }

  const enable = (): void => {
    if (observer !== undefined) return
    observer = new MutationObserver(schedule)
    observer.observe(document.body, { childList: true, subtree: true })
    schedule()
  }
  const disable = (): void => {
    observer?.disconnect()
    observer = undefined
    for (const row of nativeRows()) {
      row.querySelector('.yp-arch-del')?.remove()
      row.querySelector('.yp-arch-size')?.remove()
      delete row.dataset.ypArch
    }
    document.getElementById(STYLE_ID)?.remove()
  }

  const sync = (): void => {
    const value = store.getSnapshot().value
    if (value?.uiOptimize === true && value.optArchiveDelete !== false) enable()
    else disable()
  }
  const unsubscribe = store.subscribe(sync)
  sync()
  return () => {
    unsubscribe()
    disable()
  }
}
