// Dormant internal adapter. No IPC/MCP route or startup importer enables it.
// Main owns the registered device secret; no Supabase credentials enter main.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const canonical = v => v === null || typeof v !== 'object' ? JSON.stringify(v) : Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : `{${Object.keys(v).sort().map(k=>`${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
const hash = v => crypto.createHash('sha256').update(v).digest('hex');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function validDestination(p) {
 try {const u=new URL(p.target);return u.protocol==='https:'&&u.hostname==='www.linkedin.com'&&!u.port&&!u.username&&!u.password&&!u.hash&&!u.search&&
  (p.action==='linkedin_message' ? p.parentComment===null&&/^\/in\/[A-Za-z0-9_%~-]+\/?$/.test(u.pathname) : p.action==='linkedin_comment'&&/^\/(feed\/update\/urn:li:activity:\d+|posts\/[A-Za-z0-9_%~-]+)\/?$/.test(u.pathname)&&(p.parentComment===null||/^urn:li:comment:[A-Za-z0-9:(),_-]+$/.test(p.parentComment)));} catch{return false;}
}
function durableIntent(directory,d) {
 fs.mkdirSync(directory,{recursive:true,mode:0o700});
 const file=path.join(directory,`${d.id}.json`);
 const fd=fs.openSync(file,'wx',0o600);
 try {fs.writeFileSync(fd,JSON.stringify({id:d.id,revision:d.revision,dispatchId:d.dispatch_id,runId:d.run_id,state:'uncertain'}));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 const dir=fs.openSync(directory,'r');try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}
}
function createOutreachBridge({enrollment,localGrant,resolve,runner,app,journal,fetch:fetchImpl=globalThis.fetch,onEvent=()=>{}}) {
 // enrollment is provisioned locally after explicit user/owner review, never a queue field.
 if(enrollment.origin!=='https://www.scoutweb.one'||!UUID.test(enrollment.id)||!UUID.test(enrollment.ownerId)||!UUID.test(enrollment.orgId)||!/^[a-f0-9]{64}$/.test(enrollment.token))throw new Error('INVALID_ENROLLMENT');
 let busy=false;
 async function request(body) {
  const r=await fetchImpl(`${enrollment.origin}/api/internal/outreach`,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),headers:{'Content-Type':'application/json',Authorization:`Bearer ${enrollment.token}`},body:JSON.stringify({...body,executorId:enrollment.id})});
  if(!r.ok)throw new Error('OUTREACH_DENIED');const text=await r.text();if(text.length>300000)throw new Error('OVERSIZED_RESPONSE');return JSON.parse(text);
 }
 async function check(d) {
  const p=d.preview;
  if(!UUID.test(d.id)||!UUID.test(d.dispatch_id)||d.run_id!==`outreach_${d.id}`||d.executor_id!==enrollment.id||d.owner_id!==enrollment.ownerId||d.org_id!==enrollment.orgId||p.executorId!==enrollment.id||p.userId!==enrollment.ownerId||p.orgId!==enrollment.orgId||!validDestination(p)||typeof p.body!=='string'||!p.body||p.body.length>3000||!(Date.parse(d.expires_at)>Date.now())||!(Date.parse(d.lease_until)>Date.now()))throw new Error('STALE_BINDING');
  // Resolve from the signed-in owner workspace; never the selected chat agent/cache.
  const fresh=await resolve(p.profileId,p.graph.rootId);
  const grant=await localGrant(enrollment.keyId);
  if(!grant||grant.revoked||grant.ownerUserId!==enrollment.ownerId||grant.orgId!==enrollment.orgId||fresh.userId!==enrollment.ownerId||fresh.orgId!==enrollment.orgId||fresh.profile.id!==p.profileId||fresh.profile.deleted_at||!fresh.cdpUrl||!fresh.running||!Array.isArray(enrollment.folderIds)||!enrollment.folderIds.includes(fresh.profile.folder_id||'')||(grant.folderScope!==null&&(!Array.isArray(grant.folderScope)||!grant.folderScope.includes(fresh.profile.folder_id||''))))throw new Error('SCOPE_DENIED');
  if(hash(canonical(fresh.graph))!==p.graphHash||hash(canonical(p.graph))!==p.graphHash)throw new Error('WORKFLOW_CHANGED');
  for(const node of fresh.graph.nodes) {
   if(node.close_on_finish!==false||node.schedule!==null||node.notify_on!==null||node.notify_connector_id!==null)throw new Error('UNSAFE_GRAPH');
   const walk=v=>{if(!v||typeof v!=='object')return;if(Array.isArray(v)){v.forEach(walk);return;}if('type' in v&&(!['goto','waitFor','click','type','scroll','extract','wait','setVar','if','callAutomation'].includes(v.type)||v.onError==='retry'||v.onError==='continue'||Number(v.retries||0)>0))throw new Error('UNSAFE_GRAPH');Object.values(v).forEach(walk);};walk(node.steps);
  }
  return fresh;
 }
 async function once() {
  if(busy)return {state:'busy'};busy=true;
  let d;
  try {
   const {jobs}=await request({operation:'poll'});if(!Array.isArray(jobs)||!jobs.length)return {state:'idle'};
   if(jobs.length!==1||!UUID.test(jobs[0].id))throw new Error('INVALID_QUEUE');
   ({draft:d}=await request({operation:'claim',...jobs[0]}));
   await check(d);
   // Disk intent BEFORE admission/native invocation. EEXIST is uncertain, never restart.
   durableIntent(journal,d);
   const {draft:admitted}=await request({operation:'admit',id:d.id,revision:d.revision,dispatchId:d.dispatch_id,runId:d.run_id});
   if(admitted.state!=='running'||admitted.dispatch_id!==d.dispatch_id||admitted.run_id!==d.run_id||admitted.revision!==d.revision||canonical(admitted.preview)!==canonical(d.preview))throw new Error('INVALID_ADMISSION');
   const fresh=await check(d); // account/key/folder/graph changes during admission fail closed
   const root=fresh.graph.nodes.find(n=>n.id===fresh.graph.rootId);if(!root)throw new Error('INVALID_GRAPH');
   const vars={scout_profile_id:d.preview.profileId,scout_action:d.preview.action,scout_target:d.preview.target,scout_parent_comment:d.preview.parentComment||'',scout_body:d.preview.body};
   const resolvedAutomations=Object.fromEntries(fresh.graph.nodes.filter(n=>n.id!==root.id).map(n=>[n.id,n.steps]));
   // Existing native runner only; frozen reviewed graph, no model/tool text and no retry.
   const runId=await runner.start({app,automation:root,profile:fresh.profile,trigger:'mcp',cdpUrl:fresh.cdpUrl,vars,resolvedAutomations,secretVarNames:['scout_body','scout_target','scout_parent_comment'],runId:d.run_id,onEvent:event=>{
    onEvent(event);
    if(event.type==='finished') void request({operation:'observe',id:d.id,revision:d.revision,dispatchId:d.dispatch_id,runId:d.run_id,outcome:event.run?.status==='ok'?'completed_unverified':'uncertain'}).catch(()=>{});
   }});
   if(runId!==d.run_id)throw new Error('RUN_ID_MISMATCH');return {state:'running',runId};
  } catch {
   if(d) await request({operation:'observe',id:d.id,revision:d.revision,dispatchId:d.dispatch_id,runId:d.run_id,outcome:'uncertain'}).catch(()=>{});
   return {state:'uncertain'};
  } finally {busy=false;}
 }
 return {once};
}
module.exports={createOutreachBridge,canonical,hash};
