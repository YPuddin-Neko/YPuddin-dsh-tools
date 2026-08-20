/**
 * 文件工作台 — the browser half of the right-side file panel: a drawer handle
 * on the window's right edge opens a resizable dock showing the CURRENT
 * session's workspace as a lazy tree, with inline text editing (atomic save on
 * the host side), image preview, create/rename/delete, all through the
 * session-scoped `/ypuddin/workbench` route (the browser names only the
 * session; the host resolves the directory).
 *
 * Interaction model (the trimmed core of DSH-better-sidebar):
 *  - folder rows expand lazily and remember their state per session;
 *  - file rows open a full-panel viewer: textarea editor (Cmd/Ctrl+S or the
 *    save button, dirty dot, leave guard), image preview, or a typed refusal
 *    for binaries/oversize;
 *  - row actions on hover: rename (inline input), delete (two-step arm);
 *  - the header creates files/folders in the selected directory;
 *  - the panel width drags at its left edge and persists.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/workbench
 */

import type { RemoteAccessStore } from './store.ts'

/** Route the panel talks to (PUT ops, session-scoped). */
const WORKBENCH_ROUTE = '/ypuddin/workbench'

/** The sessions handle the panel follows (same face the git bar reads). */
export interface WorkbenchSessionSource {
  get(): string | undefined
  subscribe(callback: () => void): () => void
}

interface WbEntry { name: string; dir: boolean; hidden: boolean; symlink: boolean; broken: boolean }
interface WbLevel { entries: WbEntry[]; truncated: boolean }
type WbRead =
  | { kind: 'text'; content: string; size: number }
  | { kind: 'image'; dataUrl: string; size: number }
  | { kind: 'binary' | 'too-large'; size: number }

const STYLE_ID = 'ypuddin-workbench-style'
const WIDTH_KEY = 'yp-wb-width'
const OPEN_KEY = 'yp-wb-open'

