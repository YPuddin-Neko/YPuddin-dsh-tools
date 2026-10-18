/**
 * 模型能力自动探测(`modelProbe`)— llm-pi-ai 里凡是**没写** `reasoningEfforts`
 * 的模型条目,按其端点返回的元数据自动判定思考能力并补齐,让滑块对本地/自建
 * 模型开箱即用。只补空缺、不覆盖用户手写、不改 id:插件启动时扫一遍,llm-pi-ai
 * 配置变化(添加/改模型)时再扫;仍没探到的条目按 1/5/15 分钟退避重扫三次
 * (模型"先加进配置、后才在端点上加载"是 llm-deck 单模型服务的常态),之后停下,
 * 等下一次配置变化重新武装——不无限轮询。
 *
 * 识别两种端点(按顺序,命中即止):
 * 1. llm-deck 管理接口 `/api/models`(`reasoningCapabilities.efforts` 精确档位
 *    + `supportsToggle`);同时套它的房规 compat(qwen 顶层思考字段、不发
 *    developer 角色与 store——前者会 500)。
 * 2. llama.cpp `/props`(chat_template 含 `enable_thinking`):只能开关,声明
 *    "关闭/高"两档,走 pi-ai `qwen-chat-template` 格式发 enable_thinking。
 * 都不命中就什么也不写。
 *
 * 档位梯子(`/ypuddin/effort-ladder`):DSH 的 `reasoningEfforts` 键名锁死在 pi-ai 的
 * 7 档(off/minimal/low/medium/high/xhigh/max),值才是发给模型的 wire 字符串;而本地
 * 模型可能报十几档(Solstice 版 Qwen3.8:minimal/low/lmed/medium/mhigh/high/xhigh/
 * uhigh/amax/swarm/deep-swarm)。额外档位使用固定 wire 的独立路由；基础模型的
 * 映射不变，会话只选择自己的路由。路由身份可从持久化的 provider id 还原，
 * 基础端点/凭据等配置改变时同步副本，删除基础模型时一并撤下。
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/model-probe
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsPathOp, SettingsScope } from './settings-compat.ts'
import { afterConfigChange, mutateSettingsNamespace, readSettingsNamespace, settingsRevision } from './settings-compat.ts'
// Activates the webServer Context merge (route registration).
import type {} from '@deepseek-ai/dsh-host-webserver'
import { settingsNamespace } from './constants.ts'
import type { ToolsSettings } from './settings.ts'
import { effortRouteId, parseEffortRoute } from './effort-route.ts'
import { denied, readBody, respondJson } from './manage-shared.ts'

/** Web route the slider reads the full effort ladder from / borrows a slot through. */
export const EFFORT_LADDER_ROUTE_PATH = '/ypuddin/effort-ladder'

const NS_PIAI = settingsNamespace('llm-pi-ai')
const FETCH_TIMEOUT_MS = 4000
/** DSH(pi-ai)认可的档位键;llm-deck 的 effort 字符串用同一套拼写。 */
const DSH_LEVELS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

interface ModelEntry {
  id: string
  reasoningEfforts?: false | Record<string, string | null>
  compat?: Record<string, unknown>
}
/** 一条供应商路由(本模块用到的字段)。 */
interface ProviderRoute { displayName?: string; api?: string; baseURL?: string; apiKeyEnv?: string; models?: ModelEntry[] }
interface PiAiSection {
  providers?: Record<string, ProviderRoute>
}
/** `ctx.credentials` 的最小面(pi-ai 用 `resolve(ref)` 解 `apiKeyEnv` 这类引用)。 */
interface CredentialsFace { resolve?(ref: string): Promise<{ value?: unknown } | undefined> }
/** llm-deck `/v1/models` 一行(`reasoning` 是它对每个可服务模型报的思考能力)。 */
interface ServableModel {
  id: string
  instance_id?: string
  reasoning?: { supported?: boolean; toggle?: boolean; efforts?: string[] }
}
/** 通用 OpenAI 风格 `/v1/models` 一行里可能出现的能力声明。 */
interface ListedModel {
  id: string
  reasoning?: { efforts?: unknown }
  reasoning_efforts?: unknown
  supported_parameters?: unknown[]
}
/** llm-deck `/api/models` 一行(只取所需)。 */
interface DeckCatalogModel {
  activeInstanceId?: string
  reasoningCapabilities?: { supported?: boolean; supportsToggle?: boolean; efforts?: string[] }
}

