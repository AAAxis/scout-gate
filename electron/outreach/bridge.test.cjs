const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const os=require('node:os');const path=require('node:path');const {randomUUID}=require('node:crypto');
const {createOutreachBridge,canonical,hash}=require('./bridge.cjs');
function fixture(t,change=()=>{}){
 const journal=fs.mkdtempSync(path.join(os.tmpdir(),'scout-outreach-test-'));t.after(()=>fs.rmSync(journal,{recursive:true,force:true}));
 const enrollment={id:randomUUID(),orgId:randomUUID(),ownerId:randomUUID(),keyId:'key',folderIds:['folder'],origin:'https://www.scoutweb.one',token:'a'.repeat(64)};
 const graph={rootId:'a',nodes:[{id:'a',steps:[],parameters:[],variables:{},timeout_ms:1000,close_on_finish:false,schedule:null,notify_on:null,notify_connector_id:null}]};
 const id=randomUUID();const d={id,executor_id:enrollment.id,owner_id:enrollment.ownerId,org_id:enrollment.orgId,dispatch_id:randomUUID(),run_id:`outreach_${id}`,revision:'revision',state:'dispatching',expires_at:new Date(Date.now()+60000).toISOString(),lease_until:new Date(Date.now()+60000).toISOString(),preview:{executorId:enrollment.id,userId:enrollment.ownerId,orgId:enrollment.orgId,profileId:'original',action:'linkedin_message',target:'https://www.linkedin.com/in/person',parentComment:null,body:'Exact text',graph,graphHash:hash(canonical(graph))}};
 const fresh={userId:enrollment.ownerId,orgId:enrollment.orgId,profile:{id:'original',folder_id:'folder'},running:true,cdpUrl:'http://127.0.0.1:9222',graph:structuredClone(graph)};
 const grant={ownerUserId:enrollment.ownerId,orgId:enrollment.orgId,folderScope:['folder']};let starts=0;const requests=[];
 const ports={enrollment,journal,app:{},resolve:async()=>fresh,localGrant:async()=>grant,runner:{start:async args=>{starts++;assert.equal(args.profile.id,'original');assert.equal(args.vars.scout_body,'Exact text');assert.equal(args.runId,d.run_id);return args.runId;}},fetch:async(url,options)=>{assert.equal(url,'https://www.scoutweb.one/api/internal/outreach');assert.equal(options.redirect,'error');const b=JSON.parse(options.body);requests.push(b);let value=b.operation==='poll'?{jobs:[{id,revision:d.revision}]}:{draft:{...d,state:b.operation==='admit'?'running':d.state}};return {ok:true,text:async()=>JSON.stringify(value)};}};
 change({ports,d,fresh,grant,graph});return {ports,d,requests,starts:()=>starts};
}
test('original agent/exact inputs run once; duplicate journal after restart never resends',async t=>{const f=fixture(t);assert.equal((await createOutreachBridge(f.ports).once()).state,'running');assert.equal(f.starts(),1);assert.equal((await createOutreachBridge(f.ports).once()).state,'uncertain');assert.equal(f.starts(),1);});
for(const kind of ['owner','folder','key','graph','target','expiry','comment','lost-admission','runner-timeout'])test(`blocked or uncertain ${kind}, never automatic resend`,async t=>{
 const f=fixture(t,({ports,d,fresh,grant})=>{
  if(kind==='owner')fresh.userId=randomUUID();if(kind==='folder')fresh.profile.folder_id='other';if(kind==='key')grant.folderScope=[];if(kind==='graph')fresh.graph.nodes[0].timeout_ms=2;if(kind==='target')d.preview.target='https://evil.example/in/person';if(kind==='expiry')d.expires_at='2000-01-01';if(kind==='comment'){d.preview.action='linkedin_comment';d.preview.parentComment='invalid';}
  if(kind==='lost-admission'){const fetch=ports.fetch;ports.fetch=async(u,o)=>{if(JSON.parse(o.body).operation==='admit')throw Error('lost');return fetch(u,o);};}
  if(kind==='runner-timeout')ports.runner.start=async()=>{throw Error('uncertain');};
 });assert.equal((await createOutreachBridge(f.ports).once()).state,'uncertain');assert.equal(f.starts(),0);assert.equal(f.requests.filter(r=>r.operation==='claim').length,1);
});
test('native runner refuses existing durable approved ID before starting browser execution',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'scout-native-admission-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const runId=`outreach_${randomUUID()}`;fs.mkdirSync(path.join(root,'ApprovedRunAdmissions'));fs.writeFileSync(path.join(root,'ApprovedRunAdmissions',runId),'prior');
 const runner=require('../automation/runner.cjs');await assert.rejects(runner.start({app:{getPath:()=>root},automation:{id:'a',steps:[]},profile:{id:'p'},runId,onEvent:()=>{}}),/EEXIST/);
});
for(const status of ['ok','failed','partial','cancelled'])test(`terminal ${status} remains evidence only`,async t=>{
 const f=fixture(t,({ports,d})=>{ports.runner.start=async args=>{args.onEvent({type:'finished',run:{status}});return d.run_id;};});
 await createOutreachBridge(f.ports).once();
 assert.equal(f.requests.find(r=>r.operation==='observe').outcome,status==='ok'?'completed_unverified':'uncertain');
});
