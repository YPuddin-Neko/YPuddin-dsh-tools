/**
 * 文件工作台 — the host half of the right-side file panel: a session-scoped
 * file API over the current conversation's workspace. The browser half names
 * only the SESSION (same contract as the git route); this handler resolves the
 * workspace directory authoritatively from the session header, and every
 * operation is then confined to that directory.
 *
 * Study credit: the feature is the trimmed core of omdsh-dev/DSH-better-sidebar
 * (MIT) — explorer tree, text editing, image preview — rebuilt small for this
 * toolbox: no terminal, no embedded browser, no office/PDF viewers, no service
 * registry. Its containment and atomicity rules are kept:
 *
 *  - Relative paths are validated segment-wise (absolute forms, empty
 *    segments, `.` and `..` refused), joined under the workspace root, and
 *    double-checked with a normalized prefix test. Containment is lexical —
 *    a symlinked directory inside the workspace can point outside; the panel
 *    serves the workspace's owner (local/allowlisted tier), matching
 *    better-sidebar's trust model.
 *  - Writes stream to a uniquely named temp sibling and rename into place, so
 *    an aborted save never leaves a torn file.
 *  - Reads are size-capped and typed: UTF-8 text, base64 image preview, or a
 *    refusal for binaries/oversize — the route never streams unbounded bytes.
 *  - Deleting a directory requires the explicit `recursive` flag (the UI asks
 *    first); deleting a symlink removes the link itself, never its target.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/workbench
 */

import { randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, stat, lstat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsScope } from '@deepseek-ai/dsh-settings'
// Activates the webServer Context merge (route registration).
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { ToolsSettings } from './settings.ts'
import { resolveSessionCwd } from './git.ts'
import { readBody, denied, respondJson } from './manage-shared.ts'

/** Web route the file panel talks to. */
export const WORKBENCH_ROUTE_PATH = '/ypuddin/workbench'

/** Row cap of one listed level (extra rows flag `truncated`). */
const MAX_LIST_ENTRIES = 500
/** Largest text file the editor opens / saves. */
const MAX_TEXT_BYTES = 1024 * 1024
/** Largest image the preview inlines (base64 data URL). */
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
/** Largest upload (decoded bytes). */
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024
/** Largest download (streamed raw). */
const MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024
/** Request body cap for this route: a base64 upload of {@link MAX_UPLOAD_BYTES} plus JSON overhead. */
const MAX_WORKBENCH_BODY_BYTES = 30 * 1024 * 1024

/** Name search bounds: breadth-first, shallow-first, time- and volume-capped. */
const SEARCH_MAX_DEPTH = 8
const SEARCH_MAX_VISITED = 20_000
const SEARCH_MAX_RESULTS = 100
const SEARCH_TIME_BUDGET_MS = 2_000
/** Directories a name search never descends into (dependency/VCS noise). */
const SEARCH_SKIP_DIRS = new Set(['.git', 'node_modules', '.pnpm'])

/** Image extensions the panel previews inline. */
const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.bmp': 'image/bmp', '.ico': 'image/x-icon', '.avif': 'image/avif',
}

/** One explorer row. */
export interface WorkbenchEntry {
  name: string
  /** Directory rows expand; symlink rows describe the TARGET's kind. */
  dir: boolean
  /** POSIX-hidden (dot-prefixed), rendered dimmed. */
  hidden: boolean
  symlink: boolean
  /** Symlink whose target is missing or unreadable. */
  broken: boolean
  /** File byte size (absent on directories and broken links). */
  size?: number
  /** Modification time, unix ms (absent when stat failed). */
  mtime?: number
}

/** One name-search hit. */
export interface WorkbenchHit {
  /** Workspace-relative path. */
  rel: string
  dir: boolean
}

/**
 * Whether `target` lies under `base` (or equals it), tolerant of separator
 * style (better-sidebar's `isWithin`, case-folded on Windows).
 */
