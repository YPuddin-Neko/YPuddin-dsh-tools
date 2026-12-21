/**
 * 主题素材路由 — serves the Stardew theme's art and font from the profile's
 * `theme-assets/` directory. A `prefix` route (`/ypuddin/theme-asset/<rel>`)
 * rather than pet-assets' query-param shape, because the font package's css
 * references its woff2 chunks with relative `url(./files/…)` — path-based
 * URLs let the browser resolve those without any rewriting.
 *
 * Assets live under one subdirectory per theme id (`theme-assets/stardew/…`)
 * and profile overrides take priority over the package. The final retry
 * can explicitly request bundled files when an override is unreadable.
 * Answers 404 while the theme feature is off; same
 * trust-tier gate as every other toolbox route.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/theme-assets
 */

import { readFile } from 'node:fs/promises'
import { join, extname } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsScope } from './settings-compat.ts'
// Activates the webServer Context merge (route registration).
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { ToolsSettings } from './settings.ts'
import { PLUGIN_ROOT, profileDir, denied, respondJson } from './manage-shared.ts'

/** Web route prefix the theme stylesheet loads assets through. */
export const THEME_ASSET_ROUTE_PATH = '/ypuddin/theme-asset'

/** One path segment: filename-safe, no traversal. */
const SEG_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}$/

const TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
}

/** Whether a relative asset path is safe: 1–4 whitelisted segments, no `..`. */
export function validThemeRel(rel: string): boolean {
  if (rel.length === 0 || rel.length > 260 || rel.includes('..')) return false
  const segs = rel.split('/')
  return segs.length <= 4 && segs.every((s) => SEG_RE.test(s))
}

/** Serve one file from `<profile>/theme-assets/` (404 on anything else). */
async function handleThemeAsset(
  req: IncomingMessage,
  res: ServerResponse,
  scope: SettingsScope<ToolsSettings>,
): Promise<void> {
  if (scope.get().themeEnabled !== true) { respondJson(res, 404, { error: 'theme disabled' }); return }
  if (denied(req)) { respondJson(res, 403, { error: 'forbidden' }); return }
  const url = new URL(req.url ?? '/', 'http://local')
  const rel = decodeURIComponent(url.pathname.slice(THEME_ASSET_ROUTE_PATH.length)).replace(/^\/+/, '')
  const type = TYPES[extname(rel).toLowerCase()]
  if (!validThemeRel(rel) || type === undefined) {
    respondJson(res, 400, { error: 'bad asset name' })
    return
  }
  const relParts = rel.split('/')
  const candidates = [join(PLUGIN_ROOT, 'theme-assets', ...relParts)]
  if (!url.searchParams.has('bundled')) candidates.unshift(join(profileDir(), 'theme-assets', ...relParts))
  let data: Buffer | undefined
  for (const file of candidates) {
    try {
      data = await readFile(file)
      break
    } catch { /* try bundled fallback */ }
  }
  if (data === undefined) {
    respondJson(res, 404, { error: 'not found' })
    return
  }
  // A new stylesheet URL alone would still reuse the failed font resource.
  if (rel === 'stardew/font/index.css' && (url.searchParams.has('retry') || url.searchParams.has('bundled'))) {
    const suffix = url.searchParams.has('bundled') ? '?bundled=1' : '?retry=1'
    data = Buffer.from(data.toString().replace(/\.woff2?(?=['")])/g, match => match + suffix))
  }
  // Font chunks are immutable-ish; an hour of cache keeps reloads cheap and
  // a hard reload still bypasses it while iterating on art.
  res.writeHead(200, { 'content-type': type, 'cache-control': 'max-age=3600' })
  res.end(data)
}

/**
 * Register the theme-asset route. Mounted inside an `ctx.effect`, whose
 * disposer this returns.
 * @param ctx - plugin context carrying webServer.
 * @param scope - the toolbox settings scope (themeStardew gate).
 * @returns the route registration disposer.
 */
export function installThemeAssets(ctx: Context, scope: SettingsScope<ToolsSettings>): () => void {
  return ctx.webServer.register({
    kind: 'prefix',
    path: THEME_ASSET_ROUTE_PATH,
    handler: (req, res) => handleThemeAsset(req, res, scope),
  })
}
