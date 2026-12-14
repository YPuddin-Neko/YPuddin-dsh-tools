/**
 * MCP 管理 — manage MCP servers by editing the profile's user patch layer
 * (`cordis.patch.yml`), the file DSH watches and hot-reloads through Cordis HMR.
 * Each server is one `@deepseek-ai/dsh-mcp-client` plugin entry carrying its
 * transport config; adding/removing the entry starts/stops the server live.
 *
 * Only entries this owns (id-prefixed `yp-mcp-`) are ever touched; hand-authored
 * entries — including `!!js` expressions and comments — round-trip byte-for-byte
 * through the `yaml` Document API. The route is loopback-pinned (same tier gate
 * as the config route) and answers only while the feature is enabled.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/mcp
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { isSeq } from 'yaml'
import type { parseDocument } from 'yaml'
import type { Context } from '@deepseek-ai/cordis'
import { mutateSettingsNamespace, readSettingsNamespace, settingsRevision } from './settings-compat.ts'
import type { SettingsScope } from './settings-compat.ts'
// Activates the webServer Context merge (route registration).
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { ToolsSettings } from './settings.ts'
import { readPatch, readBody, denied, respondJson, MAX_MANAGE_BODY_BYTES, withPatchLock, writePatch } from './manage-shared.ts'

/** Web route the browser half manages MCP servers through. */
export const MCP_ROUTE_PATH = '/ypuddin/mcp'

/** DSH 0.3.0 native MCP manager settings namespace. */
const MCP_MANAGER_NS = 'mcp-manager'
/** Legacy 0.2.x package name of the standalone MCP-client plugin row. */
const MCP_CLIENT = '@deepseek-ai/dsh-mcp-client'
/** Id prefix stamped on legacy patch entries this feature owned. */
const OWN_PREFIX = 'yp-mcp-'

/**
 * One MCP server as the UI lists and edits it. Backed by DSH 0.3.0's native
 * `mcp-manager` settings namespace when served, with seamless compatibility
 * for legacy `yp-mcp-*` patch rows.
 */
export interface McpServer {
  serverName: string
  transport: 'stdio' | 'streamable-http'
  /** stdio: the executable. */
  command?: string
  /** stdio: argv after the command. */
  args?: string[]
  /** stdio: extra environment. */
  env?: Record<string, string>
  /** streamable-http: the endpoint URL. */
  url?: string
  /** streamable-http: extra request headers. */
  headers?: Record<string, string>
  /** Native mcp-manager durable toggle (defaults to true). */
  enabled?: boolean
  /** Native mcp-manager tool loading strategy ('eager' | 'on-demand'). */
  toolLoading?: 'eager' | 'on-demand'
  /** Where the entry lives: native mcp-manager, plugin-registered, or legacy patch row. */
  source?: 'native' | 'plugin' | 'legacy'
  /** Live runtime state from ctx.mcpManager (when available). */
  state?: string
  /** Number of discovered tools when connected. */
  toolCount?: number
  /** Last connection/runtime error text when failed/reconnecting. */
  error?: string
}

interface NativeMcpManagerLike {
  list?(): readonly {
    name: string
    configured: boolean
    status: { state?: string; tools?: readonly unknown[]; toolCount?: number; message?: string; error?: string }
  }[]
  restart?(name: string): Promise<void>
}

function hasNativeMcpManager(ctx: Context): boolean {
  return readSettingsNamespace(ctx, MCP_MANAGER_NS) !== undefined
}

function statusIndexOf(ctx: Context): Map<string, { state?: string; toolCount?: number; error?: string; configured: boolean }> {
  const manager = ctx.get('mcpManager') as NativeMcpManagerLike | undefined
  const out = new Map<string, { state?: string; toolCount?: number; error?: string; configured: boolean }>()
  if (typeof manager?.list !== 'function') return out
  try {
    for (const view of manager.list()) {
      const st = view.status
      const count = typeof st?.toolCount === 'number'
        ? st.toolCount
        : Array.isArray(st?.tools) ? st.tools.length : undefined
      const err = typeof st?.message === 'string' ? st.message : typeof st?.error === 'string' ? st.error : undefined
      out.set(view.name, { state: st?.state, toolCount: count, error: err, configured: view.configured })
    }
  } catch {
    // Ignore status lookup errors while manager is reloading.
  }
  return out
}

