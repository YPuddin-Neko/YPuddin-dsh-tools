/**
 * 插件管理 — enable/disable the profile's plugins and install/remove packages.
 *
 * Enable/disable edits the user patch layer (`cordis.patch.yml`, HMR
 * hot-reloaded): a `{ id, disabled }` override row merges last-write-wins over
 * the bundle layers, so it both disables a running plugin and RE-ENABLES one the
 * profile disabled at its base. Crucially the row targets a plugin's LOCAL id
 * (`tool-web`) — the id the patch engine matches — not the runtime display id
 * (`include:tool-web`), which the loader synthesizes by prefixing the parent
 * tree. Only direct children of the root `include` tree are patchable this way;
 * the bare root, the random-id root entries (the directory-picker halves and the
 * hmr watcher), and nested `include:group:leaf` entries are not, so they are not
 * offered as toggles.
 *
 * Install/remove shells out to pnpm in the profile; the note explains a
 * newly-installed package still needs wiring into the profile bundles (or a
 * restart) before it loads. Loopback-pinned, enabled-gated, same tier gate as
 * the config route.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/plugins
 */

import { spawn } from 'node:child_process'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isSeq } from 'yaml'
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsScope } from './settings-compat.ts'
// Activates the webServer Context merge (route registration).
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { ToolsSettings } from './settings.ts'
import { profileDir, readPatch, readBody, denied, respondJson, MAX_MANAGE_BODY_BYTES, withPatchLock, writePatch } from './manage-shared.ts'

/** Web route the browser half manages plugins through. */
export const PLUGINS_ROUTE_PATH = '/ypuddin/plugins'

/** One toggleable plugin as the manager lists it. */
export interface PluginInfo {
  /** local plugin id — the direct `include` child id a patch targets (e.g. `tool-web`, not `include:tool-web`). */
  id: string
  /** package name, e.g. `@deepseek-ai/dsh-web-search`, or the id when the inspector view omits it. */
  name: string
  /** disabled in the composed config (base ∪ bundle ∪ user patch). */
  disabled: boolean
  /** a fiber is mounted (running) right now. */
  loaded: boolean
}

/** Minimal shape of the loader's entry list. */
interface LoaderLike { entries(): Iterable<{ id?: unknown; name?: unknown; options?: { name?: unknown }; disabled?: unknown; fiber?: { state?: number } }> }

/** Runtime id of a direct child of the root `include` tree: exactly one `:`-segment, no nesting. */
const INCLUDE_CHILD = /^include:([A-Za-z0-9_.-]+)$/

/**
 * The toggleable plugins and their live state from the loader — the direct
 * children of the root `include` tree, keyed by LOCAL id (what a patch targets).
 * The bare `include` root, random-id root entries, and nested `include:x:y`
 * entries are not user-patchable and are skipped; so is the toolbox's own host,
 * which must not disable itself.
 * @param ctx - the plugin context.
 * @returns one row per toggleable plugin, id-sorted.
 */
function listPlugins(ctx: Context): PluginInfo[] {
  const loader = (ctx as { loader?: LoaderLike }).loader ?? (ctx.get('loader') as LoaderLike | undefined)
  if (loader?.entries === undefined) return []
  const out: PluginInfo[] = []
  for (const e of loader.entries()) {
    if (typeof e.id !== 'string') continue
    const m = INCLUDE_CHILD.exec(e.id)
    if (m === null) continue
    const localId = m[1]
    if (localId.startsWith('ypuddin')) continue // never let the toolbox disable itself
    out.push({
      id: localId,
      name: typeof e.options?.name === 'string' ? e.options.name : typeof e.name === 'string' ? e.name : localId,
      disabled: e.disabled === true,
      // Cordis retains disposed fibers on disabled entries. ACTIVE is 2 in
      // the supported host (same mapping as native plugin-inventory).
      loaded: e.disabled !== true && e.fiber?.state === 2,
    })
  }
  out.sort((a, b) => a.id.localeCompare(b.id))
  return out
}

/** Valid local plugin id (a direct `include` child): no colons, so it cannot target a nested entry. */
function validLocalId(id: string): boolean {
  return /^[A-Za-z0-9_.-]{1,64}$/.test(id)
}

// The web-app bundle enables these rows only for the desktop profile; an explicit
// `disabled: false` override would switch product telemetry on for web as well.
const DESKTOP_ONLY_TELEMETRY = new Set(['desktop-product-telemetry', 'product-analytics'])

/** Whether a patch row is a bare enable/disable toggle for `id` (only `id` + `disabled`, either value). */
function isToggleRow(row: unknown, id: string): boolean {
  if (typeof row !== 'object' || row === null) return false
  const r = row as Record<string, unknown>
  return r.id === id && 'disabled' in r && !('config' in r) && !('insert' in r) && !('name' in r)
}

