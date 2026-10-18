/**
 * Git 工具 — the host half of the branch selector and commit graph: a
 * loopback-pinned route running a fixed set of read-mostly git operations in
 * the current conversation's workspace. The browser half names only the
 * SESSION; this handler resolves the directory authoritatively from the
 * session header (`sessions` store → live `agents` registry →
 * `sessionPersistence`), so the browser can never point git at an arbitrary
 * path — only at a directory some real session was created in.
 *
 * Safety: git always runs via argv `spawn` (no shell), `-C <cwd>` with `--`
 * separators, subcommands are whitelisted, and branch names must pass a
 * conservative pattern so a name can never be read as an option. The only
 * mutation is `switch` (branch checkout), which never forces: git's own
 * refusal to overwrite local changes is surfaced to the UI verbatim. Output is
 * size-capped and every call carries a timeout. The route answers only while
 * the feature is enabled, behind the same trust-tier gate as the config route.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/git
 */

import { spawn } from 'node:child_process'
import { isAbsolute, basename, join } from 'node:path'
import { readFile, stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsScope } from './settings-compat.ts'
// Activates the webServer Context merge (route registration).
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { ToolsSettings } from './settings.ts'
import { readBody, denied, respondJson, MAX_MANAGE_BODY_BYTES } from './manage-shared.ts'

/** Web route the browser half runs git queries through. */
export const GIT_ROUTE_PATH = '/ypuddin/git'

/** Hard cap on captured git stdout/stderr (a log page is ~100 commits, far below this). */
const MAX_GIT_OUTPUT_BYTES = 4 * 1024 * 1024
/** Per-invocation timeout: log/for-each-ref are fast even on 10k+ commit repos. */
const GIT_TIMEOUT_MS = 15_000
/** Push talks to the network; give it room before killing. */
const GIT_PUSH_TIMEOUT_MS = 60_000

/** Branch list cap per kind (local/remote) in the info payload, most recent first. */
const MAX_BRANCHES_PER_KIND = 100
/** Largest allowed log page. */
const MAX_LOG_COUNT = 500

/** One branch as the selector lists it. */
export interface GitBranch {
  /** short ref name, e.g. `master` or `origin/feature-x`. */
  name: string
  /** true for `refs/remotes` entries. */
  remote: boolean
  /** abbreviated tip sha. */
  sha: string
}

/** Repository summary for the selector bar. */
export interface GitInfo {
  rootPath?: string
  /** false when `cwd` is not inside a git work tree (the selector then hides). */
  repo: boolean
  /** repository directory name (the 项目名 the bar leads with). */
  repoName?: string
  /** current branch name; absent when detached. */
  branch?: string
  /** abbreviated HEAD sha. */
  head?: string
  /** uncommitted changes present. */
  dirty?: boolean
  /** changed entries in the working tree (staged + unstaged + untracked). */
  changes?: number
  /** commits ahead of upstream; absent when the branch has no upstream. */
  ahead?: number
  /** commits behind upstream; absent when the branch has no upstream. */
  behind?: number
  /** local + remote branches. */
  branches?: GitBranch[]
  /** How many further branches were cut by {@link MAX_BRANCHES_PER_KIND}. */
  omittedBranches?: number
}

/** One commit as the history list and graph consume it. */
export interface GitCommit {
  sha: string
  /** full parent shas — the graph's edges. */
  parents: string[]
  author: string
  /** unix seconds. */
  time: number
  /** decorations, e.g. `HEAD -> master`, `origin/main`, `tag: v1`. */
  refs: string[]
  subject: string
}

/**
 * Run one whitelisted git invocation. `GIT_TERMINAL_PROMPT=0` guarantees a
 * credential prompt fails fast instead of hanging the handler.
 * @param cwd - repository directory (resolved from the session, absolute).
 * @param args - argv after `git -C <cwd>`.
 * @param timeoutMs - override for slow network operations (push).
 * @returns exit ok, captured stdout, and stderr (both size-capped).
 */