/**
 * 每种协议**允许**的 compat 字段(DSH catalog 的 COMPAT_GATES)。写一个该协议不收的
 * 字段,整条 settings 写入会被校验拒掉并回滚——探得的档位也一起丢了。探测器按端点
 * 形状给出的 compat 是"completions 口味"的,落盘前按目标协议过滤。
 */
const COMPAT_BY_API: Record<string, ReadonlySet<string>> = {
  'openai-completions': new Set(['supportsStore', 'supportsDeveloperRole', 'supportsReasoningEffort',
    'supportsUsageInStreaming', 'supportsFinishReason', 'maxTokensField', 'requiresToolResultName',
    'requiresAssistantAfterToolResult', 'thinkingFormat', 'chatTemplateKwargs', 'chatTemplateArgs']),
  'openai-responses': new Set(['supportsDeveloperRole', 'supportsMaxOutputTokens', 'supportsStrictMode',
    'supportsLongCacheRetention']),
  'azure-openai-responses': new Set(['supportsDeveloperRole', 'supportsMaxOutputTokens', 'supportsStrictMode',
    'supportsLongCacheRetention']),
  'openai-codex-responses': new Set(['supportsDeveloperRole', 'supportsMaxOutputTokens', 'supportsStrictMode',
    'supportsLongCacheRetention']),
  'anthropic-messages': new Set(['supportsEagerToolInputStreaming', 'supportsLongCacheRetention', 'supportsCacheControlOnTools', 'supportsTemperature', 'forceAdaptiveThinking', 'allowEmptySignature', 'supportsStrictTools']),
  'bedrock-converse-stream': new Set(['supportsStrictMode']),
}

/** 只保留目标协议支持的 compat 字段，未知协议不写推断的兼容字段。 */
function compatFor(api: string | undefined, compat: Record<string, unknown>): Record<string, unknown> {
  const allowed = COMPAT_BY_API[api ?? 'openai-completions']
  if (allowed === undefined) return {}
  return Object.fromEntries(Object.entries(compat).filter(([field]) => allowed.has(field)))
}

/** 探测结论:要写进条目的两个字段。 */
type Detected = { reasoningEfforts: Record<string, string | null>; compat: Record<string, unknown> }

/** 一轮扫描里的按 URL 共享请求缓存:同一供应商的 N 个模型只打一次 `/v1/models`。 */
type FetchCache = Map<string, Promise<unknown>>

async function fetchJson(url: string, apiKey?: string, cache?: FetchCache): Promise<unknown> {
  const cacheKey = `${url}|${apiKey ?? ''}`
  const cached = cache?.get(cacheKey)
  if (cached !== undefined) return cached
  const pending = (async (): Promise<unknown> => {
    const controller = new AbortController()
    const timer = setTimeout(() => { controller.abort() }, FETCH_TIMEOUT_MS)
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        // 本地端点(llm-deck / llama.cpp)不要 key,商业网关要:不带就是 401,
        // 探测会把"有档位的模型"当成"什么都没报"。
        ...apiKey === undefined || apiKey.length === 0 ? {} : { headers: { authorization: `Bearer ${apiKey}` } },
      })
      if (!res.ok) throw new Error(`HTTP ${String(res.status)}`)
      return await res.json()
    } finally {
      clearTimeout(timer)
    }
  })()
  // 缓存的是 Promise:并发探测同一端点时共享一次往返;失败结果也缓存(本轮内
  // 端点死了就是死了),下一轮扫描用新缓存重试。
  cache?.set(cacheKey, pending)
  return pending
}

/**
 * 供应商的 API key:先看 `apiKeyEnv` 指的环境变量,再退回 DSH 的凭据服务
 * (`ctx.credentials.resolve`,pi-ai 自己也走这条)。两边都没有就不带鉴权头——
 * 本地端点本来就不需要。任何一步抛错都吞掉:探测是尽力而为,不该拖垮启动。
 */
async function apiKeyOf(ctx: Context, route: ProviderRoute): Promise<string | undefined> {
  const name = route.apiKeyEnv
  if (typeof name !== 'string' || name.length === 0) return undefined
  const fromEnv = process.env[name]
  if (typeof fromEnv === 'string' && fromEnv.length > 0) return fromEnv
  try {
    const credentials = ctx.get('credentials') as CredentialsFace | undefined
    const hit = await credentials?.resolve?.(name)
    return typeof hit?.value === 'string' && hit.value.length > 0 ? hit.value : undefined
  } catch {
    return undefined
  }
}

