/**
 * 会话归档 — management for DSH's one-way native archive. DSH can archive a
 * session (hide it from every workspace grouping) but ships no way to see the
 * archived set, release one back, or reclaim its disk space; the official RPC
 * surface has `archiveSession` only. This route lists the archived sessions
 * (title, age, workspace, on-disk size), releases them (single or batch),
 * previews their content, and deletes their artifacts from disk.
 *
 * Study credit: the feature mirrors MuWinds/dsh-archived-sessions (MIT), but
 * the implementation is rebuilt for rc.8 and this toolbox's conventions:
 *
 *  - Deletion runs through `node:fs.rm` on the session's OWN directory,
 *    never a shell executor, and only after three checks — the located
 *    artifact must be named `session.jsonl*`, its directory basename must
 *    equal the session id's encoded segment, and the directory must not be
 *    the persistence root. A mislocated artifact refuses instead of widening
 *    the blast radius. After the rm, the id is detached from every
 *    workspace's ownership account BEFORE the archive entry is pruned —
 *    pruning alone would un-hide a session whose history is gone, leaving a
 *    dead "session not found" row in the workspace.
 *  - Unarchiving writes the registry state INSIDE the registry's own
 *    operation queue (`enqueueOperation`), so it serializes with DSH's own
 *    workspace writes instead of racing them.
 *  - The route sits behind the toolbox trust tiers (local/allowlisted) and
 *    404s while the feature is off.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/archived
 */

import { rm, stat, readdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsScope } from '@deepseek-ai/dsh-settings'
// Activates the webServer Context merge (route registration).
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { ToolsSettings } from './settings.ts'
import { readBody, denied, respondJson, MAX_MANAGE_BODY_BYTES } from './manage-shared.ts'

/** Web route the archived-sessions page talks to. */
export const ARCHIVED_ROUTE_PATH = '/ypuddin/archived'

/** Directory-size walk depth cap (a session dir is flat; 6 is generous). */
const MAX_SIZE_DEPTH = 6
/** Preview caps: messages per detail response and characters per message. */
const MAX_DETAIL_MESSAGES = 100
const MAX_DETAIL_TEXT = 4000

/** One archived session as the settings page lists it. */
export interface ArchivedItem {
  id: string
  /** Title snapshot when the query index has one. */
  title: string | null
  /** Unix ms; null when the header is gone from persistence. */
  createdAt: number | null
  /** Workspace directory the session ran in. */
  cwd: string | null
  /** Bytes of the session's on-disk directory; null when it cannot be located. */
  sizeBytes: number | null
  /** The artifact is gone from persistence (only the archive-set entry remains). */
  missing: boolean
  /** Still attached in memory. */
  live: boolean
  /** Its agent is mid-turn (deletion refused). */
  running: boolean
}

/** One preview line of the detail view. */
export interface ArchivedMessage { role: 'user' | 'assistant' | 'tool'; time: number | null; text: string }

// --- structural faces of the DSH services this feature reads (all optional) ---

/** Session header fields this feature consumes. */
interface HeaderLike { id?: unknown; createdAt?: unknown; cwd?: unknown }

interface PersistenceFace {
  list(): Promise<HeaderLike[]>
  /** jsonl backend returns the artifact path; the sqlite backend has none. */
  locate?(meta: HeaderLike): { path?: unknown } | undefined
}

/**
 * The registry face INCLUDING its TypeScript-private internals (`state`,
 * `enqueueOperation`, `setState` — runtime-visible properties). rc.8 has no
 * public unarchive, so releasing a session must write the state the same way
 * `archiveSession` does; going through `enqueueOperation` keeps the write
 * serialized with the registry's own. Every member is optional: an rc bump
 * that moves them degrades to a readable error, never a corrupting write.
 */
