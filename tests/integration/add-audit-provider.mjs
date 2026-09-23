import { requireAuditEnvironment } from '../support/audit-environment.mjs'
import { join } from 'node:path'
import { readFileSync, writeFileSync, renameSync } from 'node:fs'
import { parseDocument } from 'yaml'
const audit=requireAuditEnvironment()
const path=join(audit.home,'profiles/web/cordis.patch.yml')
const doc=parseDocument(readFileSync(path,'utf8'))
const index=doc.toJS().findIndex(r=>r.id==='llm-pi-ai')
if(index<0)throw Error('Missing isolated provider row')
doc.setIn([index,'config','providers','audit-late'],{
 baseURL:'http://127.0.0.1:9986/v1',api:'openai-completions',apiKeyEnv:'DSH_AUDIT_KEY',
 timeoutMs:123456,streamIdleTimeoutMs:654321,models:[{id:'audit-model'}],
})
writeFileSync(path+'.audit-temp',doc.toString());renameSync(path+'.audit-temp',path)
// No slider endpoint is called here: observe the automatic persisted result.
const until=Date.now()+12000
while(Date.now()<until){
 const current=parseDocument(readFileSync(path,'utf8')).toJS().find(r=>r.id==='llm-pi-ai').config.providers['audit-late']
 if(current.models[0].reasoningEfforts?.max==='deep-swarm'){
  if(current.timeoutMs!==123456||current.streamIdleTimeoutMs!==654321)throw Error('Disabled timeout override modified provider settings')
  console.log(JSON.stringify({provider:'audit-late',mapping:current.models[0].reasoningEfforts,timeoutMs:current.timeoutMs,streamIdleTimeoutMs:current.streamIdleTimeoutMs}));process.exit(0)
 }
 await new Promise(r=>setTimeout(r,150))
}
throw Error('Provider was not probed automatically')