/** 把 llm-deck 报的档位梯子翻成 DSH 键位映射 + 房规 compat(deck 两条识别路径共用)。 */
function deckDetected(ladder: string[], toggle: boolean): Detected {
  const efforts: Record<string, string | null> = {}
  for (const effort of ladder) if (DSH_LEVELS.has(effort)) efforts[effort] = effort
  // 梯子顶端未必叫 max(Solstice 叫 deep-swarm):max 空着就指向最顶那一档,滑块才有拉满格。
  const top = ladder[ladder.length - 1]
  if (efforts.max === undefined && top !== undefined && !Object.values(efforts).includes(top)) efforts.max = top
  if (Object.keys(efforts).length === 0) return { reasoningEfforts: {}, compat: deckRoom() }
  return {
    reasoningEfforts: toggle ? { off: null, ...efforts } : efforts,
    compat: { ...deckRoom(), thinkingFormat: 'qwen', supportsReasoningEffort: true },
  }
}

/** llm-deck 的房规 compat:qwen 模板不认 developer 角色与 store 字段,发了会 500。 */
function deckRoom(): Record<string, unknown> {
  return { supportsDeveloperRole: false, supportsStore: false }
}

/**
 * llm-deck:先读 /v1/models 里内联的 `reasoning`(新版形状,ladderOf 同款优先)——
 * 读不到才按 instance_id 对 /api/models 的能力表(旧版形状)。两条路径都不通时返回
 * "只有房规"的结论而不是 undefined:确认对面是 llm-deck,只是它暂时不知道这个模型
 * 的能力(模型还没在它那边加载);generic 清单探测不该被这条早退挡掉的部分由调用方
 * detect() 的顺序保证。
 */
async function probeDeck(root: string, modelId: string, apiKey?: string, cache?: FetchCache): Promise<Detected | undefined> {
  const servable = ((await fetchJson(`${root}/v1/models`, apiKey, cache) as { data?: ServableModel[] }).data ?? [])
    .find(m => m.id === modelId)
  if (servable === undefined) return undefined
  const direct = servable.reasoning
  if (direct?.supported === true && (direct.efforts?.length ?? 0) > 0) {
    return deckDetected([...direct.efforts ?? []], direct.toggle === true)
  }
  if (direct?.supported === false) return { reasoningEfforts: {}, compat: deckRoom() }
  const instance = servable.instance_id
  if (instance === undefined) return undefined
  const caps = ((await fetchJson(`${root}/api/models`, apiKey, cache) as { models?: DeckCatalogModel[] }).models ?? [])
    .find(m => m.activeInstanceId === instance)?.reasoningCapabilities
  if (caps?.supported !== true) return { reasoningEfforts: {}, compat: deckRoom() }
  return deckDetected([...caps.efforts ?? []], caps.supportsToggle === true)
}

/** llama.cpp:chat_template 带 enable_thinking 就能开关思考。 */
async function probeLlamaCpp(root: string, apiKey?: string, cache?: FetchCache): Promise<Detected | undefined> {
  const props = await fetchJson(`${root}/props`, apiKey, cache) as { chat_template?: string }
  if (typeof props.chat_template !== 'string' || !props.chat_template.includes('enable_thinking')) return undefined
  return { reasoningEfforts: { off: null, high: 'high' }, compat: { thinkingFormat: 'qwen-chat-template' } }
}

/**
 * 通用 OpenAI 风格清单:有些网关在 `/v1/models` 的条目里直接声明思考能力——
 * OpenRouter 用 `supported_parameters: ["reasoning", …]`,另一些直接给
 * `reasoning: {efforts: [...]}`。只认这两种明写的形状,**读不出就返回 undefined,
 * 一个字节都不往用户配置里写**(网关不报能力时猜一套档位,发出去就是 400)。
 */
async function probeOpenAiListing(root: string, modelId: string, apiKey?: string, cache?: FetchCache): Promise<Detected | undefined> {
  const entry = ((await fetchJson(`${root}/v1/models`, apiKey, cache) as { data?: ListedModel[] }).data ?? [])
    .find(m => m.id === modelId)
  if (entry === undefined) return undefined
  const declared = entry.reasoning?.efforts ?? entry.reasoning_efforts
  const ladder = Array.isArray(declared) ? declared.filter((x): x is string => typeof x === 'string') : []
  const params = Array.isArray(entry.supported_parameters) ? entry.supported_parameters : []
  const paramSaysReasoning = params.some(p => typeof p === 'string' && /^reasoning(_effort)?$/.test(p))
  if (ladder.length === 0 && !paramSaysReasoning) return undefined
  const efforts: Record<string, string | null> = {}
  // 明写了梯子就按梯子填(只认 DSH 有键的那几档);只说"支持 reasoning"没给梯子,
  // 就按 OpenAI responses 的标准四档来——那是 `reasoning.effort` 的通用取值。
  for (const effort of ladder.length > 0 ? ladder : ['minimal', 'low', 'medium', 'high']) {
    if (DSH_LEVELS.has(effort)) efforts[effort] = effort
  }
  const top = ladder[ladder.length - 1]
  if (efforts.max === undefined && top !== undefined && !Object.values(efforts).includes(top)) efforts.max = top
  if (Object.keys(efforts).length === 0) return undefined
  return { reasoningEfforts: { off: null, ...efforts }, compat: { supportsReasoningEffort: true } }
}

