import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
const checker = fileURLToPath(new URL('../../scripts/check-repository.mjs', import.meta.url))
const ignore = readFileSync(new URL('../../.gitignore', import.meta.url), 'utf8')
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'yp-repository-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  execFileSync('git', ['init', '-q', root])
  writeFileSync(join(root, '.gitignore'), ignore)
  const write = (path, content = 'test') => { mkdirSync(join(root, path, '..'), {recursive:true}); writeFileSync(join(root,path), content) }
  const stage = (...paths) => execFileSync('git', ['add', '-f', '--', ...paths], {cwd:root})
  const check = () => { const r = spawnSync(process.execPath,[checker,'--root',root],{encoding:'utf8'}); return { status:r.status, report:JSON.parse(r.stdout) } }
  return { root, write, stage, check }
}
test('source, lockfile and sanitized env examples stay visible; generated/private files are ignored', t => {
  const f = fixture(t)
  const ignored = ['.env','.env.production','.local/audit-x/home/log.json','node_modules/pkg/index.js','lib/client.js','output/results.json','theme-assets/a.png','pet-assets/a.png','custom/ypuddin-browser/Default/Cookies','cache.sqlite-wal','cache.db-journal','.yp-dsh-audit.json','.audit/environment.json','session.v4.jsonl.zstd','backup.tar.gz','.playwright-cli/state.json','src/.DS_Store']
  for (const path of ignored) { f.write(path); assert.equal(spawnSync('git',['check-ignore','-q','--',path],{cwd:f.root}).status,0,path) }
  for (const path of ['src/index.ts','tests/fixtures/provider.mjs','pnpm-lock.yaml','cordis.patch.yml','.env.example','.env.test.example','.env.local.example','docs/upgrade-process.md']) {
    f.write(path); assert.equal(spawnSync('git',['check-ignore','-q','--',path],{cwd:f.root}).status,1,path)
  }
  assert.equal(f.check().status,0)
})
test('forced tracked runtime files block publication without deleting local data', t => {
  const f = fixture(t); f.write('.env','LOCAL_VALUE=preserve'); f.stage('.env')
  assert.equal(f.check().status,1); assert.equal(readFileSync(join(f.root,'.env'),'utf8'),'LOCAL_VALUE=preserve')
})
test('custom runtime roots and symlinks are refused', t => {
  const f=fixture(t);f.write('custom-home/storages/workspace.json','{}');f.write('custom-home/session.txt');f.stage('custom-home')
  symlinkSync('custom-home/session.txt',join(f.root,'external'));f.stage('external')
  const result=f.check();assert.equal(result.status,1)
  assert.ok(result.report.violations.some(v=>v.path==='custom-home/session.txt'))
  assert.ok(result.report.violations.some(v=>v.path==='external'&&v.reason.includes('symlink')))
  assert.ok(existsSync(join(f.root,'custom-home/session.txt')))
})
test('staged secrets are detected even after the working copy is cleaned', t => {
  const f=fixture(t); const token='ghp_'+'a'.repeat(36)
  f.write('config.txt',token);f.stage('config.txt');f.write('config.txt','redacted')
  const result=f.check();assert.equal(result.status,1)
  assert.ok(result.report.violations.some(v=>v.reason.includes('Git index')))
  assert.ok(!JSON.stringify(result.report).includes(token))
})


test('local dependency links are ignored but forced tracking is rejected', t => {
  const f=fixture(t)
  f.write('dependencies/pkg.txt')
  symlinkSync('dependencies',join(f.root,'node_modules'))
  assert.equal(spawnSync('git',['check-ignore','-q','node_modules'],{cwd:f.root}).status,0)
  assert.equal(f.check().status,0)
  f.stage('node_modules')
  assert.equal(f.check().status,1)
})