const CSS = `
.yp-wb-handle {
  position: fixed;
  right: 0;
  top: 50%;
  transform: translateY(-50%);
  z-index: 91;
  writing-mode: vertical-rl;
  letter-spacing: 2px;
  padding: 10px 4px;
  font-size: 12px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.2));
  border-right: none;
  border-radius: 8px 0 0 8px;
  background: var(--dsw-alias-bg-layer-2, #f5f6f7);
  color: var(--dsw-alias-label-secondary, #555);
  cursor: pointer;
  opacity: .75;
  transition: opacity .16s, background .16s;
}
.yp-wb-handle:hover { opacity: 1; background: var(--dsw-alias-bg-layer-3, #fff); }
.yp-wb {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: 92;
  display: flex;
  flex-direction: column;
  background: var(--dsw-alias-bg-layer-2, #fff);
  border-left: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.2));
  box-shadow: -8px 0 28px rgba(0,0,0,.12);
  color: var(--dsw-alias-label-primary, #1f2329);
  font-size: 13px;
}
.yp-wb-resize {
  position: absolute;
  left: -3px;
  top: 0;
  bottom: 0;
  width: 7px;
  cursor: col-resize;
}
.yp-wb-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 9px 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.16));
  flex: none;
}
.yp-wb-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
}
.yp-wb-btn {
  appearance: none;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.24));
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-3, #fff);
  color: var(--dsw-alias-label-secondary, #555);
  font: inherit;
  font-size: 12px;
  line-height: 1;
  padding: 5px 8px;
  cursor: pointer;
  white-space: nowrap;
}
.yp-wb-btn:hover { color: var(--dsw-alias-label-primary, #1f2329); border-color: var(--dsw-alias-label-dimmed, #999); }
.yp-wb-btn:disabled { opacity: .5; cursor: default; }
.yp-wb-btn[data-armed="true"] {
  background: var(--dsw-alias-label-error, #d54941);
  border-color: var(--dsw-alias-label-error, #d54941);
  color: #fff;
}
.yp-wb-error {
  flex: none;
  margin: 0;
  padding: 6px 12px;
  font-size: 12px;
  color: var(--dsw-alias-label-error, #d54941);
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.16));
  word-break: break-all;
}
.yp-wb-newrow {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.16));
  flex: none;
}
.yp-wb-input {
  flex: 1;
  min-width: 0;
  height: 26px;
  padding: 0 8px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.3));
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-3, #fff);
  color: var(--dsw-alias-label-primary, #1f2329);
  font: inherit;
  font-size: 12px;
}
.yp-wb-input:focus { outline: none; border-color: var(--dsw-alias-brand-primary, #3370ff); }
.yp-wb-body { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.yp-wb-tree { flex: 1; overflow: auto; padding: 4px 0 12px; }
.yp-wb-row {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 0 8px 0 0;
  height: 26px;
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
}
.yp-wb-row:hover { background: var(--dsw-alias-bg-layer-3, rgba(128,128,128,.08)); }
.yp-wb-row[data-selected="true"] { background: var(--dsw-alias-bg-layer-3, rgba(128,128,128,.12)); }
.yp-wb-arrow { flex: none; width: 14px; text-align: center; font-size: 9px; color: var(--dsw-alias-label-dimmed, #999); }
.yp-wb-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.yp-wb-row[data-hidden="true"] .yp-wb-name { opacity: .55; }
.yp-wb-row[data-broken="true"] .yp-wb-name { color: var(--dsw-alias-label-error, #d54941); }
.yp-wb-row[data-dir="true"] .yp-wb-name { font-weight: 500; }
.yp-wb-link { flex: none; font-size: 10px; color: var(--dsw-alias-label-dimmed, #999); }
.yp-wb-act {
  flex: none;
  display: none;
  appearance: none;
  border: none;
  background: none;
  padding: 2px 4px;
  font-size: 12px;
  line-height: 1;
  color: var(--dsw-alias-label-dimmed, #999);
  cursor: pointer;
  border-radius: 4px;
}
.yp-wb-row:hover .yp-wb-act { display: block; }
.yp-wb-act:hover { color: var(--dsw-alias-label-primary, #1f2329); background: var(--dsw-alias-border-l2, rgba(128,128,128,.2)); }
.yp-wb-act[data-armed="true"] { display: block; color: #fff; background: var(--dsw-alias-label-error, #d54941); }
.yp-wb-empty { padding: 18px 14px; font-size: 12px; color: var(--dsw-alias-label-tertiary, #888); }
.yp-wb-view { flex: 1; min-height: 0; display: none; flex-direction: column; }
.yp-wb[data-mode="view"] .yp-wb-tree { display: none; }
.yp-wb[data-mode="view"] .yp-wb-view { display: flex; }
.yp-wb-viewbar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.16));
  flex: none;
}
.yp-wb-path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  direction: rtl;
  text-align: left;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary, #555);
}
.yp-wb-dirty { flex: none; color: var(--dsw-alias-brand-primary, #3370ff); font-size: 16px; line-height: 1; display: none; }
.yp-wb[data-dirty="true"] .yp-wb-dirty { display: block; }
.yp-wb-editor {
  flex: 1;
  min-height: 0;
  resize: none;
  border: none;
  outline: none;
  padding: 10px 12px;
  background: var(--dsw-alias-bg-layer-2, #fff);
  color: var(--dsw-alias-label-primary, #1f2329);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12.5px;
  line-height: 1.6;
  tab-size: 4;
  white-space: pre;
}
.yp-wb-imgwrap {
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: auto;
  padding: 12px;
  background:
    repeating-conic-gradient(rgba(128,128,128,.12) 0% 25%, transparent 0% 50%) 0 0 / 18px 18px;
}
.yp-wb-imgwrap img { max-width: 100%; max-height: 100%; object-fit: contain; }
.yp-wb-note { flex: 1; padding: 20px 14px; font-size: 12px; color: var(--dsw-alias-label-tertiary, #888); }
`