/** 对一个条目探测;拿不到任何结论返回 undefined。 */
async function detect(baseURL: string, modelId: string, apiKey?: string, cache?: FetchCache): Promise<Detected | undefined> {
  const root = baseURL.replace(/\/v1\/?$/, '').replace(/\/$/, '')
  try {
    const deck = await probeDeck(root, modelId, apiKey, cache)
    if (deck !== undefined) return deck
  } catch { /* 不是 llm-deck,继续 */ }
  try {
    // 拿到结论才返回:直接 `return await` 会把"不是 llama.cpp"的 undefined 当结果,
    // 后面的通用清单探测永远轮不到。
    const llama = await probeLlamaCpp(root, apiKey, cache)
    if (llama !== undefined) return llama
  } catch { /* 不是 llama.cpp,继续 */ }
  try {
    return await probeOpenAiListing(root, modelId, apiKey, cache)
  } catch {
    return undefined
  }
}

/** 一个条目的探测产出:要么补全量(档位+房规),要么只补 max。 */
type Patch = { kind: 'full'; found: Detected } | { kind: 'topup'; wire: string }

/**
 * 已声明映射的条目只算一件事:梯子顶端没被任何键指着、且 `max` 空着 → 补 `max: <梯顶>`。
 * 不碰任何已写的键;映射里有不在梯子上的值(用户手写的自定义 wire)就当作用户自己
 * 的安排,不动。幂等:补过一次条件即不再成立。
 */
async function topUpPatch(baseURL: string, entry: ModelEntry, apiKey?: string, cache?: FetchCache): Promise<Patch | undefined> {
  const mapping = entry.reasoningEfforts
  if (mapping === undefined || mapping === false || mapping.max !== undefined) return undefined
  let found: EffortLadder | undefined
  try { found = await ladderOf(baseURL, entry.id, apiKey, cache) } catch { return undefined }
  const top = found?.ladder[found.ladder.length - 1]
  if (found === undefined || top === undefined) return undefined
  const values = Object.values(mapping).filter((v): v is string => typeof v === 'string')
  if (values.includes(top) || values.some(v => !found.ladder.includes(v))) return undefined
  return { kind: 'topup', wire: top }
}

/**
 * 一轮扫描:没写 reasoningEfforts 的条目做全量探测;已有映射的只看要不要补 max。
 * **三种协议都扫**(openai-completions / openai-responses / anthropic-messages):
 * `reasoningEfforts` 是模型级字段,pi-ai 的 responses 适配器同样读它生成
 * thinkingLevelMap 并发 `reasoning: {effort}`——早先只扫 completions,导致
 * responses 路线的模型永远没人给它补档位,滑块只能显示"未提供思考强度档位"。
 * 探测是形状识别:端点答不上来就什么都不写。
 *
 * 返回仍缺档位的模型数(探测没过、且用户没显式写 `false`)——调用方据此决定要不要
 * 排一次延迟重扫:模型"加了但还没在端点上加载"是 llm-deck 的常态,过一会它可服务了
 * 就该自动补上,不该非要用户去点滑块的刷新钮。
 */