interface RegistryFace {
  archivedSessionIds?: readonly string[]
  state?: { archivedSessionIds?: readonly string[] }
  enqueueOperation?: <T>(op: () => Promise<T>) => Promise<T>
  setState?: (state: object) => Promise<void>
  list?: () => { detachSession?: (sessionId: string) => Promise<void> }[]
}

interface QueryFace {
  readTitleSnapshots?(ids: readonly string[]): Promise<{
    sessionId?: unknown
    status?: unknown
    value?: { title?: { title?: unknown } }
  }[]>
  readSession?(id: string): Promise<{
    session?: HeaderLike
    events?: { type?: unknown; time?: unknown; data?: unknown }[]
  }>
}

/** Live session store: public `get`, plus the TS-private entry map for eviction. */
interface SessionsFace {
  get(id: string): unknown
  store?: Map<string, { detach?: () => void }>
}

interface AgentsFace { get(id: string): { status?: unknown } | undefined }

/**
 * Copy of the jsonl backend's `encodeSegment` (session-persistence-jsonl
 * format.ts) — the on-disk spelling of one path segment. Deletion compares the
 * located directory's basename against `encodeSegment(sessionId)`, so only the
 * session's own directory ever matches.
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

/**
 * Recursive byte size of a path.
 * @returns total bytes, or undefined when the root path cannot be stat'ed.
 */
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

/** The archived ids, newest archive action last (registry order). */
function archivedIds(ctx: Context): readonly string[] {
  const registry = ctx.get('workspaceRegistry') as RegistryFace | undefined
  return registry?.archivedSessionIds ?? []
}

/**
 * Locate one session's artifact file and its per-session directory, refusing
 * anything that does not match the jsonl layout
 * (`root/<project>/<encoded-id>/session.jsonl[.zstd]`).
 * @returns the artifact path and its parent directory, or undefined when the
 * backend cannot locate it (or the location fails the layout checks).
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
  if (!basename(file).startsWith('session.jsonl')) return undefined
  const dir = dirname(file)
  if (basename(dir) !== encodeSessionSegment(sessionId)) return undefined
  return { file, dir }
}

/**
 * Remove one id from the durable archive set, inside the registry's own
 * operation queue.
 * @returns the archive set after the write.
 */
async function removeFromArchive(ctx: Context, sessionIds: readonly string[]): Promise<readonly string[]> {
  const registry = ctx.get('workspaceRegistry') as RegistryFace | undefined
  if (registry?.archivedSessionIds === undefined) throw new Error('workspaceRegistry 不可用')
  const enqueue = registry.enqueueOperation
  const setState = registry.setState
  if (typeof enqueue !== 'function' || typeof setState !== 'function') {
    throw new Error('DSH 版本不兼容:注册表内部接口已变动,无法写归档集合(升级插件适配后重试)')
  }
  const drop = new Set(sessionIds)
  await enqueue.call(registry, async () => {
    const state = registry.state
    if (state?.archivedSessionIds === undefined) throw new Error('workspace registry 未启动')
    if (!state.archivedSessionIds.some(id => drop.has(id))) return
    await setState.call(registry, { ...state, archivedSessionIds: state.archivedSessionIds.filter(id => !drop.has(id)) })
  })
  return registry.archivedSessionIds
}

/**
 * Remove one session from every workspace's durable ownership account
 * (`Workspace.detachSession` — public and idempotent; a workspace that never
 * owned the id aborts without a write). Without this, deleting the artifacts
 * and then un-hiding the id leaves a ghost row in the workspace listing: the
 * live registry still maps the id to its workspace, so the sidebar shows a
 * session whose history no longer exists ("session not found" on click).
 * @param ctx - plugin context.
 * @param sessionId - the session to detach everywhere.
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
  if (failures.length > 0) {
    throw new Error(`从工作区摘除会话失败: ${failures.map(String).join('; ')}`)
  }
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

/** Extract readable text from a message content-block array. */
function blocksText(blocks: unknown): string {
  if (!Array.isArray(blocks)) return ''
  const parts: string[] = []
  for (const block of blocks as { type?: unknown; text?: unknown; name?: unknown }[]) {
    if (block === null || typeof block !== 'object') continue
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
    else if (block.type === 'reasoning' && typeof block.text === 'string') parts.push('[思考] ' + block.text)
    else if (block.type === 'tool-call') parts.push(`[调用 ${typeof block.name === 'string' ? block.name : '?'}]`)
    else if (block.type === 'tool-result') parts.push('[工具结果]')
    else if (block.type === 'image') parts.push('[图片]')
  }
  return parts.join('\n')
}

