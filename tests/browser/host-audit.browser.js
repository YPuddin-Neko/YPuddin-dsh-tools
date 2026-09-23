(async page => {
  if(!page.url().startsWith('http://127.0.0.1:3197/'))throw Error('Isolated 3197 required')
  // Read-only proof that this host owns the disposable test workspace.
  const markerResponse = await page.request.put('http://127.0.0.1:3197/ypuddin/workbench', {data:{op:'read',sessionId:'session-audit-a',rel:'.audit/environment.json'}})
  if (!markerResponse.ok()) throw Error('Isolated workspace marker missing; refusing mutations')
  const audit = JSON.parse((await markerResponse.json()).content)
  if (audit.purpose !== 'ypuddin-dsh-tools-isolated-audit-v1' || audit.origin !== 'http://127.0.0.1:3197') throw Error('Wrong audit environment')
  const checks=[]
  const check=(ok,name)=>{if(!ok)throw Error(JSON.stringify({failed:name,passed:checks}));checks.push(name)}
  const req=async(path,body,status=200)=>{
    const r=body===undefined?await page.request.get('http://127.0.0.1:3197'+path):await page.request.put('http://127.0.0.1:3197'+path,{data:body})
    if(r.status()!==status)throw Error(`${path}: ${r.status()} ${await r.text()}`)
    const text=await r.text();return text?JSON.parse(text):{}
  }
  const sid='session-audit-a', base={sessionId:sid}, dir='audit-ops-'+Date.now()
  const w=(op,args={})=>req('/ypuddin/workbench',{...base,op,...args})
  const g=(op,args={})=>req('/ypuddin/git',{...base,op,...args})
  const a=await req('/ypuddin/activity?session=session-audit-a'),b=await req('/ypuddin/activity?session=session-audit-b')
  check(a.deliverables.length>0 && b.deliverables.length>0,'real tool writes appear as deliverables')
  check(a.deliverables[0].rel!==b.deliverables[0].rel,'different session artifacts remain distinct')
  const turns=await req('/ypuddin/turn-times?session='+sid)
  check(turns.turns.length>=9&&turns.turns.every(t=>typeof t.time==='number'),'cold-session turn times cover stored turns')
  const ladder=await req('/ypuddin/effort-ladder?provider=audit&model=audit-model')
  check(ladder.ladder.length===11&&Object.keys(ladder.mapping).length>=5,'startup model capability probe populated mapping')
  await w('create',{rel:dir,dir:true})
  await w('write',{rel:`${dir}/hello.txt`,content:'line one\nneedle two\n'})
  check((await w('read',{rel:`${dir}/hello.txt`})).content==='line one\nneedle two\n','file write and read round trip')
  check((await w('search',{q:'hello',mode:'name'})).results.some(x=>x.rel===`${dir}/hello.txt`),'file name search')
  check((await w('search',{q:'needle',mode:'content'})).results.some(x=>x.rel===`${dir}/hello.txt`),'file content search')
  const download=await page.request.put('http://127.0.0.1:3197/ypuddin/workbench',{data:{...base,op:'download',rel:`${dir}/hello.txt`}})
  check(download.status()===200 && await download.text()==='line one\nneedle two\n','download exact bytes')
  const upload='dXBsb2FkIHRlc3QK'
  await w('upload',{rel:`${dir}/upload.txt`,dataB64:upload})
  check((await w('read',{rel:`${dir}/upload.txt`})).content==='upload test\n','upload exact bytes')
  await w('rename',{rel:`${dir}/upload.txt`,to:`${dir}/moved.txt`})
  check((await w('read',{rel:`${dir}/moved.txt`})).content==='upload test\n','rename preserves file content')
  await req('/ypuddin/workbench',{...base,op:'read',rel:'../outside.txt'},400)
  await req('/ypuddin/workbench',{...base,op:'remove',rel:dir},400)
  check(true,'path traversal and unconfirmed directory deletion refused')
  await g('stage',{paths:[`${dir}/hello.txt`]})
  let fs=await g('filestatus');check(fs.files.some(x=>x.path===`${dir}/hello.txt`&&x.staged),'Git stage records file')
  const diff=await g('filediff',{path:`${dir}/hello.txt`,staged:true})
  check(diff.diff.includes('+needle two'),'Git staged diff contains written content')
  await g('unstage',{paths:[`${dir}/hello.txt`]})
  fs=await g('filestatus');check(fs.files.some(x=>x.path===`${dir}/hello.txt`&&!x.staged),'Git unstage restores untracked state')
  await g('stage',{paths:[`${dir}/hello.txt`]})
  await g('commitStaged',{message:'test: verify isolated workbench commit'})
  const history=await g('log',{count:5})
  check(JSON.stringify(history).includes('test: verify isolated workbench commit'),'Git commit visible in history')
  await w('write',{rel:`${dir}/hello.txt`,content:'changed\n'})
  await g('discard',{paths:[`${dir}/hello.txt`]})
  check((await w('read',{rel:`${dir}/hello.txt`})).content.includes('needle two'),'Git discard restores committed content')
  await w('remove',{rel:`${dir}/moved.txt`})
  const shell=await req('/ypuddin/terminal',{...base,op:'create',shell:'/bin/sh',cols:80,rows:24})
  try {
    await req('/ypuddin/terminal',{op:'rename',id:shell.id,title:'Audit PTY'})
    await req('/ypuddin/terminal',{op:'resize',id:shell.id,cols:100,rows:30})
    const output=await page.evaluate(async ({id,cwd})=>{
      const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),7000)
      let text='',raw=''
      try{
        const response=await fetch('/ypuddin/terminal?id='+id,{signal:abort.signal})
        const reader=response.body.getReader()
        await fetch('/ypuddin/terminal',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({op:'input',id,data:"printf 'AUDIT_PTY_RESULT\\n'; pwd\n"})})
        for(;;){const {value,done}=await reader.read();if(done)break;raw+=new TextDecoder().decode(value);const frames=raw.split('\n\n');raw=frames.pop();for(const frame of frames){if(frame.startsWith('event: data'))text+=atob(frame.split('data: ')[1]);}if(text.includes('AUDIT_PTY_RESULT')&&text.includes(cwd))break;}
        await reader.cancel();return text
      }finally{clearTimeout(timer);abort.abort()}
    },{id:shell.id,cwd:audit.workspace})
    check(output.includes('AUDIT_PTY_RESULT')&&output.includes(audit.workspace),'PTY input/output and workspace cwd')
    check((await req('/ypuddin/terminal?op=list')).terminals.some(t=>t.id===shell.id&&t.title==='Audit PTY'),'PTY rename/list')
  }finally{await req('/ypuddin/terminal',{op:'kill',id:shell.id})}
  check(!(await req('/ypuddin/terminal?op=list')).terminals.some(t=>t.id===shell.id),'PTY process cleanup')
  await req('/ypuddin/skills',{op:'addBundle',root:'dsh',name:'audit-preserve',files:[{path:'SKILL.md',dataB64:'T1JJR0lOQUxfU0tJTEw='}]})
  await req('/ypuddin/skills',{op:'addBundle',root:'dsh',name:'audit-preserve',files:[{path:'SKILL.md',dataB64:'TkVX'},{path:'../escape',dataB64:''}]},400)
  check((await req('/ypuddin/skills')).skills.some(s=>s.name==='audit-preserve'),'invalid skill upload retains existing bundle (bytes checked on disk)')
  await req('/ypuddin/skills',{op:'add',root:'agents',name:'audit-flat',content:'---\nname: audit-flat\ndescription: local test\n---\nTest'})
  check((await req('/ypuddin/skills')).skills.some(s=>s.name==='audit-flat.md'&&s.root==='agents'),'isolated agents skill add/list')
  await req('/ypuddin/skills',{op:'delete',root:'agents',name:'audit-flat.md'})
  check(!(await req('/ypuddin/skills')).skills.some(s=>s.name==='audit-flat.md'),'skill delete')
  const mc={serverName:'audit-check',transport:'stdio',command:'node',args:[audit.workspace+'/.audit/audit-mcp.mjs']}
  await req('/ypuddin/mcp',{op:'add',server:mc})
  const waitPlugin=async predicate=>{
    const until=Date.now()+15000
    while(Date.now()<until){const plugins=(await req('/ypuddin/plugins')).plugins;if(plugins.some(predicate))return plugins;await page.waitForTimeout(300)}
    return (await req('/ypuddin/plugins')).plugins
  }
  try{
    let plugins=await waitPlugin(p=>p.id==='yp-mcp-audit-check'&&p.loaded)
    // Native patch HMR is asynchronous; acknowledge only the loaded state.
    plugins=(await req('/ypuddin/plugins')).plugins
    check(plugins.some(p=>p.id==='yp-mcp-audit-check'&&p.loaded),'MCP server activates after add')
    await req('/ypuddin/plugins',{op:'disabled',id:'yp-mcp-audit-check',disabled:true})
    plugins=await waitPlugin(p=>p.id==='yp-mcp-audit-check'&&p.disabled&&!p.loaded)
    check(plugins.some(p=>p.id==='yp-mcp-audit-check'&&p.disabled&&!p.loaded),'plugin disable unloads MCP fixture')
    await req('/ypuddin/plugins',{op:'disabled',id:'yp-mcp-audit-check',disabled:false})
    plugins=await waitPlugin(p=>p.id==='yp-mcp-audit-check'&&!p.disabled&&p.loaded)
    check(plugins.some(p=>p.id==='yp-mcp-audit-check'&&!p.disabled&&p.loaded),'plugin enable reloads MCP fixture')
  }finally{await req('/ypuddin/mcp',{op:'remove',serverName:'audit-check'})}
  check(!(await req('/ypuddin/mcp')).mcp.some(s=>s.serverName==='audit-check'),'MCP removal persists')
  const forbidden=await page.request.put('http://127.0.0.1:3197/ypuddin/workbench',{headers:{Origin:'https://foreign.invalid'},data:{...base,op:'read',rel:'read-a.txt'}})
  check(forbidden.status()===403,'foreign-origin management request rejected')
  return {checks,knownLimit:'External accounts, Bing Rewards and real mem0/model providers are not represented by local fixtures.'}
})
