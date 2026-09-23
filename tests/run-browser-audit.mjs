import { execFileSync } from 'node:child_process'
import { writeFileSync, mkdirSync } from 'node:fs'
import { repoRoot, requireAuditEnvironment } from './support/audit-environment.mjs'
requireAuditEnvironment()
process.chdir(repoRoot)
const url=new URL(process.argv[2])
if(url.origin!=='http://127.0.0.1:3197')throw Error('Isolated 3197 required')
const cli=process.env.PLAYWRIGHT_CLI || 'playwright-cli'
const run=(args)=>execFileSync(cli,args,{encoding:'utf8',timeout:180000,maxBuffer:8*1024*1024})
mkdirSync('output/playwright',{recursive:true})
run(['goto',url.href])
const report=[]
for(const name of ['host','session','race','activity','browser-proxy','archive']){
 const output=run(['run-code',`--filename=tests/browser/${name}-audit.browser.js`])
 writeFileSync(`output/playwright/${name}-audit-results.txt`,output)
 if(output.includes('### Error'))throw Error(`${name} failed; see recorded output`)
 const line=output.split('\n')[output.split('\n').indexOf('### Result')+1]
 const result=JSON.parse(line)
 if(!Array.isArray(result.checks))throw Error(`${name} did not return assertions`)
 report.push({name,checks:result.checks.length})
 console.log(JSON.stringify(report.at(-1)))
}
writeFileSync('output/playwright/browser-audit-summary.json',JSON.stringify(report,null,2)+'\n')
