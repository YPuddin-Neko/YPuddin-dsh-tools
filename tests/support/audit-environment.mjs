import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
export const auditPurpose = 'ypuddin-dsh-tools-isolated-audit-v1'
export const auditOrigin = 'http://127.0.0.1:3197'
export const markerName = '.yp-dsh-audit.json'
const within = (root, path) => { const rel = relative(root, path); return rel === '' || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel)) }

/** Resolve existing ancestors too, so a symlink cannot disguise a production path. */
export function canonicalPath(input) {
  const path = resolve(input)
  if (existsSync(path)) return realpathSync(path)
  return join(canonicalPath(dirname(path)), basename(path))
}

export function newAuditRoot(input) {
  if (!input) throw new Error('Pass a new audit-* directory explicitly')
  const root = canonicalPath(input)
  if (!/^audit-[\w.-]+$/.test(basename(root))) throw new Error('Dedicated audit-* directory required')
  for (const directory of [join(homedir(), '.dsh'), join(homedir(), '.agents'), process.env.DSH_HOME, process.env.DSH_AGENTS_HOME].filter(Boolean)) {
    if (within(canonicalPath(directory), root)) throw new Error('Audit root cannot be inside an existing runtime home')
  }
  if (existsSync(root)) throw new Error('Refusing to overwrite an existing audit directory')
  return root
}

export function requireAuditEnvironment(input = process.env.YP_DSH_AUDIT_ROOT) {
  if (!input) throw new Error('Set YP_DSH_AUDIT_ROOT to a directory created by setup-audit.mjs')
  const root = canonicalPath(input)
  const marker = JSON.parse(readFileSync(join(root, markerName), 'utf8'))
  if (marker.purpose !== auditPurpose || marker.root !== root || marker.origin !== auditOrigin) throw new Error('Invalid isolated audit marker')
  for (const [key, suffix] of Object.entries({ home: 'home', agents: 'agents', workspace: 'workspace' })) {
    if (marker[key] !== join(root, suffix) || canonicalPath(marker[key]) !== marker[key]) throw new Error('Audit runtime path has moved or points outside its root')
  }
  return marker
}
