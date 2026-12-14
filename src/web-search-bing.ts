/**
 * 必应网页搜索后端(`web-search-bing`)— 用工作台那台无头 Chrome 开 bing.com 搜索,
 * 替代 DSH 默认的 DeepSeek 付费搜索。
 *
 * 通过浏览器搜索页面获取结果，不依赖付费 API。
 * 浏览器 profile 位于 `$DSH_HOME/ypuddin-browser`，登录态长期保留。
 * 本插件不验证或承诺 Microsoft Rewards 积分到账。
 *
 * 结果从 `#b_results > li.b_algo` 解析(标题/链接/摘要)。`web.searchProvider` 经
 * cordis.patch.yml 的 `web` 行整键覆盖切换(补丁语义同 sub-tune),关掉功能就还原
 * 先前的用户配置或宿主默认值。
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/web-search-bing
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { isMap, isSeq, parseDocument } from 'yaml'
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsScope } from './settings-compat.ts'
import { afterConfigChange, readSettingsNamespace } from './settings-compat.ts'
import type {} from '@deepseek-ai/dsh-config-editor'
import type {} from '@deepseek-ai/dsh-web'
import type { WebSearchProvider, WebSearchRequest, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web'
import type { HeadlessBrowser } from './browser-host.ts'
import { patchPath, profileDir, readPatch, withPatchLock, writePatch, setOwnedConfigOverride } from './manage-shared.ts'
import type { ToolsSettings } from './settings.ts'

/** Provider 注册 id;`web.searchProvider` 指到它即选中必应。 */
export const BING_PROVIDER_ID = 'bing'
/** 结果摘要截断(模型上下文保护)。 */
const SNIPPET_MAX = 600
/** 连续两次搜索的最小间隔(真人节奏,别让必应弹"异常访问")。 */
const MIN_INTERVAL_MS = 1200
/** 结果渲染等待:每 400ms 探一次,最多 ~10s。 */
const WAIT_POLL_MS = 400
const WAIT_MAX_MS = 10_000

/** web 行在 dsh-base 组合里的 id。 */
const WEB_ROW_ID = 'web'
const PATCH_OWNER = 'ypuddin-dsh-tools: bing provider override'

/** 是否为本功能写的覆盖行:同 id、无 name、无 insert 的纯 config 覆盖。 */
function isBingRow(row: unknown, comment?: string | null): boolean {
  if (typeof row !== 'object' || row === null) return false
  const r = row as Record<string, unknown>
  if (r.id !== WEB_ROW_ID || 'name' in r || 'insert' in r) return false
  if (comment?.includes(PATCH_OWNER)) return (r.config as { searchProvider?: unknown } | undefined)?.searchProvider === BING_PROVIDER_ID
  // Recognize only the exact legacy row emitted by this feature. Other web
  // overrides belong to the user and must survive enable/disable.
  const config = r.config as Record<string, unknown> | undefined
  return Object.keys(r).length === 2 && config !== undefined
    && Object.keys(config).length === 2 && config.searchProvider === BING_PROVIDER_ID && config.fetchProvider === 'http'
}

/** Maintain the owned search override while preserving native edits and the fetch provider. */
export function reconcileBingPatch(doc: ReturnType<typeof parseDocument>, bing: boolean, base: Record<string, unknown>): boolean {
  const seq = doc.contents
  if (!isSeq(seq)) throw new Error('cordis.patch.yml 的根不是列表')
  let changed = false
  for (const node of seq.items) {
    if (!isMap(node) || node.get('id') !== WEB_ROW_ID || !node.commentBefore?.includes(PATCH_OWNER)) continue
    const config = node.get('config')
    if (isMap(config) && config.get('searchProvider') !== BING_PROVIDER_ID) {
      node.commentBefore = node.commentBefore.replace(PATCH_OWNER, '').trim() || undefined
      changed = true
    }
  }
  const rows = doc.toJS() as Record<string, unknown>[]
  const owned = rows.map((row, i) => isBingRow(row, isMap(seq.items[i]) ? seq.items[i].commentBefore : undefined))
  const inherited = { ...base }
  rows.forEach((row, i) => { if (!owned[i] && row.id === WEB_ROW_ID && typeof row.config === 'object') Object.assign(inherited, row.config) })
  const edited: Record<string, unknown> = {}
  rows.forEach((row, i) => {
    if (!owned[i] || row.config === null || typeof row.config !== 'object') return
    for (const [key, value] of Object.entries(row.config)) if (key !== 'searchProvider' && !isDeepStrictEqual(value, inherited[key])) edited[key] = value
  })
  if (Object.keys(edited).length > 0) { doc.add({ id: WEB_ROW_ID, config: { ...inherited, ...edited } }); changed = true }
  return setOwnedConfigOverride(doc, WEB_ROW_ID, PATCH_OWNER,
    bing ? { searchProvider: BING_PROVIDER_ID } : undefined, isBingRow, base) || changed
}

