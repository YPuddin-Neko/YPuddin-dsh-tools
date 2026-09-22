/**
 * 原生功能优化 — host side of the `uiOptimize` feature: while it is on, pin
 * DSH's directory picker to the upstream `browse` pair (in-page dialog +
 * filesystem primitives) instead of the auto-composed native OS chooser. The
 * native dialog opens on the HOST display — a remote (远程访问) browser fires
 * `host.pickDirectory` and then waits forever in front of nothing. The browse
 * pair serves local and remote clients alike.
 *
 * Implemented as cordis.patch.yml surgery, the route upstream itself blesses
 * ("Mount -native or -browse directly in an overlay to pin the interaction"):
 * disable the base `directory-picker` row (the auto chooser, which mounts the
 * native pair) and insert the browse backend + browse UI surface as our own
 * rows. Turning the feature off removes exactly the rows this feature wrote.
 * The loader hot-reloads patch edits; the swap is applied idempotently at
 * plugin boot and on every settings change.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/native-optimize
 */

import { isSeq, isMap, isScalar } from 'yaml'
import type { Context } from '@deepseek-ai/cordis'
import { mutateSettingsNamespace, readSettingsNamespace } from './settings-compat.ts'
import type { SettingsPathOp, SettingsScope } from './settings-compat.ts'
import { settingsNamespace } from './constants.ts'
import type { ToolsSettings } from './settings.ts'
import { readPatch, withPatchLock, writePatch } from './manage-shared.ts'
import { applyFetchTimeout, MAX_TIMER_DELAY_MS } from './fetch-timeout.ts'

/** Base row id of the auto directory-picker chooser (dsh-web-app bundle). */
const AUTO_ID = 'directory-picker'
/** Our insert row ids (yp- prefix marks them as this feature's property). */
const HOST_ID = 'yp-picker-browse'
const UI_ID = 'yp-picker-browse-ui'
/** The upstream browse pair. */
const HOST_PKG = '@deepseek-ai/dsh-host-directory-picker-browse'
const UI_PKG = '@deepseek-ai/dsh-client-ui-directory-picker-browse'

/** Base row id of the local attachment store whose image caps we widen. */
const ATTACHMENT_ID = 'attachment-local'

/** Base row id of the web glue that opens the default browser at startup. */
const WEB_RUNTIME_ID = 'web-runtime'

/** Whether a row is our auto-open override for `web-runtime`. */
function isAutoOpenRow(row: unknown): boolean {
  if (typeof row !== 'object' || row === null) return false
  const r = row as Record<string, unknown>
  return r.id === WEB_RUNTIME_ID && !('name' in r) && !('insert' in r)
    && typeof r.config === 'object' && r.config !== null && (r.config as { openBrowser?: unknown }).openBrowser === false
}

/**
 * Bring the patch file to the desired auto-open state. `on` writes a
 * `web-runtime` config override with `openBrowser: false` — a patch replaces
 * the row's whole config, so the bundle row's other keys are restated
 * verbatim, including the `!!js` startup expression for `trustedHosts`
 * (dropping it would silently disarm the `--trusted-host` flag). `off`
 * removes exactly our row; the bundle default (open, honoring `--no-open`)
 * returns. Effective on the next `dsh web` launch.
 * @param on - true → never auto-open; false → stock behavior restored.
 */
async function applyAutoOpenSwap(on: boolean): Promise<void> {
  return withPatchLock(async () => {
  const doc = await readPatch()
  const seq = doc.contents
  if (!isSeq(seq)) throw new Error('cordis.patch.yml 的根不是列表,无法自动编辑')
  const rows = doc.toJS() as unknown
  if (!Array.isArray(rows)) throw new Error('cordis.patch.yml 解析结果不是列表')
  let changed = false
  const present = rows.some(isAutoOpenRow)
  if (on && !present) {
    const row = doc.createNode({
      id: WEB_RUNTIME_ID,
      config: {
        openBrowser: false,
        printUrl: true,
        surfaceContext: true,
        trustedHosts: 'ctx.webStartup.trustedHosts',
      },
    })
    // trustedHosts must stay a startup-service expression, not a string.
    if (isMap(row)) {
      const cfg = row.get('config')
      if (isMap(cfg)) {
        const scalar = cfg.get('trustedHosts', true)
        if (isScalar(scalar)) scalar.tag = '!!js'
      }
    }
    seq.add(row)
    changed = true
  } else if (!on && present) {
    for (let i = rows.length - 1; i >= 0; i--) {
      if (isAutoOpenRow(rows[i])) { doc.deleteIn([i]); changed = true }
    }
  }
  if (changed) await writePatch(doc.toString())
  })
}

