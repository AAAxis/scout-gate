import {describe, expect, it} from 'vitest';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {executionLabel, executionView} from './executionPresentation';

const source = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
const who = {orgId: '12345678-1234-1234-1234-123456789012', token: 'session-fixture'};
describe('Scout Desktop execution boundary', () => {
  it('only enables the hosted browser pilot from explicit Cloud readiness and capability', () => {
    const cloud = {cloudIncluded: true, mode: 'cloud'};
    expect(executionView({...cloud, state: 'ready', browserAvailable: true})).toEqual({kind: 'ready', browserAvailable: true});
    for (const value of [undefined, false, 'true', null]) {
      expect(executionView({...cloud, state: 'ready', browserAvailable: value})).toEqual({kind: 'ready', browserAvailable: false});
    }
    expect(executionView({...cloud, state: 'paused', browserAvailable: true})).toEqual({kind: 'paused'});
    expect(executionView({...cloud, state: 'starting', browserAvailable: true})).toEqual({kind: 'preparing'});
    expect(executionView({...cloud, mode: 'local', state: 'ready', browserAvailable: true})).toEqual({kind: 'unavailable'});
    expect(executionView({cloudIncluded: false, mode: 'cloud', state: 'ready', browserAvailable: true})).toEqual({kind: 'not-included'});
    expect(executionLabel(executionView({...cloud, state: 'ready'}))).toContain('unavailable');
  });

  it('reads a fixed, workspace-scoped Cloud setup path with no POST or redirects', async () => {
    const module: {exports: any} = {exports: {}};
    const calls: Array<{url: string; init: any}> = [];
    runInNewContext(source('electron/phones.cjs'), {
      module, process: {env: {}}, require: (name: string) => name === 'electron' ? {app: {isPackaged: true}} : {},
      AbortSignal, fetch: async (url: string, init: any) => {
        calls.push({url, init});
        return {ok: true, status: 200, json: async () => ({mode: 'cloud', state: 'ready', cloudIncluded: true, browserAvailable: true, privateField: 'do not expose'})};
      },
    });
    for (const arg of [{...who, token: ''}, {...who, orgId: 'invalid'}]) {
      expect((await module.exports.cloudExecutionStatus(arg)).ok).toBe(false);
    }
    expect(calls).toHaveLength(0);
    const result = await module.exports.cloudExecutionStatus({...who, method: 'POST', url: 'https://other.example/'});
    expect(result).toEqual({ok: true, status: 200, body: {mode: 'cloud', state: 'ready', cloudIncluded: true, browserAvailable: true}});
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://www.scoutweb.one/api/openclaw/setup');
    expect(calls[0].init).toMatchObject({method: 'GET', credentials: 'omit', redirect: 'error',
      headers: {Authorization: 'Bearer session-fixture', 'x-scout-org': who.orgId, 'x-scout-connection': 'cloud'}});
    expect(calls[0].init.body).toBeUndefined();
  });

  it('checks the IPC frame and wires an explicit separate execution entry point', () => {
    const main = source('electron/main.cjs');
    const handler = main.slice(main.indexOf("ipcMain.handle('scout:cloud-execution-status'"), main.indexOf("ipcMain.handle('scout:runner-api'"));
    expect(handler).toContain('event.senderFrame !== mainWindow.webContents.mainFrame');
    expect(handler).toContain('event.sender !== mainWindow.webContents');
    expect(source('electron/preload.cjs')).toContain("ipcRenderer.invoke('scout:cloud-execution-status'");
    expect(source('src/settings/SettingsDialog.tsx')).toContain("id: 'execution'");
    expect(source('src/App.tsx')).toContain('onOpenChat={() => {setSettingsOpen(false); showChat(null);}}');
    const section = source('src/settings/sections/ExecutionSection.tsx');
    expect(section).toContain('/browse https://example.com');
    expect(section).toContain('Interactive control, sign-in and form submission are not part');
    expect(section).toContain('User-managed local execution');
    expect(section).not.toContain('runnerApi');
  });
});
