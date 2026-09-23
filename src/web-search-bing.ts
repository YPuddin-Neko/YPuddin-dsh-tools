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
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsScope } from './settings-compat.ts'
import type {} from '@deepseek-ai/dsh-web'
import type { WebSearchProvider, WebSearchRequest, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web'
import type { HeadlessBrowser } from './browser-host.ts'
import { readPatch, withPatchLock, writePatch, setOwnedConfigOverride } from './manage-shared.ts'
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
  if (comment?.includes(PATCH_OWNER)) return true
  // Recognize only the exact legacy row emitted by this feature. Other web
  // overrides belong to the user and must survive enable/disable.
  const config = r.config as Record<string, unknown> | undefined
  return Object.keys(r).length === 2 && config !== undefined
    && Object.keys(config).length === 2 && config.searchProvider === BING_PROVIDER_ID && config.fetchProvider === 'http'
}

/** 把补丁文件带到期望状态(幂等;只增删本功能的行,写后 loader 热重载)。 */
async function applySearchProviderPatch(bing: boolean): Promise<void> {
  return withPatchLock(async () => {
  const doc = await readPatch()
  if (setOwnedConfigOverride(doc, WEB_ROW_ID, PATCH_OWNER,
    bing ? { searchProvider: BING_PROVIDER_ID } : undefined, isBingRow)) await writePatch(doc.toString())
  })
}

/** 结果提取:在 bing.com 结果页里跑,返回 [{url,title,snippet}]。 */
const EXTRACT_JS = `(() => {
  const out = []
  for (const li of document.querySelectorAll('#b_results > li.b_algo')) {
    const a = li.querySelector('h2 a')
    if (!a) continue
    const url = a.href || ''
    const title = (a.innerText || '').trim()
    if (!url || !title) continue
    const cap = li.querySelector('.b_caption p, .b_lineclamp2, .b_lineclamp3, .b_lineclamp4, .b_paractl')
    out.push({ url, title, snippet: cap ? (cap.innerText || '').trim() : '' })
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
  let chain: Promise<void> = Promise.resolve()
  const sync = (): void => {
    const on = scope.get().bingSearchEnabled === true
    if (on === last) return
    last = on
    chain = chain
      .then(() => applySearchProviderPatch(on))
      .catch((error: unknown) => { console.warn('[ypuddin-dsh-tools] 必应搜索补丁写入失败:', error) })
  }
  sync()
  const unwatch = scope.watch(() => { sync() })
  // Provider 一经注册就接管搜索;补丁行只负责把 `web.searchProvider` 指过来。
  const provider = new BingSearchProvider(browser)
  const web = ctx.get('web') as { registerSearchProvider(provider: WebSearchProvider): () => void } | undefined
  if (web === undefined) {
    ctx.logger.warn('[web-search-bing] ctx.get("web") 不可用,必应搜索 provider 无法注册')
  }
  const disposeProvider = web?.registerSearchProvider(provider)
  return () => {
    unwatch()
    disposeProvider?.()
    // 卸载时把 searchProvider 还原回 deepseek-official,免得指向一个不存在的 provider。
    void applySearchProviderPatch(false).catch(() => undefined)
  }
}
