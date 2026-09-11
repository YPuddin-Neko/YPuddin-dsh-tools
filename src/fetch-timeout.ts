/**
 * Node 自带 fetch(undici)的响应头 / 正文超时覆盖——「模型超时」设置的第三层。
 *
 * 为什么需要它:模型请求从上到下有三道超时,任何一道先到都会以 TIMEOUT 结束请求并触发
 * DSH 重试:
 *   1. DSH 适配器的流空闲看门狗 `streamIdleTimeoutMs`(默认 300s,报错 "pi-ai stream idle
 *      timeout after Nms");
 *   2. OpenAI SDK 的请求超时(pi-ai `timeoutMs` → openai-node `timeout`,默认 600s,只盖
 *      "发出请求到收到响应头"这一段);
 *   3. undici 的 `headersTimeout` / `bodyTimeout`(默认各 300s):服务端 300s 不回响应头就
 *      抛 HeadersTimeoutError,openai-node 按文案正则 /timed? ?out/ 把它归成
 *      APIConnectionTimeoutError —— 会话日志里那句 "Request timed out." 就是它。
 * 本地大模型服务(llm-deck 这类 MLX / llama 后端)通常把整段 prompt 预填完才 flush 响应头,
 * 32k 上下文的 27B 预填轻松超过 300s;于是不管前两层放多宽,第三层都在 300s 掐断,重试
 * 再预填再被掐,五次下来 GPU 白烧 25 分钟。0.52.0 的覆盖只调了第一层,这里补齐第三层
 * (第二层走 settings,见 native-optimize.ts)。
 *
 * 怎么做:undici 8(Node 22+ 内置)把全局 dispatcher 放在
 * `Symbol.for('undici.globalDispatcher.2')`,`.1` 是给老 Dispatcher API 的兼容包装,两处
 * 都是 writable。**不整个换掉**——DSH 自带的 http-proxy 在有代理环境时会装自己带路由
 * factory 的 Agent,换掉就把代理路由盖了——而是用 Proxy 包一层:只改 `dispatch`,往每个
 * 请求塞 `headersTimeout` / `bodyTimeout`(client-h1 里按请求的值优先于 Client 默认),
 * 其余成员原样落到里面那个对象上。调用方自己带了这两个字段的请求尊重调用方。
 *
 * 全局 dispatcher 是 fetch 第一次被**调用**时才建的(仅引用 `globalThis.fetch` 不会),
 * 插件启动时可能还没有;用 `fetch('data:,')` 触发初始化,不碰网络。
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/fetch-timeout
 */

/** setTimeout 的上限;超过会被 Node 当 1ms 处理,超时反而立刻触发。 */
export const MAX_TIMER_DELAY_MS = 2_147_483_647

const GLOBAL_DISPATCHER = Symbol.for('undici.globalDispatcher.2')
const LEGACY_GLOBAL_DISPATCHER = Symbol.for('undici.globalDispatcher.1')
/** 标在包装对象上,识别"当前全局是不是我们包的",以及包的是多少毫秒。 */
const WRAPPED_MS = Symbol.for('ypuddin.fetchTimeout.ms')
const WRAPPED_INNER = Symbol.for('ypuddin.fetchTimeout.inner')

interface DispatchOptions { headersTimeout?: number | null; bodyTimeout?: number | null; [key: string]: unknown }
interface DispatcherLike { dispatch: (options: DispatchOptions, handler: unknown) => boolean }
type Wrapped = DispatcherLike & { [WRAPPED_MS]: number; [WRAPPED_INNER]: DispatcherLike }

const globals = globalThis as unknown as Record<symbol, unknown>

function isDispatcher(value: unknown): value is DispatcherLike {
  return typeof value === 'object' && value !== null && typeof (value as DispatcherLike).dispatch === 'function'
}

function isWrapped(value: unknown): value is Wrapped {
  return isDispatcher(value) && typeof (value as Partial<Wrapped>)[WRAPPED_MS] === 'number'
}

function wrap(inner: DispatcherLike, timeoutMs: number): Wrapped {
  const dispatch = (options: DispatchOptions, handler: unknown): boolean => inner.dispatch({
    ...options,
    headersTimeout: options.headersTimeout ?? timeoutMs,
    bodyTimeout: options.bodyTimeout ?? timeoutMs,
  }, handler)
  return new Proxy(inner, {
    get(target, property, _receiver) {
      if (property === 'dispatch') return dispatch
      if (property === WRAPPED_MS) return timeoutMs
      if (property === WRAPPED_INNER) return inner
      // 其余成员(close / destroy / on / compose / 内部 Symbol 状态)绑回真对象,
      // EventEmitter 之类的 this 状态不会在包装上分叉。
      const value = Reflect.get(target, property, target) as unknown
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value
    },
    has(target, property) {
      return property === WRAPPED_MS || property === WRAPPED_INNER || Reflect.has(target, property)
    },
  }) as Wrapped
}

/** 把 `.1` 上的兼容包装同步成包住 `dispatcher` 的新实例;拿不到包装类就跳过。 */
function syncLegacy(dispatcher: DispatcherLike): void {
  const legacy = globals[LEGACY_GLOBAL_DISPATCHER]
  const LegacyWrapper = (legacy as { constructor?: unknown } | undefined)?.constructor
  if (typeof LegacyWrapper !== 'function' || LegacyWrapper === Object) return
  try {
    globals[LEGACY_GLOBAL_DISPATCHER] = new (LegacyWrapper as new (inner: DispatcherLike) => unknown)(dispatcher)
  } catch {
    // 老包装类形状变了就不管 .1:只有直接用 undici v1 API 的库读它,LLM 请求走 Node fetch 读 .2。
  }
}

async function ensureGlobalDispatcher(): Promise<DispatcherLike | undefined> {
  const present = globals[GLOBAL_DISPATCHER]
  if (isDispatcher(present)) return present
  try {
    await fetch('data:,')
  } catch {
    // data: URL 不该失败;失败也只是拿不到 dispatcher,下面按 undefined 处理。
  }
  const created = globals[GLOBAL_DISPATCHER]
  return isDispatcher(created) ? created : undefined
}

/**
 * 让 Node fetch 的响应头 / 正文超时跟「模型超时」走。
 * @param timeoutMs - 毫秒;`undefined` 表示撤销覆盖、恢复被包住的原 dispatcher。
 * @returns 本次实际做了什么,给日志用。
 */
export async function applyFetchTimeout(timeoutMs: number | undefined): Promise<'installed' | 'updated' | 'restored' | 'unchanged' | 'unavailable'> {
  const current = await ensureGlobalDispatcher()
  if (current === undefined) return 'unavailable'
  if (timeoutMs === undefined) {
    if (!isWrapped(current)) return 'unchanged'
    const inner = current[WRAPPED_INNER]
    globals[GLOBAL_DISPATCHER] = inner
    syncLegacy(inner)
    return 'restored'
  }
  const ms = Math.min(Math.max(1, Math.floor(timeoutMs)), MAX_TIMER_DELAY_MS)
  if (isWrapped(current)) {
    if (current[WRAPPED_MS] === ms) return 'unchanged'
    const rewrapped = wrap(current[WRAPPED_INNER], ms)
    globals[GLOBAL_DISPATCHER] = rewrapped
    syncLegacy(rewrapped)
    return 'updated'
  }
  const wrapped = wrap(current, ms)
  globals[GLOBAL_DISPATCHER] = wrapped
  syncLegacy(wrapped)
  return 'installed'
}