function runGit(cwd: string, args: readonly string[], timeoutMs = GIT_TIMEOUT_MS): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn('git', ['-C', cwd, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    })
    let out = ''
    let errOut = ''
    let settled = false
    const finish = (ok: boolean, stderrOverride?: string): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ ok, stdout: out, stderr: stderrOverride ?? errOut })
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish(false, `git 超时(${String(timeoutMs)}ms)`)
    }, timeoutMs)
    child.stdout.on('data', (d: Buffer) => {
      if (out.length < MAX_GIT_OUTPUT_BYTES) out += d.toString('utf8')
    })
    child.stderr.on('data', (d: Buffer) => {
      if (errOut.length < 64 * 1024) errOut += d.toString('utf8')
    })
    child.on('error', (e) => { finish(false, String(e)) })
    child.on('close', (code) => { finish(code === 0) })
  })
}

/** A usable workspace path: absolute, sane length, no NUL. */
function validCwd(cwd: unknown): cwd is string {
  return typeof cwd === 'string' && cwd.length > 0 && cwd.length < 1024 && isAbsolute(cwd) && !cwd.includes('\0')
}

/** Structural face of the host session store (attached sessions). */
interface SessionDirectoryFace { header?: { cwd?: unknown }; snapshotEvents?(): readonly unknown[] }
interface HostSessionsLike { get(id: string): SessionDirectoryFace | undefined }
/** Structural face of the live agent registry. */
interface AgentsLike { get(id: string): { session?: SessionDirectoryFace } | undefined }
/** Structural face of the session query service (cold sessions, 0.1.2+ 句柄化后的读口)。 */
interface SessionQueryLike { readSession(id: string): Promise<{ session?: { cwd?: unknown }; events?: readonly unknown[] } | undefined> }

/** Fold directory changes for cold logs while keeping the immutable project header intact. */
export function recordedSessionCwd(original: unknown, events: readonly unknown[] = []): string | undefined {
  let cwd = validCwd(original) ? original : undefined
  for (const raw of events) {
    const event = raw as { type?: unknown; data?: { cwd?: unknown } } | null
    if (event?.type === 'working-directory/change' && validCwd(event.data?.cwd)) cwd = event.data.cwd
  }
  return cwd
}

/**
 * Resolve a session's working directory from the host's own records — the
 * effective directory, including 0.2.1 working-directory changes. Tries the attached
 * session store, then the live agent registry, then cold persistence.
 * (冷读走 sessionQuery.readSession:sessionPersistence.inspect 在 0.1.2 的句柄化
 * 重构里被删了,挂它会静默吞错——冷会话永远拿到 undefined,工作台对没打开的
 * 会话全瞎。)
 * Shared with the 文件工作台 route, which scopes every file operation to
 * this directory.
 * @param ctx - plugin context (services read via `ctx.get`, all optional).
 * @param sessionId - the conversation the browser half is showing.
 * @returns the current cwd, or undefined when the session is unknown.
 */
export async function resolveSessionCwd(ctx: Context, sessionId: string, original = false): Promise<string | undefined> {
  const workingDirectory = ctx.get('workingDirectory') as { get(session: SessionDirectoryFace): string } | undefined
  const pick = (session: SessionDirectoryFace | undefined): string | undefined => {
    if (session === undefined) return undefined
    if (original) return validCwd(session.header?.cwd) ? session.header.cwd : undefined
    if (workingDirectory !== undefined) {
      const current = workingDirectory.get(session)
      return validCwd(current) ? current : undefined
    }
    return recordedSessionCwd(session.header?.cwd, session.snapshotEvents?.())
  }
  const sessions = ctx.get('sessions') as HostSessionsLike | undefined
  try {
    const direct = pick(sessions?.get(sessionId))
    if (direct !== undefined) return direct
  } catch { /* detached/unknown session ids may throw in some stores; fall through */ }
  const agents = ctx.get('agents') as AgentsLike | undefined
  try {
    const live = pick(agents?.get(sessionId)?.session)
    if (live !== undefined) return live
  } catch { /* same: unknown id must not fail the request */ }
  const query = ctx.get('sessionQuery') as SessionQueryLike | undefined
  if (query !== undefined) {
    try {
      const cold = await query.readSession(sessionId)
      return recordedSessionCwd(cold?.session?.cwd, original ? [] : cold?.events)
    } catch { /* a purged/foreign session id resolves to undefined */ }
  }
  return undefined
}

