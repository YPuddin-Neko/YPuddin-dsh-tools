import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { newAuditRoot, requireAuditEnvironment, canonicalPath, auditPurpose, auditOrigin, markerName } from '../support/audit-environment.mjs'
function area(t) {
  const root=canonicalPath(mkdtempSync(join(tmpdir(),'yp-audit-env-')))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  return root
}
test('audit setup requires a new explicitly named directory', t=>{
  const parent=area(t)
  assert.throws(()=>newAuditRoot(''),/explicitly/)
  assert.throws(()=>newAuditRoot(join(parent,'production')),/audit-/)
  const target=join(parent,'audit-fresh')
  assert.equal(newAuditRoot(target),target)
  mkdirSync(target)
  assert.throws(()=>newAuditRoot(target),/overwrite/)
})
test('audit consumers reject missing or forged environment markers', t=>{
  const root=area(t)
  assert.throws(()=>requireAuditEnvironment(root))
  writeFileSync(join(root,markerName),JSON.stringify({purpose:'wrong'}))
  assert.throws(()=>requireAuditEnvironment(root),/Invalid/)
})
test('audit marker paths must remain inside their generated root', t=>{
  const root=area(t)
  const marker={purpose:auditPurpose,origin:auditOrigin,root,home:join(root,'home'),agents:join(root,'agents'),workspace:join(root,'workspace')}
  for(const path of [marker.home,marker.agents,marker.workspace])mkdirSync(path)
  writeFileSync(join(root,markerName),JSON.stringify(marker))
  assert.deepEqual(requireAuditEnvironment(root),marker)
  rmSync(marker.workspace,{recursive:true})
  const elsewhere=join(root,'elsewhere');mkdirSync(elsewhere);symlinkSync(elsewhere,marker.workspace)
  assert.throws(()=>requireAuditEnvironment(root),/outside/)
})