function listLegacyPatchMcp(doc: ReturnType<typeof parseDocument>): McpServer[] {
  const rows = doc.toJS() as unknown
  if (!Array.isArray(rows)) return []
  const out: McpServer[] = []
  for (const row of rows) {
    const inserts = (row as { insert?: unknown }).insert
    if (!Array.isArray(inserts)) continue
    for (const entry of inserts) {
      const e = entry as { id?: unknown; name?: unknown; config?: Record<string, unknown> }
      if (e.name !== MCP_CLIENT || typeof e.id !== 'string' || !e.id.startsWith(OWN_PREFIX)) continue
      const c = e.config ?? {}
      out.push({
        serverName: String(c.serverName ?? e.id.slice(OWN_PREFIX.length)),
        transport: c.transport === 'streamable-http' ? 'streamable-http' : 'stdio',
        command: typeof c.command === 'string' ? c.command : undefined,
        args: Array.isArray(c.args) ? c.args.map(String) : undefined,
        env: typeof c.env === 'object' && c.env !== null ? c.env as Record<string, string> : undefined,
        url: typeof c.url === 'string' ? c.url : undefined,
        headers: typeof c.headers === 'object' && c.headers !== null ? c.headers as Record<string, string> : undefined,
        enabled: true,
        source: 'legacy',
      })
    }
  }
  return out
}

/** List native `mcp-manager` servers (plus live status) and any unmigrated legacy patch entries. */
async function listMcp(ctx: Context): Promise<{ mcp: McpServer[]; native: boolean }> {
  const native = hasNativeMcpManager(ctx)
  const statuses = statusIndexOf(ctx)
  const byName = new Map<string, McpServer>()
  if (native) {
    const section = readSettingsNamespace(ctx, MCP_MANAGER_NS) as { servers?: Record<string, Record<string, unknown>> } | undefined
    const servers = section?.servers ?? {}
    for (const [serverName, entry] of Object.entries(servers)) {
      if (typeof entry !== 'object' || entry === null) continue
      const rt = statuses.get(serverName)
      byName.set(serverName, {
        serverName,
        transport: entry.transport === 'streamable-http' ? 'streamable-http' : 'stdio',
        command: typeof entry.command === 'string' && entry.command.length > 0 ? entry.command : undefined,
        args: Array.isArray(entry.args) ? entry.args.map(String) : undefined,
        env: typeof entry.env === 'object' && entry.env !== null && Object.keys(entry.env as object).length > 0
          ? entry.env as Record<string, string> : undefined,
        url: typeof entry.url === 'string' && entry.url.length > 0 ? entry.url : undefined,
        headers: typeof entry.headers === 'object' && entry.headers !== null && Object.keys(entry.headers as object).length > 0
          ? entry.headers as Record<string, string> : undefined,
        enabled: entry.enabled !== false,
        toolLoading: entry.toolLoading === 'on-demand' ? 'on-demand' : 'eager',
        source: 'native',
        state: rt?.state,
        toolCount: rt?.toolCount,
        error: rt?.error,
      })
    }
    // Include plugin-registered servers visible in native mcpManager as read-only entries.
    for (const [serverName, rt] of statuses) {
      if (byName.has(serverName) || rt.configured) continue
      byName.set(serverName, {
        serverName,
        transport: 'stdio',
        enabled: true,
        source: 'plugin',
        state: rt.state,
        toolCount: rt.toolCount,
        error: rt.error,
      })
    }
  }
  try {
    const doc = await readPatch()
    for (const legacy of listLegacyPatchMcp(doc)) {
      if (!byName.has(legacy.serverName)) byName.set(legacy.serverName, legacy)
    }
  } catch {
    // Missing/unreadable patch should not block native mcp-manager listing.
  }
  return { mcp: [...byName.values()], native }
}

/** The index of the owned MCP insert-entry for `serverName`, or -1. */
function removeOwnedMcp(doc: ReturnType<typeof parseDocument>, serverName: string): void {
  const rows = doc.toJS() as unknown
  if (!Array.isArray(rows)) return
  const id = OWN_PREFIX + serverName
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i] as Record<string, unknown>
    if (row === null || typeof row !== 'object') continue
    if (row.id === id && Object.keys(row).every(key => key === 'id' || key === 'disabled')) { doc.deleteIn([i]); continue }
    const inserts = (row as { insert?: unknown }).insert
    if (!Array.isArray(inserts)) continue
    let remaining = inserts.length
    for (let j = inserts.length - 1; j >= 0; j--) {
      if ((inserts[j] as { id?: unknown })?.id !== id) continue
      doc.deleteIn([i, 'insert', j]); remaining--
    }
    if (remaining === 0) doc.deleteIn([i])
  }
}