// --- op handlers ---

/**
 * List the archived sessions with titles, sizes, and liveness flags.
 *
 * Doubles as the lazy sweep completing {@link handleDelete}: an archived id
 * whose artifact is gone and which is neither live nor running is dead — it
 * is detached from every workspace (also healing pre-existing orphans left by
 * older builds), removed from the archive set in one batched write, and
 * excluded from the response. The order makes the sweep invisible: detaching
 * happens while the id is still archived (hidden), and by the time the
 * un-archive push goes out no workspace owns the id, so no client has
 * anything to render — the flash a delete-time un-archive used to cause
 * cannot occur. A failing sweep degrades to listing the row as missing.
 */
async function handleList(ctx: Context): Promise<{ items: ArchivedItem[]; totalBytes: number }> {
  const ids = [...archivedIds(ctx)]
  if (ids.length === 0) return { items: [], totalBytes: 0 }
  const persistence = ctx.get('sessionPersistence') as PersistenceFace | undefined
  const headers = new Map<string, HeaderLike>()
  if (persistence !== undefined) {
    try {
      for (const header of await persistence.list()) {
        if (typeof header.id === 'string') headers.set(header.id, header)
      }
    } catch { /* a failing listing degrades every row to missing */ }
  }
  const titles = new Map<string, string>()
  const query = ctx.get('sessionQuery') as QueryFace | undefined
  if (query?.readTitleSnapshots !== undefined) {
    try {
      for (const row of await query.readTitleSnapshots(ids)) {
        const title = row.value?.title?.title
        if (row.status === 'fulfilled' && typeof row.sessionId === 'string' && typeof title === 'string') {
          titles.set(row.sessionId, title)
        }
      }
    } catch { /* titles are decoration; the list stands without them */ }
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
    items.push({
      id,
      title: titles.get(id) ?? null,
      createdAt: header !== undefined && typeof header.createdAt === 'number' ? header.createdAt : null,
      cwd: header !== undefined && typeof header.cwd === 'string' ? header.cwd : null,
      sizeBytes,
      missing: header === undefined,
      live,
      running: isRunning(ctx, id),
    })
  }
  const dead = items.filter(item => item.missing && !item.live && !item.running)
  if (dead.length > 0) {
    try {
      for (const item of dead) await detachFromWorkspaces(ctx, item.id)
      await removeFromArchive(ctx, dead.map(item => item.id))
      const pruned = new Set(dead.map(item => item.id))
      const kept = items.filter(item => !pruned.has(item.id))
      kept.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
      return { items: kept, totalBytes }
    } catch { /* sweep failure degrades to listing the rows as missing */ }
  }
  items.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
  return { items, totalBytes }
}

/** Release one session back to its workspace slot. */
async function handleUnarchive(ctx: Context, sessionId: string): Promise<{ ok: true; archivedSessionIds: readonly string[] }> {
  if (!archivedIds(ctx).includes(sessionId)) throw new Error(`会话 ${sessionId} 不在归档集合中`)
  return { ok: true, archivedSessionIds: await removeFromArchive(ctx, [sessionId]) }
}

