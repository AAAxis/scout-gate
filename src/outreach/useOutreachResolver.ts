import {useEffect,useRef} from 'react';
import {useOrg} from '../org';
import {supabase} from '../supabase';
import {outreachNative} from './native';
export function useOutreachResolver(){
 const org=useOrg();const current=useRef(org);current.current=org;
 useEffect(()=>outreachNative?.onOutreachResolve?.(request=>{
  void (async()=>{
   const start=current.current;
   if(!supabase||!start.orgId||!start.userId||!start.isOwner)throw Error('SIGNED_OUT');
   const {data:{user},error}=await supabase.auth.getUser();
   if(error||user?.id!==start.userId)throw Error('IDENTITY_CHANGED');
   const {data:member}=await supabase.from('org_members').select('role').eq('org_id',start.orgId).eq('user_id',user.id).eq('role','owner').maybeSingle();
   if(!member)throw Error('OWNER_REQUIRED');
   let profile:unknown=null;let graph:unknown=null;
   if(request.profileId){
    const p=await supabase.from('browser_profiles').select('*').eq('id',request.profileId).eq('org_id',start.orgId).is('deleted_at',null).maybeSingle();
    if(p.error||!p.data)throw Error('PROFILE_DENIED');profile=p.data;
   }
   if(request.rootId){
    const rows=await supabase.from('automations').select('id,steps,variables,parameters,timeout_ms,close_on_finish,notify_on,notify_connector_id,schedule').eq('org_id',start.orgId).is('deleted_at',null);
    if(rows.error||!rows.data)throw Error('GRAPH_DENIED');
    const all=rows.data;const selected:typeof all=[];const visited=new Set<string>();
    const visit=(id:string,stack:string[])=>{
     if(stack.includes(id)||stack.length>3)throw Error('CALL_GRAPH_DENIED');if(visited.has(id))return;
     const row=all.find(r=>r.id===id);if(!row)throw Error('CALLEE_MISSING');
     const walk=(v:unknown)=>{if(!v||typeof v!=='object')return;if(Array.isArray(v)){v.forEach(walk);return;}const s=v as Record<string,unknown>;if(s.type==='callAutomation')visit(String(s.automationId),[...stack,id]);Object.values(s).forEach(walk);};
     walk(row.steps);visited.add(id);selected.push(row);
    };
    visit(request.rootId,[]);selected.sort((a,b)=>a.id.localeCompare(b.id));graph={rootId:request.rootId,nodes:selected};
   }
   if(current.current.orgId!==start.orgId||current.current.userId!==user.id||!current.current.isOwner)throw Error('IDENTITY_CHANGED');
   return {userId:user.id,orgId:start.orgId,profile,graph};
  })().then(result=>outreachNative?.sendOutreachResolve?.(request.requestId,result),()=>outreachNative?.sendOutreachResolve?.(request.requestId,null,'OUTREACH_SCOPE_DENIED'));
 }),[]);
}