/** A plain `{id, disabled}` toggle row for `id` (same shape 插件管理 writes). */
function isToggleRow(row: unknown, id: string): boolean {
  if (typeof row !== 'object' || row === null) return false
  const r = row as Record<string, unknown>
  return r.id === id && 'disabled' in r && !('config' in r) && !('insert' in r) && !('name' in r)
}

/** Whether a row is one of our `{insert: [{id}]}` rows. */
function isOwnInsert(row: unknown, id: string): boolean {
  if (typeof row !== 'object' || row === null) return false
  const inserts = (row as { insert?: unknown }).insert
  return Array.isArray(inserts) && inserts.some((e) => (e as { id?: unknown }).id === id)
}

/**
 * Bring the patch file to the desired picker composition. Idempotent: writes
 * only when a row is actually missing/superfluous, so boot-time syncs do not
 * churn the loader's file watcher.
 * @param on - true → browse pair composed; false → stock auto/native restored.
 */
async function applyPickerSwap(on: boolean): Promise<void> {
  return withPatchLock(async () => {
  const doc = await readPatch()
  const seq = doc.contents
  if (!isSeq(seq)) throw new Error('cordis.patch.yml 的根不是列表,无法自动编辑')
  const rows = doc.toJS() as unknown
  if (!Array.isArray(rows)) throw new Error('cordis.patch.yml 解析结果不是列表')
  let changed = false
  if (on) {
    const disabled = rows.some((r) => isToggleRow(r, AUTO_ID) && (r as { disabled?: unknown }).disabled === true)
    if (!disabled) {
      for (let i = rows.length - 1; i >= 0; i--) {
        if (isToggleRow(rows[i], AUTO_ID)) { doc.deleteIn([i]); changed = true }
      }
      seq.add(doc.createNode({ id: AUTO_ID, disabled: true }))
      changed = true
    }
    for (const [id, name] of [[HOST_ID, HOST_PKG], [UI_ID, UI_PKG]] as const) {
      if (!rows.some((r) => isOwnInsert(r, id))) {
        seq.add(doc.createNode({ insert: [{ id, name }] }))
        changed = true
      }
    }
  } else {
    // Remove exactly what this feature writes: our two inserts and the
    // disable toggle (the base default is enabled, so no false row needed).
    const doomed: number[] = []
    rows.forEach((r, i) => {
      if ((isToggleRow(r, AUTO_ID) && (r as { disabled?: unknown }).disabled === true)
        || isOwnInsert(r, HOST_ID) || isOwnInsert(r, UI_ID)) doomed.push(i)
    })
    for (const i of doomed.reverse()) { doc.deleteIn([i]); changed = true }
  }
  if (changed) await writePatch(doc.toString())
  })
}

/** Whether a row is our image-limit override for `attachment-local`. */
function isImageLimitRow(row: unknown): boolean {
  if (typeof row !== 'object' || row === null) return false
  const r = row as Record<string, unknown>
  return r.id === ATTACHMENT_ID && !('name' in r) && !('insert' in r)
    && typeof r.config === 'object' && r.config !== null && 'maxImageBytes' in (r.config as object)
}

/**
 * Bring the patch file to the desired image-limit override. `mb === 0` removes
 * our override (DSH's 3.5MB default returns); `mb > 0` writes/updates a
 * `{ id: attachment-local, config }` row raising the single-image byte cap and
 * relaxing the pixel/dimension/aggregate caps that would otherwise still
 * reject a large photo. Idempotent (skips a write when already correct).
 * @param mb - single-image cap in MB, or 0 to restore the default.
 */
