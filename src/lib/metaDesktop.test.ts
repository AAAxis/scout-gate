import {describe,it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
describe('desktop Meta boundary',()=>{
 it('pins both scope headers and rejects alternate actions, mismatched profiles and malformed tokens',async()=>{
  const calls:any[]=[];const module={exports:{} as any};
  runInNewContext(readFileSync(new URL('../../electron/phones.cjs',import.meta.url),'utf8'),{module,process:{env:{}},require:(n:string)=>n==='electron'?{app:{isPackaged:true}}:{},AbortSignal,fetch:async(url:string,init:any)=>{calls.push({url,init});return {ok:true,status:200,json:async()=>({done:true})};}});
  const who={token:'session-fixture',orgId:'12345678-1234-1234-1234-123456789abc',agentId:'22345678-1234-1234-1234-123456789abc'};
  for(const args of [{...who,method:'DELETE'},{...who,orgId:'bad'},{...who,agentId:'bad'},{...who,token:''},...['switch','connect','remove'].map(action=>({...who,method:'POST',body:{do:action,agentId:'wrong',token:'fixture-token-long-enough'}})),{...who,method:'POST',body:{do:'connect',agentId:who.agentId,token:'short'}}])expect((await module.exports.metaApi(args)).ok).toBe(false);
  expect(calls).toHaveLength(0);
  await module.exports.metaApi({...who,method:'GET'});
  await module.exports.metaApi({...who,method:'POST',body:{do:'connect',agentId:who.agentId,token:'fixture-token-long-enough',pageId:'123',extra:'discard'}});
  expect(calls[0].url).toBe('https://www.scoutweb.one/api/meta');
  expect(calls[0].init.headers).toMatchObject({'x-scout-org':who.orgId,'x-scout-agent':who.agentId,Authorization:'Bearer session-fixture'});
  expect(calls[0].init.body).toBeUndefined();
  expect(calls[0].init.credentials).toBe('omit');
  expect(calls[1].init.redirect).toBe('error');
  expect(JSON.parse(calls[1].init.body)).toEqual({do:'connect',agentId:who.agentId,token:'fixture-token-long-enough',pageId:'123'});
  const main=readFileSync(new URL('../../electron/main.cjs',import.meta.url),'utf8');
  expect(main.slice(main.indexOf("ipcMain.handle('scout:meta-api'"),main.indexOf("ipcMain.handle('scout:automation-edit-ai'"))).toContain('event.senderFrame !== mainWindow.webContents.mainFrame');
 });
});