export function isWithinRoot(base: string, target: string): boolean {
  const norm = (value: string): string => value.replace(/[\\/]+/g, '/').replace(/\/$/, '')
  let b = norm(base)
  let t = norm(target)
  if (process.platform === 'win32') { b = b.toLowerCase(); t = t.toLowerCase() }
  return t === b || t.startsWith(`${b}/`)
}

/**
 * Resolve one browser-supplied workspace-relative path to an absolute path
 * under `root`, or throw. `''` and `'.'` name the root itself.
 * @param root - the session workspace directory (absolute).
 * @param rel - the relative path from the request body.
 * @returns the validated absolute path.
 */
export function resolveRelPath(root: string, rel: unknown): string {
  if (typeof rel !== 'string' || rel.length > 2048 || rel.includes('\0')) throw new Error('非法路径')
  if (rel === '' || rel === '.') return root
  const segments = rel.split(/[\\/]/)
  if (segments.some(part => part === '' || part === '.' || part === '..')) throw new Error('路径必须是工作区内的相对路径')
  const target = join(root, ...segments)
  if (!isWithinRoot(root, target)) throw new Error('路径越出工作区')
  return target
}

/**
 * List one directory level: dirs first, case-insensitive, capped. Every row is
 * stat'ed once (bounded concurrency) for size/mtime; the same stat resolves a
 * symlink's TARGET kind, and its failure marks the link broken.
 */
async function listLevel(path: string): Promise<{ entries: WorkbenchEntry[]; truncated: boolean }> {
  const dirents = await readdir(path, { withFileTypes: true })
  const rows: WorkbenchEntry[] = []
  let truncated = false
  for (const dirent of dirents) {
    if (rows.length >= MAX_LIST_ENTRIES) { truncated = true; break }
    rows.push({
      name: dirent.name,
      dir: dirent.isDirectory(),
      hidden: dirent.name.startsWith('.'),
      symlink: dirent.isSymbolicLink(),
      broken: false,
    })
  }
  for (let at = 0; at < rows.length; at += 64) {
    await Promise.all(rows.slice(at, at + 64).map(async (row) => {
      try {
        const info = await stat(join(path, row.name))
        row.dir = info.isDirectory()
        row.mtime = Math.round(info.mtimeMs)
        if (!row.dir) row.size = info.size
      } catch {
        if (row.symlink) { row.broken = true; row.dir = false }
      }
    }))
  }
  rows.sort((a, b) => (a.dir !== b.dir ? (a.dir ? -1 : 1) : a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })))
  return { entries: rows, truncated }
}

/**
 * Breadth-first name search under the workspace root: shallow hits first,
 * `.git`/`node_modules` and symlinked directories never entered, bounded by
 * depth, visit count, result count, and wall-clock.
 */
async function searchNames(root: string, query: string): Promise<{ results: WorkbenchHit[]; truncated: boolean }> {
  const needle = query.toLowerCase()
  const results: WorkbenchHit[] = []
  const queue: string[] = ['']
  const deadline = Date.now() + SEARCH_TIME_BUDGET_MS
  let visited = 0
  let truncated = false
  while (queue.length > 0) {
    const rel = queue.shift() as string
    if (Date.now() > deadline || visited >= SEARCH_MAX_VISITED) { truncated = true; break }
    let dirents
    try {
      dirents = await readdir(rel === '' ? root : join(root, rel), { withFileTypes: true })
    } catch {
      continue
    }
    for (const dirent of dirents) {
      visited++
      const childRel = rel === '' ? dirent.name : `${rel}/${dirent.name}`
      const isDir = dirent.isDirectory() && !dirent.isSymbolicLink()
      if (dirent.name.toLowerCase().includes(needle)) {
        results.push({ rel: childRel, dir: isDir })
        if (results.length >= SEARCH_MAX_RESULTS) return { results, truncated: true }
      }
      if (isDir && !SEARCH_SKIP_DIRS.has(dirent.name)
        && childRel.split('/').length < SEARCH_MAX_DEPTH) queue.push(childRel)
    }
  }
  return { results, truncated }
}

/**
 * Read one file for the panel: inline text (UTF-8, size-capped), an image
 * data URL, or a typed refusal (`binary` / `too-large`) with the size.
 */