async function applyImageLimit(mb: number): Promise<void> {
  return withPatchLock(async () => {
  const doc = await readPatch()
  const seq = doc.contents
  if (!isSeq(seq)) throw new Error('cordis.patch.yml 的根不是列表,无法自动编辑')
  const rows = doc.toJS() as unknown
  if (!Array.isArray(rows)) throw new Error('cordis.patch.yml 解析结果不是列表')
  let changed = false
  // Always drop any prior override first — a changed value is a delete + re-add.
  for (let i = rows.length - 1; i >= 0; i--) {
    if (isImageLimitRow(rows[i])) { doc.deleteIn([i]); changed = true }
  }
  if (mb > 0) {
    const bytes = Math.round(mb * 1024 * 1024)
    seq.add(doc.createNode({
      id: ATTACHMENT_ID,
      config: {
        maxImageBytes: bytes,
        // Relax the caps a large image would otherwise trip after the byte cap
        // is raised (a high-resolution photo can be within bytes yet over the
        // stock dimension/pixel/aggregate defaults).
        maxImageDimension: 60_000,
        maxImagePixels: 500_000_000,
        maxMessageImageBytes: Math.max(100 * 1024 * 1024, bytes * 4),
        // dsh normalizes admitted images before storage; lift every cap or the
        // raised byte limit gets re-compressed on the way in. 0.1.1 caps by
        // dimension (default 2048) + bytes (4MiB); 0.1.2 adds a TOTAL-PIXEL
        // budget (normalizedImageMaxPixels, default 2048² ≈ 4.19MP) as the main
        // gate and raises the dimension default to 8192 — without the pixel key
        // a big photo is still squashed to ~2048² even past the other caps.
        // Unknown config keys pass through untouched on older builds, so all
        // three stay valid across versions.
        normalizedImageMaxDimension: 60_000,
        normalizedImageMaxBytes: bytes,
        normalizedImageMaxPixels: 500_000_000,
      },
    }))
    changed = true
  }
  if (changed) await writePatch(doc.toString())
  })
}

/**
 * Watch `uiOptimize` (picker composition) and `imageMaxMb` (image caps), and
 * keep the patch file in sync with both. Each maintains its own last-value
 * guard; the shared chain serializes every write so fast toggles cannot
 * interleave two writers.
 * @param scope - the toolbox settings scope.
 * @returns the watcher disposer.
 */
/** 两个 LLM 适配器各自的 settings 命名空间(installSettingsSection 热应用)。 */
const NS_DEEPSEEK = settingsNamespace('llm-deepseek')
const NS_PIAI = settingsNamespace('llm-pi-ai')

/** llm-pi-ai 命名空间的解析后形状(只关心我们要碰的字段)。 */
interface PiAiSection { providers?: Record<string, { streamIdleTimeoutMs?: number; timeoutMs?: number }> }

/** 秒 → 毫秒,钉在 setTimeout 上限内(超过会被 Node 当 1ms,超时反而立刻触发)。 */
function timeoutMsOf(seconds: number): number | undefined {
  return seconds > 0 ? Math.min(Math.floor(seconds * 1000), MAX_TIMER_DELAY_MS) : undefined
}

/**
 * 把「模型超时」同时打穿三层(见 fetch-timeout.ts 头注释的分层说明),0 = 全部撤销:
 *   1. 两个 LLM 适配器的流空闲看门狗 `streamIdleTimeoutMs`(llm-deepseek 顶层字段,
 *      llm-pi-ai 每个 provider 一份);
 *   2. llm-pi-ai 每个 provider 的 `timeoutMs`——OpenAI SDK 的请求超时,默认 600s,只盖
 *      "发出请求到收到响应头";llm-deepseek 自带 fetch + SSE,没有这一层;
 *   3. Node fetch(undici)的响应头 / 正文超时,默认各 300s——本地模型预填超过 300s 时
 *      实际掐断请求的就是它,前两层放多宽都没用。
 * 前两层走 settings.mutate 路径编辑——受适配器 schema 校验、installSettingsSection
 * 热应用,请求级即时生效,不碰用户 section 里其他任何字段;unset 回各自默认。
 * @param ctx - 插件上下文(settings 服务)。
 * @param seconds - 超时秒数;0 表示不干预。
 */