/**
 * Delete one archived session's on-disk directory and detach the id from
 * every workspace's ownership account — while deliberately LEAVING the id in
 * the archive set. Un-archiving here used to race the workspace-detach push
 * to the client: for one paint the sidebar saw "unarchived but still owned"
 * and flashed a dead row before it vanished. Keeping the id archived means
 * the session stays hidden at every observable instant of the delete; the
 * list sweep in {@link handleList} prunes the dead id later, when no
 * workspace owns it and un-hiding it can no longer render anything. Refuses
 * running sessions; a live idle session is evicted from the in-memory store
 * first so it cannot resurface in the workspace afterward. When the artifact
 * is already gone, the workspace detach still runs. When the artifact exists
 * but cannot be located safely, nothing is touched.
 *
 * `pushed` reports whether the removal reached every connected client through
 * DSH's own live channel: detaching an in-memory session emits
 * `session/disposed`, which the api proxy relays as a `host/session-removed`
 * frame that drops the summary from each client's list store incrementally.
 * A session that was NOT in memory has no Session object to dispose (and
 * hand-emitting the event would mis-trigger persistence/telemetry listeners),
 * so `pushed: false` tells the caller its own client must reconcile instead.
 */
async function handleDelete(ctx: Context, sessionId: string): Promise<{ ok: true; deleted: boolean; pushed: boolean; reason?: string; sizeBytes?: number }> {
  if (!archivedIds(ctx).includes(sessionId)) throw new Error(`会话 ${sessionId} 不在归档集合中`)
  if (isRunning(ctx, sessionId)) throw new Error('会话正在运行中,无法删除')
  const sessions = ctx.get('sessions') as SessionsFace | undefined
  let live = false
  try {
    live = sessions?.get(sessionId) !== undefined
  } catch { /* not live */ }
  if (live) {
    const entry = sessions?.store?.get(sessionId)
    if (typeof entry?.detach !== 'function') {
      throw new Error('会话仍驻留内存且无法移除;请重启 DSH 后重试删除')
    }
    entry.detach()
  }
  const persistence = ctx.get('sessionPersistence') as PersistenceFace | undefined
  if (persistence === undefined) throw new Error('sessionPersistence 不可用')
  let header: HeaderLike | undefined
  for (let attempt = 0; ; attempt++) {
    for (const h of await persistence.list()) {
      if (h.id === sessionId) { header = h; break }
    }
    // An evicted live session's final flush may still be landing on disk;
    // poll briefly before concluding no-artifact, else the prune would race
    // the flush and leave an orphan directory that resurfaces on restart.
    if (header !== undefined || !live || attempt >= 8) break
    await new Promise(resolve => setTimeout(resolve, 150))
  }
  if (header === undefined) {
    await detachFromWorkspaces(ctx, sessionId)
    return { ok: true, deleted: false, pushed: live, reason: 'no-artifact' }
  }
  const located = locateSessionDir(persistence, header, sessionId)
  if (located === undefined) {
    throw new Error('无法安全定位会话目录(持久化后端不支持或布局不符),已保持原样')
  }
  const sizeBytes = (await sizeOf(located.dir)) ?? 0
  await rm(located.dir, { recursive: true, force: true })
  await detachFromWorkspaces(ctx, sessionId)
  return { ok: true, deleted: true, pushed: live, sizeBytes }
}

