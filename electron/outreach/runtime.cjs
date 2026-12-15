const path=require('node:path');const crypto=require('node:crypto');
const {createEnrollmentStore}=require('./enrollment.cjs');const {createOutreachBridge}=require('./bridge.cjs');
function installOutreach({app,ipcMain,dialog,safeStorage,getWindow,localGrant,resolveCdp,runner,enabled,fetch:fetchImpl=globalThis.fetch}){
 const store=createEnrollmentStore({directory:path.join(app.getPath('userData'),'ApprovedOutreach'),safeStorage});
 const pending=new Map(),searches=new Map();let bridge=null,timer=null;
 const senderOK=e=>e.sender===getWindow()?.webContents&&e.senderFrame===e.sender.mainFrame;
 function ask(profileId,rootId){return new Promise((resolve,reject)=>{
  const window=getWindow();if(!window||window.isDestroyed())return reject(Error('NO_OWNER_WINDOW'));
  const requestId=crypto.randomUUID();const timeout=setTimeout(()=>{pending.delete(requestId);reject(Error('OWNER_TIMEOUT'));},10000);
  pending.set(requestId,{resolve,reject,timeout,sender:window.webContents});window.webContents.send('scout:outreach-resolve',{requestId,profileId,rootId});
 });}
 ipcMain.on('scout:outreach-resolved',(e,{requestId,result,error})=>{const p=pending.get(requestId);if(!p||!senderOK(e)||e.sender!==p.sender)return;pending.delete(requestId);clearTimeout(p.timeout);error?p.reject(Error('OWNER_DENIED')):p.resolve(result);});
 async function fresh(e,profileId,rootId){
  const identity=await ask(profileId,rootId);const grant=await localGrant(e.keyId);
  if(identity.orgId!==e.orgId||identity.userId!==e.ownerId||!grant||grant.orgId!==e.orgId||grant.ownerUserId!==e.ownerId||grant.revoked||!Array.isArray(grant.folderScope)||!e.folderIds.every(f=>grant.folderScope.includes(f)))throw Error('LOCAL_GRANT_DENIED');
  if(profileId){if(identity.profile?.id!==profileId||identity.profile.org_id!==e.orgId||identity.profile.deleted_at||!e.folderIds.includes(identity.profile.folder_id))throw Error('PROFILE_DENIED');return {...identity,...await resolveCdp(profileId)};}
  return identity;
 }
 async function request(e,body){const r=await fetchImpl(`${e.origin}/api/internal/outreach`,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),headers:{'Content-Type':'application/json',Authorization:`Bearer ${e.token}`},body:JSON.stringify({...body,executorId:e.id})});if(!r.ok)throw Error('OUTREACH_NOT_CONNECTED');return r.json();}
 ipcMain.handle('scout:outreach-pair',async(event,{keyId,folderIds})=>{
  if(!enabled||!senderOK(event))throw Error('NOT_CONNECTED');
  const identity=await ask();const grant=await localGrant(keyId);
  if(!grant||grant.ownerUserId!==identity.userId||grant.orgId!==identity.orgId||!Array.isArray(folderIds)||!folderIds.length||!Array.isArray(grant.folderScope)||!folderIds.every(f=>grant.folderScope.includes(f)))throw Error('EXPLICIT_LOCAL_GRANT_REQUIRED');
  const reply=await dialog.showMessageBox(getWindow(),{type:'warning',buttons:['Cancel','Pair this device'],defaultId:0,cancelId:0,message:'Allow explicitly approved LinkedIn actions from this device?',detail:`Owner: ${identity.userId}\nWorkspace: ${identity.orgId}\nLocal key: ${keyId}\nFolders: ${folderIds.join(', ')}\nEach action still requires an immutable web approval and an inspected workflow. No action runs during pairing.`});
  if(reply.response!==1)throw Error('CANCELLED');
  const now=await ask();if(now.userId!==identity.userId||now.orgId!==identity.orgId)throw Error('IDENTITY_CHANGED');
  const existing=store.read();
  if(existing&&(existing.ownerId!==identity.userId||existing.orgId!==identity.orgId||existing.keyId!==keyId||JSON.stringify(existing.folderIds)!==JSON.stringify([...new Set(folderIds)].sort())))throw Error('EXISTING_GRANT_DIFFERS');
  return store.offer()||store.create({ownerId:identity.userId,orgId:identity.orgId,keyId,folderIds});
 });
 function start(e){if(timer)clearInterval(timer);bridge=createOutreachBridge({enrollment:e,localGrant,resolve:(profileId,rootId)=>fresh(e,profileId,rootId),runner,app,journal:path.join(app.getPath('userData'),'ApprovedOutreach','intents')});timer=setInterval(()=>void fresh(e).then(()=>bridge.once()).catch(()=>{}),10000);timer.unref?.();}
 ipcMain.handle('scout:outreach-confirm',async(event)=>{
  if(!enabled||!senderOK(event))throw Error('NOT_CONNECTED');const e=store.read();if(!e)throw Error('NOT_PAIRED');await fresh(e);
  if(!e.confirmed){const status=await request(e,{operation:'device_status'});if(status.revoked||status.expired)throw Error('DEVICE_REVOKED');if(!status.enabled)await request(e,{operation:'confirm_local_grant',ownerId:e.ownerId,orgId:e.orgId,keyId:e.keyId,folderIds:e.folderIds});e.confirmed=true;store.write(e);}start(e);return {state:'connected'};
 });
 ipcMain.handle('scout:outreach-attest-search',async(event,{jobId})=>{
  if(!enabled||!senderOK(event))return;const entry=searches.get(jobId);if(!entry)return;
  searches.delete(jobId);if(Date.now()-entry.at>300000)throw Error('SEARCH_RECEIPT_EXPIRED');const e=store.read();if(!e?.confirmed||e.id!==entry.executorId)throw Error('GRANT_CHANGED');await fresh(e,entry.profileId);
  return request(e,{operation:'attest_search',jobId,profileId:entry.profileId,posts:entry.posts});
 });
 if(enabled){try{const e=store.read();if(e?.confirmed)start(e);}catch{/* unavailable secure storage fails closed */}}
 app.on('before-quit',()=>{if(timer)clearInterval(timer);for(const p of pending.values()){clearTimeout(p.timeout);p.reject(Error('SHUTDOWN'));}pending.clear();searches.clear();});
 return {
  async beginSearch({jobId,profileId,cdpUrl,network}){if(!enabled||network!=='linkedin')return null;const e=store.read();if(!e?.confirmed)return null;const identity=await fresh(e,profileId);if(!identity.running||identity.cdpUrl!==cdpUrl)throw Error('ORIGINAL_SESSION_MISMATCH');return {jobId,profileId,executorId:e.id};},
  completeSearch(binding,posts){if(!binding)return;searches.set(binding.jobId,{...binding,at:Date.now(),posts:posts.slice(0,100).map(p=>({dedupeKey:p.dedupeKey,profileUrl:p.profileUrl||null,url:p.url||null}))});},
 };
}
module.exports={installOutreach};
