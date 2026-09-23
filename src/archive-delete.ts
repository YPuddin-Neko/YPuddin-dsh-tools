/**
 * 原生功能优化 · 已归档会话可删除 (`optArchiveDelete`) — the host half of the
 * one thing DSH's own Archived-sessions page (0.1.6, ui-settings-unarchive-
 * sessions) cannot do: reclaim an archived session's disk space. DSH ships no
 * session delete at all (session-controller has `archiveSession` only; the
 * native page offers Unarchive). This route lists the archived set with
 * on-disk sizes and deletes one session's artifacts; the client half
 * (`client/archive-delete.ts`) grafts a 删除 button onto each native row.
 *
 * Carved out of the retired 会话归档 feature (0.91.0): the release path that
 * probed registry internals is gone (native Unarchive covers it), only the
 * deletion path survives, unchanged in its safety rules —
 *
 *  - `node:fs.rm` on the session's OWN directory, never a shell, and only after
 *    three checks: the located artifact is named `session.jsonl*` /
 *    `session.vN.jsonl*`, its directory basename equals the id's encoded
 *    segment, and the directory is not the persistence root;
 *  - a running session is refused; a live-in-memory one is detached first and
 *    the final flush is awaited before the directory goes;
 *  - after the rm the id is detached from every workspace's ownership account
 *    and pruned from the archive set (detach first — pruning alone would un-hide
 *    a session whose history is gone and leave a dead row in the workspace).
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/archive-delete
 */

import { rm, stat, readdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsScope } from './settings-compat.ts'
// Activates the webServer Context merge (route registration).
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { ToolsSettings } from './settings.ts'
import { readBody, denied, respondJson, MAX_MANAGE_BODY_BYTES } from './manage-shared.ts'

/** Web route the client graft talks to. */
export const ARCHIVE_DELETE_ROUTE_PATH = '/ypuddin/archived'

/** Directory-size walk depth cap (a session dir is flat; 6 is generous). */
const MAX_SIZE_DEPTH = 6

/** One archived session as the client sees it (titles come from the client's own session store). */
export interface ArchivedItem {
  id: string
  /** Bytes of the session's on-disk directory; null when it cannot be located. */
  sizeBytes: number | null
  /** The artifact is gone from persistence (only the archive-set entry remains). */
  missing: boolean
  /** Still attached in memory. */
  live: boolean
  /** Its agent is mid-turn (deletion refused). */
  running: boolean
}

// --- structural faces of the DSH services this feature reads (all optional) ---

interface HeaderLike { id?: unknown; createdAt?: unknown; cwd?: unknown }

/**
 * `sessionPersistence.list()` yields snapshots `{ header, revision, sizeBytes? }`
 * (0.1.5+; the header used to be the row itself). Read both shapes — the retired
 * feature read `row.id` on a snapshot, saw every archived session as "file
 * missing", and its dead-entry sweep then detached and un-archived them all. That
 * is why listing here is read-only: nothing is ever written from `list`.
 */
interface PersistenceFace {
  flush?: () => Promise<void>
  open?: (id: string, access: 'write') => Promise<{ close(): Promise<void> }>
  list(): Promise<readonly ({ header?: HeaderLike } & HeaderLike)[]>
  /** jsonl backend (TS-private, runtime-visible) returns the artifact path; other backends have none. */
  locate?(meta: HeaderLike): { path?: unknown } | undefined
}

/** Header out of a `list()` row, whichever shape the backend speaks. */
function headerOf(row: { header?: HeaderLike } & HeaderLike): HeaderLike {
  return row.header !== undefined && typeof row.header === 'object' ? row.header : row
}

/**
 * The registry face INCLUDING its TypeScript-private internals (`state`,
 * `enqueueOperation`, `setState` — runtime-visible). Pruning the archive set
 * writes the same state `archiveSession` does, inside the registry's own
 * operation queue. Every member is optional: a DSH bump that moves them
 * degrades to a readable error, never a corrupting write.
 */
interface RegistryFace {
  archivedSessionIds?: readonly string[]
  state?: { archivedSessionIds?: readonly string[] }
  enqueueOperation?: <T>(op: () => Promise<T>) => Promise<T>
  setState?: (state: object) => Promise<void>
  list?: () => { detachSession?: (sessionId: string) => Promise<void> }[]
}

/** Live session store: public `get`, plus the TS-private entry map for eviction. */
interface SessionsFace {
  get(id: string): unknown
  store?: Map<string, { detach?: () => void }>
}

interface AgentsFace { get(id: string): { status?: unknown } | undefined }

/**
 * Copy of the jsonl backend's `encodeSegment` — the on-disk spelling of one
 * path segment. Deletion compares the located directory's basename against
 * `encodeSessionSegment(sessionId)`, so only the session's own directory matches.
 * @param raw - the raw segment (the session id).
 * @returns the encoded on-disk segment.
 */
