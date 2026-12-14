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

import { isSeq, isMap, isScalar, type parseDocument } from 'yaml'
import type { Context } from '@deepseek-ai/cordis'
import { afterConfigChange, mutateSettingsNamespace, readSettingsNamespace } from './settings-compat.ts'
import type { SettingsPathOp, SettingsScope } from './settings-compat.ts'
import { settingsNamespace } from './constants.ts'
import { parseEffortRoute } from './effort-route.ts'
import type { ToolsSettings } from './settings.ts'
import { readPatch, withPatchLock, writePatch, setOwnedConfigOverride } from './manage-shared.ts'
import { applyFetchTimeout, MAX_TIMER_DELAY_MS } from './fetch-timeout.ts'

/** Base row id of the auto directory-picker chooser (dsh-web-app bundle). */
const AUTO_ID = 'directory-picker'
/** Our insert row ids (yp- prefix marks them as this feature's property). */
const HOST_ID = 'yp-picker-browse'
/** Legacy 0.2.x client insert id — 0.3.0 web-app mounts ui-directory-picker-browse unconditionally, so we only clean it up. */
const LEGACY_UI_ID = 'yp-picker-browse-ui'
/** The upstream browse backend (the matching browse surface Factory is always loaded by web-app 0.3.0+). */
const HOST_PKG = '@deepseek-ai/dsh-host-directory-picker-browse'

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
 * verbatim, including the `!!js` startup expression for `publicUrl`.
 * Trust authorities are owned by `webStartup` and `connection` in 0.2.1. `off`
 * removes exactly our row; the bundle default (open, honoring `--no-open`)
 * returns. Effective on the next `dsh web` launch.
 * @param on - true → never auto-open; false → stock behavior restored.
 */
async function applyAutoOpenSwap(ctx: Context, on: boolean, isDisposed: () => boolean): Promise<void> {
  await afterConfigChange(async () => {
    if (isDisposed()) return
    try {
      if (!reconcileAutoOpenPatch(await readPatch(), on)) return
    } catch { /* fall through to locked path */ }
    await withPatchLock(async () => {
      if (isDisposed()) return
      const doc = await readPatch()
      if (reconcileAutoOpenPatch(doc, on)) await writePatch(doc.toString())
    })
  }, ctx)
}

