// Isolated real-component fixture: never authenticates, deploys, or opens the installed app.
// PLAYWRIGHT_MODULE may point to an existing playwright-core installation.
import {createServer} from 'vite';
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
const {chromium} = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const root = process.cwd();
const output = process.env.HARDWARE_VISUAL_OUTPUT || '/tmp/scout-hardware-visual';
const baseline = process.argv.includes('--baseline');
await mkdir(output, {recursive:true});
const mocks = {
  org: `export const useOrg=()=>({orgId:'12345678-1234-1234-1234-123456789abc'});`,
  supabase: `export const supabase={auth:{getSession:async()=>({data:{session:{access_token:'fixture-only'}}})},from:(table)=>{const q={select:()=>q,eq:()=>q,maybeSingle:async()=>({data:table==='organizations'?{runner_mode:'shared'}:{state:'running',error:null,last_seen_at:new Date().toISOString()}})};return q}};`,
  db: `export const desktopDevices={list:async()=>[]};`,
  native: `const mode=new URLSearchParams(location.search).get('mode'); export const native={deviceInfo:async()=>({name:'Fixture Mac',platform:'macOS'}),phoneTunnels:async()=>({}),environmentApi:async()=>({ok:true,body:{enabled:true,eligible:true,canSetup:true,environment:{status:'not_started',promptExecutionEnabled:false}}}),phonesApi:async()=>({ok:mode!=='error',body:{phones:mode==='populated'?[{id:'phone1',name:'Android phone with a longer name',android:'13',state:'ready',error:null}]:[],limit:mode==='disabled'?0:1}})};`,
};
const server = await createServer({root, configFile:false, optimizeDeps:{include:['react','react-dom/client','react/jsx-dev-runtime','lucide-react']}, server:{host:'127.0.0.1',port:0}, plugins:[{
 name:'hardware-isolated-fixture', enforce:'pre',
 resolveId(id, importer){
  if(id==='virtual:hardware-fixture')return '\0fixture';
  if(importer && id.startsWith('.')){
   const file=path.resolve(path.dirname(importer.split('?')[0]),id).replace(/\.(tsx?|jsx?)$/,'');
   for(const key of Object.keys(mocks))if(file===path.join(root,'src',key))return '\0mock:'+key;
  }
 },
 load(id){if(id.startsWith('\0mock:'))return mocks[id.slice(6)];
  if(id==='\0fixture')return `import React from 'react'; import {createRoot} from 'react-dom/client'; import {HardwareSection} from '/src/settings/sections/HardwareSection.tsx'; import '/src/styles.css'; import '/src/styles/automations.css'; createRoot(document.getElementById('root')).render(React.createElement(HardwareSection));`;
 },
 configureServer(s){s.middlewares.use(async(req,res,next)=>{if(!req.url.startsWith('/fixture'))return next();res.setHeader('Content-Type','text/html');res.end(await s.transformIndexHtml('/fixture',`<!doctype html><html data-theme="${new URL(req.url, 'http://fixture').searchParams.get('theme')==='dark'?'dark':'light'}"><head><style>body{padding:24px;background:var(--surface);color:var(--ink)}#root{max-width:900px;margin:auto}</style></head><body><div id="root"></div><script type="module" src="/@id/__x00__fixture"></script></body></html>`));});}
}]});
await server.listen();
const browser = await chromium.launch({channel:'chrome',headless:true});
const reports=[];
try {
 const port=server.httpServer.address().port;
 for(const theme of ['light','dark'])for(const width of [1000,600])for(const mode of ['populated','empty','disabled','error']){
  const page=await browser.newPage({viewport:{width,height:1200}});
  await page.route('**/*',route=>route.request().url().startsWith(`http://127.0.0.1:${port}/`)?route.continue():route.abort());
  const errors=[];
  page.on('console',m=>{if(m.type()==='error'){errors.push(m.text());console.error(m.text())}});page.on('requestfailed',r=>console.error('FAILED',r.url(),r.failure()));
  page.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
  await page.goto(`http://127.0.0.1:${port}/fixture?mode=${mode}&theme=${theme}`);
  await page.getByText('Fixture Mac · macOS').waitFor({timeout:10000}).catch(async e=>{console.error(await page.locator('body').innerText());throw e;});
  await page.getByText('Checking worker status…').waitFor({state:'hidden'});
  await page.getByText('Checking environment…').waitFor({state:'hidden'});
  await page.evaluate(async()=>{await Promise.all(document.getAnimations().map(a=>a.finished));});
  const data=await page.evaluate(()=>{
   const rgba=s=>(s.match(/[\d.]+/g)||[]).map(Number);
   const luminance=c=>c.slice(0,3).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0);
   const contrast=e=>{const cs=getComputedStyle(e);let bg=cs.backgroundColor,p=e;while(rgba(bg)[3]===0&&p.parentElement){p=p.parentElement;bg=getComputedStyle(p).backgroundColor;}const l=[luminance(rgba(cs.color)),luminance(rgba(bg))].sort((a,b)=>a-b);return {text:e.textContent.trim(),color:cs.color,background:bg,opacity:cs.opacity,contrast:(l[1]+.05)/(l[0]+.05)};};
   return {cards:[...document.querySelectorAll('.hardware-grid > .hardware-card')].map(e=>{const r=e.getBoundingClientRect();return {label:e.getAttribute('aria-label'),width:r.width,height:r.height};}),text:[...document.querySelectorAll('.hardware-phone strong,.hardware-phone small,.hardware-phone .hardware-caption,.hardware-card .primary,.hardware-new select')].map(contrast),overflow:document.documentElement.scrollWidth>innerWidth};
  });
  const name=`${theme}-${width}-${mode}`;
  await page.screenshot({path:path.join(output,`${name}.png`),fullPage:true});
  reports.push({name,...data,errors});
  if(!baseline){assert.equal(data.cards.length,4,name);assert.equal(errors.length,0,errors.join('\n'));assert.equal(data.overflow,false,name+' overflow');for(const key of ['width','height'])assert.ok(Math.max(...data.cards.map(c=>c[key]))-Math.min(...data.cards.map(c=>c[key]))<1,name+' unequal '+key);for(const t of data.text){assert.ok(t.contrast>=4.5,name+' contrast '+JSON.stringify(t));assert.equal(t.opacity,'1',name+' opacity '+t.text);}}
  await page.close();
 }
} finally {await browser.close();await server.close();await writeFile(path.join(output,'measurements.json'),JSON.stringify(reports,null,2));}
console.log(JSON.stringify(reports.map(({name,cards,text})=>({name,sizes:cards.map(c=>[c.width,c.height]),contrast:text.map(t=>Number(t.contrast.toFixed(2)))})),null,2));