/**
 * Conservative branch/ref name: never option-like (no leading `-`), no spaces
 * or git-forbidden characters, no `..`/`@{`. Covers `feature/x`, `origin/main`.
 */
export function validBranchName(name: string): boolean {
  if (name.length === 0 || name.length > 200) return false
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(name)) return false
  return !name.includes('..') && !name.includes('@{') && !name.endsWith('/') && !name.endsWith('.lock')
}

/** Read the repository summary (`repo:false` when cwd is not a work tree). */
async function gitInfo(cwd: string): Promise<GitInfo> {
  // porcelain v2 --branch answers everything in one call: branch name, HEAD
  // oid, ahead/behind vs upstream, and one line per changed entry — and it
  // fails outside a work tree, doubling as the repo probe.
  const status = await runGit(cwd, ['status', '--porcelain=v2', '--branch'])
  if (!status.ok) return { repo: false }
  let branch: string | undefined
  let head = ''
  let ahead: number | undefined
  let behind: number | undefined
  let changes = 0
  for (const line of status.stdout.split('\n')) {
    if (line.length === 0) continue
    if (line.startsWith('# branch.oid ')) head = line.slice('# branch.oid '.length).trim().slice(0, 8)
    else if (line.startsWith('# branch.head ')) {
      const name = line.slice('# branch.head '.length).trim()
      if (name !== '(detached)') branch = name
    } else if (line.startsWith('# branch.ab ')) {
      const m = /\+(\d+) -(\d+)/.exec(line)
      if (m !== null) { ahead = Number(m[1]); behind = Number(m[2]) }
    } else if (!line.startsWith('#')) changes++
  }
  // Most-recently-active first, and capped per category: huge repos (thousands
  // of remote branches) must not bloat the 15s info poll or the dropdown DOM.
  const refs = await runGit(cwd, ['for-each-ref', 'refs/heads', 'refs/remotes', '--sort=-committerdate', '--format=%(refname)%00%(refname:short)%00%(objectname:short)'])
  const branches: GitBranch[] = []
  let omitted = 0
  let locals = 0
  let remotes = 0
  for (const line of refs.stdout.split('\n')) {
    if (line.length === 0) continue
    const [full, name, sha] = line.split('\0')
    if (full === undefined || name === undefined || sha === undefined || full.endsWith('/HEAD')) continue
    const remote = full.startsWith('refs/remotes/')
    if ((remote ? remotes : locals) >= MAX_BRANCHES_PER_KIND) { omitted++; continue }
    if (remote) remotes++
    else locals++
    branches.push({ name, remote, sha })
  }
  return {
    repo: true,
    rootPath: cwd,
    repoName: basename(cwd),
    ...(branch !== undefined ? { branch } : {}),
    head,
    dirty: changes > 0,
    changes,
    ...(ahead !== undefined ? { ahead } : {}),
    ...(behind !== undefined ? { behind } : {}),
    branches,
  }
}

/**
 * Stage everything and commit (`git add -A` + `git commit -m`). The message
 * rides as a single argv element (no shell), so its content is inert; git's
 * own refusals — empty repo, missing identity, hooks — come back verbatim.
 * @param cwd - repository directory.
 * @param message - commit message from the UI.
 */