export function reconcileAutoOpenPatch(doc: ReturnType<typeof parseDocument>, on: boolean): boolean {
  const changed = setOwnedConfigOverride(doc, WEB_RUNTIME_ID, 'ypuddin-dsh-tools: no auto-open',
    on ? { openBrowser: false } : undefined,
    row => isAutoOpenRow(row) && Object.keys(row).length === 2
      && JSON.stringify(row.config) === JSON.stringify({ openBrowser: false, printUrl: true, surfaceContext: true, trustedHosts: 'ctx.webStartup.trustedHosts' }),
    { printUrl: true, surfaceContext: true, publicUrl: 'ctx.webStartup.publicUrl' })
  if (changed && isSeq(doc.contents)) {
    for (const node of doc.contents.items) {
      if (!isMap(node) || !node.commentBefore?.includes('ypuddin-dsh-tools: no auto-open')) continue
      const config = node.get('config')
      const publicUrl = isMap(config) ? config.get('publicUrl', true) : undefined
      if (isScalar(publicUrl) && publicUrl.value === 'ctx.webStartup.publicUrl') publicUrl.tag = '!!js'
    }
  }
  return changed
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

type HmrReconciler = {
  runExclusive?: <T>(operation: () => Promise<T>) => Promise<T>
  reconcileProfile?: (requiredIds?: readonly string[]) => Promise<unknown>
}

const PICKER_OWNER = 'ypuddin-dsh-tools: directory picker'

function hasLegacyPickerRows(doc: ReturnType<typeof parseDocument>): boolean {
  const seq = doc.contents
  if (!isSeq(seq)) return false
  const rows = doc.toJS() as unknown
  if (!Array.isArray(rows)) return false
  return rows.some((row, index) => {
    const node = seq.items[index]
    const marked = isMap(node) && node.commentBefore?.includes(PICKER_OWNER) === true
    return !marked && (isOwnInsert(row, HOST_ID) || isOwnInsert(row, LEGACY_UI_ID))
  })
}

function reconcilePickerStep(
  doc: ReturnType<typeof parseDocument>,
  on: boolean,
  step: 'unload' | 'mount',
  legacyOverride?: boolean,
): boolean {
  const seq = doc.contents
  if (!isSeq(seq)) throw new Error('cordis.patch.yml 的根不是列表,无法自动编辑')
  const rows = doc.toJS() as unknown
  if (!Array.isArray(rows)) throw new Error('cordis.patch.yml 解析结果不是列表')
  let changed = false
  const marked = (index: number): boolean => {
    const node = seq.items[index]
    return isMap(node) && node.commentBefore?.includes(PICKER_OWNER) === true
  }
  const legacy = legacyOverride ?? rows.some((row, index) => !marked(index) && (isOwnInsert(row, HOST_ID) || isOwnInsert(row, LEGACY_UI_ID)))
  const append = (value: object): void => {
    const node = doc.createNode(value)
    node.commentBefore = ` ${PICKER_OWNER}`
    seq.add(node)
  }
  const removeInserts = (ids: readonly string[]): void => {
    for (let i = rows.length - 1; i >= 0; i--) {
      const node = seq.items[i]
      const inserts = isMap(node) ? node.get('insert') : undefined
      if (!isSeq(inserts)) continue
      for (let j = inserts.items.length - 1; j >= 0; j--) {
        const child = inserts.items[j]
        if (isMap(child) && ids.includes(String(child.get('id')))) {
          inserts.delete(j); changed = true
        }
      }
      if (inserts.items.length === 0) doc.deleteIn([i])
    }
  }
  if (on) {
    if (step === 'unload') {
      removeInserts([LEGACY_UI_ID])
      const disabled = rows.some((r) => isToggleRow(r, AUTO_ID) && (r as { disabled?: unknown }).disabled === true)
      if (!disabled) {
        append({ id: AUTO_ID, disabled: true })
        changed = true
      }
    } else {
      if (!rows.some((r) => isOwnInsert(r, HOST_ID))) {
        append({ insert: [{ id: HOST_ID, name: HOST_PKG }] })
        changed = true
      }
    }
  } else if (step === 'unload') {
    // Keep unrelated entries when users put several inserts in one row.
    removeInserts([HOST_ID, LEGACY_UI_ID])
  } else {
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i]
      if (isToggleRow(row, AUTO_ID) && (row as { disabled?: unknown }).disabled === true && (marked(i) || legacy)) {
        doc.deleteIn([i]); changed = true
      }
    }
  }
  return changed
}

/**
 * Bring the patch file to the desired picker composition. Idempotent: writes
 * only when a row is actually missing/superfluous, so boot-time syncs do not
 * churn the loader's file watcher.
 * @param on - true → browse pair composed; false → stock auto/native restored.
 */
export function reconcilePickerPatch(doc: ReturnType<typeof parseDocument>, on: boolean): boolean {
  const legacy = hasLegacyPickerRows(doc)
  const unloaded = reconcilePickerStep(doc, on, 'unload', legacy)
  const mounted = reconcilePickerStep(doc, on, 'mount', legacy)
  return unloaded || mounted
}