/**
 * Enable or disable a plugin by writing an explicit `{ id, disabled }` override
 * row (last-write-wins over the bundle layers, so this both disables a running
 * plugin and re-enables one the profile disabled at its base). Any prior toggle
 * row for `id` is replaced, so the patch carries at most one row per plugin. The
 * patch hot-reloads, so the plugin stops/starts live.
 * @param id - the local plugin id to target (a direct `include` child).
 * @param disabled - true to disable, false to enable.
 */
async function setPluginDisabled(id: string, disabled: boolean): Promise<void> {
  return withPatchLock(async () => {
  if (!validLocalId(id)) throw new Error('插件 id 非法(只能是字母/数字/. _ - ,不含冒号)')
  if (!disabled && DESKTOP_ONLY_TELEMETRY.has(id)) throw new Error('仅桌面版使用的产品分析插件，不能在此启用')
  const doc = await readPatch()
  const seq = doc.contents
  if (!isSeq(seq)) throw new Error('cordis.patch.yml 的根不是列表,无法自动编辑')
  const rows = doc.toJS() as unknown
  if (Array.isArray(rows)) {
    for (let i = rows.length - 1; i >= 0; i--) {
      if (isToggleRow(rows[i], id)) doc.deleteIn([i])
    }
  }
  seq.add(doc.createNode({ id, disabled }))
  await writePatch(doc.toString())
  })
}

/**
 * Run pnpm in the profile directory (for install/remove). Resolves with the
 * tail of the combined output.
 * @param args - pnpm arguments, e.g. `['add', '<pkg>']`.
 * @returns whether it exited 0 and the last few KB of output.
 */
function pnpm(args: readonly string[]): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    const child = spawn('pnpm', [...args], { cwd: profileDir() })
    let out = ''
    child.stdout.on('data', (d: Buffer) => { out += d.toString() })
    child.stderr.on('data', (d: Buffer) => { out += d.toString() })
    child.on('error', (e) => { resolve({ ok: false, output: String(e) }) })
    child.on('close', (code) => { resolve({ ok: code === 0, output: out.slice(-4000) }) })
  })
}

/**
 * Serve the plugins route. GET returns the toggleable plugins. PUT applies one
 * `{ op }`: `disabled` (enable/disable through the hot-reloaded patch) or
 * `install` / `remove` (pnpm in the profile). Local/allowlisted tiers only;
 * answers 404 while the feature is disabled.
 */
async function handlePluginsRoute(
  ctx: Context,
  req: IncomingMessage,
  res: ServerResponse,
  scope: SettingsScope<ToolsSettings>,
): Promise<void> {
  if (scope.get().pluginsEnabled !== true) { respondJson(res, 404, { error: 'plugins disabled' }); return }
  if (denied(req)) { respondJson(res, 403, { error: 'forbidden' }); return }
  try {
    if (req.method === 'GET') { respondJson(res, 200, { plugins: listPlugins(ctx) }); return }
    if (req.method === 'PUT') {
      const b = JSON.parse(await readBody(req, MAX_MANAGE_BODY_BYTES)) as { op?: unknown; id?: unknown; disabled?: unknown; pkg?: unknown }
      if (b.op === 'disabled' && typeof b.id === 'string') await setPluginDisabled(b.id, b.disabled === true)
      else if ((b.op === 'install' || b.op === 'remove') && typeof b.pkg === 'string') {
        const result = await pnpm([b.op === 'install' ? 'add' : 'remove', b.pkg])
        if (!result.ok) { respondJson(res, 400, { error: `pnpm 失败:\n${result.output}` }); return }
        respondJson(res, 200, { plugins: listPlugins(ctx), note: '包已变更;新装的插件可能需要加入 profile 的 bundles 或重启 DSH 才会加载。' })
        return
      }
      else { respondJson(res, 400, { error: 'unknown op' }); return }
      respondJson(res, 200, { plugins: listPlugins(ctx) })
      return
    }
    res.writeHead(405, { allow: 'GET, PUT' })
    res.end()
  } catch (err) {
    respondJson(res, 400, { error: err instanceof Error ? err.message : String(err) })
  }
}

/**
 * Register the plugins route. Mounted inside an `ctx.effect`, whose disposer
 * this returns.
 * @param ctx - plugin context carrying webServer and the loader (for the list).
 * @param scope - the toolbox settings scope (pluginsEnabled gate).
 * @returns the route registration disposer.
 */
export function installPlugins(ctx: Context, scope: SettingsScope<ToolsSettings>): () => void {
  return ctx.webServer.register({
    kind: 'exact',
    path: PLUGINS_ROUTE_PATH,
    handler: (req, res) => handlePluginsRoute(ctx, req, res, scope),
  })
}