export function encodeSessionSegment(raw: string): string {
  if (raw === '.') return '~002E'
  if (raw === '..') return '~002E~002E'
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) out += ch
    else out += '~' + code.toString(16).toUpperCase().padStart(4, '0')
  }
  return out
}

/** Recursive byte size of a path; undefined when the root cannot be stat'ed. */
async function sizeOf(path: string, depth = 0): Promise<number | undefined> {
  let info
  try {
    info = await stat(path)
  } catch {
    return undefined
  }
  if (!info.isDirectory()) return info.size
  if (depth >= MAX_SIZE_DEPTH) return 0
  let total = 0
  let names: string[] = []
  try {
    names = await readdir(path)
  } catch {
    return total
  }
  for (const name of names) total += (await sizeOf(join(path, name), depth + 1)) ?? 0
  return total
}

/** The archived ids in registry order. */
function archivedIds(ctx: Context): readonly string[] {
  const registry = ctx.get('workspaceRegistry') as RegistryFace | undefined
  return registry?.archivedSessionIds ?? []
}

/**
 * Locate one session's artifact and its per-session directory, refusing
 * anything off the jsonl layout (`root/<project>/<encoded-id>/session[.vN].jsonl[.zstd]`).
 */
function locateSessionDir(persistence: PersistenceFace, header: HeaderLike, sessionId: string): { file: string; dir: string } | undefined {
  let location
  try {
    location = persistence.locate?.(header)
  } catch {
    return undefined
  }
  const file = location?.path
  if (typeof file !== 'string' || file.length === 0) return undefined
  if (!/^session(\.v\d+)?\.jsonl/.test(basename(file))) return undefined
  const dir = dirname(file)
  if (basename(dir) !== encodeSessionSegment(sessionId)) return undefined
  return { file, dir }
}

/** Remove ids from the durable archive set, inside the registry's own operation queue. */
async function removeFromArchive(ctx: Context, sessionIds: readonly string[]): Promise<void> {
  const registry = ctx.get('workspaceRegistry') as RegistryFace | undefined
  if (registry?.archivedSessionIds === undefined) throw new Error('workspaceRegistry 不可用')
  const enqueue = registry.enqueueOperation
  const setState = registry.setState
  if (typeof enqueue !== 'function' || typeof setState !== 'function') {
    throw new Error('DSH 版本不兼容:注册表内部接口已变动,无法改写归档集合(文件已删,重启 DSH 后该条会自行消失)')
  }
  const drop = new Set(sessionIds)
  await enqueue.call(registry, async () => {
    const state = registry.state
    if (state?.archivedSessionIds === undefined) throw new Error('workspace registry 未启动')
    if (!state.archivedSessionIds.some(id => drop.has(id))) return
    await setState.call(registry, { ...state, archivedSessionIds: state.archivedSessionIds.filter(id => !drop.has(id)) })
  })
}

/**
 * Remove one session from every workspace's durable ownership account
 * (`Workspace.detachSession` — public and idempotent). Without this, deleting
 * the artifacts leaves a ghost row: the registry still maps the id to its
 * workspace, so the sidebar shows a session whose history no longer exists.
 */