async function applyLlmIdleTimeout(ctx: Context, seconds: number): Promise<void> {
  const ms = timeoutMsOf(seconds)
  if (readSettingsNamespace(ctx, NS_DEEPSEEK) !== undefined) {
    await mutateSettingsNamespace(ctx, NS_DEEPSEEK, [
      ms === undefined
        ? { op: 'unset', path: ['streamIdleTimeoutMs'] }
        : { op: 'set', path: ['streamIdleTimeoutMs'], value: ms },
    ])
  }
  const pi = readSettingsNamespace(ctx, NS_PIAI) as PiAiSection | undefined
  const keys = Object.keys(pi?.providers ?? {})
  if (keys.length > 0) {
    const ops = keys.flatMap((key): SettingsPathOp[] => ms === undefined
      ? [
          { op: 'unset', path: ['providers', key, 'streamIdleTimeoutMs'] },
          { op: 'unset', path: ['providers', key, 'timeoutMs'] },
        ]
      : [
          { op: 'set', path: ['providers', key, 'streamIdleTimeoutMs'], value: ms },
          { op: 'set', path: ['providers', key, 'timeoutMs'], value: ms },
        ])
    await mutateSettingsNamespace(ctx, NS_PIAI, ops)
  }
  const fetchLayer = await applyFetchTimeout(ms)
  if (fetchLayer === 'unavailable') {
    console.warn('[ypuddin-dsh-tools] 模型超时:拿不到 Node fetch 的全局 dispatcher,响应头 / 正文超时仍是 undici 默认 300s')
  }
}

/** 覆盖生效中且某 provider 还没盖到章(新添加的),需要补写。 */
function piAiNeedsStamp(ctx: Context, seconds: number): boolean {
  const ms = timeoutMsOf(seconds)
  if (ms === undefined) return false
  const pi = readSettingsNamespace(ctx, NS_PIAI) as PiAiSection | undefined
  return Object.values(pi?.providers ?? {}).some((p) => p.streamIdleTimeoutMs !== ms || p.timeoutMs !== ms)
}

export function installNativeOptimize(ctx: Context, scope: SettingsScope<ToolsSettings>): () => void {
  let lastPicker: boolean | undefined
  let lastImageMb: number | undefined
  let lastNoOpen: boolean | undefined
  let lastTimeoutSec: number | undefined
  let chain: Promise<void> = Promise.resolve()
  const enqueue = (op: () => Promise<void>, label: string): void => {
    chain = chain.then(op).catch((error: unknown) => { console.warn(`[ypuddin-dsh-tools] ${label}失败:`, error) })
  }
  const sync = (): void => {
    const value = scope.get()
    const picker = value.uiOptimize === true
    if (picker !== lastPicker) {
      lastPicker = picker
      enqueue(() => applyPickerSwap(picker), '目录选择器组装切换')
    }
    // The image cap is a sub-tweak of 原生功能优化: honor the configured MB only
    // while the feature is on, and drop the override (0) the moment it is off —
    // turning the feature off reverts everything it wrote, picker and cap alike.
    const mb = picker && typeof value.imageMaxMb === 'number' ? value.imageMaxMb : 0
    if (mb !== lastImageMb) {
      lastImageMb = mb
      enqueue(() => applyImageLimit(mb), '图片上限切换')
    }
    // Same sub-tweak contract for the auto-open suppression.
    const noOpen = picker && value.optNoAutoOpen === true
    if (noOpen !== lastNoOpen) {
      lastNoOpen = noOpen
      enqueue(() => applyAutoOpenSwap(noOpen), '启动自动开浏览器切换')
    }
    // 模型流空闲超时同为子项:关总开关或填 0 都撤销覆盖(unset 回默认)。
    const timeoutSec = picker && typeof value.llmIdleTimeoutSec === 'number' ? value.llmIdleTimeoutSec : 0
    if (timeoutSec !== lastTimeoutSec) {
      lastTimeoutSec = timeoutSec
      enqueue(() => applyLlmIdleTimeout(ctx, timeoutSec), '模型超时覆盖')
    }
  }
  const unwatch = scope.watch(() => { sync() })
  // 覆盖生效期间用户新添加的 provider 没有章:监听 llm-pi-ai 命名空间提交,
  // 缺章才补写(全部一致时不动笔,天然断掉自触发回环)。
  const unlisten = ctx.on('settings/document-updated', (ns) => {
    if (ns !== NS_PIAI || lastTimeoutSec === undefined || !piAiNeedsStamp(ctx, lastTimeoutSec)) return
    const sec = lastTimeoutSec
    enqueue(() => applyLlmIdleTimeout(ctx, sec), '新 provider 超时补章')
  })
  sync()
  return () => { unwatch(); unlisten() }
}
