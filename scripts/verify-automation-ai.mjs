// Real AutomationModal + complete app styles. All auth/native calls mocked; no inference or saves.
import {createServer} from 'vite';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const root=process.cwd(), output=process.env.AI_VISUAL_OUTPUT || '/tmp/scout-automation-ai';
await mkdir(output,{recursive:true});
const mocks={
 org:`export const useOrg=()=>({orgId:'12345678-1234-1234-1234-123456789abc',userId:'fixture-user'});`,
 supabase:`export const supabase={auth:{getSession:async()=>({data:{session:{access_token:'fixture',user:{id:'fixture-user'}}}}),onAuthStateChange:(fn)=>{window.authChanged=fn;return {data:{subscription:{unsubscribe(){}}}}}}};`,
 native:`export const native={editAutomationWithAi:async(p)=>{if(p.method==='GET')return {ok:true,body:{models:{deepseek:true,gpt:true,kimi:false}}};window.requests.push(p);if(window.aiMode==='defer')await new Promise(r=>window.resolveAi=r);if(window.aiMode==='error')return {ok:false,body:{message:'No credits — fixture'}};return {ok:true,body:{automation:{...p.body.automation,name:'AI proposed workflow',summary:'Increase wait time',checks:['Check timing'],steps:[{id:'s1',type:'wait',ms:2000}]}}};}};`,
};
const server=await createServer({root,configFile:false,optimizeDeps:{include:['react','react-dom/client','react/jsx-dev-runtime','lucide-react']},server:{host:'127.0.0.1',port:0},plugins:[{
 name:'ai-fixture',enforce:'pre',resolveId(id,importer){if(id==='\0fixture')return id;if(importer&&id.startsWith('.')){const f=path.resolve(path.dirname(importer.split('?')[0]),id).replace(/\.(tsx?|jsx?)$/,'');for(const key of Object.keys(mocks))if(f===path.join(root,'src',key))return '\0mock:'+key;}},
 load(id){if(id.startsWith('\0mock:'))return mocks[id.slice(6)];if(id==='\0fixture')return `import React from 'react';import {createRoot} from 'react-dom/client';import {AutomationModal} from '/src/components/modals/AutomationModal.tsx';import '/src/styles.css';import '/src/styles/automations.css';window.requests=[];window.saved=[];window.closeCount=0;createRoot(document.getElementById('root')).render(React.createElement(AutomationModal,{automation:{id:'fixture',name:'Original workflow',description:'Keep metadata',steps:[{id:'s1',type:'wait',ms:1000}],parameters:[{name:'city',kind:'text',default:'Paris'}],tags:['keep'],variables:{city:'Paris'},timeoutMs:300000,closeOnFinish:false},exists:true,onClose:()=>window.closeCount++,onSave:async d=>{window.saved.push(d);return null;}}));`;},
 configureServer(s){s.middlewares.use(async(req,res,next)=>{if(!req.url.startsWith('/fixture'))return next();const theme=new URL(req.url,'http://fixture').searchParams.get('theme')==='dark'?'dark':'light';res.setHeader('Content-Type','text/html');res.end(await s.transformIndexHtml('/fixture',`<!doctype html><html data-theme="${theme}"><body><div id="root"></div><script type="module" src="/@id/__x00__fixture"></script></body></html>`));});}
}]});
await server.listen();const port=server.httpServer.address().port;const browser=await chromium.launch({channel:'chrome',headless:true});const reports=[];
try{for(const theme of ['light','dark'])for(const width of [1100,600]){
 const page=await browser.newPage({viewport:{width,height:1000}});const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});page.on('console',m=>{if(m.type()==='error'){errors.push(m.text());console.error(m.text());}});
 await page.route('**/*',r=>r.request().url().startsWith(`http://127.0.0.1:${port}/`)?r.continue():r.abort());
 const reset=async()=>{await page.goto(`http://127.0.0.1:${port}/fixture?theme=${theme}`);await page.getByRole('button',{name:'Edit with AI',exact:true}).waitFor({timeout:10000}).catch(async e=>{console.error(await page.locator('body').innerText());throw e;});};
 const open=async()=>{await page.getByRole('button',{name:'Edit with AI',exact:true}).click();await page.getByRole('textbox',{name:'What should change?'}).fill('Wait two seconds');};
 const ask=()=>page.getByRole('button',{name:'Suggest changes',exact:true}).click();
 await reset();assert.equal(await page.getByRole('button',{name:'Cancel',exact:true}).count(),0);await open();await ask();await page.getByRole('heading',{name:'Review proposed changes'}).waitFor();
 assert.equal(await page.evaluate(()=>window.saved.length),0);
 await page.screenshot({path:path.join(output,`${theme}-${width}-review.png`),fullPage:true});
 const colors=await page.locator('.automation-ai').evaluate(e=>({color:getComputedStyle(e).color,background:getComputedStyle(e.closest('.profile-modal')).backgroundColor,width:e.getBoundingClientRect().width,overflow:e.scrollWidth>e.clientWidth}));assert.equal(colors.overflow,false);
 await page.getByRole('button',{name:'Use these changes'}).click();await page.getByRole('button',{name:'Undo AI changes'}).waitFor();
 await page.getByRole('button',{name:'Close',exact:true}).first().click();await page.getByText('Save your changes?',{exact:true}).waitFor();await page.getByRole('button',{name:'Keep editing'}).click();
 await page.getByRole('button',{name:'Undo AI changes'}).click();assert.equal(await page.getByRole('button',{name:'Save',exact:true}).isDisabled(),true);
 await open();await ask();await page.getByRole('button',{name:'Use these changes'}).click();await page.getByRole('button',{name:'Save',exact:true}).click();
 const saved=await page.evaluate(()=>window.saved[0]);assert.equal(saved.name,'AI proposed workflow');assert.deepEqual(saved.parameters,[{name:'city',kind:'text',default:'Paris'}]);assert.deepEqual(saved.tags,['keep']);assert.equal(saved.steps[0].ms,2000);
 await reset();await open();await page.evaluate(()=>window.aiMode='error');await ask();await page.getByRole('alert').filter({hasText:'No credits'}).waitFor();
 await page.evaluate(()=>window.aiMode='defer');await ask();await page.waitForFunction(()=>typeof window.resolveAi==='function');await page.getByRole('button',{name:'Stop waiting'}).click();await page.evaluate(()=>window.resolveAi());await page.waitForTimeout(100);assert.equal(await page.getByRole('heading',{name:'Review proposed changes'}).count(),0);
 await open();await page.evaluate(()=>{window.resolveAi=null;window.aiMode='defer';});await ask();await page.waitForFunction(()=>typeof window.resolveAi==='function');
 await page.getByRole('radio',{name:'JSON',exact:true}).click();await page.locator('.automation-json textarea').fill('[{"id":"s1","type":"wait","ms":3000}]');await page.evaluate(()=>window.resolveAi());await page.getByRole('alert').filter({hasText:'draft changed'}).waitFor();
 assert.equal(await page.evaluate(()=>window.saved.length),0);assert.deepEqual(errors,[]);reports.push({theme,viewportWidth:width,...colors,interactions:'review/apply/undo/explicit-save/dirty-close/error/cancel/stale passed'});await page.close();
}}finally{await browser.close();await server.close();await writeFile(path.join(output,'results.json'),JSON.stringify(reports,null,2));}
console.log(JSON.stringify(reports,null,2));