async function detachFromWorkspaces(ctx: Context, sessionId: string): Promise<void> {
  const registry = ctx.get('workspaceRegistry') as RegistryFace | undefined
  if (typeof registry?.list !== 'function') {
    throw new Error('workspaceRegistry.list 不可用,无法把会话从工作区中摘除;请重启 DSH 让工作区自愈')
  }
  const failures: unknown[] = []
  for (const workspace of registry.list()) {
    if (typeof workspace.detachSession !== 'function') continue
    try {
      await workspace.detachSession(sessionId)
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length > 0) throw new Error(`从工作区摘除会话失败: ${failures.map(String).join('; ')}`)
}

/** Whether the session's agent is mid-turn. */
function isRunning(ctx: Context, sessionId: string): boolean {
  try {
    const agents = ctx.get('agents') as AgentsFace | undefined
    return agents?.get(sessionId)?.status === 'running'
  } catch {
    return false
  }
}

/** Archived set with sizes. Read-only: an entry whose artifact is gone is reported as `missing`, never touched. */
async function handleList(ctx: Context): Promise<{ items: ArchivedItem[]; totalBytes: number }> {
  const ids = [...archivedIds(ctx)]
  if (ids.length === 0) return { items: [], totalBytes: 0 }
  const persistence = ctx.get('sessionPersistence') as PersistenceFace | undefined
  const headers = new Map<string, HeaderLike>()
  if (persistence !== undefined) {
    try {
      for (const row of await persistence.list()) {
        const header = headerOf(row)
        if (typeof header.id === 'string') headers.set(header.id, header)
      }
    } catch { /* a failing listing degrades every row to missing */ }
  }
  const sessions = ctx.get('sessions') as SessionsFace | undefined
  const items: ArchivedItem[] = []
  let totalBytes = 0
  for (const id of ids) {
    const header = headers.get(id)
    let sizeBytes: number | null = null
    if (header !== undefined && persistence !== undefined) {
      const located = locateSessionDir(persistence, header, id)
      if (located !== undefined) sizeBytes = (await sizeOf(located.dir)) ?? null
    }
    if (sizeBytes !== null) totalBytes += sizeBytes
    let live = false
    try {
      live = sessions?.get(id) !== undefined
    } catch { /* unknown ids may throw in some stores; they are simply not live */ }
    items.push({ id, sizeBytes, missing: header === undefined, live, running: isRunning(ctx, id) })
  }
  return { items, totalBytes }
}

/** Delete one archived session's artifacts from disk and drop it from workspaces + archive set. */
async function handleDelete(ctx: Context, sessionId: string): Promise<{ ok: true; deleted: boolean; sizeBytes: number }> {
  if (!archivedIds(ctx).includes(sessionId)) throw new Error(`会话 ${sessionId} 不在归档集合中`)
  if (isRunning(ctx, sessionId)) throw new Error('会话正在运行中,无法删除')
  const sessions = ctx.get('sessions') as SessionsFace | undefined
  let live = false
  try {
    live = sessions?.get(sessionId) !== undefined
  } catch { /* not live */ }
  const persistence = ctx.get('sessionPersistence') as PersistenceFace | undefined
  if (persistence === undefined || typeof persistence.flush !== 'function' || typeof persistence.open !== 'function') {
    throw new Error('持久化服务缺少安全删除屏障，已保持原样')
  }
  if (live) {
    const entry = sessions?.store?.get(sessionId)
    if (typeof entry?.detach !== 'function') throw new Error('会话仍驻留内存且无法移除;请重启 DSH 后重试删除')
    entry.detach()
  }
  await persistence.flush()
  let ownership: { close(): Promise<void> } | undefined
  for (let attempt = 0; ; attempt++) {
    try { ownership = await persistence.open(sessionId, 'write'); break } catch (error) {
      if (error instanceof Error && error.name === 'SessionPersistenceNotFoundError') break
      if (!(error instanceof Error) || error.name !== 'SessionAlreadyOwnedError' || attempt >= 40) throw error
      await new Promise(resolve => setTimeout(resolve, 50))
    }
  }
  try {
    if (isRunning(ctx, sessionId) || sessions?.get(sessionId) !== undefined) throw new Error('会话重新被打开，已取消删除')
    const header = (await persistence.list()).map(headerOf).find(row => row.id === sessionId)
    if (header !== undefined && ownership === undefined) throw new Error('会话持久化状态发生变化，已取消删除')
    let sizeBytes = 0
    let deleted = false
    if (header !== undefined) {
      const located = locateSessionDir(persistence, header, sessionId)
      if (located === undefined) throw new Error('无法安全定位会话目录(持久化后端不支持或布局不符),已保持原样')
      sizeBytes = (await sizeOf(located.dir)) ?? 0
      await rm(located.dir, { recursive: true, force: true })
      deleted = true
    }
    await detachFromWorkspaces(ctx, sessionId)
    await removeFromArchive(ctx, [sessionId])
    return { ok: true, deleted, sizeBytes }
  } finally { await ownership?.close() }
}

async function handleRoute(ctx: Context, req: IncomingMessage, res: ServerResponse, scope: SettingsScope<ToolsSettings>): Promise<void> {
  const settings = scope.get()
  if (settings.uiOptimize !== true || settings.optArchiveDelete !== true) { respondJson(res, 404, { error: 'archive delete disabled' }); return }
  if (denied(req)) { respondJson(res, 403, { error: 'forbidden' }); return }
  if (req.method !== 'PUT') {
    res.writeHead(405, { allow: 'PUT' })
    res.end()
    return
  }
  try {
    const body = JSON.parse(await readBody(req, MAX_MANAGE_BODY_BYTES)) as { op?: unknown; sessionId?: unknown }
    if (body.op === 'list') { respondJson(res, 200, await handleList(ctx)); return }
    if (body.op === 'delete') {
      const sessionId = body.sessionId
      if (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > 200) {
        respondJson(res, 400, { error: 'sessionId 缺失' })
        return
      }
      respondJson(res, 200, await handleDelete(ctx, sessionId))
      return
    }
    respondJson(res, 400, { error: 'unknown op' })
  } catch (err) {
    respondJson(res, 400, { error: err instanceof Error ? err.message : String(err) })
  }
}

/**
 * Register the archive-delete route (gated by `uiOptimize` + `optArchiveDelete`).
 * @param ctx - plugin context carrying webServer.
 * @param scope - the toolbox settings scope.
 * @returns the route registration disposer.
 */
export function installArchiveDelete(ctx: Context, scope: SettingsScope<ToolsSettings>): () => void {
  return ctx.webServer.register({
    kind: 'exact',
    path: ARCHIVE_DELETE_ROUTE_PATH,
    handler: (req, res) => { void handleRoute(ctx, req, res, scope) },
  })
}
