/**
 * Skills 管理 — add and remove skills in the two user-level skill roots that
 * DSH's `skill-filesystem` provider discovers:
 *   • `$DSH_AGENTS_HOME/skills` (default `~/.agents/skills`) — `user-agents`
 *   • `$DSH_HOME/skills`        (default `~/.dsh/skills`)    — `user-dsh`
 *
 * Both roots are scanned, and each entry carries its source so the client can
 * display and target the correct directory. Names are validated so they cannot
 * escape either root. Loopback-pinned, enabled-gated, same tier gate as the
 * config route.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/skills
 */

import { readdir, rm, mkdir, writeFile, rename, mkdtemp } from 'node:fs/promises'
import { join, dirname, resolve, isAbsolute, sep } from 'node:path'
import { homedir } from 'node:os'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsScope } from './settings-compat.ts'
// Activates the webServer Context merge (route registration).
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { ToolsSettings } from './settings.ts'
import { readBody, denied, respondJson } from './manage-shared.ts'

/** Web route the browser half manages skills through. */
export const SKILLS_ROUTE_PATH = '/ypuddin/skills'

/** Largest skills PUT body: a bundle upload (SKILL.md + resource files, base64) is far larger than a settings patch. */
const MAX_SKILL_BODY_BYTES = 16 * 1024 * 1024

// ---------------------------------------------------------------------------
// Multi-root support — DSH skill-filesystem discovers both user-level roots.
// ---------------------------------------------------------------------------

/** The two user-level skill root identifiers. */
type SkillRootId = 'agents' | 'dsh'

/** A skill entry with its source root. */
export interface SkillEntry { name: string; root: SkillRootId }

/** Resolve the absolute path for a skill root. */
function rootPath(id: SkillRootId): string {
  if (id === 'dsh') {
    const home = process.env.DSH_HOME
    return join(home !== undefined && home.length > 0 ? home : join(homedir(), '.dsh'), 'skills')
  }
  const home = process.env.DSH_AGENTS_HOME
  return join(home !== undefined && home.length > 0 ? home : join(homedir(), '.agents'), 'skills')
}

/** Coerce an unknown body field to a valid root id, defaulting to `agents`. */
function validRoot(v: unknown): SkillRootId {
  return v === 'dsh' ? 'dsh' : 'agents'
}

/** The skill entries across both user roots (flat `.md` files and bundle directories). */
async function listSkills(): Promise<SkillEntry[]> {
  const out: SkillEntry[] = []
  for (const id of ['agents', 'dsh'] as const) {
    try {
      const entries = await readdir(rootPath(id))
      for (const n of entries) {
        if (!n.startsWith('.')) out.push({ name: n, root: id })
      }
    } catch { /* root may not exist */ }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.root.localeCompare(b.root))
}

/** A filename-safe skill name that cannot escape the skill root. */
function validSkillName(name: string): boolean {
  return /^[A-Za-z0-9_.-]{1,80}$/.test(name) && name !== '.' && !name.includes('..')
}

/** Write a flat markdown skill into the specified root (the provider picks it up live). */
async function addSkill(name: string, content: string, root: SkillRootId = 'agents'): Promise<void> {
  if (!validSkillName(name)) throw new Error('skill 名只能是字母/数字/. _ - ,且不含 ..')
  const dir = rootPath(root)
  await mkdir(dir, { recursive: true })
  const file = name.endsWith('.md') ? name : `${name}.md`
  await writeFile(join(dir, file), content, 'utf8')
}

/** Remove a skill (flat file or bundle directory) from the specified root. */
async function deleteSkill(name: string, root: SkillRootId): Promise<void> {
  if (!validSkillName(name)) throw new Error('非法 skill 名')
  const base = resolve(rootPath(root))
  const target = resolve(base, name)
  if (target === base || !target.startsWith(base + sep)) throw new Error('非法 skill 路径')
  await rm(target, { recursive: true, force: true })
}

/** One file in an uploaded skill bundle: a path relative to the bundle root plus its bytes (base64). */
interface BundleFile { path: string; dataB64: string }

/** Whether a bundle-relative path is safe: relative, no `.`/`..` segments, filename-safe, bounded. */
function validBundlePath(p: string): boolean {
  if (p.length === 0 || p.length > 400 || isAbsolute(p)) return false
  return p.split('/').every((s) => s.length > 0 && s !== '.' && s !== '..' && /^[A-Za-z0-9_.\- ]+$/.test(s))
}

