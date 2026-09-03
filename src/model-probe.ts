/**
 * 模型能力自动探测(`modelProbe`)— llm-pi-ai 里凡是**没写** `reasoningEfforts`
 * 的模型条目,按其端点返回的元数据自动判定思考能力并补齐,让滑块对本地/自建
 * 模型开箱即用。只补空缺、不覆盖用户手写、不改 id、不轮询:插件启动时扫一遍,
 * 之后只在 llm-pi-ai 配置变化(添加/改模型)时对新条目再探。
 *
 * 识别两种端点(按顺序,命中即止):
 * 1. llm-deck 管理接口 `/api/models`(`reasoningCapabilities.efforts` 精确档位
 *    + `supportsToggle`);同时套它的房规 compat(qwen 顶层思考字段、不发
 *    developer 角色与 store——前者会 500)。
 * 2. llama.cpp `/props`(chat_template 含 `enable_thinking`):只能开关,声明
 *    "关闭/高"两档,走 pi-ai `qwen-chat-template` 格式发 enable_thinking。
 * 都不命中就什么也不写。
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/model-probe
 */

import type { Context } from '@deepseek-ai/cordis'
import type { SettingsPathOp, SettingsScope } from '@deepseek-ai/dsh-settings'
import { settingsNamespace } from './constants.ts'
import type { ToolsSettings } from './settings.ts'

const NS_PIAI = settingsNamespace('llm-pi-ai')
const FETCH_TIMEOUT_MS = 4000
/** DSH(pi-ai)认可的档位键;llm-deck 的 effort 字符串用同一套拼写。 */
const DSH_LEVELS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

interface ModelEntry {
  id: string
  reasoningEfforts?: false | Record<string, string | null>
  compat?: Record<string, unknown>
}
interface PiAiSection {
  providers?: Record<string, { api?: string; baseURL?: string; models?: ModelEntry[] }>
}
/** llm-deck `/v1/models` 一行。 */
interface ServableModel { id: string; instance_id?: string }
/** llm-deck `/api/models` 一行(只取所需)。 */
interface DeckCatalogModel {
  activeInstanceId?: string
  reasoningCapabilities?: { supported?: boolean; supportsToggle?: boolean; efforts?: string[] }
}

/** 探测结论:要写进条目的两个字段。 */
type Detected = { reasoningEfforts: Record<string, string | null>; compat: Record<string, unknown> }

