import { requireAuditEnvironment, repoRoot } from '../support/audit-environment.mjs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {parseDocument} from 'yaml'
const audit=requireAuditEnvironment()
const version=JSON.parse(readFileSync(join(repoRoot,'package.json'),'utf8')).version
const url=new URL(process.argv[2])
assert.equal(url.origin,'http://127.0.0.1:3197')
const login=await fetch(url,{redirect:'manual'}),cookie=login.headers.getSetCookie().map(s=>s.split(';')[0]).join('; ')
assert.ok(cookie,'Fresh isolated auth token required')
const checks=[],record=(ok,name)=>{assert.ok(ok,name);checks.push(name)}
const req=async patch=>{
 const r=await fetch(url.origin+'/ypuddin/settings',{method:patch?'PUT':'GET',headers:{cookie,'content-type':'application/json'},...(patch?{body:JSON.stringify(patch)}:{})})
 assert.equal(r.status,200);return r.json()
}
const rows=()=>parseDocument(readFileSync(join(audit.home,'profiles/web/cordis.patch.yml'),'utf8')).toJS()
const provider=()=>rows().find(r=>r.id==='llm-pi-ai').config.providers['audit-late']
const until=async check=>{const end=Date.now()+12000;while(Date.now()<end){if(await check())return;await new Promise(r=>setTimeout(r,100))}throw Error('Timed out on reconciliation')}
record((await req()).version===version,`host runs ${version} snapshot`)
const markerResponse=await fetch(url.origin+'/ypuddin/workbench',{method:'PUT',headers:{cookie,'content-type':'application/json'},body:JSON.stringify({op:'read',sessionId:'session-audit-a',rel:'.audit/environment.json'})})
assert.equal(markerResponse.status,200)
assert.deepEqual(JSON.parse((await markerResponse.json()).content),audit,'Host does not match YP_DSH_AUDIT_ROOT')
try{
 await req({llmIdleTimeoutSec:100})
 await until(()=>provider().timeoutMs===100000&&provider().streamIdleTimeoutMs===100000)
 record(true,'timeout override reaches both native adapter fields')
 await req({llmIdleTimeoutSec:0})
 await until(()=>provider().timeoutMs===123456&&provider().streamIdleTimeoutMs===654321)
 await until(async()=>Object.keys((await req()).value.llmTimeoutManaged).length===0)
 record(true,'timeout disable restores distinct original values and clears ledger')
 await req({visionEnabled:true,visionModels:['audit-late/audit-model']})
 await until(async()=> (await req()).visionCatalog.find(m=>m.key==='audit-late/audit-model')?.vision)
 record(!(await req()).visionCatalog.find(m=>m.key==='audit/audit-model')?.vision,'vision flag changes only selected provider without a fallback')
 await req({visionEnabled:false,visionModels:[]})
 await until(async()=> !(await req()).visionCatalog.find(m=>m.key==='audit-late/audit-model')?.vision)
 await until(async()=>Object.keys((await req()).value.visionManaged).length===0)
 record(true,'vision disable restores native input declaration and clears ledger')
 await req({bingSearchEnabled:true})
 await until(()=>rows().some(r=>r.id==='web'&&r.config?.searchProvider==='bing'))
 await req({bingSearchEnabled:false})
 await until(()=>!rows().some(r=>r.id==='web'&&r.config?.searchProvider==='bing'))
 record(true,'Bing switch applies and withdraws owned provider override')
 await req({imageMaxMb:32,optNoAutoOpen:true})
 await until(()=>rows().some(r=>r.id==='attachment-local'&&r.config?.maxImageBytes===32*1024*1024)&&rows().some(r=>r.id==='web-runtime'&&r.config?.openBrowser===false))
 await req({imageMaxMb:0,optNoAutoOpen:false})
 await until(()=>!rows().some(r=>['attachment-local','web-runtime'].includes(r.id)))
 record(true,'image limit and no-auto-open patch toggles restore cleanly')
 await req({uiOptimize:false})
 await until(()=>!rows().some(r=>r.insert?.some(i=>i.id==='yp-picker-browse')))
 await req({uiOptimize:true})
 await until(()=>rows().some(r=>r.insert?.some(i=>i.id==='yp-picker-browse')))
 record(true,'native picker composition toggles off and back on')
}finally{await req({llmIdleTimeoutSec:0,visionEnabled:false,visionModels:[],bingSearchEnabled:false,imageMaxMb:0,optNoAutoOpen:false,uiOptimize:true})}
console.log(JSON.stringify({checks}))
