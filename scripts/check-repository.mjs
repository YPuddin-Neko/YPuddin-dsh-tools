import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
const at = args.indexOf('--root')
const root = at < 0 ? resolve(dirname(fileURLToPath(import.meta.url)), '..') : resolve(args[at + 1])
const violations = []
const add = (path, reason) => { if (!violations.some(v => v.path === path && v.reason === reason)) violations.push({ path, reason }) }
function run(command, argv, input, allowed = [0]) {
  const result = spawnSync(command, argv, { cwd: root, input, maxBuffer: 128 * 1024 * 1024 })
  if (result.error || !allowed.includes(result.status)) throw new Error(`${command} failed: ${result.error?.message ?? result.stderr.toString().trim()}`)
  return result.stdout
}
const git = (argv, input, allowed) => run('git', argv, input, allowed)
const split = buffer => buffer.toString().split('\0').filter(Boolean)
const staged = split(git(['ls-files', '--stage', '-z'])).map(line => {
  const tab = line.indexOf('\t'), [mode, oid, stage] = line.slice(0, tab).split(' ')
  return { mode, oid, stage, path: line.slice(tab + 1) }
})
const candidates = [...new Set([...staged.map(entry => entry.path), ...split(git(['ls-files', '--others', '--exclude-standard', '-z']))])]
if (candidates.length) {
  for (const path of split(git(['check-ignore', '--no-index', '-z', '--stdin'], candidates.join('\0') + '\0', [0, 1]))) add(path, 'ignored file is tracked')
}
// A custom DSH_HOME may have any name. Recognize its actual storage/profile layout.
const runtimeRoots = candidates.flatMap(path => {
  for (const suffix of ['storages/workspace.json', 'profiles/web/cordis.yml']) {
    if (path.endsWith(suffix)) return [path.slice(0, -suffix.length)]
  }
  return []
})
for (const path of candidates) if (runtimeRoots.some(prefix => path.startsWith(prefix))) add(path, 'inside a DSH runtime home')

const patterns = [
  ['private key', /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{25,}|github_pat_[A-Za-z0-9_]{30,})\b/],
  ['API token', /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/],
  ['browser auth URL', /https?:\/\/[^\s'"<>]+\?token=[A-Za-z0-9_-]{25,}/],
  ['npm registry token', /_authToken\s*=\s*(?!\$\{)[A-Za-z0-9_-]{20,}/],
]
function inspect(path, content, source) {
  // Inspect UTF-8 plus both UTF-16 byte orders (BOM optional). Binary files do
  // not get a blanket exemption merely because they contain a zero byte.
  const even = content.subarray(0, content.length - content.length % 2)
  const texts = [content.toString('utf8'), even.toString('utf16le'), Buffer.from(even).swap16().toString('utf16le')]
  for (const [label, pattern] of patterns) if (texts.some(text => pattern.test(text))) add(path, `${label} in ${source}; value withheld`)
}
const forbiddenPackagePath = path => /(?:^|\/)(?:local-tests|tests?|output|backups?|node_modules|\.git|\.dsh|\.agents|ypuddin-browser|profiles|storages|sessions|playwright-report|test-results)(?:\/|$)/i.test(path)
  || /(?:^|\/)(?:\.env(?:\..*)?|cookies?\..*|credentials?\..*|.*\.(?:sqlite3?|db|log|pem|key|p12|pfx|tgz|zip))$/i.test(path)
// Check staged bytes as well as working files; a clean working copy can conceal a staged credential.
if (staged.length) {
  const blobs = git(['cat-file', '--batch'], staged.map(entry => entry.oid).join('\n') + '\n')
  let offset = 0
  for (const entry of staged) {
    const end = blobs.indexOf(10, offset)
    const [oid, kind, sizeText] = blobs.subarray(offset, end).toString().split(' ')
    const size = Number(sizeText)
    if (oid !== entry.oid || kind !== 'blob' || !Number.isFinite(size)) throw new Error(`Unsupported index object: ${entry.path}`)
    const content = blobs.subarray(end + 1, end + 1 + size)
    offset = end + 2 + size
    if (entry.stage !== '0') add(entry.path, 'unresolved merge entry')
    if (entry.mode === '120000') add(entry.path, 'tracked symlink')
    else inspect(entry.path, content, 'Git index')
  }
}
for (const path of candidates) {
  const disk = join(root, path)
  if (!existsSync(disk)) continue // Deletions are handled by Git, not by this checker.
  const stat = lstatSync(disk)
  if (stat.isSymbolicLink()) add(path, 'working-tree symlink')
  else if (stat.isFile()) inspect(path, readFileSync(disk), 'working tree')
}
let packageFiles
if (args.includes('--package')) {
  if (violations.length) throw new Error('Repository check failed; inspect violations before packaging: ' + JSON.stringify(violations))
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const allowedEntries = ['LICENSE', 'README.md', 'package.json', ...pkg.files]
  const allowedDirs = allowedEntries.filter(entry => entry.endsWith('/'))
  const allowedFiles = new Set(allowedEntries.filter(entry => !entry.endsWith('/')))
  const isAllowed = path => allowedFiles.has(path) || allowedDirs.some(dir => path.startsWith(dir))
  const [packed] = JSON.parse(run('npm', ['pack', '--dry-run', '--ignore-scripts', '--json']).toString())
  packageFiles = packed.files.map(file => file.path)
  for (const path of packageFiles) {
    if (forbiddenPackagePath(path)) add(path, 'private/runtime content forbidden in npm package')
    if (!isAllowed(path)) add(path, 'unexpected npm package entry')
    const disk = join(root, path)
    if (lstatSync(disk).isSymbolicLink()) add(path, 'package symlink')
    else inspect(path, readFileSync(disk), 'npm package')
  }
  const packedRoots = packageFiles.flatMap(path => {
    for (const suffix of ['storages/workspace.json', 'profiles/web/cordis.yml']) if (path.endsWith(suffix)) return [path.slice(0, -suffix.length)]
    return []
  })
  for (const path of packageFiles) if (packedRoots.some(prefix => path.startsWith(prefix))) add(path, 'DSH runtime content in npm package')
  for (const path of allowedFiles) if (!packageFiles.includes(path)) add(path, 'required npm package entry missing')
  for (const dir of allowedDirs) if (!packageFiles.some(path => path.startsWith(dir))) add(dir, 'required npm package directory missing')
}
console.log(JSON.stringify({ ok: violations.length === 0, indexed: staged.length, candidates: candidates.length, violations, ...(packageFiles ? { packageFiles } : {}) }, null, 2))
process.exitCode = violations.length ? 1 : 0
