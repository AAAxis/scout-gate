import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';

const require = createRequire(import.meta.url);
const {createPanelTokens, createSite, RATE} = require('../../electron/account-panels.cjs');
const {handleAccountFromPage} = require('../../electron/automation/run-token.cjs');
const {builtInExtension, materializeBuiltIns, placementName, unpackedExtensionId} = require('../../electron/built-in-extensions.cjs');

type Call = {url: string; method: string; headers: Record<string, string>; body?: string};
const reply = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});

describe('what a panel may ask', () => {
  let calls: Call[];
  let answers: Response[];
  let who: () => {token: string; user: string};
  let server: http.Server;
  let tokens: ReturnType<typeof createPanelTokens>;
  let forgotten: number;
  beforeEach(async () => {
    calls = []; answers = []; forgotten = 0;
    who = () => ({token: 'access', user: 'ann'});
    tokens = createPanelTokens();
    const site = createSite({site: 'https://site', forget: async () => { forgotten += 1; }, fetchSite: async (url: string, o: Call) => {
      calls.push({...o, url});
      return url.endsWith('/auth/app') ? reply(200, {}) : answers.shift() ?? reply(200, {ok: 1});
    }});
    const sendJson = (res: http.ServerResponse, status: number, body: unknown) => { res.writeHead(status); res.end(JSON.stringify(body)); };
    server = http.createServer((req, res) => handleAccountFromPage({req, res, tokens, sendJson,
      ask: async (entry: {orgId: string}, request: unknown) => site.call(who(), entry.orgId, request)}));
    await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done); });
  });
  afterEach(() => { server.close(); });
  const ask = async (runToken: unknown, op: unknown, args: unknown = {}) => {
    const {port} = server.address() as {port: number};
    const r = await fetch(`http://127.0.0.1:${port}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({runToken, op, args})});
    const {data, error, msg} = (await r.json()) as {data?: unknown; error?: {code: string; message: string}; msg?: string};
    return {status: r.status, data, error, msg};
  };
  const mint = (app: string, orgId = 'acme') => tokens.mint({profileId: 'p1', orgId, app});
  const asked = () => calls.filter((c) => !c.url.endsWith('/auth/app')).map((c) => `${c.method} ${c.url}`);

  it('asks as the signed-in person, for the window’s own workspace', async () => {
    expect(await ask(mint('gmail'), 'list', {q: 'a&page=x', orgId: 'other'})).toMatchObject({status: 200, data: {ok: 1}});
    expect(asked()).toEqual(['GET https://site/api/inbox/email?q=a%26page%3Dx']);
    expect(calls[1].headers['x-scout-org']).toBe('acme');
    expect(calls[0].body).toContain('token=access');
    expect(calls[1].headers).not.toHaveProperty('authorization');
  });

  it('refuses other extensions’ calls, made-up calls and strange ids', async () => {
    const gmail = mint('gmail');
    for (const op of ['send', 'add', 'status', 'constructor', '__proto__', null, {}]) expect((await ask(gmail, op)).status).toBe(403);
    for (const token of ['', 'x'.repeat(64), null]) expect((await ask(token, 'list')).status).toBe(403);
    for (const id of ['..', '../../google', 'a/b', 'a?x', '', null]) expect((await ask(gmail, 'thread', {id})).status).toBe(400);
    expect(asked()).toEqual([]);
  });

  it('a relaunch, a sign-out or a week ends a token; another extension’s stays', async () => {
    const first = mint('gmail'), wa = mint('whatsapp'), second = mint('gmail');
    expect((await ask(first, 'list')).status).toBe(403);
    expect((await ask(second, 'list')).status).toBe(200);
    expect((await ask(wa, 'list')).status).toBe(200);
    tokens.clear();
    expect((await ask(wa, 'list')).status).toBe(403);
    let now = 0;
    const timed = createPanelTokens({now: () => now});
    const old = timed.mint({profileId: 'p', orgId: 'o', app: 'gmail'});
    now = 8 * 86_400_000;
    expect(timed.authorizePanel({runToken: old, op: 'list'}).status).toBe(403);
    expect(timed.mint({profileId: 'p', orgId: '', app: 'gmail'})).toBe('');
  });

  it('signs in once, again when the session ended, and afresh for another person', async () => {
    const t = mint('whatsapp');
    await Promise.all([ask(t, 'status'), ask(t, 'list')]);
    expect(calls.filter((c) => c.url.endsWith('/auth/app'))).toHaveLength(1);
    answers = [reply(401, {error: 'UNAUTHENTICATED'})];
    expect((await ask(t, 'list')).status).toBe(200);
    expect(calls.filter((c) => c.url.endsWith('/auth/app'))).toHaveLength(2);
    who = () => ({token: 'other', user: 'bob'});
    await ask(t, 'list');
    expect(forgotten).toBe(3);
  });

  it('sends a message once, and passes on the website’s own words', async () => {
    const t = mint('whatsapp');
    answers = [reply(502, {error: 'SEND_FAILED', message: 'WhatsApp didn’t accept the message.'})];
    expect((await ask(t, 'send', {to: '+972541234567', text: 'Hi', media: {path: 'x'}})).error).toEqual({code: 'SEND_FAILED', message: 'WhatsApp didn’t accept the message.'});
    expect(asked()).toEqual(['POST https://site/api/whatsapp/send']);
    expect(JSON.parse(calls[1].body!)).toEqual({to: '+972541234567', text: 'Hi'});
    answers = [new Response('<html>', {status: 200, headers: {'content-type': 'text/html'}})];
    expect((await ask(t, 'list')).error?.message).toContain('Try again');
    who = () => { throw Object.assign(new Error('This extension is disabled'), {status: 409}); };
    expect(await ask(t, 'list')).toMatchObject({status: 409, msg: 'This extension is disabled'});
  });

  it('slows a token down', () => {
    const t = mint('gmail');
    for (let i = 0; i < RATE.perTokenPerMin; i += 1) expect(tokens.authorizePanel({runToken: t, op: 'list'}).ok).toBe(true);
    expect(tokens.authorizePanel({runToken: t, op: 'list'}).status).toBe(429);
  });
});

describe('in an agent’s browser', () => {
  const deps = {
    isLoadableExtensionDir: (dir: string) => fs.existsSync(path.join(dir, 'manifest.json')),
    copyDirectoryContents: (from: string, to: string) => fs.cpSync(from, to, {recursive: true}),
    accountPanel: (_p: unknown, app: string) => ({token: `t-${app}`, port: 1, timeZone: 'Asia/Jerusalem'}),
    webstoreCachePath: () => '/none',
  };
  const launch = async (userDataDir: string, toggles: Record<string, boolean>) =>
    (await materializeBuiltIns({id: 'p1', userDataDir, builtInExtensions: {cookie_manager: false, sms_activate: false, ...toggles}}, deps) as string[]).map((dir) => path.basename(dir));
  const prefsOf = (dir: string) => path.join(dir, 'Default', 'Preferences');
  const pinned = (dir: string): string[] => JSON.parse(fs.readFileSync(prefsOf(dir), 'utf8')).extensions.pinned_extensions;
  const idOf = (dir: string, key: string) => unpackedExtensionId(path.join(dir, placementName(builtInExtension(key)!)));

  it('loads only what is enabled, each with its own key', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scout-panel-'));
    expect(await launch(dir, {})).toEqual([]);
    expect(await launch(dir, {gmail: true, google_calendar: true})).toEqual(['Gmail', 'GoogleCalendar']);
    const at = path.join(dir, 'ScoutBundled', 'Gmail');
    expect(JSON.parse(fs.readFileSync(path.join(at, 'panel-launch.json'), 'utf8')).token).toBe('t-gmail');
    expect(fs.readdirSync(at)).toEqual(expect.arrayContaining(['app.js', 'panel.css', 'panel.js', 'sidepanel.html']));
  });

  it('is put on the toolbar once, next to what is there, and again only after being disabled', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scout-panel-'));
    fs.mkdirSync(path.join(dir, 'Default'));
    fs.writeFileSync(prefsOf(dir), JSON.stringify({other: 1, extensions: {pinned_extensions: ['mine']}}));
    await launch(dir, {gmail: true});
    expect(pinned(dir)).toEqual(['mine', idOf(dir, 'gmail')]);
    fs.writeFileSync(prefsOf(dir), JSON.stringify({extensions: {pinned_extensions: ['mine']}})); // the person took it off
    await launch(dir, {gmail: true, whatsapp: true});
    expect(pinned(dir)).toEqual(['mine', idOf(dir, 'whatsapp')]);
    await launch(dir, {whatsapp: true});
    await launch(dir, {gmail: true, whatsapp: true});
    expect(pinned(dir)).toEqual(['mine', idOf(dir, 'whatsapp'), idOf(dir, 'gmail')]);
  });
});