/** PUT one op to the workbench route; throws the host's error message. */
async function wput<T>(body: object): Promise<T> {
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

/** Join a workspace-relative directory and a child name. */
function joinRel(dir: string, name: string): string {
  return dir === '' ? name : `${dir}/${name}`
}

/** Parent of a workspace-relative path ('' at the root). */
function parentRel(rel: string): string {
  const at = rel.lastIndexOf('/')
  return at < 0 ? '' : rel.slice(0, at)
}

/** A creatable/renamable entry name: one path segment, no separators or traversal. */
function validName(name: string): boolean {
  return name.length > 0 && name.length <= 255 && !/[\\/\0]/.test(name) && name !== '.' && name !== '..'
}

/**
 * Mount the file workbench: the right-edge handle plus the dock panel,
 * following the workbench toggle and the current session.
 * @param store - the shared settings store (workbenchEnabled gate).
 * @param sessions - current-session handle (id + change subscription).
 * @returns the disposer tearing everything down.
 */
export function installWorkbench(store: RemoteAccessStore, sessions: WorkbenchSessionSource): () => void {
  let styleEl: HTMLStyleElement | null = document.getElementById(STYLE_ID) as HTMLStyleElement | null
  if (styleEl === null) {
    styleEl = document.createElement('style')
    styleEl.id = STYLE_ID
    styleEl.textContent = CSS
    document.head.appendChild(styleEl)
  }

  // --- static DOM ---
  const handle = document.createElement('button')
  handle.type = 'button'
  handle.className = 'yp-wb-handle'
  handle.textContent = '文件'
  handle.title = '打开文件工作台'
  handle.style.display = 'none'

  const panel = document.createElement('div')
  panel.className = 'yp-wb'
  panel.style.display = 'none'

  const resizer = document.createElement('div')
  resizer.className = 'yp-wb-resize'

  const head = document.createElement('div')
  head.className = 'yp-wb-head'
  const title = document.createElement('span')
  title.className = 'yp-wb-title'
  const mkBtn = (label: string, tip: string): HTMLButtonElement => {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'yp-wb-btn'
    btn.textContent = label
    btn.title = tip
    return btn
  }
  const newFileBtn = mkBtn('+文件', '在所选目录新建文件')
  const newDirBtn = mkBtn('+目录', '在所选目录新建文件夹')
  const refreshBtn = mkBtn('刷新', '重新读取目录树')
  const closeBtn = mkBtn('✕', '收起面板')
  head.append(title, newFileBtn, newDirBtn, refreshBtn, closeBtn)

  const errorBar = document.createElement('p')
  errorBar.className = 'yp-wb-error'
  errorBar.style.display = 'none'

  const newRow = document.createElement('div')
  newRow.className = 'yp-wb-newrow'
  newRow.style.display = 'none'
  const newInput = document.createElement('input')
  newInput.className = 'yp-wb-input'
  const newOk = mkBtn('确定', '')
  const newCancel = mkBtn('取消', '')
  newRow.append(newInput, newOk, newCancel)

  const body = document.createElement('div')
  body.className = 'yp-wb-body'
  const tree = document.createElement('div')
  tree.className = 'yp-wb-tree'

  const view = document.createElement('div')
  view.className = 'yp-wb-view'
  const viewbar = document.createElement('div')
  viewbar.className = 'yp-wb-viewbar'
  const backBtn = mkBtn('◀ 目录', '返回目录树')
  const pathEl = document.createElement('span')
  pathEl.className = 'yp-wb-path'
  const dirtyDot = document.createElement('span')
  dirtyDot.className = 'yp-wb-dirty'
  dirtyDot.textContent = '●'
  const saveBtn = mkBtn('保存', 'Cmd/Ctrl+S')
  viewbar.append(backBtn, pathEl, dirtyDot, saveBtn)
  const editor = document.createElement('textarea')
  editor.className = 'yp-wb-editor'
  editor.spellcheck = false
  const imgWrap = document.createElement('div')
  imgWrap.className = 'yp-wb-imgwrap'
  imgWrap.style.display = 'none'
  const viewNote = document.createElement('div')
  viewNote.className = 'yp-wb-note'
  viewNote.style.display = 'none'
  view.append(viewbar, editor, imgWrap, viewNote)

  body.append(tree, view)
  panel.append(resizer, head, errorBar, newRow, body)
  document.body.append(handle, panel)

  // --- state ---
  let mounted = false
  let open = false
  let sessionId: string | undefined
  let rootName = ''
  let hasRoot = false
  const levels = new Map<string, WbLevel>()
  const expanded = new Set<string>()
  let selectedDir = ''
  let selectedRow = ''
  /** rel of the row whose delete is armed, '' when none. */
  let armedDelete = ''
  /** rel of the row being renamed inline, '' when none. */
  let renaming = ''
  /** pending create kind, undefined when the new-row is hidden. */
  let createKind: 'file' | 'dir' | undefined
  let openFileRel = ''
  let dirty = false
  let busy = false

  const setError = (message: string): void => {
    errorBar.textContent = message
    errorBar.style.display = message.length > 0 ? '' : 'none'
  }

  const setDirty = (next: boolean): void => {
    dirty = next
    panel.dataset.dirty = String(next)
  }

  /** The leave guard: true = go ahead (not dirty, or the user let go). */
  const confirmLeave = (): boolean => !dirty || window.confirm('有未保存的修改,离开将丢失。确定?')

  // --- tree rendering ---
  const renderLevelInto = (host: HTMLElement, rel: string, depth: number): void => {
    const level = levels.get(rel)
    if (level === undefined) return
    if (rel === '' && level.entries.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'yp-wb-empty'
      empty.textContent = '工作区是空的。'
      host.appendChild(empty)
      return
    }
    for (const entry of level.entries) {
      const entryRel = joinRel(rel, entry.name)
      host.appendChild(buildRow(entry, entryRel, depth))
      if (entry.dir && expanded.has(entryRel)) renderLevelInto(host, entryRel, depth + 1)
    }
    if (level.truncated) {
      const more = document.createElement('div')
      more.className = 'yp-wb-empty'
      more.style.paddingLeft = `${String(depth * 14 + 22)}px`
      more.textContent = '(目录过大,仅显示前 500 项)'
      host.appendChild(more)
    }
  }

  const buildRow = (entry: WbEntry, rel: string, depth: number): HTMLElement => {
    const row = document.createElement('div')
    row.className = 'yp-wb-row'
    row.dataset.dir = String(entry.dir)
    row.dataset.hidden = String(entry.hidden)
    row.dataset.broken = String(entry.broken)
    row.dataset.selected = String(rel === selectedRow)
    row.style.paddingLeft = `${String(depth * 14 + 6)}px`
    const arrow = document.createElement('span')
    arrow.className = 'yp-wb-arrow'
    arrow.textContent = entry.dir ? (expanded.has(rel) ? '▾' : '▸') : ''
    const name = document.createElement('span')
    name.className = 'yp-wb-name'
    row.append(arrow, name)

    if (renaming === rel) {
      const input = document.createElement('input')
      input.className = 'yp-wb-input'
      input.value = entry.name
      name.replaceWith(input)
      const commit = (): void => {
        const next = input.value.trim()
        renaming = ''
        if (next === entry.name || !validName(next)) { renderTree(); return }
        void mutate({ op: 'rename', rel, to: joinRel(parentRel(rel), next) }, parentRel(rel))
      }
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') commit()
        if (e.key === 'Escape') { renaming = ''; renderTree() }
        e.stopPropagation()
      })
      input.addEventListener('click', (e) => { e.stopPropagation() })
      input.addEventListener('blur', () => { if (renaming === rel) { renaming = ''; renderTree() } })
      setTimeout(() => { input.focus(); input.select() }, 0)
      return row
    }

    name.textContent = entry.name
    if (entry.symlink) {
      const mark = document.createElement('span')
      mark.className = 'yp-wb-link'
      mark.textContent = entry.broken ? '⤫链接' : '⤷链接'
      row.appendChild(mark)
    }
    const renameBtn = document.createElement('button')
    renameBtn.type = 'button'
    renameBtn.className = 'yp-wb-act'
    renameBtn.textContent = '✎'
    renameBtn.title = '重命名'
    const deleteBtn = document.createElement('button')
    deleteBtn.type = 'button'
    deleteBtn.className = 'yp-wb-act'
    deleteBtn.dataset.armed = String(armedDelete === rel)
    deleteBtn.textContent = armedDelete === rel ? '确认?' : '✕'
    deleteBtn.title = entry.dir ? '删除目录及其内容' : '删除文件'
    row.append(renameBtn, deleteBtn)

    row.addEventListener('click', () => {
      if (busy) return
      armedDelete = ''
      selectedRow = rel
      if (entry.dir) {
        selectedDir = rel
        if (expanded.has(rel)) { expanded.delete(rel); renderTree(); return }
        expanded.add(rel)
        if (levels.has(rel)) { renderTree(); return }
        void loadLevel(rel)
        return
      }
      selectedDir = parentRel(rel)
      renderTree()
      if (!entry.broken) void openFile(rel)
    })
    renameBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      if (busy) return
      armedDelete = ''
      renaming = rel
      renderTree()
    })
    deleteBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      if (busy) return
      if (armedDelete !== rel) { armedDelete = rel; renderTree(); return }
      armedDelete = ''
      void mutate({ op: 'remove', rel, recursive: entry.dir }, parentRel(rel))
    })
    return row
  }

  const renderTree = (): void => {
    tree.textContent = ''
    if (sessionId === undefined) {
      const note = document.createElement('div')
      note.className = 'yp-wb-empty'
      note.textContent = '没有活跃会话。'
      tree.appendChild(note)
      return
    }
    if (!hasRoot) {
      const note = document.createElement('div')
      note.className = 'yp-wb-empty'
      note.textContent = '当前会话没有工作区目录。'
      tree.appendChild(note)
      return
    }
    renderLevelInto(tree, '', 0)
  }

  // --- data ---
  const loadLevel = async (rel: string): Promise<void> => {
    if (sessionId === undefined) return
    try {
      const level = await wput<{ root: boolean; name?: string } & WbLevel>({ op: 'list', sessionId, rel })
      if (!level.root) {
        hasRoot = false
        renderTree()
        return
      }
      hasRoot = true
      if (rel === '' && typeof level.name === 'string') {
        rootName = level.name
        title.textContent = rootName
        title.title = rootName
      }
      levels.set(rel, { entries: level.entries, truncated: level.truncated })
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      if (rel !== '') expanded.delete(rel)
    }
    renderTree()
  }

  /**
   * Re-fetch the mutated directory level. Stale caches of renamed/removed
   * subtrees are harmless: they render only through their parent's listing,
   * which no longer names them.
   */
  const reloadTouched = async (dirRel: string): Promise<void> => {
    levels.delete(dirRel)
    await loadLevel(dirRel)
  }

  const mutate = async (body: object, touchedDir: string): Promise<void> => {
    if (sessionId === undefined) return
    busy = true
    try {
      await wput({ ...body, sessionId })
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      busy = false
    }
    await reloadTouched(touchedDir)
  }

  const loadRoot = async (): Promise<void> => {
    levels.clear()
    expanded.clear()
    selectedDir = ''
    selectedRow = ''
    armedDelete = ''
    renaming = ''
    title.textContent = '文件工作台'
    hasRoot = false
    renderTree()
    await loadLevel('')
  }

  // --- file view ---
  const showView = (mode: 'editor' | 'image' | 'note'): void => {
    panel.dataset.mode = 'view'
    editor.style.display = mode === 'editor' ? '' : 'none'
    imgWrap.style.display = mode === 'image' ? '' : 'none'
    viewNote.style.display = mode === 'note' ? '' : 'none'
  }

  const closeView = (): void => {
    panel.dataset.mode = ''
    openFileRel = ''
    setDirty(false)
    editor.value = ''
    imgWrap.textContent = ''
  }

  const openFile = async (rel: string): Promise<void> => {
    if (sessionId === undefined) return
    if (openFileRel !== '' && !confirmLeave()) return
    setDirty(false)
    openFileRel = rel
    pathEl.textContent = rel
    pathEl.title = rel
    try {
      const data = await wput<WbRead>({ op: 'read', sessionId, rel })
      if (openFileRel !== rel) return
      setError('')
      if (data.kind === 'text') {
        editor.value = data.content
        saveBtn.style.display = ''
        showView('editor')
      } else if (data.kind === 'image') {
        imgWrap.textContent = ''
        const img = document.createElement('img')
        img.src = data.dataUrl
        img.alt = rel
        imgWrap.appendChild(img)
        saveBtn.style.display = 'none'
        showView('image')
      } else {
        viewNote.textContent = data.kind === 'binary'
          ? `二进制文件(${String(Math.round(data.size / 1024))} KB),不支持预览。`
          : `文件过大(${String(Math.round(data.size / 1024))} KB),超出预览上限。`
        saveBtn.style.display = 'none'
        showView('note')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      closeView()
    }
  }

  const saveFile = async (): Promise<void> => {
    if (sessionId === undefined || openFileRel === '' || editor.style.display === 'none') return
    saveBtn.disabled = true
    try {
      await wput({ op: 'write', sessionId, rel: openFileRel, content: editor.value })
      setDirty(false)
      setError('')
      saveBtn.textContent = '已保存'
      setTimeout(() => { saveBtn.textContent = '保存' }, 1200)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      saveBtn.disabled = false
    }
  }

  // --- create flow ---
  const openCreate = (kind: 'file' | 'dir'): void => {
    createKind = kind
    newRow.style.display = ''
    newInput.value = ''
    newInput.placeholder = `${kind === 'file' ? '新文件名' : '新目录名'} — 位于 ${selectedDir === '' ? rootName || '根目录' : selectedDir}`
    newInput.focus()
  }
  const closeCreate = (): void => {
    createKind = undefined
    newRow.style.display = 'none'
  }
  const commitCreate = (): void => {
    if (createKind === undefined) return
    const name = newInput.value.trim()
    if (!validName(name)) { setError('名称不能为空,且不能包含斜杠') ; return }
    const rel = joinRel(selectedDir, name)
    const dir = createKind === 'dir'
    closeCreate()
    if (!expanded.has(selectedDir) && selectedDir !== '') expanded.add(selectedDir)
    void mutate({ op: 'create', rel, dir }, selectedDir).then(() => {
      if (!dir) void openFile(rel)
    })
  }

  // --- panel open/close + resize ---
  const applyWidth = (width: number): void => {
    const max = Math.min(900, Math.round(window.innerWidth * 0.85))
    const clamped = Math.max(300, Math.min(max, Math.round(width)))
    panel.style.width = `${String(clamped)}px`
  }

  const setOpen = (next: boolean): void => {
    if (next === open) return
    if (!next && !confirmLeave()) return
    open = next
    panel.style.display = next ? '' : 'none'
    handle.style.display = next || !mounted ? 'none' : ''
    try { localStorage.setItem(OPEN_KEY, next ? '1' : '0') } catch { /* storage may be blocked */ }
    if (next) {
      closeView()
      void loadRoot()
    }
  }

  handle.addEventListener('click', () => { setOpen(true) })
  closeBtn.addEventListener('click', () => { setOpen(false) })
  refreshBtn.addEventListener('click', () => { if (!busy) void loadRoot() })
  newFileBtn.addEventListener('click', () => { openCreate('file') })
  newDirBtn.addEventListener('click', () => { openCreate('dir') })
  newOk.addEventListener('click', commitCreate)
  newCancel.addEventListener('click', closeCreate)
  newInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') commitCreate()
    if (e.key === 'Escape') closeCreate()
  })
  backBtn.addEventListener('click', () => { if (confirmLeave()) closeView() })
  saveBtn.addEventListener('click', () => { void saveFile() })
  editor.addEventListener('input', () => { setDirty(true) })
  editor.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault()
      void saveFile()
    }
  })

  resizer.addEventListener('pointerdown', (e) => {
    e.preventDefault()
    resizer.setPointerCapture(e.pointerId)
    const onMove = (ev: PointerEvent): void => { applyWidth(window.innerWidth - ev.clientX) }
    const onUp = (): void => {
      resizer.removeEventListener('pointermove', onMove)
      resizer.removeEventListener('pointerup', onUp)
      try { localStorage.setItem(WIDTH_KEY, String(panel.offsetWidth)) } catch { /* storage may be blocked */ }
    }
    resizer.addEventListener('pointermove', onMove)
    resizer.addEventListener('pointerup', onUp)
  })

  // --- feature gate + session follow ---
  const syncSession = (): void => {
    const next = sessions.get()
    if (next === sessionId) return
    if (dirty && !window.confirm('切换会话:有未保存的修改,离开将丢失。确定?')) {
      // The session already switched underneath; the guard only protects the
      // buffer — keep showing it, the next explicit action re-asks.
      return
    }
    sessionId = next
    setDirty(false)
    closeView()
    if (open) void loadRoot()
  }
  const unsubscribeSessions = sessions.subscribe(syncSession)

  const syncEnabled = (): void => {
    const on = store.getSnapshot().value?.workbenchEnabled === true
    if (on === mounted) return
    mounted = on
    if (on) {
      sessionId = sessions.get()
      let width = 380
      let wasOpen = false
      try {
        width = Number(localStorage.getItem(WIDTH_KEY) ?? '380') || 380
        wasOpen = localStorage.getItem(OPEN_KEY) === '1'
      } catch { /* storage may be blocked */ }
      applyWidth(width)
      handle.style.display = ''
      if (wasOpen) setOpen(true)
    } else {
      open = false
      panel.style.display = 'none'
      handle.style.display = 'none'
      closeView()
    }
  }
  const unsubscribeStore = store.subscribe(syncEnabled)
  syncEnabled()

  return () => {
    unsubscribeStore()
    unsubscribeSessions()
    handle.remove()
    panel.remove()
    styleEl.remove()
  }
}