async function readEntry(path: string): Promise<
  { kind: 'text'; content: string; size: number }
  | { kind: 'image'; dataUrl: string; size: number }
  | { kind: 'binary' | 'too-large'; size: number }
> {
  const info = await stat(path)
  if (info.isDirectory()) throw new Error('目标是目录')
  const mime = IMAGE_MIME[extname(path).toLowerCase()]
  if (mime !== undefined) {
    if (info.size > MAX_IMAGE_BYTES) return { kind: 'too-large', size: info.size }
    const bytes = await readFile(path)
    return { kind: 'image', dataUrl: `data:${mime};base64,${bytes.toString('base64')}`, size: info.size }
  }
  if (info.size > MAX_TEXT_BYTES) return { kind: 'too-large', size: info.size }
  const bytes = await readFile(path)
  // Text = strictly valid UTF-8 with no NULs — anything the textarea could
  // not round-trip byte-identically on save is refused as binary. (A NUL
  // probe alone misses ~46% of small random binaries.)
  try {
    const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (content.includes('\0')) return { kind: 'binary', size: info.size }
    return { kind: 'text', content, size: info.size }
  } catch {
    return { kind: 'binary', size: info.size }
  }
}

/** Atomic write: a unique temp sibling receives the bytes, then renames over the target. */
async function writeBytes(path: string, bytes: Buffer): Promise<{ size: number }> {
  const tmp = join(dirname(path), `.${basename(path)}.yp-save-${randomUUID()}.tmp`)
  try {
    await writeFile(tmp, bytes, { flag: 'wx' })
    await rename(tmp, path)
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => undefined)
    throw err
  }
  return { size: bytes.length }
}

/** Atomic editor save (UTF-8, size-capped). */
async function writeEntry(path: string, content: string): Promise<{ size: number }> {
  const bytes = Buffer.from(content, 'utf8')
  if (bytes.length > MAX_TEXT_BYTES) throw new Error(`文件超过 ${String(MAX_TEXT_BYTES / 1024)}KB 上限`)
  return writeBytes(path, bytes)
}

/**
 * Serve the workbench route. Every request is a PUT `{ op, sessionId, ... }`:
 * `list` (one tree level), `read`, `write`, `create` (file or directory),
 * `rename`, `remove`. The workspace directory is resolved host-side from the
 * session's own header — never from the browser. Local/allowlisted tiers only;
 * 404 while the feature is disabled.
 */