async function applyPickerSwap(ctx: Context, on: boolean, isDisposed: () => boolean): Promise<void> {
  await afterConfigChange(async () => {
    if (isDisposed()) return
    try {
      if (!reconcilePickerPatch(await readPatch(), on)) return
    } catch { /* fall through to locked path */ }
    const hmr = ctx.get('hmr') as HmrReconciler | undefined
    const canReconcile = typeof hmr?.runExclusive === 'function' && typeof hmr?.reconcileProfile === 'function'
    // Keep the exact same lock order as PluginManager (package.json lock -> hmr.runExclusive)
    // so concurrent bundle toggles can never invert locks with boot-time picker reconciliation.
    await withPatchLock(async () => {
      if (isDisposed()) return
      const run = async (): Promise<void> => {
        if (isDisposed()) return
        const doc = await readPatch()
        if (!canReconcile) {
          if (reconcilePickerPatch(doc, on)) await writePatch(doc.toString())
          return
        }
        // directory-picker-auto unmounts NativeDirectoryPicker asynchronously in an effect
        // disposer; reconcile the outgoing provider out before mounting its replacement so
        // both never register ctx.directoryPicker in the same Loader update batch.
        const legacy = hasLegacyPickerRows(doc)
        if (reconcilePickerStep(doc, on, 'unload', legacy)) {
          await writePatch(doc.toString())
          await hmr.reconcileProfile!()
        }
        if (reconcilePickerStep(doc, on, 'mount', legacy)) {
          await writePatch(doc.toString())
          await hmr.reconcileProfile!()
        }
      }
      await (canReconcile ? hmr.runExclusive!(run) : run())
    })
  }, ctx)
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
async function applyImageLimit(ctx: Context, mb: number, isDisposed: () => boolean): Promise<void> {
  const bytes = Math.round(mb * 1024 * 1024)
  const applyTo = (doc: ReturnType<typeof parseDocument>): boolean => setOwnedConfigOverride(doc, ATTACHMENT_ID, 'ypuddin-dsh-tools: image limits',
    mb > 0 ? {
      maxImageBytes: bytes, maxImageDimension: 65_535, maxImagePixels: 500_000_000,
      maxMessageImageBytes: Math.max(200 * 1024 * 1024, bytes),
      normalizedImageMaxDimension: 65_535, normalizedImageMaxBytes: bytes, normalizedImageMaxPixels: 500_000_000,
    } : undefined,
    row => {
      if (!isImageLimitRow(row) || Object.keys(row).length !== 2) return false
      const cfg = row.config as Record<string, unknown>
      const dim = cfg.maxImageDimension
      const imgBytes = Number(cfg.maxImageBytes)
      return Object.keys(cfg).length === 7 && (dim === 60_000 || dim === 65_535) && cfg.maxImagePixels === 500_000_000
        && cfg.normalizedImageMaxDimension === dim && cfg.normalizedImageMaxPixels === 500_000_000
        && cfg.normalizedImageMaxBytes === cfg.maxImageBytes
        && (cfg.maxMessageImageBytes === Math.max(100 * 1024 * 1024, imgBytes * 4)
          || cfg.maxMessageImageBytes === Math.max(200 * 1024 * 1024, imgBytes))
    })
  await afterConfigChange(async () => {
    if (isDisposed()) return
    try {
      if (!applyTo(await readPatch())) return
    } catch { /* fall through to locked path */ }
    await withPatchLock(async () => {
      if (isDisposed()) return
      const doc = await readPatch()
      // DSH 0.3.0 client-connection enforces maxRequestBodyBytes (300 MiB default)
      // >= ceil(maxMessageImageBytes * 4/3) + 1 MiB. Keeping aggregate at 200 MiB
      // (matching 0.3.0's default and >= max single image up to 200 MiB) stays
      // safely under 300 MiB (~267.7 MiB) across the full imageMaxMb range (1–200).
      if (applyTo(doc)) await writePatch(doc.toString())
    })
  }, ctx)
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
 * 热应用,请求级即时生效,不碰其他字段；撤销时根据恢复记录还原此前值。
 * @param namespaces - 当前模型适配器配置。
 * @param seconds - 超时秒数;0 表示撤销本插件覆盖。
 * @param previousLedger - 上次写入的值与其原始值。
 */
export function planTimeoutOverrides(
  namespaces: Record<string, Record<string, unknown>>,
  seconds: number,
  previousLedger: ToolsSettings['llmTimeoutManaged'],
): { ledger: ToolsSettings['llmTimeoutManaged']; operations: Record<string, SettingsPathOp[]> } {
  const ms = timeoutMsOf(seconds)
  const ledger = { ...previousLedger }
  const operations: Record<string, SettingsPathOp[]> = {}
  const fields: { ns: string; path: string[]; current: unknown }[] = []
  if (namespaces[NS_DEEPSEEK]) fields.push({ ns: NS_DEEPSEEK, path: ['streamIdleTimeoutMs'], current: namespaces[NS_DEEPSEEK].streamIdleTimeoutMs })
  const providers = (namespaces[NS_PIAI] as PiAiSection | undefined)?.providers ?? {}
  for (const [provider, values] of Object.entries(providers)) {
    if (parseEffortRoute(provider) !== undefined) continue
    for (const key of ['streamIdleTimeoutMs', 'timeoutMs'] as const) fields.push({ ns: NS_PIAI, path: ['providers', provider, key], current: values[key] })
  }
  for (const field of fields) {
    const key = JSON.stringify([field.ns, ...field.path]), owned = ledger[key]
    let op: SettingsPathOp | undefined
    if (ms !== undefined) {
      ledger[key] = { previous: owned && field.current === owned.written ? owned.previous : typeof field.current === 'number' ? field.current : null, written: ms }
      if (field.current !== ms) op = { op: 'set', path: field.path, value: ms }
    } else if (owned) {
      if (field.current === owned.written) op = owned.previous === null
        ? { op: 'unset', path: field.path }
        : { op: 'set', path: field.path, value: owned.previous }
      delete ledger[key]
    }
    if (op) (operations[field.ns] ??= []).push(op)
  }
  return { ledger, operations }
}

async function applyLlmIdleTimeout(ctx: Context, scope: SettingsScope<ToolsSettings>, seconds: number, isDisposed: () => boolean): Promise<void> {
  const ms = timeoutMsOf(seconds)
  const namespaces = Object.fromEntries([NS_DEEPSEEK, NS_PIAI].flatMap(ns => {
    const value = readSettingsNamespace(ctx, ns)
    return value === undefined ? [] : [[ns, value]]
  }))
  const previous = scope.get().llmTimeoutManaged ?? {}
  const { ledger, operations } = planTimeoutOverrides(namespaces, seconds, previous)
  // Record before applying; clear recovery state only after restoration succeeds.
  const changed = JSON.stringify(ledger) !== JSON.stringify(previous)
  if (ms !== undefined && changed) await scope.update({ llmTimeoutManaged: ledger })
  for (const [ns, ops] of Object.entries(operations)) await mutateSettingsNamespace(ctx, ns, ops)
  if (ms === undefined && changed) await scope.update({ llmTimeoutManaged: ledger })
  if (isDisposed()) return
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
  return Object.entries(pi?.providers ?? {}).some(([id, p]) => parseEffortRoute(id) === undefined && (p.streamIdleTimeoutMs !== ms || p.timeoutMs !== ms))
}

export function installNativeOptimize(ctx: Context, scope: SettingsScope<ToolsSettings>): () => void {
  let disposed = false
  let lastPicker: boolean | undefined
  let lastImageMb: number | undefined
  let lastNoOpen: boolean | undefined
  let lastTimeoutSec: number | undefined
  let chain: Promise<void> = Promise.resolve()
  const enqueue = (op: () => Promise<void>, label: string): void => {
    chain = chain.then(async () => { if (!disposed) await op() }).catch((error: unknown) => { console.warn(`[ypuddin-dsh-tools] ${label}失败:`, error) })
  }
  const sync = (): void => {
    const value = scope.get()
    const picker = value.uiOptimize === true
    if (picker !== lastPicker) {
      lastPicker = picker
      enqueue(() => applyPickerSwap(ctx, picker, () => disposed), '目录选择器组装切换')
    }
    // The image cap is a sub-tweak of 原生功能优化: honor the configured MB only
    // while the feature is on, and drop the override (0) the moment it is off —
    // turning the feature off reverts everything it wrote, picker and cap alike.
    const mb = picker && typeof value.imageMaxMb === 'number' ? value.imageMaxMb : 0
    if (mb !== lastImageMb) {
      lastImageMb = mb
      enqueue(() => applyImageLimit(ctx, mb, () => disposed), '图片上限切换')
    }
    // Same sub-tweak contract for the auto-open suppression.
    const noOpen = picker && value.optNoAutoOpen === true
    if (noOpen !== lastNoOpen) {
      lastNoOpen = noOpen
      enqueue(() => applyAutoOpenSwap(ctx, noOpen, () => disposed), '启动自动开浏览器切换')
    }
    // 模型流空闲超时同为子项:关总开关或填 0 都撤销覆盖(unset 回默认)。
    const timeoutSec = picker && typeof value.llmIdleTimeoutSec === 'number' ? value.llmIdleTimeoutSec : 0
    if (timeoutSec !== lastTimeoutSec) {
      lastTimeoutSec = timeoutSec
      enqueue(() => applyLlmIdleTimeout(ctx, scope, timeoutSec, () => disposed), '模型超时覆盖')
    }
  }
  const unwatch = scope.watch(() => { sync() })
  // 覆盖生效期间用户新添加的 provider 没有章:监听 llm-pi-ai 命名空间提交,
  // 缺章才补写(全部一致时不动笔,天然断掉自触发回环)。
  const unlisten = ctx.on('settings/document-updated', (ns) => {
    if (ns !== NS_PIAI || lastTimeoutSec === undefined || !piAiNeedsStamp(ctx, lastTimeoutSec)) return
    const sec = lastTimeoutSec
    enqueue(() => applyLlmIdleTimeout(ctx, scope, sec, () => disposed), '新 provider 超时补章')
  })
  sync()
  return () => {
    disposed = true
    unwatch()
    unlisten()
    // 禁用/卸载插件时必须恢复全局 fetch dispatcher,否则残留包装会继续留在 DSH 后台进程里。
    void chain.finally(() => applyFetchTimeout(undefined)).catch(() => undefined)
  }
}