/**
 * Write an uploaded skill bundle as the directory `<root>/<name>/…`. Every
 * file's resolved path is checked to stay inside the bundle dir (no traversal),
 * and the bundle must carry a top-level `SKILL.md` or the skill provider would
 * ignore it. Replaces any existing bundle of the same name.
 * @param name - the bundle directory name.
 * @param files - the bundle's files, paths relative to the bundle root.
 * @param root - which skill root to write into.
 */
async function addBundle(name: string, files: BundleFile[], root: SkillRootId = 'agents'): Promise<void> {
  if (!validSkillName(name)) throw new Error('skill 名只能是字母/数字/. _ - ,且不含 ..')
  if (files.length === 0) throw new Error('bundle 为空')
  if (!files.some((f) => f.path === 'SKILL.md')) throw new Error('bundle 根目录必须有 SKILL.md')
  const bundleDir = join(rootPath(root), name)
  for (const f of files) {
    if (!validBundlePath(f.path)) throw new Error(`非法 bundle 路径:${f.path}`)
    const dest = resolve(bundleDir, f.path)
    if (dest !== bundleDir && !dest.startsWith(bundleDir + sep)) throw new Error(`路径越界:${f.path}`)
  }
  await mkdir(rootPath(root), { recursive: true })
  const staging = await mkdtemp(join(rootPath(root), '.yp-skill-'))
  const next = join(staging, 'next'), backup = join(staging, 'previous')
  let backedUp = false
  try {
    await mkdir(next)
    for (const f of files) {
      const dest = resolve(next, f.path)
      await mkdir(dirname(dest), { recursive: true })
      await writeFile(dest, Buffer.from(f.dataB64, 'base64'))
    }
    try { await rename(bundleDir, backup); backedUp = true } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    try { await rename(next, bundleDir) } catch (error) {
      if (backedUp) { await rename(backup, bundleDir); backedUp = false }
      throw error
    }
    backedUp = false
  } finally {
    // If rollback itself fails, retain the previous bundle for recovery.
    if (!backedUp) await rm(staging, { recursive: true, force: true })
  }
}

/** Whether an unknown value is a well-formed bundle file list. */
function isBundleFiles(v: unknown): v is BundleFile[] {
  return Array.isArray(v) && v.every((f) => typeof f === 'object' && f !== null
    && typeof (f as BundleFile).path === 'string' && typeof (f as BundleFile).dataB64 === 'string')
}

/**
 * Serve the skills route. GET returns the skill entries from both roots. PUT
 * applies one `{ op }`: `add` (write a flat markdown skill), `addBundle` (write
 * a directory bundle with resources), or `delete`. Each operation accepts an
 * optional `root` field (`'agents'` | `'dsh'`). Local/allowlisted tiers only;
 * answers 404 while the feature is disabled.
 */
async function handleSkillsRoute(
  req: IncomingMessage,
  res: ServerResponse,
  scope: SettingsScope<ToolsSettings>,
): Promise<void> {
  if (scope.get().skillsEnabled !== true) { respondJson(res, 404, { error: 'skills disabled' }); return }
  if (denied(req)) { respondJson(res, 403, { error: 'forbidden' }); return }
  try {
    if (req.method === 'GET') { respondJson(res, 200, { skills: await listSkills() }); return }
    if (req.method === 'PUT') {
      const b = JSON.parse(await readBody(req, MAX_SKILL_BODY_BYTES)) as { op?: unknown; name?: unknown; content?: unknown; files?: unknown; root?: unknown }
      if (b.op === 'add' && typeof b.name === 'string') await addSkill(b.name, typeof b.content === 'string' ? b.content : '', validRoot(b.root))
      else if (b.op === 'addBundle' && typeof b.name === 'string' && isBundleFiles(b.files)) await addBundle(b.name, b.files, validRoot(b.root))
      else if (b.op === 'delete' && typeof b.name === 'string') await deleteSkill(b.name, validRoot(b.root))
      else { respondJson(res, 400, { error: 'unknown op' }); return }
      respondJson(res, 200, { skills: await listSkills() })
      return
    }
    res.writeHead(405, { allow: 'GET, PUT' })
    res.end()
  } catch (err) {
    respondJson(res, 400, { error: err instanceof Error ? err.message : String(err) })
  }
}

/**
 * Register the skills route. Mounted inside an `ctx.effect`, whose disposer this
 * returns.
 * @param ctx - plugin context carrying webServer.
 * @param scope - the toolbox settings scope (skillsEnabled gate).
 * @returns the route registration disposer.
 */
export function installSkills(ctx: Context, scope: SettingsScope<ToolsSettings>): () => void {
  return ctx.webServer.register({
    kind: 'exact',
    path: SKILLS_ROUTE_PATH,
    handler: (req, res) => handleSkillsRoute(req, res, scope),
  })
}