async function gitCommit(cwd: string, message: string): Promise<{ ok: boolean; message: string }> {
  const text = message.trim()
  if (text.length === 0) return { ok: false, message: '提交信息不能为空' }
  if (text.length > 2000 || text.includes('\0')) return { ok: false, message: '提交信息过长或含非法字符' }
  const add = await runGit(cwd, ['add', '-A'])
  if (!add.ok) return { ok: false, message: add.stderr.trim() || 'git add 失败' }
  const commit = await runGit(cwd, ['commit', '-m', text])
  return { ok: commit.ok, message: (commit.ok ? commit.stdout : commit.stderr + commit.stdout).trim() }
}

/**
 * Push the current branch to its upstream (`git push`), setting the upstream
 * first (`-u origin <branch>`) when the branch has none. Credential prompts
 * fail fast (no terminal attached), so missing auth returns a readable error
 * instead of hanging.
 * @param cwd - repository directory.
 */
async function gitPush(cwd: string): Promise<{ ok: boolean; message: string }> {
  const info = await gitInfo(cwd)
  if (!info.repo) return { ok: false, message: '不是 git 仓库' }
  if (info.branch === undefined) return { ok: false, message: 'detached HEAD,无法推送' }
  const args = info.ahead !== undefined ? ['push'] : ['push', '-u', 'origin', info.branch]
  const res = await runGit(cwd, args, GIT_PUSH_TIMEOUT_MS)
  // git push reports progress on stderr even on success.
  return { ok: res.ok, message: (res.stderr + res.stdout).trim() }
}

/**
 * Read one topo-ordered page of history across all branches, newest first —
 * the shape the graph's lane layout consumes.
 * @param cwd - repository directory.
 * @param skip - commits to skip (paging offset).
 * @param count - page size (capped).
 */
async function gitLog(cwd: string, skip: number, count: number): Promise<{ commits: GitCommit[]; error?: string }> {
  const size = Math.max(1, Math.min(MAX_LOG_COUNT, Math.trunc(count)))
  const offset = Math.max(0, Math.trunc(skip))
  const res = await runGit(cwd, [
    'log', '--branches', '--remotes', '--topo-order',
    `--max-count=${String(size)}`, `--skip=${String(offset)}`,
    '--pretty=format:%H%x00%P%x00%an%x00%at%x00%D%x00%s',
  ])
  if (!res.ok) return { commits: [], error: res.stderr.trim() || 'git log 失败' }
  const commits: GitCommit[] = []
  for (const line of res.stdout.split('\n')) {
    if (line.length === 0) continue
    const [sha, parents, author, time, refs, subject] = line.split('\0')
    if (sha === undefined || parents === undefined) continue
    commits.push({
      sha,
      parents: parents.length > 0 ? parents.split(' ') : [],
      author: author ?? '',
      time: Number(time ?? '0'),
      refs: refs !== undefined && refs.length > 0 ? refs.split(', ') : [],
      subject: subject ?? '',
    })
  }
  return { commits }
}

/** One working-tree entry as the Git panel lists it. */
export interface GitFileStatus {
  path: string
  /** Present in the index (added/modified/renamed staged half). */
  staged: boolean
  /** Working tree differs from the index. */
  unstaged: boolean
  untracked: boolean
  /** Two-letter porcelain XY code for the row label. */
  code: string
  /** Rename origin when git reports one. */
  renamedFrom?: string
}

/** A usable repo-relative path from the panel: sane length, no NUL (always passed after `--`). */
function validRepoPath(path: unknown): path is string {
  return typeof path === 'string' && path.length > 0 && path.length < 4096 && !path.includes('\0')
}