/** Validate a serverName: matches mcp-client's own `SERVER_NAME_PATTERN` (`[A-Za-z0-9_-]{1,32}`). */
function validServerName(name: string): boolean {
  return /^[A-Za-z0-9_-]{1,32}$/.test(name)
}

function buildNativeServerEntry(server: McpServer): Record<string, unknown> {
  if (!validServerName(server.serverName)) throw new Error('serverName 只能是字母/数字/下划线/连字符,长度 1–32')
  const entry: Record<string, unknown> = {
    transport: server.transport,
    enabled: server.enabled !== false,
    toolLoading: server.toolLoading === 'on-demand' ? 'on-demand' : 'eager',
  }
  if (server.transport === 'stdio') {
    if (server.command === undefined || server.command.length === 0) throw new Error('stdio 传输需要 command')
    entry.command = server.command
    if (server.args !== undefined && server.args.length > 0) entry.args = server.args
    if (server.env !== undefined && Object.keys(server.env).length > 0) entry.env = server.env
  } else if (server.transport === 'streamable-http') {
    if (server.url === undefined || server.url.length === 0) throw new Error('streamable-http 传输需要 url')
    entry.url = server.url
    if (server.headers !== undefined && Object.keys(server.headers).length > 0) entry.headers = server.headers
  } else {
    throw new Error('transport 只能是 stdio 或 streamable-http')
  }
  return entry
}

async function removeLegacyPatchEntry(serverName: string): Promise<void> {
  return withPatchLock(async () => {
    const doc = await readPatch()
    const before = doc.toString()
    removeOwnedMcp(doc, serverName)
    const after = doc.toString()
    if (after !== before) await writePatch(after)
  })
}

/**
 * Add (or replace) an MCP server. Uses DSH 0.3.0's native `mcp-manager` settings
 * namespace when served (and cleans up any duplicate legacy `yp-mcp-*` row); falls
 * back to the legacy patch entry only on hosts without `mcp-manager`.
 */
async function addMcp(ctx: Context, server: McpServer): Promise<void> {
  const entry = buildNativeServerEntry(server)
  if (hasNativeMcpManager(ctx)) {
    const rev = settingsRevision(ctx, MCP_MANAGER_NS)
    await mutateSettingsNamespace(ctx, MCP_MANAGER_NS, [{ op: 'set', path: ['servers', server.serverName], value: entry }], rev)
    await removeLegacyPatchEntry(server.serverName).catch(() => undefined)
    return
  }
  return withPatchLock(async () => {
    const config: Record<string, unknown> = { serverName: server.serverName, transport: server.transport }
    if (server.transport === 'stdio') {
      config.command = server.command
      if (server.args !== undefined && server.args.length > 0) config.args = server.args
      if (server.env !== undefined && Object.keys(server.env).length > 0) config.env = server.env
    } else {
      config.url = server.url
      if (server.headers !== undefined && Object.keys(server.headers).length > 0) config.headers = server.headers
    }
    const doc = await readPatch()
    removeOwnedMcp(doc, server.serverName)
    const seq = doc.contents
    if (!isSeq(seq)) throw new Error('cordis.patch.yml 的根不是列表,无法自动编辑')
    seq.add(doc.createNode({ insert: [{ id: OWN_PREFIX + server.serverName, name: MCP_CLIENT, config }] }))
    await writePatch(doc.toString())
  })
}

/** Remove an MCP server from native `mcp-manager` and/or legacy patch. */
async function removeMcp(ctx: Context, serverName: string): Promise<void> {
  if (!validServerName(serverName)) throw new Error('serverName 只能是字母/数字/下划线/连字符,长度 1–32')
  if (hasNativeMcpManager(ctx)) {
    const section = readSettingsNamespace(ctx, MCP_MANAGER_NS) as { servers?: Record<string, unknown> } | undefined
    if (section?.servers && Object.hasOwn(section.servers, serverName)) {
      const rev = settingsRevision(ctx, MCP_MANAGER_NS)
      await mutateSettingsNamespace(ctx, MCP_MANAGER_NS, [{ op: 'unset', path: ['servers', serverName] }], rev)
    }
  }
  await removeLegacyPatchEntry(serverName).catch(() => undefined)
}