async function applySearchProviderPatch(
  ctx: Context,
  bing: boolean,
  active?: () => boolean,
  setReconciling?: (value: boolean) => void,
): Promise<void> {
  const base = readSettingsNamespace(ctx, WEB_ROW_ID, 'base') ?? { fetchProvider: 'http' }
  // Fast read-only pre-check: avoid contending on package.json.lock during
  // PluginManager.setBundleEnabled / HMR boot when cordis.patch.yml already matches.
  try {
    if (!reconcileBingPatch(await readPatch(), bing, base)) return
  } catch { /* fall through to locked write path */ }
  let wrote = false
  await afterConfigChange(async () => {
    if (active?.() !== true) return
    await withPatchLock(async () => {
      if (active?.() !== true) return
      const doc = await readPatch()
      if (reconcileBingPatch(doc, bing, base)) {
        await writePatch(doc.toString())
        wrote = true
      }
    })
  }, ctx)
  if (!wrote || active?.() !== true) return
  // Reconcile through the native editor rather than waiting for its file watcher.
  // Returning the current config keeps user edits and the restored layer intact.
  const editor = ctx.get('configEditor')
  const entry = editor?.entries().find(row => row.options.id === WEB_ROW_ID)
  if (editor !== undefined && entry !== undefined) await afterConfigChange(async () => {
    if (!active()) return
    setReconciling?.(true)
    try { await editor.edit(entry, current => current) }
    finally { setReconciling?.(false) }
  }, ctx)
}

/** 结果提取:在 bing.com 结果页里跑,返回 [{url,title,snippet}]。
 *  用 textContent 而不是 innerText:必应风控会给 li.b_algo 上 visibility:hidden
 *  (布局还在、innerText 返回空),textContent 不受可见性影响。2026-09 实测。 */
const EXTRACT_JS = `(() => {
  const out = []
  for (const li of document.querySelectorAll('#b_results > li.b_algo')) {
    const a = li.querySelector('h2 a')
    if (!a) continue
    const url = a.href || ''
    const title = (a.textContent || '').trim()
    if (!url || !title) continue
    const cap = li.querySelector('.b_caption p, .b_lineclamp2, .b_lineclamp3, .b_lineclamp4, .b_paractl')
    out.push({ url, title, snippet: cap ? (cap.textContent || '').trim() : '' })
  }
  return JSON.stringify(out)
})()`

/** 真人校验/同意页探测(出现时给一句明确的引导,不把"没结果"当"搜不到")。 */
const STATE_JS = `(() => JSON.stringify({
  ready: document.readyState,
  results: document.querySelectorAll('#b_results > li.b_algo').length,
  hasResults: !!document.querySelector('#b_results'),
  captcha: !!(document.querySelector('#b_captcha, .b_captcha, iframe[src*="captcha"], #captcha')),
  consent: !!(document.querySelector('#bnp_consent_link, .bnp_btn_accept, #consent')),
  url: location.href
}))()`

/** 必应结果链接是 `https://www.bing.com/ck/a?...&u=a1<base64url>` 的跳转包装;
 *  解开成真实 URL(base64url 段里还套着一层 percent-encoding)。解不开就保留原样。 */
