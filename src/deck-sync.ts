/**
 * llm-deck 档位自动兼容(`deckSyncEnabled`)— 按 llm-deck 管理接口的权威元数据
 * 自动维护 llm-pi-ai 指定 provider 的 `models` 数组:可服务模型 id(/v1/models,
 * llm-deck 只认精确 id,换实例后旧 id 即死)、思考档位(/api/models 的
 * reasoningCapabilities)、模态、上下文(/api/status 的运行时 ctxSize),外加
 * llm-deck 房规 compat(qwen 思考格式、不发 developer 角色与 store 字段——
 * 前者会让它 500 "Unexpected message role")。
 *
 * 全程 settings.mutate 路径编辑(受 llm-pi-ai schema 校验、热应用),不碰
 * provider 的其他字段;`agent-default-model` 指向该 provider 且 id 已失效时
 * 跟随修正到首个可服务模型。开关关闭只是停止同步,不回收已写入的条目。
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/deck-sync
 */

import type { Context } from '@deepseek-ai/cordis'
import type { SettingsPathOp, SettingsScope } from '@deepseek-ai/dsh-settings'
import { settingsNamespace } from './constants.ts'
import type { ToolsSettings } from './settings.ts'

const NS_PIAI = settingsNamespace('llm-pi-ai')
const NS_DEFAULT_MODEL = settingsNamespace('agent-default-model')

/** 换实例自愈的轮询周期。 */
const SYNC_INTERVAL_MS = 5 * 60 * 1000
/** 单个管理接口请求的超时。 */
const FETCH_TIMEOUT_MS = 5000

/** DSH(pi-ai)认可的档位键;llm-deck 的 effort 字符串恰好用同一套拼写。 */
const DSH_LEVELS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

/** llm-pi-ai 命名空间里我们要读写的形状。 */
interface PiAiSection {
  providers?: Record<string, {
    baseURL?: string
    models?: DeckModelEntry[]
  }>
}

/** 我们生成的模型条目(llm-pi-ai modelProfile 的子集)。 */
interface DeckModelEntry {
  id: string
  contextWindow?: number
  maxTokens?: number
  input?: string[]
  reasoningEfforts?: false | Record<string, string | null>
  compat?: Record<string, unknown>
}

/** agent-default-model 命名空间形状。 */
interface DefaultModelSection { provider?: string; model?: string; reasoningEffort?: string }

/** /v1/models 一行。 */
interface ServableModel { id: string; instance_id?: string }
/** /api/models 一行(只取所需)。 */
interface DeckCatalogModel {
  activeInstanceId?: string
  active?: boolean
  modalities?: string[]
  memoryProfile?: { nativeContext?: number }
  reasoningCapabilities?: { supported?: boolean; mode?: string; supportsToggle?: boolean; efforts?: string[] }
}

/** 带超时的 JSON GET;失败返回 undefined(由调用方决定是否告警)。 */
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

/** 深搜一个对象树里的数字字段(用于 /api/status 不同层级的 ctxSize)。 */
function deepNumber(value: unknown, key: string): number | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  const direct = record[key]
  if (typeof direct === 'number' && direct > 0) return direct
  for (const child of Object.values(record)) {
    const found = deepNumber(child, key)
    if (found !== undefined) return found
  }
  return undefined
}

/** 由能力元数据折算 DSH reasoningEfforts 声明。 */
function effortsOf(capabilities: DeckCatalogModel['reasoningCapabilities']): DeckModelEntry['reasoningEfforts'] {
  if (capabilities?.supported !== true) return false
  const declared: Record<string, string | null> = {}
  for (const effort of capabilities.efforts ?? []) {
    if (DSH_LEVELS.has(effort)) declared[effort] = effort
  }
  if (Object.keys(declared).length === 0) return false
  if (capabilities.supportsToggle === true) return { off: null, ...declared }
  return declared
}

/** 组一个模型条目;`previous` 为同 id 旧条目(保留用户自设的 maxTokens)。 */
function entryOf(
  id: string,
  catalog: DeckCatalogModel | undefined,
  runtimeCtx: number | undefined,
  previous: DeckModelEntry | undefined,
): DeckModelEntry {
  const nativeContext = catalog?.memoryProfile?.nativeContext
  const contextWindow = runtimeCtx ?? Math.min(nativeContext ?? 32768, 32768)
  const maxTokens = previous?.maxTokens ?? Math.floor(contextWindow / 2)
  const vision = (catalog?.modalities ?? []).includes('VISION')
  const reasoningEfforts = effortsOf(catalog?.reasoningCapabilities)
  return {
    id,
    contextWindow,
    maxTokens,
    input: vision ? ['text', 'image'] : ['text'],
    reasoningEfforts,
    compat: {
      // llm-deck 房规:developer 角色 500、store 非标;思考走 qwen 顶层字段。
      supportsDeveloperRole: false,
      supportsStore: false,
      ...reasoningEfforts === false ? {} : { thinkingFormat: 'qwen', supportsReasoningEffort: true },
    },
  }
}

