const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const os=require('node:os');const path=require('node:path');const {randomUUID}=require('node:crypto');
const {installOutreach}=require('./runtime.cjs');const {createEnrollmentStore}=require('./enrollment.cjs');
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'scout-outreach-runtime-'));const handlers={},listeners={},life={};
 const orgId=randomUUID(),userId=randomUUID(),keyId=randomUUID();let identity={orgId,userId,profile:{id:'original',org_id:orgId,folder_id:'folder',deleted_at:null}};
 const grant={id:keyId,orgId,ownerUserId:userId,folderScope:['folder']};const calls=[];const transport={enabled:false,dropConfirmation:false};
 const frame={};const contents={mainFrame:frame,send:(channel,request)=>{queueMicrotask(()=>listeners['scout:outreach-resolved'](event,{requestId:request.requestId,result:structuredClone(identity)}));}};
 const event={sender:contents,senderFrame:frame};const window={webContents:contents,isDestroyed:()=>false};
 const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};
 const runtime=installOutreach({app:{getPath:()=>dir,on:(n,f)=>life[n]=f},ipcMain:{on:(n,f)=>listeners[n]=f,handle:(n,f)=>handlers[n]=f},dialog:{showMessageBox:async()=>({response:1})},safeStorage,getWindow:()=>window,localGrant:()=>grant,resolveCdp:async()=>({running:true,cdpUrl:'http://127.0.0.1:9222'}),runner:{start:()=>{throw Error('NO_BROWSER');}},enabled:true,fetch:async(url,o)=>{const body=JSON.parse(o.body);calls.push(body);if(body.operation==='confirm_local_grant'){transport.enabled=true;if(transport.dropConfirmation){transport.dropConfirmation=false;throw Error('LOST_RESPONSE');}}return {ok:true,json:async()=>({enabled:transport.enabled,revoked:false,expired:false})};}});
 t.after(()=>{life['before-quit']?.();fs.rmSync(dir,{recursive:true,force:true});});
 return {handlers,event,keyId,identity,grant,runtime,calls,dir,safeStorage,transport};
}
test('pairing requires owner window and explicit local folder scope; token never returned',async t=>{
 const f=fixture(t);await assert.rejects(f.handlers['scout:outreach-pair']({sender:{},senderFrame:{}},{keyId:f.keyId,folderIds:['folder']}),/NOT_CONNECTED/);
 await assert.rejects(f.handlers['scout:outreach-pair'](f.event,{keyId:f.keyId,folderIds:['other']}),/LOCAL_GRANT/);
 const offer=await f.handlers['scout:outreach-pair'](f.event,{keyId:f.keyId,folderIds:['folder']});assert.equal('token' in offer,false);assert.equal(offer.tokenHash.length,64);
 await f.handlers['scout:outreach-confirm'](f.event);assert.equal(f.calls.length,2);assert.equal(f.calls[1].operation,'confirm_local_grant');
});
test('native receipt binds executed original session and is consumed once; org switch fails closed',async t=>{
 const f=fixture(t);await f.handlers['scout:outreach-pair'](f.event,{keyId:f.keyId,folderIds:['folder']});await f.handlers['scout:outreach-confirm'](f.event);
 const input={jobId:randomUUID(),profileId:'original',cdpUrl:'http://127.0.0.1:9222',network:'linkedin'};
 await assert.rejects(f.runtime.beginSearch({...input,cdpUrl:'http://127.0.0.1:3333'}),/SESSION_MISMATCH/);
 const receipt=await f.runtime.beginSearch(input);f.runtime.completeSearch(receipt,[{dedupeKey:'observed',profileUrl:'https://www.linkedin.com/in/observed',url:'https://www.linkedin.com/feed/update/urn:li:activity:1'}]);
 await f.handlers['scout:outreach-attest-search'](f.event,{jobId:input.jobId,target:'https://evil.example'});await f.handlers['scout:outreach-attest-search'](f.event,{jobId:input.jobId});
 assert.equal(f.calls.filter(c=>c.operation==='attest_search').length,1);assert.equal(f.calls.find(c=>c.operation==='attest_search').posts[0].dedupeKey,'observed');
 f.identity.orgId=randomUUID();await assert.rejects(f.runtime.beginSearch(input),/GRANT_DENIED/);
});
test('local grant revocation blocks subsequent search authority',async t=>{
 const f=fixture(t);await f.handlers['scout:outreach-pair'](f.event,{keyId:f.keyId,folderIds:['folder']});await f.handlers['scout:outreach-confirm'](f.event);f.grant.folderScope=[];
 await assert.rejects(f.runtime.beginSearch({jobId:randomUUID(),profileId:'original',cdpUrl:'http://127.0.0.1:9222',network:'linkedin'}),/GRANT_DENIED/);
});
test('secure storage is mandatory, never plaintext fallback',t=>{
 const f=fixture(t);const store=createEnrollmentStore({directory:f.dir,safeStorage:{...f.safeStorage,isEncryptionAvailable:()=>false}});assert.throws(()=>store.read(),/SECURE_STORAGE_REQUIRED/);
});

test('lost committed pairing response recovers from persisted enrollment and status, not reconfirmation',async t=>{
 const f=fixture(t);await f.handlers['scout:outreach-pair'](f.event,{keyId:f.keyId,folderIds:['folder']});f.transport.dropConfirmation=true;
 await assert.rejects(f.handlers['scout:outreach-confirm'](f.event),/LOST_RESPONSE/);
 const disk=createEnrollmentStore({directory:path.join(f.dir,'ApprovedOutreach'),safeStorage:f.safeStorage});assert.equal(disk.read().confirmed,false);
 await f.handlers['scout:outreach-confirm'](f.event);assert.equal(disk.read().confirmed,true);assert.equal(f.calls.filter(c=>c.operation==='confirm_local_grant').length,1);
});
test('different stored key or folder grant is never substituted for the dialog selection',async t=>{
 const f=fixture(t);await f.handlers['scout:outreach-pair'](f.event,{keyId:f.keyId,folderIds:['folder']});
 await assert.rejects(f.handlers['scout:outreach-pair'](f.event,{keyId:randomUUID(),folderIds:['folder']}),/EXISTING_GRANT_DIFFERS/);
 f.grant.folderScope.push('other');await assert.rejects(f.handlers['scout:outreach-pair'](f.event,{keyId:f.keyId,folderIds:['other']}),/EXISTING_GRANT_DIFFERS/);
});
test('main discovery preserves ordinary search when optional outreach binding is unavailable',()=>{
 const code=fs.readFileSync(path.join(__dirname,'../main.cjs'),'utf8');assert.match(code,/beginSearch\(\{jobId, profileId, cdpUrl, network\}\)\.catch\(\(\) => null\)/);
});