function unwrapBingUrl(url: string): string {
  try {
    const u = new URL(url)
    if (!u.hostname.endsWith('.bing.com') || !u.pathname.startsWith('/ck/')) return url
    const wrapped = u.searchParams.get('u')
    if (wrapped === null || !wrapped.startsWith('a1')) return url
    const b64 = wrapped.slice(2).replace(/-/g, '+').replace(/_/g, '/')
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4)
    const decoded = Buffer.from(padded, 'base64').toString('utf8')
    return decoded.startsWith('http') ? decodeURIComponent(decoded) : url
  } catch {
    return url
  }
}

/**
 * 必应搜索 provider:每次搜索开一个静默标签页,导航到 bing.com/search,等结果渲染,
 * 提取后关页。间隔节奏和真人 UA + 非 webdriver 的指纹(浏览器基建本来就做)一起,
 * 把"异常访问"概率压低。
 */
export class BingSearchProvider implements WebSearchProvider {
  readonly id = BING_PROVIDER_ID
  readonly title = 'Bing（无头浏览器）'
  readonly description = {
    en: 'Search bing.com through the workbench headless Chromium profile without a paid search API.',
    zh: '通过工作台无头 Chrome 打开 bing.com 搜索，不依赖付费搜索 API。',
  }
  private lastSearchAt = 0

  constructor(private readonly browser: HeadlessBrowser) {}

  available(): boolean {
    return true
  }

  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    if (signal?.aborted) throw new Error('必应搜索已取消')
    const gap = MIN_INTERVAL_MS - (Date.now() - this.lastSearchAt)
    if (gap > 0) await new Promise(r => setTimeout(r, gap))
    this.lastSearchAt = Date.now()
    if (signal?.aborted) throw new Error('必应搜索已取消')

    const maxResults = request.maxResults ?? 10
    const tab = await this.browser.newTab('about:blank')
    try {
      const url = `https://www.bing.com/search?q=${encodeURIComponent(request.query)}&count=${String(maxResults + 8)}&setlang=zh-Hans`
      await this.browser.navigate(tab.id, url)
      // 等结果渲染:bing.com/search 服务端直出,但无头下要等 JS 把结果区填上。
      let parsed: { results?: number; captcha?: boolean; consent?: boolean } = {}
      const deadline = Date.now() + WAIT_MAX_MS
      while (Date.now() < deadline) {
        if (signal?.aborted) throw new Error('必应搜索已取消')
        const raw = await this.browser.evaluate(tab.id, STATE_JS).catch(() => undefined)
        if (typeof raw === 'string') {
          try { parsed = JSON.parse(raw) as typeof parsed } catch { /* 解析失败按未就绪继续等 */ }
        }
        if ((parsed.results ?? 0) > 0 || parsed.captcha === true) break
        await new Promise(r => setTimeout(r, WAIT_POLL_MS))
      }
      if (parsed.captcha === true) {
        throw new Error('必应弹出了真人验证(异常访问拦截)。请在「工作台 → 浏览器」里手动过一次验证,之后搜索会恢复。')
      }
      const rawItems = await this.browser.evaluate(tab.id, EXTRACT_JS).catch(() => undefined)
      let items: WebSearchSource[] = typeof rawItems === 'string'
        ? (JSON.parse(rawItems) as { url: string; title: string; snippet: string }[])
            .map(item => ({
              url: unwrapBingUrl(item.url),
              title: item.title,
              ...(item.snippet.length > 0 ? { snippet: item.snippet.slice(0, SNIPPET_MAX) } : {}),
            }))
        : []
      // 必应结果区偶发渲染不到位(约三成):同一选择器换个时刻又正常。reload 重试一次
      // 再判空,把"没渲染"和"真没结果"分开。
      if (items.length === 0) {
        await this.browser.reload(tab.id).catch(() => undefined)
        const retryDeadline = Date.now() + WAIT_MAX_MS
        while (Date.now() < retryDeadline) {
          if (signal?.aborted) throw new Error('必应搜索已取消')
          const probe = await this.browser.evaluate(tab.id, STATE_JS).catch(() => undefined)
          const state = typeof probe === 'string' ? (JSON.parse(probe) as { results?: number }) : {}
          if ((state.results ?? 0) > 0) break
          await new Promise(r => setTimeout(r, WAIT_POLL_MS))
        }
        const retryRaw = await this.browser.evaluate(tab.id, EXTRACT_JS).catch(() => undefined)
        items = typeof retryRaw === 'string'
          ? (JSON.parse(retryRaw) as { url: string; title: string; snippet: string }[])
              .map(item => ({
                url: unwrapBingUrl(item.url),
                title: item.title,
                ...(item.snippet.length > 0 ? { snippet: item.snippet.slice(0, SNIPPET_MAX) } : {}),
              }))
          : []
      }
      if (items.length === 0) {
        const raw = await this.browser.evaluate(tab.id, STATE_JS).catch(() => undefined)
        const state = typeof raw === 'string' ? JSON.parse(raw) as { hasResults?: boolean; captcha?: boolean } : undefined
        if (state?.captcha === true) throw new Error('必应需要真人验证，请在「工作台 → 浏览器」打开 bing.com 完成验证后重试。')
        // A partial document, network error or blocked page is not evidence
        // that the query has no results. Do not silently tell the model so.
        if (state?.hasResults !== true) throw new Error('必应未加载出搜索结果页面，请检查工作台浏览器的网络或验证提示后重试。')
      }
      const sources = items.slice(0, maxResults)
      return { sources, truncated: items.length > maxResults }
    } finally {
      await this.browser.closeTab(tab.id).catch(() => undefined)
    }
  }
}