/** 两份条目数组是否等价(只比我们拥有的字段,序无关)。 */
function sameEntries(a: DeckModelEntry[], b: DeckModelEntry[]): boolean {
  if (a.length !== b.length) return false
  const key = (list: DeckModelEntry[]): string => JSON.stringify(
    [...list].sort((x, y) => x.id.localeCompare(y.id))
      .map(e => [e.id, e.contextWindow, e.maxTokens, e.input, e.reasoningEfforts, e.compat]),
  )
  return key(a) === key(b)
}

/** 一次全量同步;任何一步失败都整体放弃(下个周期重试)。 */
async function syncOnce(ctx: Context, providerKey: string): Promise<void> {
  const pi = ctx.settings.get(NS_PIAI) as PiAiSection | undefined
  const provider = pi?.providers?.[providerKey]
  if (provider?.baseURL === undefined) return
  const root = provider.baseURL.replace(/\/v1\/?$/, '')

  const servableRaw = await fetchJson(`${root}/v1/models`)
  const servable = ((servableRaw as { data?: ServableModel[] }).data ?? [])
    .filter(m => typeof m.id === 'string' && m.id.length > 0)
  if (servable.length === 0) return

  const catalogRaw = await fetchJson(`${root}/api/models`)
  const catalog = ((catalogRaw as { models?: DeckCatalogModel[] }).models ?? [])
  const byInstance = new Map<string, DeckCatalogModel>()
  for (const model of catalog) {
    if (typeof model.activeInstanceId === 'string' && model.activeInstanceId.length > 0) {
      byInstance.set(model.activeInstanceId, model)
    }
  }

  // 运行时 ctxSize 只从当前实例可拿;拿不到就退回 nativeContext 保守值。
  let statusInstance: string | undefined
  let runtimeCtx: number | undefined
  try {
    const status = await fetchJson(`${root}/api/status`)
    statusInstance = (status as { instanceId?: string }).instanceId
    runtimeCtx = deepNumber(status, 'ctxSize')
  } catch { /* 状态口失败不拦截同步 */ }

  const previous = provider.models ?? []
  const previousById = new Map(previous.map(entry => [entry.id, entry]))
  const next = servable.map(model => entryOf(
    model.id,
    model.instance_id === undefined ? undefined : byInstance.get(model.instance_id),
    model.instance_id !== undefined && model.instance_id === statusInstance ? runtimeCtx : undefined,
    previousById.get(model.id),
  ))

  if (!sameEntries(previous, next)) {
    await ctx.settings.mutate(NS_PIAI, [
      { op: 'set', path: ['providers', providerKey, 'models'], value: next } satisfies SettingsPathOp,
    ])
    ctx.logger.info(`deck-sync: ${providerKey} 模型同步为 [${next.map(e => e.id).join(', ')}]`)
  }

  // 默认模型 id 已不可服务时跟随修正(换实例自愈的另一半)。
  const fallback = next[0]
  const defaults = ctx.settings.get(NS_DEFAULT_MODEL) as DefaultModelSection | undefined
  if (fallback !== undefined && defaults?.provider === providerKey
    && defaults.model !== undefined && !next.some(entry => entry.id === defaults.model)) {
    const efforts = fallback.reasoningEfforts
    const effortStillValid = defaults.reasoningEffort !== undefined
      && efforts !== false && efforts !== undefined
      && Object.hasOwn(efforts, defaults.reasoningEffort)
    await ctx.settings.mutate(NS_DEFAULT_MODEL, [
      { op: 'set', path: ['model'], value: fallback.id },
      ...defaults.reasoningEffort !== undefined && !effortStillValid
        ? [{ op: 'unset', path: ['reasoningEffort'] } satisfies SettingsPathOp]
        : [],
    ])
    ctx.logger.info(`deck-sync: 默认模型 "${defaults.model}" 已不可服务,改指 "${fallback.id}"`)
  }
}

/** 安装 deckSync 开关监听:开=立即同步+周期自愈,关=停表。 */
export function installDeckSync(ctx: Context, scope: SettingsScope<ToolsSettings>): () => void {
  let timer: ReturnType<typeof setInterval> | undefined
  let running = false
  let lastFailure = ''
  const run = (providerKey: string): void => {
    if (running) return
    running = true
    syncOnce(ctx, providerKey)
      .then(() => { lastFailure = '' })
      .catch((error: unknown) => {
        // 同一失败只告警一次,避免 llm-deck 停机时刷屏。
        const message = error instanceof Error ? error.message : String(error)
        if (message !== lastFailure) {
          lastFailure = message
          ctx.logger.warn(`deck-sync: 同步失败(将按周期重试): ${message}`)
        }
      })
      .finally(() => { running = false })
  }
  const sync = (): void => {
    const value = scope.get()
    // 与优化页其他子项同契约:随 uiOptimize 总开关生效。
    const enabled = value.uiOptimize === true && value.deckSyncEnabled === true && value.deckSyncProvider.length > 0
    if (timer !== undefined) { clearInterval(timer); timer = undefined }
    if (!enabled) return
    const key = value.deckSyncProvider
    run(key)
    timer = setInterval(() => { run(key) }, SYNC_INTERVAL_MS)
  }
  sync()
  const unwatch = scope.watch(() => { sync() })
  return () => {
    unwatch()
    if (timer !== undefined) clearInterval(timer)
  }
}
