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
import { layoutGraph, graphSvg, badgeKind, timeAgo } from './git-graph.ts'

const GIT_ROUTE = '/ypuddin/git'
/** History page size (one incremental load). */
const HIST_PAGE = 60
/** History commit-row height in px — the lane SVG's rows follow it exactly. */
const HIST_ROW_H = 38

interface GitFileStatus { path: string; staged: boolean; unstaged: boolean; untracked: boolean; code: string; renamedFrom?: string }
interface GitCommitRow { sha: string; parents: string[]; author: string; time: number; refs: string[]; subject: string }

/** Panel factory result: element, show-time refresh hook, teardown. */
export interface GitPanel { el: HTMLElement; refresh(): void; dispose(): void }

/** PUT one op to the git route; throws the host's error message. */
async function gitRequest<T>(body: object): Promise<T> {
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
  getDirectory?(): string | undefined
  setStatus(message: string, kind?: 'info' | 'error'): void
}): GitPanel {
  let rootPath: string | undefined
  let displayedDirectory: string | undefined
  const gput = async <T>(body: { op?: unknown; [key: string]: unknown }): Promise<T> => {
    const response = await gitRequest<T & { rootPath?: string }>({
      ...(['stage', 'unstage', 'discard', 'commitStaged'].includes(String(body.op)) ? { expectedRoot: rootPath } : {}), ...body,
    })
    return response
  }
  const el = document.createElement('div')
  el.className = 'yp-wb-gitpanel'

  // --- 工作树 / 历史 switch ---
  const segRow = document.createElement('div')
  segRow.style.cssText = 'display:flex;align-items:center;padding:8px 10px 0;flex:none'
  const seg = document.createElement('div')
  seg.className = 'yp-wb-seg'
  const segTree = document.createElement('button')
  segTree.type = 'button'
  segTree.textContent = '工作树'
  segTree.dataset.active = 'true'
  const segHist = document.createElement('button')
  segHist.type = 'button'
  segHist.textContent = '历史'
  seg.append(segTree, segHist)
  segRow.appendChild(seg)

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

  el.append(segRow, commitRow, lists, diffView)

  let disposed = false
  let generation = 0
  let displayedSession = deps.getSessionId()
  let diffRequest = 0
  const current = (id: string, version: number): boolean =>
    !disposed && id === deps.getSessionId() && version === generation
  let files: GitFileStatus[] = []
  let commits: GitCommitRow[] = []
  let mode: 'tree' | 'history' = 'tree'
  let armedDiscard = ''
  let busy = false
  let isRepo = true
  /** History paging: no more pages behind, and one load in flight. */
  let histDone = false
  let histLoading = false

  const closeDiff = (): void => {
    diffRequest++
    diffView.style.display = 'none'
    lists.style.display = ''
    segRow.style.display = ''
    commitRow.style.display = mode === 'tree' ? '' : 'none'
  }
  diffBack.addEventListener('click', closeDiff)

  const openInDiffView = (label: string, html: string): void => {
    diffPath.textContent = label
    diffPath.title = label
    diffBody.innerHTML = html
    lists.style.display = 'none'
    segRow.style.display = 'none'
    commitRow.style.display = 'none'
    diffView.style.display = ''
    diffBody.scrollTop = 0
  }

  const openDiff = async (file: GitFileStatus, staged: boolean): Promise<void> => {
    const sessionId = deps.getSessionId()
    if (sessionId === undefined || sessionId !== displayedSession || disposed) return
    const version = generation, request = ++diffRequest
    try {
      const res = await gput<{ diff: string }>({ op: 'filediff', sessionId, path: file.path, staged, untracked: file.untracked })
      if (!current(sessionId, version) || request !== diffRequest) return
      openInDiffView(file.path, renderDiff(res.diff))
    } catch (err) {
      if (current(sessionId, version)) deps.setStatus(err instanceof Error ? err.message : String(err))
    }
  }

  const openCommit = async (commit: GitCommitRow): Promise<void> => {
    const sessionId = deps.getSessionId()
    if (sessionId === undefined || sessionId !== displayedSession || disposed) return
    const version = generation, request = ++diffRequest
    try {
      const res = await gput<{ text: string }>({ op: 'show', sessionId, path: commit.sha })
      if (!current(sessionId, version) || request !== diffRequest) return
      openInDiffView(`${commit.sha.slice(0, 8)} ${commit.subject}`, renderDiff(res.text))
    } catch (err) {
      if (current(sessionId, version)) deps.setStatus(err instanceof Error ? err.message : String(err))
    }
  }

  const run = async (op: 'stage' | 'unstage' | 'discard', paths: string[]): Promise<void> => {
    const sessionId = deps.getSessionId()
    if (sessionId === undefined || sessionId !== displayedSession || busy || disposed) return
    const version = generation
    busy = true
    try {
      const res = await gput<{ files: GitFileStatus[] }>({ op, sessionId, paths })
      if (!current(sessionId, version)) return
      files = res.files
      deps.setStatus('')
      render()
    } catch (err) {
      if (current(sessionId, version)) deps.setStatus(err instanceof Error ? err.message : String(err))
    } finally {
      if (current(sessionId, version)) busy = false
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

  /** Local-time stamp for one history row. */
  const fmtWhen = (unixSeconds: number): string => {
    const d = new Date(unixSeconds * 1000)
    const pad = (n: number): string => String(n).padStart(2, '0')
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  }

  /**
   * The 历史 tab as a lane graph: the same continuous SVG column the 图谱
   * overlay draws (shared `graphSvg`, row height matched to these two-line
   * rows), next to rows of ref badges + subject over a mono sha / author /
   * relative-time meta line. Clicking a row opens the commit's diff; a footer
   * reports paging state (scrolling near the bottom loads more).
   */
  const renderHistory = (): void => {
    lists.textContent = ''
    if (commits.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'yp-wb-empty'
      empty.textContent = isRepo ? '没有提交记录。' : '当前会话的工作区不是 git 仓库。'
      lists.appendChild(empty)
      return
    }
    const rows = document.createElement('div')
    rows.className = 'yp-wb-githrows'
    for (const commit of commits) {
      const row = document.createElement('div')
      row.className = 'yp-wb-githrow'
      if (commit.parents.length > 1) row.dataset.merge = ''
      const line1 = document.createElement('div')
      line1.className = 'yp-wb-githrow-line1'
      // `origin/HEAD` mirrors the default branch — pure noise as a badge.
      for (const ref of commit.refs.filter(r => r !== 'origin/HEAD').slice(0, 3)) {
        const badge = document.createElement('span')
        badge.className = 'yp-wb-gitbadge'
        badge.dataset.kind = badgeKind(ref)
        badge.textContent = ref.replace(/^tag: /, '')
        badge.title = ref
        line1.appendChild(badge)
      }
      const subject = document.createElement('span')
      subject.className = 'yp-wb-githrow-subject'
      subject.textContent = commit.subject
      line1.appendChild(subject)
      const meta = document.createElement('div')
      meta.className = 'yp-wb-githrow-meta'
      const sha = document.createElement('span')
      sha.className = 'yp-wb-githrow-sha'
      sha.textContent = commit.sha.slice(0, 8)
      meta.append(sha, ` · ${commit.author} · ${timeAgo(commit.time)}`)
      row.append(line1, meta)
      row.title = `${commit.sha}\n${commit.author} · ${fmtWhen(commit.time)}\n${commit.subject}`
      row.addEventListener('click', () => { void openCommit(commit) })
      rows.appendChild(row)
    }
    const body = document.createElement('div')
    body.className = 'yp-wb-gitbody'
    body.append(graphSvg(layoutGraph(commits), HIST_ROW_H), rows)
    lists.appendChild(body)
    const foot = document.createElement('div')
    foot.className = 'yp-wb-githfoot'
    foot.textContent = histDone ? `${String(commits.length)} 个提交 · 已到最早` : '下滑加载更早…'
    lists.appendChild(foot)
  }

  const render = (): void => {
    if (mode === 'history') { renderHistory(); return }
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

  /** Load one history page: `append` keeps the loaded window and scroll, a fresh load resets both. */
  const loadHistory = (append: boolean): void => {
    const sessionId = deps.getSessionId()
    if (sessionId === undefined || histLoading || disposed) return
    const version = generation
    histLoading = true
    gput<{ commits?: GitCommitRow[]; repo?: boolean }>({ op: 'log', sessionId, skip: append ? commits.length : 0, count: HIST_PAGE })
      .then((res) => {
        if (!current(sessionId, version)) return
        if (res.repo === false || res.commits === undefined) {
          isRepo = false
          commits = []
          histDone = true
        } else {
          isRepo = true
          histDone = res.commits.length < HIST_PAGE
          commits = append ? [...commits, ...res.commits] : res.commits
        }
        if (!append) closeDiff()
        const keep = lists.scrollTop
        render()
        if (append) lists.scrollTop = keep
      })
      .catch((err: unknown) => { if (current(sessionId, version)) deps.setStatus(err instanceof Error ? err.message : String(err)) })
      .finally(() => { if (current(sessionId, version)) histLoading = false })
  }
  lists.addEventListener('scroll', () => {
    if (mode !== 'history' || histDone) return
    if (lists.scrollTop + lists.clientHeight > lists.scrollHeight - 300) loadHistory(true)
  })

  const refresh = (): void => {
    if (disposed) return
    const sessionId = deps.getSessionId()
    const directory = deps.getDirectory?.()
    if (sessionId === displayedSession && directory === displayedDirectory && (busy || commitBtn.disabled)) return
    const version = ++generation
    histLoading = false
    busy = false
    commitBtn.disabled = false
    if (sessionId !== displayedSession || directory !== displayedDirectory) {
      displayedSession = sessionId
      displayedDirectory = directory
      rootPath = directory
      files = []; commits = []; armedDiscard = ''; message.value = ''
      closeDiff(); render()
    }
    if (sessionId === undefined) { isRepo = false; files = []; commits = []; render(); return }
    if (mode === 'history') {
      histDone = false
      loadHistory(false)
      return
    }
    gput<{ files?: GitFileStatus[]; rootPath?: string; error?: string; repo?: boolean }>({ op: 'filestatus', sessionId })
      .then((res) => {
        if (!current(sessionId, version)) return
        rootPath = res.rootPath
        // The route answers { repo:false } for sessions without a repository.
        if (res.repo === false || res.files === undefined) { isRepo = false; files = [] } else {
          isRepo = true
          files = res.files
        }
        armedDiscard = ''
        closeDiff()
        render()
      })
      .catch((err: unknown) => { if (current(sessionId, version)) deps.setStatus(err instanceof Error ? err.message : String(err)) })
  }

  const setMode = (next: 'tree' | 'history'): void => {
    mode = next
    segTree.dataset.active = String(next === 'tree')
    segHist.dataset.active = String(next === 'history')
    commitRow.style.display = next === 'tree' ? '' : 'none'
    refresh()
  }
  segTree.addEventListener('click', () => { setMode('tree') })
  segHist.addEventListener('click', () => { setMode('history') })

  const commit = async (): Promise<void> => {
    const sessionId = deps.getSessionId()
    const text = message.value.trim()
    if (sessionId === undefined || sessionId !== displayedSession || text.length === 0 || commitBtn.disabled || disposed) return
    const version = generation
    commitBtn.disabled = true
    try {
      const res = await gput<{ message: string; files: GitFileStatus[] }>({ op: 'commitStaged', sessionId, message: text })
      if (!current(sessionId, version)) return
      if (message.value.trim() === text) message.value = ''
      files = res.files
      deps.setStatus(res.message.split('\n')[0] ?? '已提交', 'info')
      render()
    } catch (err) {
      if (current(sessionId, version)) deps.setStatus(err instanceof Error ? err.message : String(err))
    } finally {
      if (current(sessionId, version)) commitBtn.disabled = false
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
    dispose: () => { disposed = true; generation++; el.remove() },
  }
}