async function probeOnce(ctx: Context, active: () => boolean): Promise<number> {
  const pi = readSettingsNamespace(ctx, NS_PIAI) as PiAiSection | undefined
  let missing = 0
  for (const [key, provider] of Object.entries(pi?.providers ?? {})) {
    if (parseEffortRoute(key) !== undefined) continue
    if (provider.baseURL === undefined) continue
    const apiKey = await apiKeyOf(ctx, provider)
    const models = provider.models ?? []
    const cache: FetchCache = new Map()
    // 探测只读,并行;写回集中到每供应商一次 mutate——逐条写会用同一份旧数组互相覆盖
    // (同一次扫描里两个新模型只活下来一个)。
    const patches = await Promise.all(models.map(async (entry): Promise<Patch | undefined> => {
      // ⚠️缺省的 `reasoningEfforts` 经 schemastery 读出来可能是 **`{}` 而不是 undefined**
      // (它把缺席的 dict 物化成空对象)。早先按 `!== undefined` 判"已声明",于是每个
      // 没写过档位的模型都被当成已声明、只走"补 max"分支,全量探测永远不执行。
      // `false` 是用户明确声明的"这不是思考模型",尊重它、跳过。
      const declared = entry.reasoningEfforts
      if (declared === false) return undefined
      if (declared !== undefined && Object.keys(declared).length > 0) {
        return topUpPatch(provider.baseURL as string, entry, apiKey, cache)
      }
      const found = await detect(provider.baseURL as string, entry.id, apiKey, cache)
      return found === undefined ? undefined : { kind: 'full', found }
    }))
    missing += patches.filter((p, i) => {
      if (p !== undefined && (p.kind === 'topup' || Object.keys(p.found.reasoningEfforts).length > 0)) return false
      const declared = models[i]?.reasoningEfforts
      return declared !== false && (declared === undefined || Object.keys(declared).length === 0)
    }).length
    if (!active()) return 0
    if (patches.every(p => p === undefined)) continue
    // Rebase a slow probe onto the current catalog. A removed model, a changed
    // endpoint or explicit efforts added during I/O must not be overwritten.
    const revision = settingsRevision(ctx, NS_PIAI)
    const latest = (readSettingsNamespace(ctx, NS_PIAI) as PiAiSection | undefined)?.providers?.[key]
    if (latest?.baseURL !== provider.baseURL || latest?.api !== provider.api) continue
    const currentModels = latest.models ?? []
    const next = currentModels.map((entry): ModelEntry => {
      const index = models.findIndex(model => model.id === entry.id)
      if (index < 0 || JSON.stringify(entry.reasoningEfforts) !== JSON.stringify(models[index]?.reasoningEfforts)) return entry
      const patch = patches[index]
      if (entry === undefined || patch === undefined) return entry as ModelEntry
      if (patch.kind === 'topup') {
        const mapping = entry.reasoningEfforts as Record<string, string | null>
        ctx.logger.info(`model-probe: ${key}/${entry.id} 梯顶 "${patch.wire}" 没有键,补 max → ${patch.wire}`)
        return { ...entry, reasoningEfforts: { ...mapping, max: patch.wire } }
      }
      const compat: Record<string, unknown> = { ...(entry.compat ?? {}) }
      for (const [field, value] of Object.entries(compatFor(provider.api, patch.found.compat))) {
        // 用户已写的 compat 字段不动。
        if (Object.hasOwn(compat, field)) continue
        compat[field] = value
      }
      const out: ModelEntry = { ...entry, compat }
      if (Object.keys(patch.found.reasoningEfforts).length > 0) out.reasoningEfforts = patch.found.reasoningEfforts
      const levels = Object.keys(patch.found.reasoningEfforts)
      ctx.logger.info(`model-probe: ${key}/${entry.id} 探得${levels.length > 0 ? `思考档位 [${levels.join(', ')}]` : '端点房规'},已补齐`)
      return out
    })
    if (JSON.stringify(next) === JSON.stringify(currentModels) || !active()) continue
    await mutateSettingsNamespace(ctx, NS_PIAI, [{ op: 'set', path: ['providers', key, 'models'], value: next }], revision)
  }
  return missing
}


/**
 * 把一次探测结论写进条目(刷新钮用):重读最新 models、按 id 定位、compat 按协议裁剪后
 * 只补用户没写过的字段、档位表整张换上。重读再写是因为探测期间配置可能已被别处改过;
 * settings 路径不支持数组下标(字符串下标会把 models 变成对象),所以整段重写 models。
 */
