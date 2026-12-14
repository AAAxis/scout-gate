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
  it('keeps Telegram links out of the app', () => {
    expect(decide('https://t.me/scoutweb_bot?start=abc')).toBe('outside');
  });
});

describe('Scout Browser card', () => {
  it('says whether the browser is on this computer', () => {
    expect(helperState({browserStatus: 'missing', availableSize: 184499616}))
        .toEqual({status: 'missing', percent: 0, megabytes: 184, update: false, error: ''});
    expect(helperState({browserStatus: 'downloading', progress: {percent: 41.7}})).toMatchObject({status: 'downloading', percent: 41});
    expect(helperState({browserStatus: 'ready', updateAvailable: true})).toMatchObject({status: 'ready', update: true});
    expect(helperState({browserStatus: 'error', error: 'offline'})).toMatchObject({status: 'error', error: 'offline'});
    expect(helperState({browserStatus: 'idle'}).status).toBe('checking');
  });

  it('only takes the download request from the site', () => {
    expect(asksForHelper('https://www.scoutweb.one/app/install-helper')).toBe(true);
    expect(asksForHelper('https://evil.example/app/install-helper')).toBe(false);
    expect(asksForHelper('https://www.scoutweb.one/dashboard')).toBe(false);
    expect(asksForHelper('nonsense')).toBe(false);
  });
});
