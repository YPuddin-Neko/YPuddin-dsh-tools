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
 * 怎么做:Node 22/24/26 内置 fetch 及第三方 undici 分别使用
 * `Symbol.for('undici.globalDispatcher.2')` 与 `Symbol.for('undici.globalDispatcher.1')`
 * 两个全局槽位(都是 writable):
 *   - undici v8(Node 26 / dsh-http-proxy)把 v2 Agent 放 `.2`,把 `Dispatcher1Wrapper` 放 `.1`;
 *   - undici v7.29.1(Electron 44 / Node 24.21)把同一个 v1 Agent 同时放到 `.2` 和 `.1`;
 *   - 更老的 undici v6/v7 只写 `.1`。
 * **绝不整个替换或猜测 `.1` 的构造函数**(对 v7 的 Agent 执行 `new legacy.constructor(wrapped)`
 * 会把 `wrapped.connect` 误当成自定义 socket connector,导致后续所有 `fetch` 立刻抛
 * `UND_ERR_INVALID_ARG`),也**不覆盖 DSH 自带 http-proxy 的路由 Agent**——而是直接对每个
 * 已存在的槽位用 Proxy 包一层 `dispatch`,往请求参数补上 `headersTimeout` / `bodyTimeout`
 * (若 `.2` 和 `.1` 指向同一个底层对象则复用同一个 Proxy;调用方已显式传入的超时原样尊重)。
 * 撤销时按槽位直接还原原始对象,零新对象创建。
 *
 * 全局 dispatcher 是 fetch 第一次被**调用**时才建的(仅引用 `globalThis.fetch` 不会),
 * 插件启动时可能还没有;仅在需要启用超时覆盖且两个槽位都为空时用 `fetch('data:,')` 触发初始化,不碰网络。
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/fetch-timeout
 */

/** setTimeout 的上限;超过会被 Node 当 1ms 处理,超时反而立刻触发。 */
export const MAX_TIMER_DELAY_MS = 2_147_483_647

const GLOBAL_DISPATCHER = Symbol.for('undici.globalDispatcher.2')
const LEGACY_GLOBAL_DISPATCHER = Symbol.for('undici.globalDispatcher.1')
const DISPATCHER_SLOTS = [GLOBAL_DISPATCHER, LEGACY_GLOBAL_DISPATCHER] as const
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
  const dispatch = (options: DispatchOptions, handler: unknown): boolean => {
    const next = options !== null && typeof options === 'object'
      ? {
          ...options,
          headersTimeout: options.headersTimeout ?? timeoutMs,
          bodyTimeout: options.bodyTimeout ?? timeoutMs,
        }
      : options
    return inner.dispatch(next, handler)
  }
  return new Proxy(inner, {
    get(target, property, _receiver) {
      if (property === 'dispatch') return dispatch
      if (property === WRAPPED_MS) return timeoutMs
      if (property === WRAPPED_INNER) return inner
      // 保留原始 constructor 引用,绝不把构造函数 bind 成 bound Function。
      if (property === 'constructor') return target.constructor
      // 其余成员(close / destroy / on / compose / 私有字段方法 / 内部 Symbol 状态)绑回真对象,
      // EventEmitter 和带 #private 字段的 Dispatcher1Wrapper / ProxyAgent 都不会在包装上分叉。
      const value = Reflect.get(target, property, target) as unknown
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value
    },
    has(target, property) {
      return property === WRAPPED_MS || property === WRAPPED_INNER || Reflect.has(target, property)
    },
  }) as Wrapped
}

function activeSlots(): Array<[symbol, DispatcherLike]> {
  const found: Array<[symbol, DispatcherLike]> = []
  for (const slot of DISPATCHER_SLOTS) {
    const value = globals[slot]
    if (isDispatcher(value)) found.push([slot, value])
  }
  return found
}

async function ensureGlobalDispatchers(): Promise<Array<[symbol, DispatcherLike]>> {
  const present = activeSlots()
  if (present.length > 0) return present
  try {
    await fetch('data:,')
  } catch {
    // data: URL 不该失败;失败也只是拿不到 dispatcher,下面按空处理。
  }
  return activeSlots()
}

/**
 * 让 Node fetch 的响应头 / 正文超时跟「模型超时」走。
 * @param timeoutMs - 毫秒;`undefined` 表示撤销覆盖、恢复被包住的原 dispatcher。
 * @returns 本次实际做了什么,给日志用。
 */
export async function applyFetchTimeout(timeoutMs: number | undefined): Promise<'installed' | 'updated' | 'restored' | 'unchanged' | 'unavailable'> {
  if (timeoutMs === undefined) {
    let restored = false
    for (const slot of DISPATCHER_SLOTS) {
      const current = globals[slot]
      if (!isWrapped(current)) continue
      try {
        globals[slot] = current[WRAPPED_INNER]
        restored = true
      } catch {
        // 不可写的全局槽位直接跳过,避免抛异常中断卸载。
      }
    }
    return restored ? 'restored' : 'unchanged'
  }
  const slots = await ensureGlobalDispatchers()
  if (slots.length === 0) return 'unavailable'
  const ms = Math.min(Math.max(1, Math.floor(timeoutMs)), MAX_TIMER_DELAY_MS)
  if (slots.every(([, current]) => isWrapped(current) && current[WRAPPED_MS] === ms)) {
    return 'unchanged'
  }
  const reused = new Map<DispatcherLike, Wrapped>()
  let hadWrapped = false
  let wrote = false
  for (const [slot, current] of slots) {
    const wrappedBefore = isWrapped(current)
    if (wrappedBefore) hadWrapped = true
    const inner = wrappedBefore ? current[WRAPPED_INNER] : current
    let next = reused.get(inner)
    if (next === undefined) {
      next = wrap(inner, ms)
      reused.set(inner, next)
    }
    try {
      globals[slot] = next
      wrote = true
    } catch {
      // 不可写的全局槽位跳过。
    }
  }
  if (!wrote) return 'unavailable'
  return hadWrapped ? 'updated' : 'installed'
}