/** Parse `status --porcelain=v2` file rows into panel entries. */
async function gitFileStatus(cwd: string): Promise<{ files: GitFileStatus[]; rootPath?: string; error?: string }> {
  const res = await runGit(cwd, ['status', '--porcelain=v2', '--untracked-files=all'])
  if (!res.ok) return { files: [], error: res.stderr.trim() || '不是 git 仓库' }
  const files: GitFileStatus[] = []
  for (const line of res.stdout.split('\n')) {
    if (line.length === 0) continue
    const kind = line[0]
    if (kind === '1' || kind === '2') {
      const parts = line.split(' ')
      const xy = parts[1] ?? '..'
      // Format: 1 XY sub mH mI mW hH hI path — the path starts at the 9th field
      // (renames append "\torig" after it).
      const rest = parts.slice(8).join(' ')
      const [path, renamedFrom] = kind === '2' ? rest.split('\t') : [rest, undefined]
      if (path === undefined || path.length === 0) continue
      files.push({
        path,
        staged: xy[0] !== '.',
        unstaged: xy[1] !== '.',
        untracked: false,
        code: xy.replace(/\./g, ' ').trim() || 'M',
        ...(renamedFrom !== undefined ? { renamedFrom } : {}),
      })
    } else if (kind === '?') {
      const path = line.slice(2)
      if (path.length > 0) files.push({ path, staged: false, unstaged: false, untracked: true, code: '?' })
    } else if (kind === 'u') {
      const parts = line.split(' ')
      const path = parts.slice(10).join(' ')
      if (path.length > 0) files.push({ path, staged: false, unstaged: true, untracked: false, code: 'U!' })
    }
  }
  return { files, rootPath: cwd }
}

/** Unified diff of one file (staged or working tree); untracked files diff against /dev/null. */
async function gitFileDiff(cwd: string, path: string, staged: boolean, untracked: boolean): Promise<{ ok: boolean; diff: string; message?: string }> {
  const args = untracked
    // --no-index exits 1 when the files differ — that IS the success case here.
    ? ['diff', '--no-color', '--no-index', '--', '/dev/null', path]
    : staged
      ? ['diff', '--no-color', '--cached', '--', path]
      : ['diff', '--no-color', '--', path]
  const res = await runGit(cwd, args)
  if (!res.ok && !untracked) return { ok: false, diff: '', message: res.stderr.trim() || 'git diff 失败' }
  return { ok: true, diff: res.stdout.slice(0, 1024 * 1024) }
}

/** Working-tree line-change totals for the composer pill. */
export interface GitNumstat {
  repo: boolean
  /** files touched (staged ∪ unstaged ∪ untracked, renames count once). */
  files?: number
  additions?: number
  deletions?: number
}

/** Untracked files beyond this count still count as files but skip line reading. */
const MAX_NUMSTAT_READS = 300
/** Untracked files bigger than this count as changed but get no line read. */
const MAX_NUMSTAT_FILE_BYTES = 1024 * 1024

/**
 * Sum `+`/`-`/files across the whole working tree: tracked stats from
 * `git diff --numstat` (worktree vs index) plus `--cached` (index vs HEAD —
 * works on an unborn HEAD too), untracked files counted from disk (NUL in the
 * first 8KB marks binary → no lines; newlines counted, a missing trailing
 * newline adds the last partial line). A partially-staged file appears in both
 * diffs, so the file count dedupes by path while the line totals deliberately
 * include both halves.
 */
async function gitNumstat(cwd: string): Promise<GitNumstat> {
  const probe = await runGit(cwd, ['rev-parse', '--is-inside-work-tree'])
  if (!probe.ok || probe.stdout.trim() !== 'true') return { repo: false }
  const [unstaged, staged, others] = await Promise.all([
    runGit(cwd, ['diff', '--numstat', '--']),
    runGit(cwd, ['diff', '--cached', '--numstat', '--']),
    runGit(cwd, ['ls-files', '--others', '--exclude-standard']),
  ])
  const files = new Set<string>()
  let additions = 0
  let deletions = 0
  const eat = (text: string): void => {
    for (const line of text.split('\n')) {
      if (line.length === 0) continue
      // numstat rows: "A\tD\tpath" — binary rows carry '-' for both numbers.
      const parts = line.split('\t')
      if (parts.length < 3) continue
      const [a, d] = parts
      if (a !== '-') additions += Number.parseInt(a, 10) || 0
      if (d !== '-') deletions += Number.parseInt(d, 10) || 0
      files.add(parts.slice(2).join('\t'))
    }
  }
  eat(unstaged.stdout)
  eat(staged.stdout)
  const untracked = others.stdout.split('\n').filter((p) => p.length > 0)
  let reads = 0
  for (const rel of untracked) {
    files.add(rel)
    reads += 1
    if (reads > MAX_NUMSTAT_READS) continue
    try {
      const meta = await stat(join(cwd, rel))
      if (!meta.isFile() || meta.size === 0 || meta.size > MAX_NUMSTAT_FILE_BYTES) continue
      const buf = await readFile(join(cwd, rel))
      if (buf.subarray(0, 8192).includes(0)) continue
      let lines = 0
      for (const byte of buf) { if (byte === 10) lines += 1 }
      if (buf.length > 0 && buf[buf.length - 1] !== 10) lines += 1
      additions += lines
    } catch { /* vanished mid-poll: next poll re-counts */ }
  }
  return { repo: true, files: files.size, additions, deletions }
}

