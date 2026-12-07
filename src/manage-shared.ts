/**
 * Shared host plumbing for the three management features — 插件管理
 * (`./plugins.ts`), MCP 管理 (`./mcp.ts`), and Skills 管理 (`./skills.ts`): the
 * profile paths, the patch-document reader, the request-body reader, the
 * trust-tier gate, and a JSON responder. Each feature mounts its own
 * loopback-pinned route and reuses these.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/manage-shared
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { isMap, isSeq, parseDocument } from 'yaml'
import { sampleOwnHostnames } from './hostnames.ts'
import { classifyConfigRequest } from './config-route.ts'

let patchQueue: Promise<void> = Promise.resolve()
// Native saves hold this lock while they reconcile plugins, which can outlast the 2s default.
const PATCH_LOCK_WAIT_MS = 10_000

/**
 * Serialize profile patch mutations: in-process first, then under the same
 * cross-process writer lock as the native config editor
 * (`<profile>/package.json.lock`), so a read-modify-write here cannot
 * interleave with a native settings save and drop its rows. Not reentrant:
 * call {@link writePatch} only inside one of these sections.
 */
export function withPatchLock<T>(operation: () => Promise<T>): Promise<T> {
  const run = patchQueue.then(() => withFileLock(join(profileDir(), 'package.json'), operation, { waitMs: PATCH_LOCK_WAIT_MS }))
  patchQueue = run.then(() => undefined, () => undefined)
  return run
}

/** Replace the watched patch atomically with the native 0600 mode; HMR never sees a truncated document. */
export async function writePatch(text: string): Promise<void> {
  await writeFileAtomic(patchPath(), text, { mode: 0o600 })
}

/** Plugin package root directory (one level above `lib/index.mjs` or `src/manage-shared.ts`). */
export const PLUGIN_ROOT = fileURLToPath(new URL('..', import.meta.url))

let activeProfileDir: string | undefined
let activePatchPath: string | undefined

/** Bind the active DSH profile directory from `ctx.profileContext` (supports web, desktop, and custom profiles). */
export function setActiveProfile(profile?: { dir?: string; patchPath?: string }): void {
  activeProfileDir = typeof profile?.dir === 'string' && profile.dir.length > 0 ? profile.dir : undefined
  activePatchPath = typeof profile?.patchPath === 'string' && profile.patchPath.length > 0 ? profile.patchPath : undefined
}

/** The active profile directory (where the patch file and plugin deps live). */
export function profileDir(): string {
  if (activeProfileDir !== undefined) return activeProfileDir
  const env = process.env.DSH_HOME
  const home = env !== undefined && env.length > 0 ? env : join(homedir(), '.dsh')
  return join(home, 'profiles', 'web')
}

/** Absolute path of this profile's user patch layer (the HMR-watched file). */
export function patchPath(): string {
  return activePatchPath ?? join(profileDir(), 'cordis.patch.yml')
}

/** Parse the patch file into a `yaml` Document whose root is a sequence (created empty when absent/blank). */
export async function readPatch(): Promise<ReturnType<typeof parseDocument>> {
  let text = '[]\n'
  try {
    const raw = await readFile(patchPath(), 'utf8')
    if (raw.trim().length > 0) text = raw
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const doc = parseDocument(text)
  if (doc.errors.length > 0) throw new Error('cordis.patch.yml 解析失败，已停止写入')
  if (!isSeq(doc.contents)) throw new Error('cordis.patch.yml 的根不是列表，已停止写入')
  return doc
}

/** Maintain a marked override without consuming user-authored config rows. */
export function setOwnedConfigOverride(
  doc: ReturnType<typeof parseDocument>, id: string, owner: string,
  override: Record<string, unknown> | undefined,
  legacy: (row: Record<string, unknown>) => boolean,
  defaults: Record<string, unknown> = {},
): boolean {
  const seq = doc.contents
  if (!isSeq(seq)) throw new Error('cordis.patch.yml 的根不是列表')
  const rows = doc.toJS() as Record<string, unknown>[]
  const owned = rows.map((row, i) => {
    const node = seq.items[i]
    return row?.id === id && ((isMap(node) && node.commentBefore?.includes(owner) === true) || legacy(row))
  })
  const inherited = { ...defaults }
  rows.forEach((row, i) => {
    if (!owned[i] && row?.id === id && typeof row.config === 'object' && row.config !== null) Object.assign(inherited, row.config)
  })
  const desired = override === undefined ? undefined : { id, config: { ...inherited, ...override } }
  const mine = rows.filter((_, i) => owned[i])
  if (desired === undefined && mine.length === 0) return false
  if (desired !== undefined && mine.length === 1 && JSON.stringify(mine[0]) === JSON.stringify(desired)) return false
  for (let i = rows.length - 1; i >= 0; i--) if (owned[i]) doc.deleteIn([i])
  if (desired !== undefined) {
    const node = doc.createNode(desired)
    if (isMap(node)) node.commentBefore = ` ${owner}`
    seq.add(node)
  }
  return true
}

/** Largest management PUT body: skill content can be sizeable, unlike a settings patch. */
export const MAX_MANAGE_BODY_BYTES = 512 * 1024

/** Read one request body up to the cap; over-cap rejects. */
export function readBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    req.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > maxBytes) { reject(new Error('body too large')); req.destroy(); return }
      chunks.push(chunk)
    })
    req.on('end', () => { resolve(Buffer.concat(chunks).toString('utf8')) })
    req.on('error', reject)
  })
}

/** Whether a management request is a foreign/rebinding one that must be refused (same gate as the config route). */
export function denied(req: IncomingMessage): boolean {
  return classifyConfigRequest(req, sampleOwnHostnames()) === 'deny'
}

/** Write a JSON response with a status code. */
export function respondJson(res: ServerResponse, status: number, body: object): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}
