import {useEffect,useState} from 'react';
import {useOrg} from '../org';
import {native} from '../native';
import {outreachNative,type PairOffer} from './native';
import type {ApiKey} from '../native';
export function PairingSettings(){
 const org=useOrg();const [keys,setKeys]=useState<ApiKey[]>([]),[keyId,setKey]=useState(''),[offer,setOffer]=useState<PairOffer|null>(null),[message,setMessage]=useState('');
 useEffect(()=>{let live=true;setOffer(null);setKey('');void native?.listApiKeys?.(org.userId).then(rows=>{if(live)setKeys(rows.filter(k=>k.orgId===org.orgId&&k.ownerUserId===org.userId&&Array.isArray(k.folderScope)&&k.folderScope.length>0));});return()=>{live=false;};},[org.orgId,org.userId]);
 if(!org.isOwner)return null;
 const selected=keys.find(k=>k.id===keyId);
 return <div><p>Approved LinkedIn actions are rollout-gated. Choose an existing local key with an explicit folder grant. Pairing does not run an action.</p>
 <select aria-label="Explicit local outreach grant" value={keyId} onChange={e=>{setKey(e.target.value);setOffer(null);}}><option value="">Choose a folder-scoped local key</option>{keys.map(k=><option key={k.id} value={k.id}>{k.name} — {k.folderScope?.join(', ')}</option>)}</select>
 <button disabled={!selected} onClick={()=>{if(selected)void outreachNative?.outreachPair?.(selected.id,selected.folderScope||[]).then(setOffer).catch(()=>setMessage('Pairing unavailable. Check rollout and local grant.'));}}>Review device pairing</button>
 {offer&&<div><p>On scoutweb.one/outreach/pair, register this non-secret pairing record as the same workspace owner:</p><textarea readOnly aria-label="Device pairing record" value={JSON.stringify(offer)} /><p>After registration:</p><button onClick={()=>void outreachNative?.outreachConfirm?.().then(()=>setMessage('Device connected. Only separately approved, inspected workflows can run.')).catch(()=>setMessage('Could not confirm device enrollment. Nothing was run.'))}>Confirm local grant</button></div>}
 {message&&<p role="status">{message}</p>}</div>;
}