/**
 * Switch branches (`git switch <name> --`): creates a tracking branch when the
 * name matches a remote branch, refuses (with git's own message) rather than
 * overwriting local changes.
 */
async function gitSwitch(cwd: string, branch: string): Promise<{ ok: boolean; message: string }> {
  if (!validBranchName(branch)) return { ok: false, message: '非法分支名' }
  // origin/foo → switch to local foo (git creates the tracking branch itself).
  const local = branch.includes('/') && !branch.startsWith('refs/') ? branch.slice(branch.indexOf('/') + 1) : branch
  const res = await runGit(cwd, ['switch', local, '--'])
  return { ok: res.ok, message: (res.ok ? res.stdout : res.stderr).trim() }
}

/**
 * Serve the git route. Every request is a PUT `{ op, sessionId, ... }`: `info`
 * (repo summary for the selector), `log` (one history page for the graph),
 * `switch` (change branch). The directory is resolved host-side from the
 * session's own header — never from the browser. Local/allowlisted tiers only;
 * 404 while the feature is disabled.
 */
async function handleGitRoute(
  ctx: Context,
  req: IncomingMessage,
  res: ServerResponse,
  scope: SettingsScope<ToolsSettings>,
): Promise<void> {
  if (scope.get().gitEnabled !== true) { respondJson(res, 404, { error: 'git disabled' }); return }
  if (denied(req)) { respondJson(res, 403, { error: 'forbidden' }); return }
  if (req.method !== 'PUT') {
    res.writeHead(405, { allow: 'PUT' })
    res.end()
    return
  }
  try {
    const b = JSON.parse(await readBody(req, MAX_MANAGE_BODY_BYTES)) as {
      op?: unknown; sessionId?: unknown; skip?: unknown; count?: unknown; branch?: unknown; message?: unknown
      path?: unknown; paths?: unknown; staged?: unknown; untracked?: unknown; expectedRoot?: unknown
    }
    if (typeof b.sessionId !== 'string' || b.sessionId.length === 0 || b.sessionId.length > 200) {
      respondJson(res, 400, { error: 'sessionId 缺失' })
      return
    }
    const cwd = await resolveSessionCwd(ctx, b.sessionId)
    if (cwd === undefined) {
      // A session without a recorded cwd (or an unknown id) has no repository
      // to show — same UI outcome as a non-git workspace.
      respondJson(res, 200, { repo: false })
      return
    }
    if (b.expectedRoot !== undefined && b.expectedRoot !== cwd) throw new Error('会话工作目录已变化，请刷新 Git 列表')
    if (b.op === 'info') { respondJson(res, 200, await gitInfo(cwd)); return }
    if (b.op === 'numstat') { respondJson(res, 200, await gitNumstat(cwd)); return }
    if (b.op === 'log') {
      const page = await gitLog(cwd, typeof b.skip === 'number' ? b.skip : 0, typeof b.count === 'number' ? b.count : 100)
      respondJson(res, page.error === undefined ? 200 : 400, page)
      return
    }
    if (b.op === 'switch' && typeof b.branch === 'string') {
      const result = await gitSwitch(cwd, b.branch)
      if (!result.ok) { respondJson(res, 400, { error: result.message }); return }
      respondJson(res, 200, { ...(await gitInfo(cwd)), message: result.message })
      return
    }
    if (b.op === 'commit' && typeof b.message === 'string') {
      const result = await gitCommit(cwd, b.message)
      if (!result.ok) { respondJson(res, 400, { error: result.message }); return }
      respondJson(res, 200, { ...(await gitInfo(cwd)), message: result.message })
      return
    }
    if (b.op === 'push') {
      const result = await gitPush(cwd)
      if (!result.ok) { respondJson(res, 400, { error: result.message }); return }
      respondJson(res, 200, { ...(await gitInfo(cwd)), message: result.message })
      return
    }
    // --- working-tree panel ops (paths always ride after `--`, never as options) ---
    if (b.op === 'filestatus') { respondJson(res, 200, await gitFileStatus(cwd)); return }
    if (b.op === 'filediff' && validRepoPath(b.path)) {
      const result = await gitFileDiff(cwd, b.path, b.staged === true, b.untracked === true)
      respondJson(res, result.ok ? 200 : 400, result.ok ? { diff: result.diff } : { error: result.message ?? 'git diff 失败' })
      return
    }
    if ((b.op === 'stage' || b.op === 'unstage' || b.op === 'discard') && Array.isArray(b.paths)) {
      const paths = b.paths.filter(validRepoPath)
      if (paths.length === 0 || paths.length > 200) { respondJson(res, 400, { error: '路径列表为空或过长' }); return }
      const args = b.op === 'stage'
        ? ['add', '--', ...paths]
        : b.op === 'unstage'
          ? ['restore', '--staged', '--', ...paths]
          // discard: tracked working-tree changes only; untracked files are
          // deleted through the file tree, never silently here.
          : ['restore', '--worktree', '--', ...paths]
      const result = await runGit(cwd, args)
      if (!result.ok) { respondJson(res, 400, { error: result.stderr.trim() || `git ${b.op} 失败` }); return }
      respondJson(res, 200, await gitFileStatus(cwd))
      return
    }
    if (b.op === 'show' && typeof b.path === 'string' && /^[0-9a-fA-F]{7,40}$/.test(b.path)) {
      // `path` carries the commit sha here (hex-validated, then behind `--`).
      const result = await runGit(cwd, ['show', '--no-color', '--stat', '--patch', b.path, '--'])
      if (!result.ok) { respondJson(res, 400, { error: result.stderr.trim() || 'git show 失败' }); return }
      respondJson(res, 200, { text: result.stdout.slice(0, 1024 * 1024) })
      return
    }
    if (b.op === 'commitStaged' && typeof b.message === 'string') {
      const text = b.message.trim()
      if (text.length === 0 || text.length > 2000 || text.includes('\0')) { respondJson(res, 400, { error: '提交信息为空或过长' }); return }
      const result = await runGit(cwd, ['commit', '-m', text])
      if (!result.ok) { respondJson(res, 400, { error: (result.stderr + result.stdout).trim() || 'git commit 失败' }); return }
      respondJson(res, 200, { message: result.stdout.trim(), ...(await gitFileStatus(cwd)) })
      return
    }
    respondJson(res, 400, { error: 'unknown op' })
  } catch (err) {
    respondJson(res, 400, { error: err instanceof Error ? err.message : String(err) })
  }
}

/**
 * Register the git route. Mounted inside an `ctx.effect`, whose disposer this
 * returns.
 * @param ctx - plugin context carrying webServer.
 * @param scope - the toolbox settings scope (gitEnabled gate).
 * @returns the route registration disposer.
 */
export function installGit(ctx: Context, scope: SettingsScope<ToolsSettings>): () => void {
  return ctx.webServer.register({
    kind: 'exact',
    path: GIT_ROUTE_PATH,
    handler: (req, res) => handleGitRoute(ctx, req, res, scope),
  })
}
