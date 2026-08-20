/**
 * 文件工作台 · Git 面板 — the working-tree half of the git feature (the branch
 * bar and commit graph live in `git-ui.ts`): staged / unstaged / untracked
 * file lists with per-file stage / unstage / discard (two-step arm), a colored
 * unified-diff viewer, and a commit box that commits ONLY what is staged
 * (`commitStaged`), unlike the bar's convenience `add -A` commit.
 *
 * All operations ride the session-scoped `/ypuddin/git` route: the browser
 * sends only the sessionId and repo-relative paths; the host resolves the
 * directory and runs argv git behind `--` separators.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/workbench-git
 */

import { escapeHtml } from './workbench-hl.ts'

const GIT_ROUTE = '/ypuddin/git'

interface GitFileStatus { path: string; staged: boolean; unstaged: boolean; untracked: boolean; code: string; renamedFrom?: string }

/** Panel factory result: element, show-time refresh hook, teardown. */
export interface GitPanel { el: HTMLElement; refresh(): void; dispose(): void }

/** PUT one op to the git route; throws the host's error message. */
async function gput<T>(body: object): Promise<T> {
  const res = await fetch(GIT_ROUTE, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const payload = await res.json().catch(() => undefined) as (T & { error?: string; repo?: boolean }) | undefined
  if (!res.ok) throw new Error(payload?.error ?? `HTTP ${String(res.status)}`)
  if (payload === undefined) throw new Error('响应解析失败')
  return payload
}

/** Color one unified diff into safe HTML rows. */
export function renderDiff(diff: string): string {
  if (diff.trim().length === 0) return '<div class="yp-wb-empty">没有差异(可能是二进制文件或仅模式变更)。</div>'
  const out: string[] = []
  for (const line of diff.split('\n')) {
    const cls = line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ') || line.startsWith('index ')
      ? 'meta'
      : line.startsWith('@@')
        ? 'hunk'
        : line.startsWith('+')
          ? 'add'
          : line.startsWith('-')
            ? 'del'
            : ''
    out.push(`<div class="yp-gitdiff-line${cls === '' ? '' : ` yp-gitdiff-${cls}`}">${escapeHtml(line.length > 0 ? line : ' ')}</div>`)
  }
  return out.join('')
}

/**
 * Build the git working-tree panel.
 * @param deps - current-session accessor + shared status line.
 * @returns the element, a refresh hook (called when the tab becomes visible), and the disposer.
 */
export function buildGitPanel(deps: {
  getSessionId(): string | undefined
  setStatus(message: string, kind?: 'info' | 'error'): void
}): GitPanel {
  const el = document.createElement('div')
  el.className = 'yp-wb-gitpanel'

  // --- commit box ---
  const commitRow = document.createElement('div')
  commitRow.className = 'yp-wb-gitcommit'
  const message = document.createElement('input')
  message.className = 'yp-wb-input'
  message.placeholder = '提交信息(仅提交已暂存的更改)'
  const commitBtn = document.createElement('button')
  commitBtn.type = 'button'
  commitBtn.className = 'yp-wb-btn yp-wb-btn-primary'
  commitBtn.textContent = '提交'
  const refreshBtn = document.createElement('button')
  refreshBtn.type = 'button'
  refreshBtn.className = 'yp-wb-btn'
  refreshBtn.textContent = '刷新'
  commitRow.append(message, commitBtn, refreshBtn)

  const lists = document.createElement('div')
  lists.className = 'yp-wb-gitlists'

  // --- diff view (replaces the lists while open) ---
  const diffView = document.createElement('div')
  diffView.className = 'yp-wb-gitdiffview'
  diffView.style.display = 'none'
  const diffBar = document.createElement('div')
  diffBar.className = 'yp-wb-viewbar'
  const diffBack = document.createElement('button')
  diffBack.type = 'button'
  diffBack.className = 'yp-wb-btn'
  diffBack.textContent = '◀ 返回'
  const diffPath = document.createElement('span')
  diffPath.className = 'yp-wb-path'
  diffBar.append(diffBack, diffPath)
  const diffBody = document.createElement('div')
  diffBody.className = 'yp-gitdiff'
  diffView.append(diffBar, diffBody)

  el.append(commitRow, lists, diffView)

  let files: GitFileStatus[] = []
  let armedDiscard = ''
  let busy = false
  let isRepo = true

  const closeDiff = (): void => {
    diffView.style.display = 'none'
    lists.style.display = ''
    commitRow.style.display = ''
  }
  diffBack.addEventListener('click', closeDiff)

  const openDiff = async (file: GitFileStatus, staged: boolean): Promise<void> => {
    const sessionId = deps.getSessionId()
    if (sessionId === undefined) return
    try {
      const res = await gput<{ diff: string }>({ op: 'filediff', sessionId, path: file.path, staged, untracked: file.untracked })
      diffPath.textContent = file.path
      diffPath.title = file.path
      diffBody.innerHTML = renderDiff(res.diff)
      lists.style.display = 'none'
      commitRow.style.display = 'none'
      diffView.style.display = ''
      diffBody.scrollTop = 0
    } catch (err) {
      deps.setStatus(err instanceof Error ? err.message : String(err))
    }
  }

  const run = async (op: 'stage' | 'unstage' | 'discard', paths: string[]): Promise<void> => {
    const sessionId = deps.getSessionId()
    if (sessionId === undefined || busy) return
    busy = true
    try {
      const res = await gput<{ files: GitFileStatus[] }>({ op, sessionId, paths })
      files = res.files
      deps.setStatus('')
      render()
    } catch (err) {
      deps.setStatus(err instanceof Error ? err.message : String(err))
    } finally {
      busy = false
    }
  }

  const mkAct = (label: string, tip: string): HTMLButtonElement => {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'yp-wb-act'
    btn.textContent = label
    btn.title = tip
    return btn
  }

  const buildFileRow = (file: GitFileStatus, staged: boolean): HTMLElement => {
    const row = document.createElement('div')
    row.className = 'yp-wb-row yp-wb-gitrow'
    const code = document.createElement('span')
    code.className = 'yp-wb-gitcode'
    code.dataset.code = file.untracked ? '?' : file.code[0] ?? 'M'
    code.textContent = file.untracked ? 'U' : (staged ? file.code[0] : file.code[file.code.length - 1]) || 'M'
    const name = document.createElement('span')
    name.className = 'yp-wb-name yp-wb-gitpath'
    name.textContent = file.path
    name.title = file.renamedFrom !== undefined ? `${file.renamedFrom} → ${file.path}` : file.path
    row.append(code, name)
    if (staged) {
      const unstage = mkAct('−', '取消暂存')
      unstage.addEventListener('click', (e) => { e.stopPropagation(); void run('unstage', [file.path]) })
      row.append(unstage)
    } else {
      const stage = mkAct('+', '暂存')
      stage.addEventListener('click', (e) => { e.stopPropagation(); void run('stage', [file.path]) })
      row.append(stage)
      if (!file.untracked) {
        const discard = mkAct(armedDiscard === file.path ? '确认?' : '⟲', '放弃工作区改动(不可恢复)')
        if (armedDiscard === file.path) discard.dataset.armed = 'true'
        discard.addEventListener('click', (e) => {
          e.stopPropagation()
          if (armedDiscard !== file.path) { armedDiscard = file.path; render(); return }
          armedDiscard = ''
          void run('discard', [file.path])
        })
        row.append(discard)
      }
    }
    row.addEventListener('click', () => { void openDiff(file, staged) })
    return row
  }

  const section = (label: string, rows: HTMLElement[], action?: HTMLButtonElement): HTMLElement => {
    const box = document.createElement('div')
    box.className = 'yp-wb-gitsection'
    const head = document.createElement('div')
    head.className = 'yp-wb-gitsechead'
    const title = document.createElement('span')
    title.textContent = `${label}(${String(rows.length)})`
    head.appendChild(title)
    if (action !== undefined && rows.length > 0) head.appendChild(action)
    box.appendChild(head)
    for (const row of rows) box.appendChild(row)
    return box
  }

  const render = (): void => {
    lists.textContent = ''
    if (!isRepo) {
      const empty = document.createElement('div')
      empty.className = 'yp-wb-empty'
      empty.textContent = '当前会话的工作区不是 git 仓库。'
      lists.appendChild(empty)
      return
    }
    const staged = files.filter(file => file.staged)
    const unstaged = files.filter(file => !file.untracked && file.unstaged)
    const untracked = files.filter(file => file.untracked)
    if (staged.length + unstaged.length + untracked.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'yp-wb-empty'
      empty.textContent = '工作区干净,没有待提交的更改。'
      lists.appendChild(empty)
      return
    }
    const stageAll = document.createElement('button')
    stageAll.type = 'button'
    stageAll.className = 'yp-wb-act'
    stageAll.textContent = '全部 +'
    stageAll.title = '暂存全部'
    stageAll.style.display = 'block'
    stageAll.addEventListener('click', () => {
      void run('stage', [...unstaged, ...untracked].map(file => file.path))
    })
    const unstageAll = document.createElement('button')
    unstageAll.type = 'button'
    unstageAll.className = 'yp-wb-act'
    unstageAll.textContent = '全部 −'
    unstageAll.title = '全部取消暂存'
    unstageAll.style.display = 'block'
    unstageAll.addEventListener('click', () => { void run('unstage', staged.map(file => file.path)) })
    lists.appendChild(section('已暂存', staged.map(file => buildFileRow(file, true)), unstageAll))
    lists.appendChild(section('更改', unstaged.map(file => buildFileRow(file, false)), stageAll))
    lists.appendChild(section('未跟踪', untracked.map(file => buildFileRow(file, false))))
  }

  const refresh = (): void => {
    const sessionId = deps.getSessionId()
    if (sessionId === undefined) { isRepo = false; files = []; render(); return }
    gput<{ files?: GitFileStatus[]; error?: string; repo?: boolean }>({ op: 'filestatus', sessionId })
      .then((res) => {
        // The route answers { repo:false } for sessions without a repository.
        if (res.repo === false || res.files === undefined) { isRepo = false; files = [] } else {
          isRepo = true
          files = res.files
        }
        armedDiscard = ''
        closeDiff()
        render()
      })
      .catch((err: unknown) => { deps.setStatus(err instanceof Error ? err.message : String(err)) })
  }

  const commit = async (): Promise<void> => {
    const sessionId = deps.getSessionId()
    const text = message.value.trim()
    if (sessionId === undefined || text.length === 0) return
    commitBtn.disabled = true
    try {
      const res = await gput<{ message: string; files: GitFileStatus[] }>({ op: 'commitStaged', sessionId, message: text })
      message.value = ''
      files = res.files
      deps.setStatus(res.message.split('\n')[0] ?? '已提交', 'info')
      render()
    } catch (err) {
      deps.setStatus(err instanceof Error ? err.message : String(err))
    } finally {
      commitBtn.disabled = false
    }
  }
  commitBtn.addEventListener('click', () => { void commit() })
  message.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void commit()
  })
  refreshBtn.addEventListener('click', refresh)

  return {
    el,
    refresh,
    dispose: () => { el.remove() },
  }
}
