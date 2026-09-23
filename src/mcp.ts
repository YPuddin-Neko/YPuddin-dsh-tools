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
import type { SettingsScope } from './settings-compat.ts'
// Activates the webServer Context merge (route registration).
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { ToolsSettings } from './settings.ts'
import { readPatch, readBody, denied, respondJson, MAX_MANAGE_BODY_BYTES, withPatchLock, writePatch } from './manage-shared.ts'

/** Web route the browser half manages MCP servers through. */
export const MCP_ROUTE_PATH = '/ypuddin/mcp'

/** Package name of the MCP-client plugin: one entry per MCP server. */
const MCP_CLIENT = '@deepseek-ai/dsh-mcp-client'
/** Id prefix stamped on entries this feature owns, so it only ever edits its own. */
const OWN_PREFIX = 'yp-mcp-'

/**
 * One MCP server as the UI adds and lists it (a subset of the mcp-client
 * config). Transport values match `@deepseek-ai/dsh-mcp-client`'s schema exactly
 * — `stdio` or `streamable-http` (NOT `http`), or the entry fails to load.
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
}

/**
 * The MCP servers this feature owns, read back from the patch: each is an
 * `insert` of one mcp-client entry whose id carries {@link OWN_PREFIX}.
 * @param doc - the parsed patch document.
 * @returns the owned MCP servers.
 */
function listMcp(doc: ReturnType<typeof parseDocument>): McpServer[] {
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
      })
    }
  }
  return out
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

/**
 * Add (or replace) an owned MCP server entry and write the patch. HMR reloads
 * the patch, starting the server.
 * @param server - the server config from the UI.
 */
async function addMcp(server: McpServer): Promise<void> {
  return withPatchLock(async () => {
  if (!validServerName(server.serverName)) throw new Error('serverName 只能是字母/数字/下划线/连字符,长度 1–32')
  const config: Record<string, unknown> = { serverName: server.serverName, transport: server.transport }
  if (server.transport === 'stdio') {
    if (server.command === undefined || server.command.length === 0) throw new Error('stdio 传输需要 command')
    config.command = server.command
    if (server.args !== undefined && server.args.length > 0) config.args = server.args
    if (server.env !== undefined && Object.keys(server.env).length > 0) config.env = server.env
  } else if (server.transport === 'streamable-http') {
    if (server.url === undefined || server.url.length === 0) throw new Error('streamable-http 传输需要 url')
    config.url = server.url
    if (server.headers !== undefined && Object.keys(server.headers).length > 0) config.headers = server.headers
  } else {
    throw new Error('transport 只能是 stdio 或 streamable-http')
  }
  const doc = await readPatch()
  removeOwnedMcp(doc, server.serverName)
  const seq = doc.contents
  if (!isSeq(seq)) throw new Error('cordis.patch.yml 的根不是列表,无法自动编辑')
  seq.add(doc.createNode({ insert: [{ id: OWN_PREFIX + server.serverName, name: MCP_CLIENT, config }] }))
  await writePatch(doc.toString())
  })
}

/**
 * Remove an owned MCP server entry and write the patch. HMR reloads, stopping
 * the server.
 * @param serverName - the server to remove.
 */
async function removeMcp(serverName: string): Promise<void> {
  return withPatchLock(async () => {
  const doc = await readPatch()
  removeOwnedMcp(doc, serverName)
  await writePatch(doc.toString())
  })
}

/**
 * Serve the MCP route. GET returns the owned servers. PUT applies one `{ op }`:
 * `add` (insert/replace a server) or `remove`. Local/allowlisted tiers only;
 * answers 404 while the feature is disabled.
 */
async function handleMcpRoute(
  req: IncomingMessage,
  res: ServerResponse,
  scope: SettingsScope<ToolsSettings>,
): Promise<void> {
  if (scope.get().mcpEnabled !== true) { respondJson(res, 404, { error: 'mcp disabled' }); return }
  if (denied(req)) { respondJson(res, 403, { error: 'forbidden' }); return }
  try {
    if (req.method === 'GET') { respondJson(res, 200, { mcp: listMcp(await readPatch()) }); return }
    if (req.method === 'PUT') {
      const b = JSON.parse(await readBody(req, MAX_MANAGE_BODY_BYTES)) as { op?: unknown; server?: McpServer; serverName?: unknown }
      if (b.op === 'add' && b.server !== undefined) await addMcp(b.server)
      else if (b.op === 'remove' && typeof b.serverName === 'string') await removeMcp(b.serverName)
      else { respondJson(res, 400, { error: 'unknown op' }); return }
      respondJson(res, 200, { mcp: listMcp(await readPatch()) })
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
    handler: (req, res) => handleMcpRoute(req, res, scope),
  })
}
