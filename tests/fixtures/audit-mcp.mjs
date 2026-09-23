import { createInterface } from 'node:readline'
const lines=createInterface({input:process.stdin})
lines.on('line',raw=>{
 const request=JSON.parse(raw)
 if(request.id===undefined)return
 let result={}
 if(request.method==='initialize')result={protocolVersion:request.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'isolated-audit',version:'1.0'}}
 if(request.method==='tools/list')result={tools:[{name:'audit_ping',description:'Local audit fixture',inputSchema:{type:'object',properties:{}}}]}
 if(request.method==='tools/call')result={content:[{type:'text',text:'AUDIT_MCP_OK'}]}
 process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,result})+'\n')
})
