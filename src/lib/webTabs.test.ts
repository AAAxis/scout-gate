import {createRequire} from 'node:module';
import {describe, expect, it, vi} from 'vitest';

// webtabs.cjs needs Electron only for its constants; a stub is enough for the pure parts.
const require = createRequire(import.meta.url);
const Module = require('node:module');
const load = Module._load;
vi.spyOn(Module, '_load').mockImplementation((...args: unknown[]) =>
  args[0] === 'electron' ? {app: {isPackaged: true}, session: {}, shell: {}} : load(...args));
const {hashFor, decide} = require('../../electron/webtabs.cjs');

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
