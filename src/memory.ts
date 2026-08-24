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
  /** Host-side copies of the model keys last written to mem0 (mem0 redacts
   *  reads, so probes could not otherwise run once the form field is blank). */
  memoryLlmApiKey: string
  memoryEmbApiKey: string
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
// Direct probes against an OpenAI-compatible model endpoint (NOT via mem0):
// the settings page uses these to list models and smoke-test a base_url +
// key + model BEFORE writing them into mem0's configuration. Bearer auth here
// (the OpenAI convention) — unlike mem0's own X-API-Key.
// ---------------------------------------------------------------------------

async function openaiCompatRequest<T>(
  baseUrl: string,
  apiKey: string,
  path: string,
  body?: unknown,
  timeoutMs = 20_000,
): Promise<T> {
  let parsedUrl: URL
  try {
    parsedUrl = new URL(baseUrl)
  } catch {
    throw new Error(`base_url ${JSON.stringify(baseUrl)} 不是合法网址`)
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') throw new Error('base_url 必须是 http(s) 地址')
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (apiKey.length > 0) headers.authorization = `Bearer ${apiKey}`
  let res: Response
  try {
    res = await fetch(`${baseUrl.replace(/\/+$/, '')}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (err) {
    const reason = err instanceof Error && err.name === 'TimeoutError' ? '超时' : String(err instanceof Error ? err.message : err)
    throw new Error(`端点无法访问(${reason})`)
  }
  const text = await res.text()
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { parsed = undefined }
  if (!res.ok) {
    const detail = typeof parsed === 'object' && parsed !== null && 'error' in parsed
      ? JSON.stringify((parsed as { error: unknown }).error).slice(0, 200)
      : text.slice(0, 200)
    throw new Error(`端点返回 ${String(res.status)}:${detail}`)
  }
  return parsed as T
}

/** List the endpoint's models (`GET /models`), tolerant of shape variants. */
export async function listEndpointModels(baseUrl: string, apiKey: string): Promise<string[]> {
  const payload = await openaiCompatRequest<{ data?: { id?: unknown }[] } | { id?: unknown }[]>(baseUrl, apiKey, '/models')
  const rows = Array.isArray(payload) ? payload : (payload.data ?? [])
  return rows
    .map(row => (typeof row === 'object' && row !== null && typeof (row as { id?: unknown }).id === 'string' ? (row as { id: string }).id : ''))
    .filter(id => id.length > 0)
    .sort((a, b) => a.localeCompare(b))
}

/** One tiny chat completion — proves base_url + key + model actually answer. */
export async function testLlmEndpoint(baseUrl: string, apiKey: string, model: string): Promise<{ reply: string; ms: number }> {
  const started = Date.now()
  const payload = await openaiCompatRequest<{ choices?: { message?: { content?: unknown } }[] }>(
    baseUrl, apiKey, '/chat/completions',
    { model, messages: [{ role: 'user', content: '请只回复两个字:可用' }], max_tokens: 16, temperature: 0 },
    30_000,
  )
  const content = payload.choices?.[0]?.message?.content
  return { reply: (typeof content === 'string' ? content : '').trim().slice(0, 60), ms: Date.now() - started }
}

/**
 * One embedding call — proves the endpoint works and reports the dimension it
 * ACTUALLY returns. `requested` mirrors what mem0 will do: it forwards the
 * configured `embedding_dims` as the OpenAI `dimensions` parameter, which
 * matryoshka models (Qwen3-Embedding, text-embedding-3-*) honor by truncating.
 * A backend that ignores or rejects the parameter is the case worth catching
 * here — configuring a width the model never returns is the collection
 * dimension-mismatch bug in slow motion.
 */
export async function testEmbEndpoint(
  baseUrl: string,
  apiKey: string,
  model: string,
  requested?: number,
): Promise<{ dims: number; ms: number; requested?: number; honored?: boolean; note?: string }> {
  const started = Date.now()
  const body: Record<string, unknown> = { model, input: '记忆功能维度探测' }
  if (requested !== undefined) body.dimensions = requested
  let payload: { data?: { embedding?: unknown }[] }
  try {
    payload = await openaiCompatRequest<{ data?: { embedding?: unknown }[] }>(baseUrl, apiKey, '/embeddings', body, 30_000)
  } catch (err) {
    // Some backends reject `dimensions` outright — retry native so the user
    // learns the real width instead of only seeing a 400.
    if (requested === undefined) throw err
    const native = await openaiCompatRequest<{ data?: { embedding?: unknown }[] }>(
      baseUrl, apiKey, '/embeddings', { model, input: '记忆功能维度探测' }, 30_000,
    )
    const vector = native.data?.[0]?.embedding
    if (!Array.isArray(vector) || vector.length === 0) throw new Error('端点没有返回向量(响应缺 data[0].embedding)')
    return {
      dims: vector.length, ms: Date.now() - started, requested, honored: false,
      note: `端点不接受 dimensions 参数,只能用原生 ${String(vector.length)} 维`,
    }
  }
  const embedding = payload.data?.[0]?.embedding
  if (!Array.isArray(embedding) || embedding.length === 0) throw new Error('端点没有返回向量(响应缺 data[0].embedding)')
  const dims = embedding.length
  if (requested === undefined) return { dims, ms: Date.now() - started }
  const honored = dims === requested
  return {
    dims, ms: Date.now() - started, requested, honored,
    ...(honored ? {} : { note: `端点忽略了 dimensions=${String(requested)},实际返回 ${String(dims)} 维` }),
  }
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
  baseUrl?: unknown
  apiKey?: unknown
  model?: unknown
  /** Probe target kind — selects the stashed-key fallback when apiKey is blank. */
  kind?: unknown
  /** testEmb: the width to request (mirrors mem0 forwarding `dimensions`). */
  dims?: unknown
}

/** The api_key inside one `/configure` model block, when a real one was sent. */
function sentKeyOf(config: unknown, block: 'llm' | 'embedder'): string | undefined {
  if (typeof config !== 'object' || config === null) return undefined
  const section = (config as Record<string, unknown>)[block]
  if (typeof section !== 'object' || section === null) return undefined
  const inner = (section as { config?: unknown }).config
  if (typeof inner !== 'object' || inner === null) return undefined
  const key = (inner as { api_key?: unknown }).api_key
  return typeof key === 'string' && key.length > 0 && key !== '[redacted]' ? key : undefined
}

/** The probe key: the form's value when typed, else the host-side stash. */
function probeKey(b: MemoryOpBody, slice: MemorySettingsSlice): string {
  const typed = typeof b.apiKey === 'string' ? b.apiKey : ''
  if (typed.length > 0) return typed
  if (b.kind === 'llm') return slice.memoryLlmApiKey
  if (b.kind === 'emb') return slice.memoryEmbApiKey
  return ''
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
        // Stash the keys that just went into mem0: mem0 redacts reads, so this
        // host copy is what lets the probe buttons work with a blank key field.
        const llmKey = sentKeyOf(b.config, 'llm')
        const embKey = sentKeyOf(b.config, 'embedder')
        if (llmKey !== undefined || embKey !== undefined) {
          await scope.update({
            ...(llmKey !== undefined ? { memoryLlmApiKey: llmKey } : {}),
            ...(embKey !== undefined ? { memoryEmbApiKey: embKey } : {}),
          })
        }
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
      case 'clear': {
        // Scoped bulk delete: only THIS instance's writes (its user_id +
        // agent_id). The shared mem0 also serves other agents (AstrBot), whose
        // memories a DSH-side clear must never touch.
        const scoped = `user_id=${encodeURIComponent(slice.memoryUserId)}&agent_id=${encodeURIComponent(slice.memoryAgentId)}`
        await mem0Request<unknown>(target, 'DELETE', `/memories?${scoped}`, undefined, 60_000)
        respondJson(res, 200, { ok: true })
        return
      }
      case 'reset': {
        // Drops the vector collection and recreates it from the CURRENT config
        // — the supported way to change embedding dimensions (a collection is
        // created at the dimension of its first write and cannot be widened).
        // Wipes EVERY user's and EVERY agent's memories; the page says so.
        await mem0Request<unknown>(target, 'POST', '/reset', {}, 60_000)
        respondJson(res, 200, { ok: true })
        return
      }
      // The three endpoint probes run from THIS host straight at the model
      // endpoint (Bearer auth) — mem0 is not involved. They validate a form's
      // base_url/key/model before it is written into mem0's configuration.
      case 'models': {
        if (typeof b.baseUrl !== 'string' || b.baseUrl.length === 0) { respondJson(res, 400, { error: 'baseUrl 必填' }); return }
        const models = await listEndpointModels(b.baseUrl, probeKey(b, slice))
        respondJson(res, 200, { models })
        return
      }
      case 'testLlm': {
        if (typeof b.baseUrl !== 'string' || b.baseUrl.length === 0) { respondJson(res, 400, { error: 'baseUrl 必填' }); return }
        if (typeof b.model !== 'string' || b.model.length === 0) { respondJson(res, 400, { error: 'model 必填' }); return }
        respondJson(res, 200, await testLlmEndpoint(b.baseUrl, probeKey(b, slice), b.model))
        return
      }
      case 'testEmb': {
        if (typeof b.baseUrl !== 'string' || b.baseUrl.length === 0) { respondJson(res, 400, { error: 'baseUrl 必填' }); return }
        if (typeof b.model !== 'string' || b.model.length === 0) { respondJson(res, 400, { error: 'model 必填' }); return }
        const want = typeof b.dims === 'number' && b.dims > 0 ? Math.round(b.dims) : undefined
        respondJson(res, 200, await testEmbEndpoint(b.baseUrl, probeKey(b, slice), b.model, want))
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