async function commitDetected(ctx: Context, at: { key: string; api?: string; baseURL: string; modelId: string }, found: Detected): Promise<void> {
  const revision = settingsRevision(ctx, NS_PIAI)
  const route = (readSettingsNamespace(ctx, NS_PIAI) as PiAiSection | undefined)?.providers?.[at.key]
  if (route?.baseURL !== at.baseURL || route?.api !== at.api) return
  const models = route?.models ?? []
  const index = models.findIndex(m => m.id === at.modelId)
  const entry = models[index]
  if (entry === undefined) return
  const compat: Record<string, unknown> = { ...(entry.compat ?? {}) }
  let changed = false
  for (const [field, value] of Object.entries(compatFor(at.api, found.compat))) {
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
  if (!changed) return
  const next = models.map((m, i) => (i === index ? patched : m))
  await mutateSettingsNamespace(ctx, NS_PIAI, [{ op: 'set', path: ['providers', at.key, 'models'], value: next }], revision)
  const levels = Object.keys(found.reasoningEfforts)
  ctx.logger.info(`model-probe: ${at.key}/${entry.id} 探得${levels.length > 0 ? `思考档位 [${levels.join(', ')}]` : '端点房规'},已补齐`)
}

/** 模型自己报的完整档位梯子(按强弱排)与能否关闭。 */
interface EffortLadder { ladder: string[]; toggle: boolean }

/** llm-deck:/v1/models 直接带 reasoning;老版本没有就退回 /api/models 的能力表。 */
async function ladderOf(baseURL: string, modelId: string, apiKey?: string, cache?: FetchCache): Promise<EffortLadder | undefined> {
  const root = baseURL.replace(/\/v1\/?$/, '').replace(/\/$/, '')
  const servable = ((await fetchJson(`${root}/v1/models`, apiKey, cache) as { data?: ServableModel[] }).data ?? [])
    .find(m => m.id === modelId)
  if (servable === undefined) return undefined
  const direct = servable.reasoning
  // `supported` 是 llm-deck 的写法;别的网关只给 efforts 数组。有梯子就认,
  // 只有明确 `supported: false` 才否掉。
  if (direct?.supported !== false && (direct?.efforts?.length ?? 0) > 0) {
    return { ladder: [...direct?.efforts ?? []], toggle: direct?.toggle === true }
  }
  if (servable.instance_id === undefined) return undefined
  const caps = ((await fetchJson(`${root}/api/models`, apiKey, cache) as { models?: DeckCatalogModel[] }).models ?? [])
    .find(m => m.activeInstanceId === servable.instance_id)?.reasoningCapabilities
  if (caps?.supported !== true || (caps.efforts?.length ?? 0) === 0) return undefined
  return { ladder: [...caps.efforts ?? []], toggle: caps.supportsToggle === true }
}

function findEntry(ctx: Context, provider: string, model: string): { key: string; baseURL: string; route: ProviderRoute; models: ModelEntry[]; index: number } | undefined {
  const pi = readSettingsNamespace(ctx, NS_PIAI) as PiAiSection | undefined
  const route = pi?.providers?.[provider]
  // 协议不限:`reasoningEfforts` 是模型级字段,completions / responses /
  // anthropic-messages 都吃,梯子模式因此对三种路线都该成立。
  if (route?.baseURL === undefined) return undefined
  const models = route.models ?? []
  const index = models.findIndex(m => m.id === model)
  if (index === -1) return undefined
  return { key: provider, baseURL: route.baseURL, route, models, index }
}

/**
 * GET ?provider=&model= → `{ ladder, toggle, mapping, refreshable }`;非 llm-deck / 不认识的模型给空梯子。
 * PUT {provider, model, key, wire} → 建立独立档位路由并返回 selection。
 */
async function handleEffortLadder(ctx: Context, req: IncomingMessage, res: ServerResponse, scope: SettingsScope<ToolsSettings>): Promise<void> {
  if (scope.get().optThinkEffort !== true) { respondJson(res, 404, { error: 'optThinkEffort disabled' }); return }
  if (denied(req)) { respondJson(res, 403, { error: 'forbidden' }); return }
  if (req.method === 'GET') {
    const params = new URL(req.url ?? '', 'http://localhost').searchParams
    const provider = params.get('provider') ?? ''
    const model = params.get('model') ?? ''
    const entry = findEntry(ctx, provider, model)
    if (entry === undefined) { respondJson(res, 200, { ladder: [], toggle: false, mapping: {}, refreshable: false }); return }
    const mapping = entry.models[entry.index]?.reasoningEfforts
    let found: EffortLadder | undefined
    try { found = await ladderOf(entry.baseURL, model, await apiKeyOf(ctx, entry.route)) } catch { found = undefined }
    respondJson(res, 200, {
      ladder: found?.ladder ?? [],
      toggle: found?.toggle ?? false,
      mapping: mapping === undefined || mapping === false ? {} : mapping,
      refreshable: true,
    })
    return
  }
  if (req.method !== 'PUT') { res.writeHead(405, { allow: 'GET, PUT' }); res.end(); return }
  let body: { op?: unknown; provider?: unknown; model?: unknown; key?: unknown; wire?: unknown }
  try {
    body = JSON.parse(await readBody(req, 4096)) as typeof body
  } catch {
    respondJson(res, 400, { error: '请求体不是 JSON' }); return
  }
  const { provider, model, key, wire } = body
  // `op: 'refresh'` — 滑块上那个刷新钮:重新问一次端点。端点上换了模型 / 改了档位
  // 之后不必重启 DSH。没声明过档位的条目做一次全量探测并写入(没探到就什么都不写),
  // 已声明的只补梯顶 max;两种情况都把最新梯子回给客户端。
  if (body.op === 'refresh') {
    if (typeof provider !== 'string' || typeof model !== 'string') {
      respondJson(res, 400, { error: 'provider / model 缺失' }); return
    }
    const hit = findEntry(ctx, provider, model)
    if (hit === undefined) { respondJson(res, 404, { error: '模型不在 llm-pi-ai 配置里' }); return }
    const apiKey = await apiKeyOf(ctx, hit.route)
    const current = hit.models[hit.index]
    const declared = current?.reasoningEfforts
    if (declared === undefined || (declared !== false && Object.keys(declared).length === 0)) {
      const found = await detect(hit.baseURL, model, apiKey)
      if (found !== undefined) await commitDetected(ctx, { key: hit.key, api: hit.route.api, baseURL: hit.baseURL, modelId: model }, found)
    } else if (declared !== false && current !== undefined) {
      const patch = await topUpPatch(hit.baseURL, current, apiKey)
      if (patch?.kind === 'topup') {
        const revision = settingsRevision(ctx, NS_PIAI)
        const fresh = findEntry(ctx, provider, model)
        const entry = fresh?.models[fresh.index]
        if (fresh?.baseURL === hit.baseURL && fresh?.route.api === hit.route.api && entry?.reasoningEfforts !== undefined && entry.reasoningEfforts !== false) {
          const next = fresh.models.map((m, i) => (i === fresh.index
            ? { ...m, reasoningEfforts: { ...entry.reasoningEfforts as Record<string, string | null>, max: patch.wire } }
            : m))
          await mutateSettingsNamespace(ctx, NS_PIAI, [{ op: 'set', path: ['providers', fresh.key, 'models'], value: next }], revision)
        }
      }
    }
    const after = findEntry(ctx, provider, model)
    const mapping = after?.models[after.index]?.reasoningEfforts
    let ladder: EffortLadder | undefined
    try { ladder = await ladderOf(hit.baseURL, model, apiKey) } catch { ladder = undefined }
    respondJson(res, 200, {
      ladder: ladder?.ladder ?? [],
      toggle: ladder?.toggle ?? false,
      mapping: mapping === undefined || mapping === false ? {} : mapping,
      refreshable: true,
    })
    return
  }
  if (typeof provider !== 'string' || typeof model !== 'string' || typeof key !== 'string' || typeof wire !== 'string') {
    respondJson(res, 400, { error: 'provider / model / key / wire 缺失' }); return
  }
  if (!DSH_LEVELS.has(key)) { respondJson(res, 400, { error: `key 必须是 pi-ai 的档位键之一(不含 off)` }); return }
  const entry = findEntry(ctx, provider, model)
  if (entry === undefined) { respondJson(res, 404, { error: '模型不在 llm-pi-ai 配置里' }); return }
  const current = entry.models[entry.index]
  if (current === undefined || current.reasoningEfforts === undefined || current.reasoningEfforts === false) {
    respondJson(res, 409, { error: '模型未声明思考档位,先让探测补齐或手写 reasoningEfforts' }); return
  }
  let found: EffortLadder | undefined
  try { found = await ladderOf(entry.baseURL, model, await apiKeyOf(ctx, entry.route)) } catch { found = undefined }
  if (found === undefined || !found.ladder.includes(wire)) { respondJson(res, 400, { error: `模型没有报过档位 "${wire}"` }); return }
  const revision = settingsRevision(ctx, NS_PIAI)
  const fresh = findEntry(ctx, provider, model)
  const latest = fresh?.models[fresh.index]
  if (fresh?.baseURL !== entry.baseURL || fresh?.route.api !== entry.route.api || !latest?.reasoningEfforts) {
    respondJson(res, 409, { error: '模型配置在探测期间发生变化，请重试' }); return
  }
  if (parseEffortRoute(provider) !== undefined) { respondJson(res, 400, { error: '请使用原始模型路由选择档位' }); return }
  const alias = effortRouteId({ provider, model, key, wire })
  const mapping = { ...latest.reasoningEfforts, [key]: wire }
  const route = { ...fresh.route, displayName: `${fresh.route.displayName ?? provider} · ${wire}`, models: [{ ...latest, reasoningEfforts: mapping }] }
  const ops: SettingsPathOp[] = [{ op: 'set', path: ['providers', alias], value: route }]
  await mutateSettingsNamespace(ctx, NS_PIAI, ops, revision)
  respondJson(res, 200, { selection: { provider: alias, model, reasoningEffort: key } })
}

/**
 * Register the effort-ladder route (feature-gated by the slider switch).
 * @param ctx - plugin context carrying webServer and settings.
 * @param scope - the toolbox settings scope.
 * @returns the route registration disposer.
 */
export function installEffortLadderRoute(ctx: Context, scope: SettingsScope<ToolsSettings>): () => void {
  // Refresh copied transport settings when the base provider changes, without
  // ever changing an alias's chosen key/wire identity.
  let disposed = false
  let tail: Promise<void> = Promise.resolve()
  const reconcile = (): void => {
    tail = tail.then(() => afterConfigChange(async () => {
      if (disposed) return
      const revision = settingsRevision(ctx, NS_PIAI)
      const providers = (readSettingsNamespace(ctx, NS_PIAI) as PiAiSection | undefined)?.providers ?? {}
      const ops: SettingsPathOp[] = []
      for (const [id, old] of Object.entries(providers)) {
        const alias = parseEffortRoute(id)
        if (alias === undefined) continue
        const base = providers[alias.provider]
        const model = base?.models?.find(row => row.id === alias.model)
        if (base === undefined || model === undefined) { ops.push({ op: 'unset', path: ['providers', id] }); continue }
        const value = { ...base, displayName: `${base.displayName ?? alias.provider} · ${alias.wire}`, models: [{ ...model, reasoningEfforts: { ...(model.reasoningEfforts || {}), [alias.key]: alias.wire } }] }
        if (JSON.stringify(old) !== JSON.stringify(value)) ops.push({ op: 'set', path: ['providers', id], value })
      }
      if (ops.length > 0 && !disposed) await mutateSettingsNamespace(ctx, NS_PIAI, ops, revision)
    }, ctx)).catch((error: unknown) => { ctx.logger.warn(`effort route sync failed: ${String(error)}`) })
  }
  const unlisten = ctx.on('settings/document-updated', ns => { if (ns === NS_PIAI) reconcile() })
  reconcile()
  const unregister = ctx.webServer.register({
    kind: 'exact',
    path: EFFORT_LADDER_ROUTE_PATH,
    handler: (req, res) => {
      handleEffortLadder(ctx, req, res, scope).catch((error: unknown) => {
        respondJson(res, 500, { error: error instanceof Error ? error.message : String(error) })
      })
    },
  })
  return () => { disposed = true; unlisten(); unregister() }
}

/** 未探到档位的模型的重扫节奏:模型可能"先加进配置、后才在端点上加载"(llm-deck
 *  单模型服务的常态),错过添加那一刻就再也等不到触发——所以排三次延迟重扫兜底;
 *  端点一直不报能力就停,等下一次配置变化或重启再武装,不无限轮询。 */
const RETRY_DELAYS_MS = [60_000, 300_000, 900_000]

/** 安装:开关开着就启动扫一遍 + 监听 llm-pi-ai 变化对新条目补探 + 未探到的延迟重扫。 */
export function installModelProbe(ctx: Context, scope: SettingsScope<ToolsSettings>): () => void {
  let disposed = false
  const active = (): boolean => !disposed && scope.get().modelProbe !== false
  let chain: Promise<void> = Promise.resolve()
  let retryTimer: NodeJS.Timeout | undefined
  let retryStep = 0
  const clearRetry = (): void => {
    if (retryTimer !== undefined) clearTimeout(retryTimer)
    retryTimer = undefined
  }
  const run = (): void => {
    clearRetry()
    if (!active()) return
    chain = chain
      .then(() => active() ? probeOnce(ctx, active) : 0)
      .then(missing => {
        if (missing === 0 || !active()) return
        const delay = RETRY_DELAYS_MS[retryStep]
        if (delay === undefined) return
        retryStep += 1
        retryTimer = setTimeout(run, delay)
      })
      .catch((error: unknown) => { ctx.logger.warn(`model-probe: 探测失败: ${error instanceof Error ? error.message : String(error)}`) })
  }
  // 启动时 llm-pi-ai 段可能晚于本插件装好、端点也可能还在热身:错开再试两次。
  run()
  const timers = [10_000, 40_000].map(delay => setTimeout(run, delay))
  const unwatch = scope.watch(() => { run() })
  const unlisten = ctx.on('settings/document-updated', (ns) => { if (ns === NS_PIAI) { retryStep = 0; run() } })
  return () => {
    disposed = true
    for (const timer of timers) clearTimeout(timer)
    clearRetry()
    unwatch()
    unlisten()
  }
}