/** 安装:开关开着就注册 provider + 把 `web.searchProvider` 指到必应;关掉就还原。 */
export function installWebSearchBing(ctx: Context, scope: SettingsScope<ToolsSettings>, browser: HeadlessBrowser): () => void {
  let last: boolean | undefined
  let disposed = false
  let reconciling = false
  let chain: Promise<void> = Promise.resolve()
  const sync = (): void => {
    const on = scope.get().bingSearchEnabled === true
    if (disposed || reconciling || ctx.get('web') === undefined) return
    if (on === last) return
    last = on
    chain = chain
      .then(async () => { if (!disposed) await applySearchProviderPatch(ctx, on, () => !disposed, v => { reconciling = v }) })
      .catch((error: unknown) => { last = undefined; console.warn('[ypuddin-dsh-tools] 必应搜索补丁写入失败:', error) })
  }
  sync()
  const unwatch = scope.watch(() => { sync() })
  // Keep provider registration bound to the current service instance.
  const provider = new BingSearchProvider(browser)
  const fiber = ctx.inject(['web'], (child) => {
    const web = child.get('web') as { registerSearchProvider(provider: WebSearchProvider): () => void } | undefined
    if (web === undefined) {
      child.logger.warn('[web-search-bing] web 服务解析为空,必应搜索 provider 无法注册')
      return
    }
    const unregister = web.registerSearchProvider(provider)
    // Skip re-syncing when this `web` reload was triggered by our own configEditor.edit()
    // call (which still holds package.json.lock and would self-deadlock for 10s).
    if (!reconciling) {
      last = undefined
      sync()
    }
    return unregister
  })
  return async () => {
    disposed = true
    unwatch()
    // Disposal can run inside PluginManager.setBundleEnabled/removeBundle while it
    // holds `package.json.lock`. Awaiting `withPatchLock` here would self-deadlock
    // for 10s. Skip entirely when no Bing override exists, and defer cleanup past
    // the active lock using captured profile paths when one does exist.
    const base = readSettingsNamespace(ctx, WEB_ROW_ID, 'base') ?? { fetchProvider: 'http' }
    const capturedDir = profileDir()
    const capturedPatch = patchPath()
    let needsCleanup = false
    try {
      needsCleanup = reconcileBingPatch(await readPatch(), false, base)
    } catch {
      needsCleanup = false
    }
    if (needsCleanup) {
      const timer = setTimeout(() => {
        void withFileLock(join(capturedDir, 'package.json'), async () => {
          const raw = await readFile(capturedPatch, 'utf8').catch(() => '[]\n')
          const doc = parseDocument(raw.trim().length > 0 ? raw : '[]\n')
          if (doc.errors.length === 0 && isSeq(doc.contents) && reconcileBingPatch(doc, false, base)) {
            await writeFileAtomic(capturedPatch, doc.toString(), { mode: 0o600 })
          }
        }, { waitMs: 10_000 }).catch(() => undefined)
      }, 50)
      timer.unref?.()
    }
    await fiber.dispose()
  }
}
