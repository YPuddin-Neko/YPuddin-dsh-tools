/**
 * 文件工作台 · 任务 — a read-only view of the CURRENT session's background
 * jobs and its subagent descendants, both projected from DSH's own client
 * `sessions` service snapshot (`list.getSnapshot()` carries `byId`,
 * `jobsBySession`, and `current`). No host route and no extra dependency: the
 * panel just subscribes to the same store the sidebar reads and re-renders on
 * every increment.
 *
 *  - 后台任务: the jobs the model started in this session (bash / pwsh /
 *    subagent / pty-send …) with kind, label, live status, and duration;
 *  - 子任务: the subagent sessions descending from this one, as an indented
 *    tree with running/waiting/done state; clicking one navigates to it
 *    (best-effort through the sessions manager).
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/workbench-tasks
 */

/** One background job row (mirror of DSH's JobView). */
export interface JobLite {
  id: string
  kind: string
  label: string
  status: 'running' | 'stopping' | 'completed' | 'killed' | 'failed'
  detail?: string
  startedAt: number
  finishedAt?: number
}

/** One session-list row (subset of DSH's SessionSummary). */
export interface SessionLite {
  id: string
  displayTitle: string
  parentId?: string
  origin?: 'subagent'
  running: boolean
  completed?: boolean
  pendingInteraction?: unknown
}

/** The sessions snapshot this panel reads. */
export interface TasksSource {
  snapshot(): { current?: string; byId: Record<string, SessionLite>; jobsBySession: Record<string, readonly JobLite[]> }
  subscribe(callback: () => void): () => void
  /** Navigate to a session (best-effort; a no-op when unsupported). */
  select(sessionId: string): void
}

/** Panel factory result: element, visible-hook, teardown. */
export interface TasksPanel { el: HTMLElement; onShow(): void; dispose(): void }

/** Duration between two epoch-ms stamps (or now), compact. */
function fmtDuration(startedAt: number, finishedAt: number | undefined, now: number): string {
  const ms = Math.max(0, (finishedAt ?? now) - startedAt)
  const s = Math.round(ms / 1000)
  if (s < 60) return `${String(s)}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${String(m)}m${String(s % 60)}s`
  return `${String(Math.floor(m / 60))}h${String(m % 60)}m`
}

const STATUS_LABEL: Record<JobLite['status'], string> = {
  running: '运行中', stopping: '停止中', completed: '完成', killed: '已终止', failed: '失败',
}

/**
 * Build the tasks panel.
 * @param source - the sessions snapshot source.
 * @returns the element, a visible-hook (renders on show), and the disposer.
 */
export function buildTasksPanel(source: TasksSource): TasksPanel {
  const el = document.createElement('div')
  el.className = 'yp-wb-taskspanel'
  const scroll = document.createElement('div')
  scroll.className = 'yp-wb-tasksscroll'
  el.appendChild(scroll)

  let visible = false

  /** Collect subagent descendants of `root` (breadth-first), with their depth. */
  const descendantsOf = (root: string, byId: Record<string, SessionLite>): { session: SessionLite; depth: number }[] => {
    const childrenByParent = new Map<string, SessionLite[]>()
    for (const session of Object.values(byId)) {
      if (session.origin !== 'subagent' || session.parentId === undefined) continue
      const list = childrenByParent.get(session.parentId) ?? []
      list.push(session)
      childrenByParent.set(session.parentId, list)
    }
    const out: { session: SessionLite; depth: number }[] = []
    const walk = (parentId: string, depth: number): void => {
      const kids = (childrenByParent.get(parentId) ?? []).sort((a, b) => a.displayTitle.localeCompare(b.displayTitle))
      for (const kid of kids) {
        out.push({ session: kid, depth })
        walk(kid.id, depth + 1)
      }
    }
    walk(root, 0)
    return out
  }

  const statusDot = (session: SessionLite): HTMLElement => {
    const dot = document.createElement('span')
    dot.className = 'yp-wb-taskdot'
    dot.dataset.state = session.running ? 'running' : session.pendingInteraction !== undefined ? 'waiting' : session.completed === true ? 'done' : 'idle'
    return dot
  }

  const render = (): void => {
    const now = Date.now()
    const snap = source.snapshot()
    scroll.textContent = ''
    if (snap.current === undefined) {
      const empty = document.createElement('div')
      empty.className = 'yp-wb-empty'
      empty.textContent = '没有活跃会话。'
      scroll.appendChild(empty)
      return
    }
    const jobs = [...(snap.jobsBySession[snap.current] ?? [])]
      .sort((a, b) => b.startedAt - a.startedAt)
    const subs = descendantsOf(snap.current, snap.byId)

    // --- 后台任务 ---
    const jobsHead = document.createElement('div')
    jobsHead.className = 'yp-wb-tasksec'
    jobsHead.textContent = `后台任务(${String(jobs.length)})`
    scroll.appendChild(jobsHead)
    if (jobs.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'yp-wb-empty'
      empty.style.padding = '6px 14px'
      empty.textContent = '当前会话没有后台任务(模型用 bash & 起的后台进程会出现在这里)。'
      scroll.appendChild(empty)
    }
    for (const job of jobs) {
      const row = document.createElement('div')
      row.className = 'yp-wb-taskrow'
      const kind = document.createElement('span')
      kind.className = 'yp-wb-taskkind'
      kind.textContent = job.kind
      const main = document.createElement('div')
      main.className = 'yp-wb-taskmain'
      const label = document.createElement('div')
      label.className = 'yp-wb-tasklabel'
      label.textContent = job.label
      label.title = job.label
      const meta = document.createElement('div')
      meta.className = 'yp-wb-taskmeta'
      const detail = job.detail !== undefined ? ` · ${job.detail}` : ''
      meta.textContent = `${STATUS_LABEL[job.status]} · ${fmtDuration(job.startedAt, job.finishedAt, now)}${detail}`
      main.append(label, meta)
      row.dataset.status = job.status
      row.append(kind, main)
      scroll.appendChild(row)
    }

    // --- 子任务(subagent) ---
    const subHead = document.createElement('div')
    subHead.className = 'yp-wb-tasksec'
    subHead.textContent = `子任务(${String(subs.length)})`
    scroll.appendChild(subHead)
    if (subs.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'yp-wb-empty'
      empty.style.padding = '6px 14px'
      empty.textContent = '当前会话没有派生子任务(subagent)。'
      scroll.appendChild(empty)
    }
    for (const { session, depth } of subs) {
      const row = document.createElement('div')
      row.className = 'yp-wb-taskrow yp-wb-subrow'
      row.style.paddingLeft = `${String(depth * 16 + 12)}px`
      row.appendChild(statusDot(session))
      const title = document.createElement('span')
      title.className = 'yp-wb-name'
      title.textContent = session.displayTitle
      title.title = session.displayTitle
      row.appendChild(title)
      row.addEventListener('click', () => {
        try {
          source.select(session.id)
        } catch { /* navigation is best-effort */ }
      })
      scroll.appendChild(row)
    }
  }

  const unsubscribe = source.subscribe(() => { if (visible) render() })
  // Running jobs advance their duration between store increments — tick while shown.
  const ticker = setInterval(() => { if (visible) render() }, 1000)

  return {
    el,
    onShow: () => { visible = true; render() },
    dispose: () => {
      visible = false
      unsubscribe()
      clearInterval(ticker)
      el.remove()
    },
  }
}
