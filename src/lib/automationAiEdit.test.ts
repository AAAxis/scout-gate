import {describe, it, expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {applyAiEdit, readAiEdit, editDocument} from '../automations/aiEdit';
import type {ScoutAutomation} from '../types';
const before = {id:'a', name:'Before', steps:[{id:'s1',type:'wait',ms:100}], parameters:[{name:'city',type:'text',default:'Paris'}], schedule:{enabled:false}, tags:['keep'], variables:{count:10}, timeoutMs:300000} as unknown as ScoutAutomation;
const proposal = {name:'After',description:'Changed',steps:[{id:'s1',type:'wait',ms:200}],variables:{count:'20'},summary:'Wait longer',checks:['Review timing']};
describe('AI edit draft-only contract', () => {
  it('allowlists proposal fields and preserves unrelated metadata', () => {
    const result = applyAiEdit(before, readAiEdit({...proposal,parameters:[],schedule:null,id:'bad',tags:[]}));
    expect(result).toEqual({...before,name:'After',description:'Changed',steps:proposal.steps,variables:proposal.variables});
    expect(result.parameters).toBe(before.parameters);
    expect(result.schedule).toBe(before.schedule);
    expect(editDocument(before).variables).toEqual({count:'10'});
  });
  it('rejects malformed proposals and duplicate step ids', () => {
    for(const value of [null,{}, {...proposal,name:''},{...proposal,checks:[1]},{...proposal,variables:[]},{...proposal,steps:[{id:'s',type:'invented'}]},{...proposal,steps:[...proposal.steps,...proposal.steps]}]) expect(()=>readAiEdit(value)).toThrow();
  });
  it('pins native endpoint, auth/workspace headers, method and bounded body', async () => {
    const calls: any[]=[]; const module={exports:{} as any};
    runInNewContext(readFileSync(new URL('../../electron/phones.cjs',import.meta.url),'utf8'), {module,process:{env:{}},require:(n:string)=>n==='electron'?{app:{isPackaged:true}}:{},AbortSignal,fetch:async(url:string,init:any)=>{calls.push({url,init});return {ok:true,status:200,json:async()=>({})};}});
    const who={token:'fixture',orgId:'12345678-1234-1234-1234-123456789abc'};
    for(const args of [{...who,method:'DELETE'},{...who,token:''},{...who,orgId:'bad'},{...who,method:'POST',body:{text:'hi'}}]) expect((await module.exports.editAutomation(args)).ok).toBe(false);
    expect(calls).toHaveLength(0);
    await module.exports.editAutomation({...who,method:'GET'});
    await module.exports.editAutomation({...who,method:'POST',body:{text:'Wait longer',model:'deepseek',automation:editDocument(before),inputs:['city']}});
    expect(calls[0].url).toBe('https://www.scoutweb.one/api/automations/edit');
    expect(calls[0].init.headers['x-scout-org']).toBe(who.orgId);
    expect(calls[0].init.body).toBeUndefined();
    expect(JSON.parse(calls[1].init.body).inputs).toEqual(['city']);
    const main=readFileSync(new URL('../../electron/main.cjs',import.meta.url),'utf8');
    expect(main.slice(main.indexOf("ipcMain.handle('scout:automation-edit-ai'"),main.indexOf("ipcMain.handle('scout:automation-create-ai'"))).toContain('event.senderFrame !== mainWindow.webContents.mainFrame');
  });
});
