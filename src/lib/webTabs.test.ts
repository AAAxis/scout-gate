import {createRequire} from 'node:module';
import {describe, expect, it, vi} from 'vitest';

// webtabs.cjs needs Electron only for its constants; a stub is enough for the pure parts.
const require = createRequire(import.meta.url);
const Module = require('node:module');
const load = Module._load;
vi.spyOn(Module, '_load').mockImplementation((...args: unknown[]) =>
  args[0] === 'electron' ? {app: {isPackaged: true}, session: {}, shell: {}} : load(...args));
const {hashFor, decide, helperState, asksForHelper} = require('../../electron/webtabs.cjs');

const CHAT = '5f0c1f2e-9d51-4c0e-8f5b-2d1f3a4b5c6d';

describe('the website tabs', () => {
  it('opens New chat empty, or on the chat that was clicked', () => {
    expect(hashFor('scrapers', null)).toBe('#scrapers');
    expect(hashFor('scrapers', CHAT)).toBe(`#scrapers/${CHAT}`);
  });
  it('only New chat takes a chat, and only a real id', () => {
    expect(hashFor('inbox', CHAT)).toBe('#inbox');
    expect(hashFor('scrapers', "x';alert(1)//")).toBe('#scrapers');
  });
  it('opens the shared Extensions page for paid GitHub management and keeps its OAuth return inside the dashboard', () => {
    expect(hashFor('integrations', null)).toBe('#integrations');
    expect(decide('https://www.scoutweb.one/dashboard?github=connected#integrations')).toBe('stay');
    expect(decide('https://github.com/login/oauth/authorize')).toBe('outside');
  });
  it('keeps Telegram links out of the app', () => {
    expect(decide('https://t.me/scoutweb_bot?start=abc')).toBe('outside');
  });
});

describe('Scout Browser card', () => {
  it('says whether the browser is on this computer', () => {
    expect(helperState({browserStatus: 'missing', availableSize: 184499616}))
        .toEqual({status: 'missing', percent: 0, megabytes: 184, update: false, error: '', version: '', checkedAt: ''});
    expect(helperState({browserStatus: 'downloading', progress: {percent: 41.7}})).toMatchObject({status: 'downloading', percent: 41});
    expect(helperState({browserStatus: 'ready', updateAvailable: true})).toMatchObject({status: 'ready', update: true});
    expect(helperState({browserStatus: 'error', error: 'offline'})).toMatchObject({status: 'error', error: 'offline'});
    expect(helperState({browserStatus: 'idle'}).status).toBe('checking');
    expect(helperState({browserStatus: 'ready', installedVersion: '1.2.0', lastCheckedAt: '2026-12-14T10:00:00Z', error: 'offline\n\nError: offline\n at x'}))
        .toMatchObject({version: '1.2.0', checkedAt: '2026-12-14T10:00:00Z', error: 'offline'});
  });

  it('only takes a request from the site', () => {
    expect(asksForHelper('https://www.scoutweb.one/app/install-helper')).toBe('install');
    expect(asksForHelper('https://www.scoutweb.one/app/check-helper')).toBe('check');
    expect(asksForHelper('https://evil.example/app/install-helper')).toBeNull();
    expect(asksForHelper('https://www.scoutweb.one/dashboard')).toBeNull();
    expect(asksForHelper('nonsense')).toBeNull();
  });
});
