(async page=>{
 if(!page.url().startsWith('http://127.0.0.1:3197/'))throw Error('Isolated 3197 required')
  // Read-only proof that this host owns the disposable test workspace.
  const markerResponse = await page.request.put('http://127.0.0.1:3197/ypuddin/workbench', {data:{op:'read',sessionId:'session-audit-a',rel:'.audit/environment.json'}})
  if (!markerResponse.ok()) throw Error('Isolated workspace marker missing; refusing mutations')
  const audit = JSON.parse((await markerResponse.json()).content)
  if (audit.purpose !== 'ypuddin-dsh-tools-isolated-audit-v1' || audit.origin !== 'http://127.0.0.1:3197') throw Error('Wrong audit environment')
 const checks=[],check=(ok,name)=>{if(!ok)throw Error(JSON.stringify({failed:name,passed:checks}));checks.push(name)}
 const put=async(path,data)=>{const r=await page.request.put('http://127.0.0.1:3197'+path,{data});if(!r.ok())throw Error(await r.text());return r.json()}
 const browser=async(cmd,extra={})=>put('/ypuddin/workbench',{op:'browser',cmd,...extra})
 const anon=await page.context().browser().newContext()
 await put('/ypuddin/settings',{enabled:true,port:3198,allowedClientIps:['127.0.0.1']})
 try{
  // A fresh browser context has no auth cookies; this exercises proxy-injected native auth.
  const until=Date.now()+10000;let response
  while(Date.now()<until){try{response=await anon.request.get('http://127.0.0.1:3198/ypuddin/settings');if(response.ok())break}catch{}await page.waitForTimeout(200)}
  check(response?.ok(),'allowlisted proxy serves settings without a client auth cookie')
  const foreign=await anon.request.get('http://127.0.0.1:3198/ypuddin/settings',{headers:{Origin:'https://foreign.invalid'}})
  check(foreign.status()===403,'proxy retains foreign-origin refusal')
 }finally{await put('/ypuddin/settings',{enabled:false});await anon.close()}
 const opened=await browser('new',{url:'http://127.0.0.1:9986/audit/page'}),id=opened.tab.id
 let popup
 try{
  await browser('viewport',{width:800,height:600})
  const frame=await browser('frame',{id})
  check(frame.data?.length>100 && frame.width===800 && frame.height===600,'headless browser captures real page at requested viewport')
  await browser('click',{id,x:100,y:60})
  const until=Date.now()+8000
  while(Date.now()<until){popup=(await browser('tabs')).tabs.find(t=>t.url.includes('/audit/popup'));if(popup)break;await page.waitForTimeout(200)}
  check(!!popup,'window.open popup is enumerated as a separate browser tab')
  const popupFrame=await browser('frame',{id:popup.id})
  check(popupFrame.data?.length>100,'popup content is capturable for workbench display')
 }finally{if(popup)await browser('close',{id:popup.id});await browser('close',{id})}
 check(!(await browser('tabs')).tabs.some(t=>[id,popup?.id].includes(t.id)),'browser tab cleanup')
 return {checks,limits:'Synthetic popup only; real account two-factor and Rewards remain unverified.'}
})
