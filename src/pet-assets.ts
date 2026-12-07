/**
 * 宠物素材路由 — serves the pet's art from the profile's `pet-assets/`
 * directory, VPet-style: one folder per state, frames inside (optionally split
 * into `start`/`loop`/`end` phase subfolders):
 *
 *   pet-assets/idle/loop/00.png…      ← sequence frames (preferred)
 *   pet-assets/touch/start|loop|end/…
 *   pet-assets/rig2.json, idle2-*.png ← legacy layered rigs (fallback)
 *
 * `?manifest=1` scans the directory into `{ fps, states }` so the widget knows
 * what exists; `?name=<rel>` serves one file. Swapping art is "drop files in
 * the folder + hard reload", never a plugin rebuild. Names are whitelisted per
 * segment (no `..`, ≤3 segments) and resolve only inside the directory.
 * Answers 404 while the pet is disabled; same trust-tier gate as every other
 * toolbox route.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/pet-assets
 */

import { readFile, readdir } from 'node:fs/promises'
import { join, extname } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsScope } from './settings-compat.ts'
// Activates the webServer Context merge (route registration).
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { ToolsSettings } from './settings.ts'
import { PLUGIN_ROOT, profileDir, denied, respondJson } from './manage-shared.ts'

/** Web route the pet widget fetches art through. */
export const PET_ASSET_ROUTE_PATH = '/ypuddin/pet-asset'

/** One path segment: filename-safe, no traversal. */
const SEG_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}$/

const TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.apng': 'image/apng',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.json': 'application/json',
}

/** Frame extensions listed by the manifest scan. */
const FRAME_EXT = new Set(['.png', '.apng', '.gif', '.webp'])

/** Asset roots in priority order: user profile override first, then bundled plugin assets. */
function assetRoots(): string[] {
  return [join(profileDir(), 'pet-assets'), join(PLUGIN_ROOT, 'pet-assets')]
}

/** Whether a relative asset path is safe: 1–3 whitelisted segments, no `..`. */
function validRel(rel: string): boolean {
  if (rel.length === 0 || rel.length > 260 || rel.includes('..')) return false
  const segs = rel.split('/')
  return segs.length <= 3 && segs.every((s) => SEG_RE.test(s))
}

/** Natural sort (frame `2` before `10`). */
function naturalSort(names: string[]): string[] {
  return names.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
}

/** Frame files directly inside a directory, naturally sorted (missing dir = empty). */
async function frameFiles(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    return naturalSort(entries
      .filter((e) => e.isFile() && FRAME_EXT.has(extname(e.name).toLowerCase()) && SEG_RE.test(e.name))
      .map((e) => e.name))
  } catch {
    return []
  }
}

/** One state's phases as the manifest reports them (paths relative to the asset root). */
interface StatePhases { start: string[]; loop: string[]; end: string[] }

/**
 * Scan the asset root into the manifest: every state folder's frames, phase
 * subfolders honored, bare files in the state folder counted as `loop`.
 * `anim.json` at the root may carry `{ "fps": N }`.
 */
async function scanManifest(root: string): Promise<{ fps: number; states: Record<string, StatePhases> }> {
  let fps = 8
  try {
    const conf = JSON.parse(await readFile(join(root, 'anim.json'), 'utf8')) as { fps?: unknown }
    if (typeof conf.fps === 'number' && conf.fps >= 2 && conf.fps <= 30) fps = conf.fps
  } catch { /* no anim.json: default fps */ }
  const states: Record<string, StatePhases> = {}
  let dirs: string[] = []
  try {
    dirs = (await readdir(root, { withFileTypes: true }))
      .filter((e) => e.isDirectory() && SEG_RE.test(e.name))
      .map((e) => e.name)
  } catch { /* no asset root yet: empty manifest */ }
  for (const state of dirs) {
    const phases: StatePhases = { start: [], loop: [], end: [] }
    for (const phase of ['start', 'loop', 'end'] as const) {
      phases[phase] = (await frameFiles(join(root, state, phase))).map((f) => `${state}/${phase}/${f}`)
    }
    // Bare frames directly in the state folder count as the loop.
    if (phases.loop.length === 0) {
      phases.loop = (await frameFiles(join(root, state))).map((f) => `${state}/${f}`)
    }
    if (phases.start.length + phases.loop.length + phases.end.length > 0) states[state] = phases
  }
  return { fps, states }
}

async function buildManifest(): Promise<{ fps: number; states: Record<string, StatePhases> }> {
  for (const root of assetRoots()) {
    const manifest = await scanManifest(root)
    if (Object.keys(manifest.states).length > 0) return manifest
  }
  return { fps: 8, states: {} }
}

/** Serve the manifest or one asset from `<profile>/pet-assets/` or bundled `pet-assets/` (404 on anything else). */
async function handlePetAsset(
  req: IncomingMessage,
  res: ServerResponse,
  scope: SettingsScope<ToolsSettings>,
): Promise<void> {
  if (scope.get().petEnabled !== true) { respondJson(res, 404, { error: 'pet disabled' }); return }
  if (denied(req)) { respondJson(res, 403, { error: 'forbidden' }); return }
  const url = new URL(req.url ?? '/', 'http://local')
  if (url.searchParams.get('manifest') === '1') {
    respondJson(res, 200, await buildManifest())
    return
  }
  const name = url.searchParams.get('name') ?? ''
  const type = TYPES[extname(name).toLowerCase()]
  if (!validRel(name) || type === undefined) {
    respondJson(res, 400, { error: 'bad asset name' })
    return
  }
  const relParts = name.split('/')
  let data: Buffer | undefined
  for (const root of assetRoots()) {
    try {
      data = await readFile(join(root, ...relParts))
      break
    } catch { /* try bundled fallback */ }
  }
  if (data === undefined) {
    respondJson(res, 404, { error: 'not found' })
    return
  }
  res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' })
  res.end(data)
}

/**
 * Register the pet-asset route. Mounted inside an `ctx.effect`, whose disposer
 * this returns.
 * @param ctx - plugin context carrying webServer.
 * @param scope - the toolbox settings scope (petEnabled gate).
 * @returns the route registration disposer.
 */
export function installPetAssets(ctx: Context, scope: SettingsScope<ToolsSettings>): () => void {
  return ctx.webServer.register({
    kind: 'exact',
    path: PET_ASSET_ROUTE_PATH,
    handler: (req, res) => handlePetAsset(req, res, scope),
  })
}
