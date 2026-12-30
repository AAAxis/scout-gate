import {describe, expect, it} from 'vitest';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {setupAction} from './environmentPresentation';
import {windowsWorkerStatus} from './windowsWorkerStatus';
const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
describe('hardware cards', () => {
  it('lists only desktop execution devices, never iOS or iPadOS client presence', () => {
    expect(source('../db/desktopDevices.ts')).toContain(".in('platform', ['macOS', 'Windows', 'Linux'])");
  });
  it('keeps responsive card dimensions uniform and surface buttons legible', () => {
    const css = source('../styles/features/phones.css');
    expect(css).toMatch(/\.hardware-grid\s*\{[^}]*grid-auto-rows: 1fr;[^}]*align-items: stretch/s);
    expect(css).toMatch(/\.hardware-card\s*\{[^}]*min-height: 260px;[^}]*width: 100%;[^}]*box-sizing: border-box/s);
    expect(css).toMatch(/\.hardware-phone\s*\{[^}]*color: var\(--ink\)/s);
    expect(css).toMatch(/\.hardware-card \.primary:disabled\s*\{[^}]*background: var\(--raised\);[^}]*color: var\(--ink-soft\);[^}]*opacity: 1/s);
    const component = source('../settings/sections/HardwareSection.tsx');
    expect(component).toContain('key={`environment:${orgId}`}');
    expect(component).toContain('key={`worker:${orgId}`}');
  });
  it('keeps four persistent cards, native host identity and no task activity block', () => {
    const s = source('../settings/sections/HardwareSection.tsx');
    for (const card of ['<EnvironmentSetup', 'aria-label="Android phone"', 'aria-label="This machine"', '<WindowsWorkerCard']) expect(s).toContain(card);
    expect(s).toContain('native?.deviceInfo?.()');
    expect(s).toContain('device.platform');
    expect(s).not.toMatch(/Reported running tasks|leadJobs|task activity/i);
    expect(s.slice(0, s.indexOf('function HardwareWorkerControls'))).not.toContain('const machine = useCloudMachine()');
    expect(s).toContain('if (!canAddPhone || busy) return;');
    expect(s).toContain('<ConnectedComputers');
  });
  it('never authorizes setup from unknown, unavailable or unauthorized states', () => {
    expect(setupAction(null)).toBe(null);
    for (const enabled of [false,true]) for (const eligible of [false,true]) for (const canSetup of [false,true]) {
      expect(setupAction({enabled, eligible, canSetup, environment:{status:'not_started',promptExecutionEnabled:false}})).toBe(enabled && eligible && canSetup ? 'setup' : null);
    }
    for (const status of ['ready','failed','suspended','not_configured','unknown']) expect(setupAction({enabled:true,eligible:true,canSetup:true,environment:{status,promptExecutionEnabled:false}})).toBe(null);
    expect(setupAction({enabled:true,eligible:true,canSetup:true,environment:{status:'provisioning',promptExecutionEnabled:false}})).toBe('retry');
  });
  it('reports worker presence without inventing task execution', () => {
    const now = Date.parse('2026-12-15T10:00:00Z');
    expect(windowsWorkerStatus('desktop', null, now)).toContain('Off');
    expect(windowsWorkerStatus(null, null, now)).toContain('unavailable');
    expect(windowsWorkerStatus('shared', null, now)).toContain('No cloud worker');
    for(const last_seen_at of [null,'invalid','2026-12-15T09:57:00Z','2026-12-15T10:01:00Z']) expect(windowsWorkerStatus('shared',{state:'running',error:null,last_seen_at},now)).toContain('unconfirmed');
    expect(windowsWorkerStatus('shared',{state:'running',error:null,last_seen_at:'2026-12-15T09:59:00Z'},now)).toContain('recent worker heartbeat');
    expect(windowsWorkerStatus('shared',{state:'pending',error:null,last_seen_at:null},now)).toBe('Setup pending');
    expect(windowsWorkerStatus('shared',{state:'error',error:'Problem',last_seen_at:null},now)).toContain('Reported problem');
  });
  it('uses read-only RLS queries for overview instead of provisioning runner GET', () => {
    const s = source('../settings/sections/WindowsWorkerCard.tsx');
    expect(s).toContain('.eq("org_id", orgId)');
    expect(s).toContain('.eq("id", orgId)');
    expect(s).not.toMatch(/runnerApi|\.insert\(|\.upsert\(/);
  });
  it('native environment bridge fixes endpoint, validates requests and forwards workspace', async () => {
    const calls: any[] = [];
    const module = {exports: {} as any};
    runInNewContext(source('../../electron/phones.cjs'), {module, process:{env:{}}, require:(name:string)=>name==='electron'?{app:{isPackaged:true}}:{}, AbortSignal,
      fetch:async (url:string, init:any)=>{calls.push({url,init});return {ok:true,status:200,json:async()=>({})};}});
    const api = module.exports.environmentApi;
    const orgId='12345678-1234-1234-1234-123456789abc';
    for(const args of [{method:'DELETE',token:'test',orgId},{method:'POST',token:'',orgId},{method:'GET',token:'test',orgId:'bad'}]) expect((await api(args)).ok).toBe(false);
    expect(calls).toHaveLength(0);
    await api({method:'GET',token:'test',orgId});
    await api({method:'POST',token:'test',orgId,body:{bypass:true}});
    expect(calls[0].url).toBe('https://www.scoutweb.one/api/environments');
    expect(calls[0].init.headers['x-scout-org']).toBe(orgId);
    expect(calls[0].init.body).toBeUndefined();
    expect(calls[1].init.body).toBe('{}');
  });
});