async function handleWorkbenchRoute(
  ctx: Context,
  req: IncomingMessage,
  res: ServerResponse,
  scope: SettingsScope<ToolsSettings>,
): Promise<void> {
  if (scope.get().workbenchEnabled !== true) { respondJson(res, 404, { error: 'workbench disabled' }); return }
  if (denied(req)) { respondJson(res, 403, { error: 'forbidden' }); return }
  if (req.method !== 'PUT') {
    res.writeHead(405, { allow: 'PUT' })
    res.end()
    return
  }
  try {
    const body = JSON.parse(await readBody(req, MAX_WORKBENCH_BODY_BYTES)) as {
      op?: unknown; sessionId?: unknown; rel?: unknown; to?: unknown; content?: unknown; dir?: unknown
      recursive?: unknown; q?: unknown; dataB64?: unknown; overwrite?: unknown
    }
    if (typeof body.sessionId !== 'string' || body.sessionId.length === 0 || body.sessionId.length > 200) {
      respondJson(res, 400, { error: 'sessionId 缺失' })
      return
    }
    const root = await resolveSessionCwd(ctx, body.sessionId)
    if (root === undefined) {
      // A session without a recorded cwd has no workspace to browse.
      respondJson(res, 200, { root: false })
      return
    }
    if (body.op === 'list') {
      const path = resolveRelPath(root, body.rel ?? '')
      const level = await listLevel(path)
      // rootPath feeds the client's 复制绝对路径 action — the requester is the
      // workspace's owner behind the trust tiers, not an anonymous reader.
      respondJson(res, 200, { root: true, name: basename(root), rootPath: root, ...level })
      return
    }
    if (body.op === 'read') {
      respondJson(res, 200, await readEntry(resolveRelPath(root, body.rel)))
      return
    }
    if (body.op === 'search' && typeof body.q === 'string') {
      const query = body.q.trim()
      if (query.length < 1 || query.length > 100) throw new Error('搜索词长度须在 1–100 字符')
      respondJson(res, 200, await searchNames(root, query))
      return
    }
    if (body.op === 'download') {
      const path = resolveRelPath(root, body.rel)
      if (path === root) throw new Error('不能下载工作区根')
      const info = await stat(path)
      if (info.isDirectory()) throw new Error('目标是目录')
      if (info.size > MAX_DOWNLOAD_BYTES) throw new Error('文件超过下载上限')
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-length': info.size,
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(basename(path))}`,
      })
      const stream = createReadStream(path)
      // Headers are gone once streaming starts — a disk failure mid-stream can
      // only sever the connection, which the browser reports as a failed download.
      stream.on('error', () => { res.destroy() })
      stream.pipe(res)
      return
    }
    if (body.op === 'upload' && typeof body.dataB64 === 'string') {
      const path = resolveRelPath(root, body.rel)
      if (path === root) throw new Error('缺少文件名')
      const bytes = Buffer.from(body.dataB64, 'base64')
      if (bytes.length > MAX_UPLOAD_BYTES) throw new Error(`文件超过 ${String(MAX_UPLOAD_BYTES / 1024 / 1024)}MB 上传上限`)
      if (body.overwrite !== true) {
        let exists = true
        try {
          await lstat(path)
        } catch {
          exists = false
        }
        if (exists) { respondJson(res, 409, { error: '目标已存在', exists: true }); return }
      }
      await mkdir(dirname(path), { recursive: true })
      respondJson(res, 200, { ok: true, ...(await writeBytes(path, bytes)) })
      return
    }
    if (body.op === 'write' && typeof body.content === 'string') {
      const path = resolveRelPath(root, body.rel)
      if (path === root) throw new Error('不能写工作区根')
      respondJson(res, 200, { ok: true, ...(await writeEntry(path, body.content)) })
      return
    }
    if (body.op === 'create') {
      const path = resolveRelPath(root, body.rel)
      if (path === root) throw new Error('缺少名称')
      if (body.dir === true) await mkdir(path, { recursive: true })
      else await writeFile(path, '', { flag: 'wx' })
      respondJson(res, 200, { ok: true })
      return
    }
    if (body.op === 'rename') {
      const from = resolveRelPath(root, body.rel)
      const to = resolveRelPath(root, body.to)
      if (from === root || to === root) throw new Error('不能重命名工作区根')
      let exists = true
      try {
        await lstat(to)
      } catch {
        exists = false
      }
      if (exists) throw new Error('目标名称已存在')
      await rename(from, to)
      respondJson(res, 200, { ok: true })
      return
    }
    if (body.op === 'remove') {
      const path = resolveRelPath(root, body.rel)
      if (path === root) throw new Error('不能删除工作区根')
      // lstat, never stat: a symlink row deletes the LINK, not its target.
      const info = await lstat(path)
      if (info.isDirectory() && body.recursive !== true) throw new Error('目录删除需要 recursive 确认')
      await rm(path, { recursive: info.isDirectory(), force: false })
      respondJson(res, 200, { ok: true })
      return
    }
    respondJson(res, 400, { error: 'unknown op' })
  } catch (err) {
    respondJson(res, 400, { error: err instanceof Error ? err.message : String(err) })
  }
}

/**
 * Register the workbench route. Mounted inside a `ctx.effect`, whose disposer
 * this returns.
 * @param ctx - plugin context carrying webServer.
 * @param scope - the toolbox settings scope (workbenchEnabled gate).
 * @returns the route registration disposer.
 */
export function installWorkbench(ctx: Context, scope: SettingsScope<ToolsSettings>): () => void {
  return ctx.webServer.register({
    kind: 'exact',
    path: WORKBENCH_ROUTE_PATH,
    handler: (req, res) => handleWorkbenchRoute(ctx, req, res, scope),
  })
}
