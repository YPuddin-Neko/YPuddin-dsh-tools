(async page=>{
 if(!page.url().startsWith('http://127.0.0.1:3197/'))throw Error('Isolated 3197 required')
  // Read-only proof that this host owns the disposable test workspace.
  const markerResponse = await page.request.put('http://127.0.0.1:3197/ypuddin/workbench', {data:{op:'read',sessionId:'session-audit-a',rel:'.audit/environment.json'}})
  if (!markerResponse.ok()) throw Error('Isolated workspace marker missing; refusing mutations')
  const audit = JSON.parse((await markerResponse.json()).content)
  if (audit.purpose !== 'ypuddin-dsh-tools-isolated-audit-v1' || audit.origin !== 'http://127.0.0.1:3197') throw Error('Wrong audit environment')
 const checks=[],check=(ok,name)=>{if(!ok)throw Error(JSON.stringify({failed:name,passed:checks}));checks.push(name)}
 const choose=async id=>{await page.locator(`[data-row-key="session:${id}"]`).click();await page.waitForFunction(id=>document.querySelector(`[data-row-key="session:${id}"]`)?.getAttribute('aria-selected')==='true',id);await page.waitForTimeout(200)}
 const api=async data=>{const r=await page.request.put('http://127.0.0.1:3197/ypuddin/workbench',{data:{sessionId:'session-audit-a',...data}});if(!r.ok())throw Error(await r.text());return r.json()}
 await choose('session-audit-a')
 await api({op:'write',rel:'audit-generated-a.txt',content:'AUDIT_FILE_OK\n'})
 const open=page.getByRole('button',{name:'打开工作台',exact:true});if(await open.isVisible())await open.click()
 await page.getByRole('button',{name:'产物',exact:true}).click()
 await page.locator('.yp-wb-dlvrow').filter({hasText:'audit-generated-a.txt'}).click()
 const editor=page.locator('.yp-wb-editor');await editor.waitFor()
 await editor.fill('VERSION_ONE\n')
 let release,started
 const gate=new Promise(r=>release=r),request=new Promise(r=>started=r)
 const saveRoute=async route=>{const data=route.request().postDataJSON();if(data.op!=='write'){await route.continue();return}const response=await route.fetch();started();await gate;await route.fulfill({response})}
 await page.route('**/ypuddin/workbench',saveRoute)
 await page.getByRole('button',{name:'保存',exact:true}).click();await request
 await editor.fill('VERSION_TWO_UNSAVED\n');release()
 await page.waitForFunction(()=>!document.querySelector('.yp-wb-viewbar button:last-child')?.disabled)
 await page.waitForTimeout(200)
 check(await page.locator('.yp-wb').getAttribute('data-dirty')==='true','edits made during save stay dirty')
 check((await api({op:'read',rel:'audit-generated-a.txt'})).content==='VERSION_ONE\n','save writes only captured buffer')
 await page.unroute('**/ypuddin/workbench',saveRoute)
 await choose('session-audit-b');await choose('session-audit-a')
 check(await editor.inputValue()==='VERSION_TWO_UNSAVED\n','session switch preserves original unsaved buffer')
 await editor.fill('AUDIT_FILE_OK\n');await page.getByRole('button',{name:'保存',exact:true}).click()
 await page.waitForFunction(()=>document.querySelector('.yp-wb')?.dataset.dirty==='false')
 let releaseGit,startedGit
 const gitGate=new Promise(r=>releaseGit=r),gitRequest=new Promise(r=>startedGit=r)
 const gitRoute=async route=>{const data=route.request().postDataJSON();if(data.op!=='filestatus'||data.sessionId!=='session-audit-a'){await route.continue();return}startedGit();await gitGate;await route.fulfill({json:{repo:true,files:[{path:'OLD_SESSION_ONLY.txt',staged:false,unstaged:false,untracked:true,code:'??'}]}})}
 await page.route('**/ypuddin/git',gitRoute)
 await page.getByRole('button',{name:'Git',exact:true}).click();await gitRequest
 await choose('session-audit-b');releaseGit();await page.waitForTimeout(600)
 check(!(await page.locator('.yp-wb-gitpanel').innerText()).includes('OLD_SESSION_ONLY'),'late Git status cannot populate another session')
 await page.unroute('**/ypuddin/git',gitRoute)
 await page.getByRole('button',{name:'收起工作台',exact:true}).click()
 await choose('session-audit-a')
 return {checks}
})