/** Toggle enabled / toolLoading on a native `mcp-manager` server. */
async function patchNativeMcpField(
  ctx: Context,
  serverName: string,
  field: 'enabled' | 'toolLoading',
  value: boolean | 'eager' | 'on-demand',
): Promise<void> {
  if (!hasNativeMcpManager(ctx)) throw new Error('当前宿主不支持原生 mcp-manager')
  if (!validServerName(serverName)) throw new Error('无效的 serverName')
  const rev = settingsRevision(ctx, MCP_MANAGER_NS)
  await mutateSettingsNamespace(ctx, MCP_MANAGER_NS, [{ op: 'set', path: ['servers', serverName, field], value }], rev)
}

/** Migrate any legacy `yp-mcp-*` patch rows into native `mcp-manager`. */
async function migrateLegacyMcp(ctx: Context): Promise<void> {
  if (!hasNativeMcpManager(ctx)) return
  const doc = await readPatch()
  const legacy = listLegacyPatchMcp(doc)
  if (legacy.length === 0) return
  const section = readSettingsNamespace(ctx, MCP_MANAGER_NS) as { servers?: Record<string, unknown> } | undefined
  const existing = section?.servers ?? {}
  for (const item of legacy) {
    if (!Object.hasOwn(existing, item.serverName)) {
      const rev = settingsRevision(ctx, MCP_MANAGER_NS)
      await mutateSettingsNamespace(ctx, MCP_MANAGER_NS, [{ op: 'set', path: ['servers', item.serverName], value: buildNativeServerEntry(item) }], rev)
    }
    await removeLegacyPatchEntry(item.serverName)
  }
}

/**
 * Serve the MCP route. GET returns servers + live native status. PUT applies
 * `add`, `remove`, `toggle`, `toolLoading`, `restart`, or `migrate`.
 */
async function handleMcpRoute(
  ctx: Context,
  req: IncomingMessage,
  res: ServerResponse,
  scope: SettingsScope<ToolsSettings>,
): Promise<void> {
  if (scope.get().mcpEnabled !== true) { respondJson(res, 404, { error: 'mcp disabled' }); return }
  if (denied(req)) { respondJson(res, 403, { error: 'forbidden' }); return }
  try {
    if (req.method === 'GET') { respondJson(res, 200, await listMcp(ctx)); return }
    if (req.method === 'PUT') {
      const b = JSON.parse(await readBody(req, MAX_MANAGE_BODY_BYTES)) as {
        op?: unknown
        server?: McpServer
        serverName?: unknown
        enabled?: unknown
        toolLoading?: unknown
      }
      if (b.op === 'add' && b.server !== undefined) await addMcp(ctx, b.server)
      else if (b.op === 'remove' && typeof b.serverName === 'string') await removeMcp(ctx, b.serverName)
      else if (b.op === 'toggle' && typeof b.serverName === 'string' && typeof b.enabled === 'boolean') {
        await patchNativeMcpField(ctx, b.serverName, 'enabled', b.enabled)
      } else if (b.op === 'toolLoading' && typeof b.serverName === 'string' && (b.toolLoading === 'eager' || b.toolLoading === 'on-demand')) {
        await patchNativeMcpField(ctx, b.serverName, 'toolLoading', b.toolLoading)
      } else if (b.op === 'restart' && typeof b.serverName === 'string') {
        const manager = ctx.get('mcpManager') as NativeMcpManagerLike | undefined
        if (typeof manager?.restart !== 'function') throw new Error('原生 mcpManager 不可用')
        await manager.restart(b.serverName)
      } else if (b.op === 'migrate') {
        await migrateLegacyMcp(ctx)
      } else { respondJson(res, 400, { error: 'unknown op' }); return }
      respondJson(res, 200, await listMcp(ctx))
      return
    }
    res.writeHead(405, { allow: 'GET, PUT' })
    res.end()
  } catch (err) {
    respondJson(res, 400, { error: err instanceof Error ? err.message : String(err) })
  }
}

/**
 * Register the MCP route. Mounted inside an `ctx.effect`, whose disposer this
 * returns.
 * @param ctx - plugin context carrying webServer.
 * @param scope - the toolbox settings scope (mcpEnabled gate).
 * @returns the route registration disposer.
 */
export function installMcp(ctx: Context, scope: SettingsScope<ToolsSettings>): () => void {
  return ctx.webServer.register({
    kind: 'exact',
    path: MCP_ROUTE_PATH,
    handler: (req, res) => handleMcpRoute(ctx, req, res, scope),
  })
}
