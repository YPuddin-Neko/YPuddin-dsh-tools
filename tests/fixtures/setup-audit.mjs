import { mkdirSync, writeFileSync, symlinkSync, existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { execFileSync } from 'node:child_process'
const root=resolve(process.argv[2]||'')
if(!root.startsWith('/Volumes/Service/Dev/dsh-test/audit-')) throw Error('Dedicated audit directory required')
if(existsSync(root)) throw Error('Refusing to overwrite existing audit')
const home=join(root,'home'), profile=join(home,'profiles/web'), workspace=join(root,'workspace')
for(const dir of [profile,workspace,join(root,'agents/skills'),join(home,'storages'),join(profile,'node_modules/@ypuddin-neko')]) mkdirSync(dir,{recursive:true})
writeFileSync(join(profile,'package.json'),JSON.stringify({name:'dsh-profile-audit',private:true,dependencies:{'@ypuddin-neko/ypuddin-dsh-tools':'link:/Volumes/Service/Dev/YPuddin-dsh-tools'},dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','@ypuddin-neko/ypuddin-dsh-tools']}}},null,2))
symlinkSync('/Volumes/Service/Dev/YPuddin-dsh-tools',join(profile,'node_modules/@ypuddin-neko/ypuddin-dsh-tools'))
for(const assets of ['theme-assets','pet-assets']) symlinkSync(`/Volumes/Service/Dev/dsh-test/theme-017-home/profiles/web/${assets}`,join(profile,assets))
writeFileSync(join(profile,'cordis.yml'),'[]\n')
writeFileSync(join(profile,'cordis.patch.yml'),`- id: ypuddin-dsh-tools
  name: '@ypuddin-neko/ypuddin-dsh-tools'
  config:
    enabled: false
    port: 3198
    allowedClientIps: [127.0.0.1]
    uiOptimize: true
    pluginsEnabled: true
    mcpEnabled: true
    skillsEnabled: true
    gitEnabled: true
    workbenchEnabled: true
    activityEnabled: true
    petEnabled: true
    themeEnabled: true
    themeActive: stardew
    themePixelFont: true
    themeCursor: true
- id: llm-pi-ai
  config:
    providers:
      audit:
        baseURL: http://127.0.0.1:9986/v1
        api: openai-completions
        apiKeyEnv: DSH_AUDIT_KEY
        models:
          - id: audit-model
- id: agent-default-model
  config:
    provider: audit
    model: audit-model
- id: ui-settings-general
  config:
    welcomeNoticeVersion: 2026-08-13.1
`)
for(const tag of ['a','b']) for(const name of ['read','write']) writeFileSync(join(workspace,`${name}-${tag}.txt`),`${name}-${tag}\n`)
for(const tag of ['a','b'])writeFileSync(join(workspace,`audit-generated-${tag}.txt`),'BEFORE\n')
const ids=['session-audit-a','session-audit-b']
for(const [i,id] of ids.entries()){
 const tag=i?'b':'a', events=[], start=Date.now()-3600000-i*86400000
 const add=(type,data,extra={})=>events.push({type,seq:events.length,time:start+events.length*1000,data,...extra})
 add('permission/preset',{preset:'workspace-write'});add('sandbox/mode',{mode:'workspace-write'});add('approval/policy',{policy:'ask'})
 add('session/title',{title:`Audit ${tag.toUpperCase()}`,messageSeqs:[],source:{kind:'user'}})
 for(let turn=1;turn<=8;turn++){
  add('turn/start',{turn});add('step/start',{turn,step:1})
  if(turn===1)add('system/message',{turn,step:1,message:{id:`${id}-system`,role:'system',source:{kind:'system-prompt'},content:[{type:'text',text:'You are a local audit fixture.'}]}},{surfaceOp:'append'})
  add('user/message',{id:`${id}-u${turn}`,role:'user',source:{kind:'user'},content:[{type:'text',text:`AUDIT ${tag.toUpperCase()} round ${turn}`}]},{surfaceOp:'append'})
  add('assistant/message',{turn,step:1,message:{id:`${id}-a${turn}`,role:'assistant',source:{kind:'model',provider:'audit',model:'audit-model'},content:[{type:'text',text:`Reply ${tag.toUpperCase()}-${turn}: migration navigation and session isolation fixture.`}]},usage:{inputTokens:10,outputTokens:12},stream:[]},{surfaceOp:'append'})
  add('step/end',{turn,step:1});add('turn/end',{turn,reason:{kind:'completed'}})
 }
 const dir=join(home,'sessions',`--${workspace.replace(/^\/+/, '').replaceAll('/','-')}--`,id)
 mkdirSync(dir,{recursive:true})
 const log=[{type:'session',version:4,id,createdAt:start,cwd:workspace,isSeeded:false,delegationDepth:0,agentPreset:'standard'},...events].map(JSON.stringify).join('\n')+'\n'
 writeFileSync(join(dir,'session.v4.jsonl.zstd'),Buffer.concat(log.trimEnd().split('\n').map(line=>execFileSync('zstd',['-q','-c'],{input:line+'\n'}))))
}
writeFileSync(join(home,'storages/workspace.json'),JSON.stringify({unit:{name:'workspace',version:2},global:{initialized:true,workspaceIds:['audit-workspace'],archivedSessionIds:[],pinnedSessionIds:[],defaultWorkspaceId:'audit-workspace'},tables:{workspaces:{'audit-workspace':{path:workspace,title:'Migration Audit',sessionIds:ids,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()}}}},null,2))
execFileSync('git',['init','-q'],{cwd:workspace});execFileSync('git',['add','read-a.txt','write-a.txt','read-b.txt','write-b.txt'],{cwd:workspace});execFileSync('git',['commit','-qm','test: seed isolated migration workspace'],{cwd:workspace})
console.log(JSON.stringify({root,home,workspace,ids}))
