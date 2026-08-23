/**
 * 记忆 (host half) — the mem0 bridge: one REST client for the self-hosted mem0
 * server (X-API-Key auth), and the loopback management route the settings page
 * drives. The agent-facing `memory` tool (./memory-tool.ts) shares the client.
 *
 * Everything mem0 goes through the HOST: the browser never talks to the mem0
 * server directly (the admin key never leaves this process), and the model's
 * tool calls run here anyway. The route proxies:
 *
 *   - `status`     — reachability + auth probe (setup-status is unauthenticated,
 *                    /configure needs the key, so the pair separates
 *                    "server down" from "bad key");
 *   - `getConfig` / `setConfig` / `providers` — the mem0 model configuration
 *                    (LLM + embedder), persisted server-side in its Postgres;
 *   - `test`       — a real add→search round trip (LLM extraction + embedding +
 *                    vector search), the settings page's "全链路测试" button;
 *   - `search` / `list` / `remove` / `add` — memory browsing and manual edits
 *                    for the settings page.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/memory
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsScope } from '@deepseek-ai/dsh-settings'
// Activates the webServer Context merge (route registration).
import type {} from '@deepseek-ai/dsh-host-webserver'
import { readBody, denied, respondJson, MAX_MANAGE_BODY_BYTES } from './manage-shared.ts'

/** Web route the settings page manages the memory feature through. */
export const MEMORY_ROUTE_PATH = '/ypuddin/memory'

/** The memory slice of the toolbox settings this module reads. */
export interface MemorySettingsSlice {
  memoryEnabled: boolean
  mem0Url: string
  mem0ApiKey: string
  memoryUserId: string
  memoryAgentId: string
  memoryToolEnabled: boolean
}

/**
 * Validate the memory fields of a settings write; a malformed server URL or a
 * scope id that would trip mem0's key escaping is refused at the write.
 */
export function validateMemorySettings(value: MemorySettingsSlice): void {
  if (value.mem0Url !== '') {
    let parsed: URL
    try {
      parsed = new URL(value.mem0Url)
    } catch {
      throw new Error(`mem0Url ${JSON.stringify(value.mem0Url)} 不是合法网址(形如 http://192.168.1.10:8888)`)
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('mem0Url 必须是 http(s) 地址')
    }
  }
  for (const [field, id] of [['memoryUserId', value.memoryUserId], ['memoryAgentId', value.memoryAgentId]] as const) {
    if (id.length > 120 || /[\s%&=]/.test(id)) {
      throw new Error(`${field} 只能是不含空白和 % & = 的短标识(mem0 对这些字符做转义,易生成歧义键)`)
    }
  }
}

/** One remembered fact as mem0 returns it (shape kept loose across versions). */
export interface MemoryItem {
  id: string
  memory: string
  score?: number
  createdAt?: string
  agentId?: string
}

/** Connection half the REST calls need; read fresh from settings per call. */
interface Mem0Target { url: string; key: string }

function targetOf(slice: MemorySettingsSlice): Mem0Target {
  return { url: slice.mem0Url.replace(/\/+$/, ''), key: slice.mem0ApiKey }
}

/**
 * One mem0 REST call. API keys ride the `X-API-Key` header — mem0's Bearer
 * slot is JWT-only (server/auth.py), a Bearer'd API key 401s.
 * @returns the parsed JSON body.
 */