async function fetchJson(url: string): Promise<unknown> {
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort() }, FETCH_TIMEOUT_MS)
  try {
    const res = await fetch(url, { signal: controller.signal })
    if (!res.ok) throw new Error(`HTTP ${String(res.status)}`)
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

/** llm-deck:按 /v1/models 的 instance_id 对到 /api/models 的能力元数据。 */
async function probeDeck(root: string, modelId: string): Promise<Detected | undefined> {
  const servable = ((await fetchJson(`${root}/v1/models`) as { data?: ServableModel[] }).data ?? [])
    .find(m => m.id === modelId)
  const instance = servable?.instance_id
  if (instance === undefined) return undefined
  const catalog = ((await fetchJson(`${root}/api/models`) as { models?: DeckCatalogModel[] }).models ?? [])
    .find(m => m.activeInstanceId === instance)
  const caps = catalog?.reasoningCapabilities
  const room = { supportsDeveloperRole: false, supportsStore: false }
  if (caps?.supported !== true) return { reasoningEfforts: {}, compat: room }
  const efforts: Record<string, string | null> = {}
  for (const effort of caps.efforts ?? []) if (DSH_LEVELS.has(effort)) efforts[effort] = effort
  if (Object.keys(efforts).length === 0) return { reasoningEfforts: {}, compat: room }
  return {
    reasoningEfforts: caps.supportsToggle === true ? { off: null, ...efforts } : efforts,
    compat: { ...room, thinkingFormat: 'qwen', supportsReasoningEffort: true },
  }
}

/** llama.cpp:chat_template 带 enable_thinking 就能开关思考。 */
async function probeLlamaCpp(root: string): Promise<Detected | undefined> {
  const props = await fetchJson(`${root}/props`) as { chat_template?: string }
  if (typeof props.chat_template !== 'string' || !props.chat_template.includes('enable_thinking')) return undefined
  return { reasoningEfforts: { off: null, high: 'high' }, compat: { thinkingFormat: 'qwen-chat-template' } }
}

/** 对一个条目探测;拿不到任何结论返回 undefined。 */
async function detect(baseURL: string, modelId: string): Promise<Detected | undefined> {
  const root = baseURL.replace(/\/v1\/?$/, '').replace(/\/$/, '')
  try {
    const deck = await probeDeck(root, modelId)
    if (deck !== undefined) return deck
  } catch { /* 不是 llm-deck,继续 */ }
  try {
    return await probeLlamaCpp(root)
  } catch {
    return undefined
  }
}

/** 一轮扫描:只看没写 reasoningEfforts 的 openai-completions 条目,且每个 (baseURL,id) 只探一次。 */
async function probeOnce(ctx: Context): Promise<void> {
  const pi = ctx.settings.get(NS_PIAI) as PiAiSection | undefined
  const providers = pi?.providers ?? {}
  for (const [key, provider] of Object.entries(providers)) {
    if (provider.api !== 'openai-completions' || provider.baseURL === undefined) continue
    const models = provider.models ?? []
    for (let index = 0; index < models.length; index += 1) {
      const entry = models[index]
      if (entry === undefined || entry.reasoningEfforts !== undefined) continue
      const found = await detect(provider.baseURL, entry.id)
      if (found === undefined) continue
      // settings 路径不支持数组下标(字符串下标会把 models 变对象),整段重写 models。
      const compat: Record<string, unknown> = { ...(entry.compat ?? {}) }
      let changed = false
      for (const [field, value] of Object.entries(found.compat)) {
        // 用户已写的 compat 字段不动。
        if (Object.hasOwn(compat, field)) continue
        compat[field] = value
        changed = true
      }
      const patched: ModelEntry = { ...entry, compat }
      if (Object.keys(found.reasoningEfforts).length > 0) {
        patched.reasoningEfforts = found.reasoningEfforts
        changed = true
      }
      if (!changed) continue
      const next = models.map((m, i) => (i === index ? patched : m))
      const ops: SettingsPathOp[] = [{ op: 'set', path: ['providers', key, 'models'], value: next }]
      await ctx.settings.mutate(NS_PIAI, ops)
      const levels = Object.keys(found.reasoningEfforts)
      ctx.logger.info(`model-probe: ${key}/${entry.id} 探得${levels.length > 0 ? `思考档位 [${levels.join(', ')}]` : '端点房规'},已补齐`)
    }
  }
}

/** 安装:开关开着就启动扫一遍 + 监听 llm-pi-ai 变化对新条目补探。 */
export function installModelProbe(ctx: Context, scope: SettingsScope<ToolsSettings>): () => void {
  let chain: Promise<void> = Promise.resolve()
  const run = (): void => {
    if (scope.get().modelProbe === false) return
    chain = chain
      .then(() => probeOnce(ctx))
      .catch((error: unknown) => { ctx.logger.warn(`model-probe: 探测失败: ${error instanceof Error ? error.message : String(error)}`) })
  }
  // 启动时 llm-pi-ai 段可能晚于本插件装好、端点也可能还在热身:错开再试两次。
  run()
  const timers = [10_000, 40_000].map(delay => setTimeout(run, delay))
  const unwatch = scope.watch(() => { run() })
  const unlisten = ctx.on('settings/updated', (ns: unknown) => { if (ns === NS_PIAI) run() })
  return () => {
    for (const timer of timers) clearTimeout(timer)
    unwatch()
    unlisten()
  }
}
