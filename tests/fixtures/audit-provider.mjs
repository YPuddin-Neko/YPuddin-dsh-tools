import { createServer } from 'node:http'
let requests=[]
const efforts=['minimal','low','lmed','medium','mhigh','high','xhigh','uhigh','amax','swarm','deep-swarm']
const server=createServer(async(req,res)=>{
 const json=(body,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(body))}
 if(req.url==='/audit/page'){res.writeHead(200,{'content-type':'text/html'});res.end(`<html><title>Audit Browser</title><body><button style="width:200px;height:100px" onclick="window.open('/audit/popup')">Open popup</button></body></html>`);return}
 if(req.url==='/audit/popup'){res.writeHead(200,{'content-type':'text/html'});res.end('<html><title>Audit Popup</title><body>POPUP_VISIBLE</body></html>');return}
 if(req.url==='/audit/status')return json({requests})
 if(req.url==='/v1/models')return json({object:'list',data:[{id:'audit-model',reasoning:{supported:true,toggle:true,efforts}}]})
 if(req.method!=='POST'||req.url!=='/v1/chat/completions')return json({error:'not found'},404)
 let raw='';for await (const part of req)raw+=part
 const body=JSON.parse(raw), messages=body.messages??[]
 requests.push({model:body.model,effort:body.reasoning_effort,roles:messages.map(m=>m.role),toolNames:(body.tools??[]).map(t=>t.function?.name)})
 res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'})
 const chunk=(delta,finish_reason=null)=>res.write(`data: ${JSON.stringify({id:'audit-stream',object:'chat.completion.chunk',choices:[{index:0,delta,finish_reason}]})}\n\n`)
 chunk({role:'assistant',reasoning_content:'Checking the isolated workspace.'})
 await new Promise(r=>setTimeout(r,1300))
 const promptIndex=messages.findLastIndex(m=>m.role==='user'&&JSON.stringify(m.content).includes('AUDIT_WRITE'))
 const toolResults=promptIndex<0?[]:messages.slice(promptIndex+1).filter(m=>m.role==='tool')
 const tag=JSON.stringify(messages[promptIndex]?.content ?? '').includes('AUDIT_WRITE b')?'b':'a'
 if(promptIndex>=0 && toolResults.length<2){
  const name=toolResults.length===0?'read':'write'
  const args={file_path:`audit-generated-${tag}.txt`,...(name==='write'?{content:'AUDIT_FILE_OK\n'}:{})}
  chunk({tool_calls:[{index:0,id:`audit-${name}-${Date.now()}`,type:'function',function:{name,arguments:JSON.stringify(args)}}]})
  chunk({},'tool_calls')
 }else {chunk({content:'AUDIT_DONE'});chunk({},'stop')}
 res.end('data: [DONE]\n\n')
})
server.listen(9986,'127.0.0.1',()=>console.log('Isolated audit provider listening on 9986'))