async function mem0Request<T>(
  target: Mem0Target,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
  timeoutMs = 30_000,
): Promise<T> {
  if (target.url.length === 0) throw new Error('尚未配置 mem0 服务器地址(记忆设置 → 服务器)')
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (target.key.length > 0) headers['x-api-key'] = target.key
  let res: Response
  try {
    res = await fetch(`${target.url}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (err) {
    const reason = err instanceof Error && err.name === 'TimeoutError' ? '超时' : String(err instanceof Error ? err.message : err)
    throw new Error(`mem0 服务器无法访问(${reason})`)
  }
  const text = await res.text()
  let parsed: unknown = undefined
  try { parsed = text.length > 0 ? JSON.parse(text) : undefined } catch { /* non-JSON error body */ }
  if (!res.ok) {
    const detail = typeof parsed === 'object' && parsed !== null && 'detail' in parsed ? (parsed as { detail: unknown }).detail : undefined
    const message = typeof detail === 'string' ? detail : text.slice(0, 300)
    if (res.status === 401 || res.status === 403) throw new Error(`mem0 认证失败(${String(res.status)}):${message} — 检查 API key(需要 .env 里的 ADMIN_API_KEY)`)
    throw new Error(`mem0 返回 ${String(res.status)}:${message}`)
  }
  return parsed as T
}

/** Normalize the `{results: [...]}` / bare-array duality mem0 endpoints have. */
function itemsOf(payload: unknown): MemoryItem[] {
  const rows = Array.isArray(payload)
    ? payload
    : (typeof payload === 'object' && payload !== null && Array.isArray((payload as { results?: unknown }).results)
        ? (payload as { results: unknown[] }).results
        : [])
  const out: MemoryItem[] = []
  for (const row of rows) {
    if (typeof row !== 'object' || row === null) continue
    const r = row as Record<string, unknown>
    const memory = typeof r.memory === 'string' ? r.memory : (typeof r.data === 'string' ? r.data : '')
    if (memory.length === 0) continue
    out.push({
      id: typeof r.id === 'string' ? r.id : '',
      memory,
      ...(typeof r.score === 'number' ? { score: r.score } : {}),
      ...(typeof r.created_at === 'string' ? { createdAt: r.created_at } : {}),
      ...(typeof r.agent_id === 'string' ? { agentId: r.agent_id } : {}),
    })
  }
  return out
}

// ---------------------------------------------------------------------------
// Operations shared by the route and the agent tool.
// ---------------------------------------------------------------------------

/** Store one turn of content; mem0's LLM extracts the durable facts (slow call). */
export async function mem0Add(slice: MemorySettingsSlice, content: string, opts?: { runId?: string }): Promise<MemoryItem[]> {
  const body: Record<string, unknown> = {
    messages: [{ role: 'user', content }],
    user_id: slice.memoryUserId,
    agent_id: slice.memoryAgentId,
    ...(opts?.runId !== undefined ? { run_id: opts.runId } : {}),
  }
  const payload = await mem0Request<unknown>(targetOf(slice), 'POST', '/memories', body, 90_000)
  return itemsOf(payload)
}

/** Semantic recall over the user's memories (all agents' — that is the point). */
export async function mem0Search(slice: MemorySettingsSlice, query: string, topK: number): Promise<MemoryItem[]> {
  const body = { query, filters: { user_id: slice.memoryUserId }, top_k: topK }
  const payload = await mem0Request<unknown>(targetOf(slice), 'POST', '/search', body, 30_000)
  return itemsOf(payload).slice(0, topK)
}

/** List the user's stored memories (newest lists first where the server sorts). */
export async function mem0List(slice: MemorySettingsSlice): Promise<MemoryItem[]> {
  const query = `user_id=${encodeURIComponent(slice.memoryUserId)}`
  const payload = await mem0Request<unknown>(targetOf(slice), 'GET', `/memories?${query}`)
  return itemsOf(payload)
}

// ---------------------------------------------------------------------------
// The management route.
// ---------------------------------------------------------------------------

/** Narrowed body of one management PUT. */
interface MemoryOpBody {
  op?: unknown
  config?: unknown
  query?: unknown
  content?: unknown
  id?: unknown
  topK?: unknown
}

async function handleMemoryRoute(
  req: IncomingMessage,
  res: ServerResponse,
  scope: SettingsScope<MemorySettingsSlice>,
): Promise<void> {
  const slice = scope.get()
  if (slice.memoryEnabled !== true) { respondJson(res, 404, { error: 'memory disabled' }); return }
  if (denied(req)) { respondJson(res, 403, { error: 'forbidden' }); return }
  if (req.method !== 'PUT') {
    res.writeHead(405, { allow: 'PUT' })
    res.end()
    return
  }
  const target = targetOf(slice)
  try {
    const b = JSON.parse(await readBody(req, MAX_MANAGE_BODY_BYTES)) as MemoryOpBody
    switch (b.op) {
      case 'status': {
        // Unauthenticated reachability first, then the authenticated call —
        // the pair tells "server down" apart from "bad key".
        let reachable = false
        let authed = false
        let error = ''
        try {
          await mem0Request<unknown>({ ...target, key: '' }, 'GET', '/auth/setup-status', undefined, 8_000)
          reachable = true
          await mem0Request<unknown>(target, 'GET', '/configure', undefined, 8_000)
          authed = true
        } catch (err) {
          error = err instanceof Error ? err.message : String(err)
        }
        respondJson(res, 200, { reachable, authed, error })
        return
      }
      case 'getConfig': {
        const config = await mem0Request<unknown>(target, 'GET', '/configure')
        respondJson(res, 200, { config })
        return
      }
      case 'setConfig': {
        if (typeof b.config !== 'object' || b.config === null) { respondJson(res, 400, { error: 'config 必须是对象' }); return }
        await mem0Request<unknown>(target, 'POST', '/configure', b.config, 60_000)
        respondJson(res, 200, { ok: true })
        return
      }
      case 'providers': {
        const providers = await mem0Request<unknown>(target, 'GET', '/configure/providers')
        respondJson(res, 200, { providers })
        return
      }
      case 'test': {
        const sample = typeof b.content === 'string' && b.content.trim().length > 0
          ? b.content
          : '我平时用 pnpm 管依赖,代码注释习惯写中文,提交信息喜欢「症状→根因→修法」的结构。'
        const added = await mem0Add(slice, sample)
        // Embedding/indexing is part of the add call, but give pg a beat.
        await new Promise((resolve) => { setTimeout(resolve, 1_500) })
        const hits = await mem0Search(slice, '这位用户有什么使用习惯和偏好?', 5)
        respondJson(res, 200, { added, hits })
        return
      }
      case 'search': {
        if (typeof b.query !== 'string' || b.query.trim().length === 0) { respondJson(res, 400, { error: 'query 必填' }); return }
        const topK = typeof b.topK === 'number' && b.topK >= 1 && b.topK <= 20 ? Math.round(b.topK) : 8
        respondJson(res, 200, { items: await mem0Search(slice, b.query, topK) })
        return
      }
      case 'list': {
        respondJson(res, 200, { items: await mem0List(slice) })
        return
      }
      case 'add': {
        if (typeof b.content !== 'string' || b.content.trim().length === 0) { respondJson(res, 400, { error: 'content 必填' }); return }
        respondJson(res, 200, { added: await mem0Add(slice, b.content) })
        return
      }
      case 'remove': {
        if (typeof b.id !== 'string' || b.id.length === 0) { respondJson(res, 400, { error: 'id 必填' }); return }
        await mem0Request<unknown>(target, 'DELETE', `/memories/${encodeURIComponent(b.id)}`)
        respondJson(res, 200, { ok: true })
        return
      }
      default:
        respondJson(res, 400, { error: 'unknown op' })
        return
    }
  } catch (err) {
    respondJson(res, 502, { error: err instanceof Error ? err.message : String(err) })
  }
}

/**
 * Register the memory management route. Mounted inside a `ctx.effect`, whose
 * disposer this returns.
 * @param ctx - plugin context carrying webServer.
 * @param scope - the toolbox settings scope (memory slice included).
 * @returns the route registration disposer.
 */
export function installMemory(ctx: Context, scope: SettingsScope<MemorySettingsSlice>): () => void {
  return ctx.webServer.register({
    kind: 'exact',
    path: MEMORY_ROUTE_PATH,
    handler: (req, res) => handleMemoryRoute(req, res, scope),
  })
}