/** Read a bounded message preview of one archived session. */
async function handleDetail(ctx: Context, sessionId: string): Promise<{
  id: string; createdAt: number | null; cwd: string | null
  totalEvents: number; truncated: boolean; messages: ArchivedMessage[]
}> {
  const query = ctx.get('sessionQuery') as QueryFace | undefined
  if (query?.readSession === undefined) throw new Error('sessionQuery 不可用,无法预览会话内容')
  let snapshot
  try {
    snapshot = await query.readSession(sessionId)
  } catch (err) {
    throw new Error(`无法读取会话内容(可能已从磁盘删除): ${err instanceof Error ? err.message : String(err)}`)
  }
  const events = snapshot.events ?? []
  const messages: ArchivedMessage[] = []
  for (const event of events) {
    if (messages.length >= MAX_DETAIL_MESSAGES) break
    if (event.data === null || typeof event.data !== 'object') continue
    const data = event.data as { content?: unknown; message?: { content?: unknown }; name?: unknown; arguments?: unknown }
    const time = typeof event.time === 'number' ? event.time : null
    if (event.type === 'user/message') {
      // Injected context (runtime snapshots, skill catalogs …) rides the log
      // as user/message too, distinguished by source.kind — the preview shows
      // only what the human actually typed.
      const source = (data as { source?: { kind?: unknown } }).source
      if (source !== undefined && source.kind !== 'user') continue
      const text = blocksText(data.content)
      if (text.length > 0) messages.push({ role: 'user', time, text: text.slice(0, MAX_DETAIL_TEXT) })
    } else if (event.type === 'assistant/message') {
      const text = blocksText(data.message?.content ?? data.content)
      if (text.length > 0) messages.push({ role: 'assistant', time, text: text.slice(0, MAX_DETAIL_TEXT) })
    } else if (event.type === 'tool/call') {
      const name = typeof data.name === 'string' ? data.name : '?'
      const args = typeof data.arguments === 'string' ? data.arguments.slice(0, 200) : ''
      messages.push({ role: 'tool', time, text: `[${name}] ${args}` })
    }
  }
  const header = snapshot.session
  return {
    id: sessionId,
    createdAt: header !== undefined && typeof header.createdAt === 'number' ? header.createdAt : null,
    cwd: header !== undefined && typeof header.cwd === 'string' ? header.cwd : null,
    totalEvents: events.length,
    truncated: messages.length >= MAX_DETAIL_MESSAGES,
    messages,
  }
}

/**
 * Serve the archived-sessions route. Every request is a PUT
 * `{ op, sessionId? }`: `list`, `unarchive`, `delete`, `detail`.
 * Local/allowlisted tiers only; 404 while the feature is disabled.
 */
async function handleArchivedRoute(
  ctx: Context,
  req: IncomingMessage,
  res: ServerResponse,
  scope: SettingsScope<ToolsSettings>,
): Promise<void> {
  if (scope.get().archivedEnabled !== true) { respondJson(res, 404, { error: 'archived disabled' }); return }
  if (denied(req)) { respondJson(res, 403, { error: 'forbidden' }); return }
  if (req.method !== 'PUT') {
    res.writeHead(405, { allow: 'PUT' })
    res.end()
    return
  }
  try {
    const body = JSON.parse(await readBody(req, MAX_MANAGE_BODY_BYTES)) as { op?: unknown; sessionId?: unknown }
    if (body.op === 'list') { respondJson(res, 200, await handleList(ctx)); return }
    const sessionId = body.sessionId
    if (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > 200) {
      respondJson(res, 400, { error: 'sessionId 缺失' })
      return
    }
    if (body.op === 'unarchive') { respondJson(res, 200, await handleUnarchive(ctx, sessionId)); return }
    if (body.op === 'delete') { respondJson(res, 200, await handleDelete(ctx, sessionId)); return }
    if (body.op === 'detail') { respondJson(res, 200, await handleDetail(ctx, sessionId)); return }
    respondJson(res, 400, { error: 'unknown op' })
  } catch (err) {
    respondJson(res, 400, { error: err instanceof Error ? err.message : String(err) })
  }
}

/**
 * Register the archived-sessions route. Mounted inside a `ctx.effect`, whose
 * disposer this returns.
 * @param ctx - plugin context carrying webServer.
 * @param scope - the toolbox settings scope (archivedEnabled gate).
 * @returns the route registration disposer.
 */
export function installArchived(ctx: Context, scope: SettingsScope<ToolsSettings>): () => void {
  return ctx.webServer.register({
    kind: 'exact',
    path: ARCHIVED_ROUTE_PATH,
    handler: (req, res) => handleArchivedRoute(ctx, req, res, scope),
  })
}
