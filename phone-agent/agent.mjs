import {isIP} from 'node:net';
// Scout Web phone agent: one per phone host VM.
//
// Runs Android phones as Redroid containers and carries their ADB over an
// authenticated WebSocket, so no ADB port is ever open to the internet (Redroid
// ADB has no login: an open port is a phone anyone can take over).
//
//   Only scoutweb.one's server calls the HTTP API (Bearer AGENT_SECRET):
//     GET    /health
//     GET    /phones                  -> [{id, port, state, booted}]
//     POST   /phones {id, android?}   -> {id, port}
//     DELETE /phones/:id
//     GET    /phones/:id/screen       -> PNG
//   The desktop app opens the tunnel with a short-lived ticket Scout Web signs:
//     GET    /adb/:id?ticket=<payload>.<sig>   (WebSocket; bytes <-> 127.0.0.1:port)
//   ticket payload = base64url(JSON {phone, exp}); sig = HMAC-SHA256(AGENT_SECRET).
//
// Listens on 127.0.0.1:8090 behind Caddy, which terminates TLS.

import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import WebSocket, {WebSocketServer} from 'ws';

const run = promisify(execFile);
const SECRET = process.env.AGENT_SECRET || '';
const PORT = Number(process.env.AGENT_PORT || 8090);
const MAX_PHONES = Number(process.env.MAX_PHONES || 8);
const PORT_BASE = 5600;
const IMAGES = {
  '13': 'redroid/redroid:13.0.0-latest',
  '12': 'redroid/redroid:12.0.0_64only-latest',
  '11': 'redroid/redroid:11.0.0-latest',
};
const ID = /^[a-z0-9-]{8,64}$/;

if (SECRET.length < 32) {
  console.error('AGENT_SECRET (32+ chars) is required');
  process.exit(1);
}

const name = (id) => `phone-${id}`;
const docker = (...args) => run('docker', args, {timeout: 120000, maxBuffer: 32 * 1024 * 1024});
const adbTarget = (port) => `127.0.0.1:${port}`;

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function authorized(req) {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') && safeEqual(header.slice(7), SECRET);
}

function readTicket(ticket) {
  const [payload, sig] = String(ticket || '').split('.');
  if (!payload || !sig) return null;
  const want = crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
  if (!safeEqual(sig, want)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return data.exp * 1000 > Date.now() ? data : null;
  } catch {
    return null;
  }
}

// Every phone container: name phone-<id>, ADB published on 127.0.0.1:<port>.
async function listPhones() {
  const {stdout} = await docker('ps', '-a', '--filter', 'name=^phone-', '--format', '{{.Names}}\t{{.State}}\t{{.Ports}}');
  return stdout.split('\n').filter(Boolean).map((line) => {
    const [n, state, ports] = line.split('\t');
    const port = Number((ports.match(/127\.0\.0\.1:(\d+)->5555/) || [])[1]) || null;
    return {id: n.slice('phone-'.length), state, port};
  });
}

async function phoneAddress(id) {
  try {
    const {stdout} = await docker('inspect', '--type', 'container', '--format', '{{json .NetworkSettings.Networks}}', name(id));
    const networks = Object.values(JSON.parse(stdout) || {});
    return networks.flatMap((net) => [net.IPAddress, net.GlobalIPv6Address])
      .find((address) => typeof address === 'string' && isIP(address)) ?? null;
  } catch {
    return null;
  }
}

async function booted(port) {
  try {
    await run('adb', ['connect', adbTarget(port)], {timeout: 5000});
    const {stdout} = await run('adb', ['-s', adbTarget(port), 'shell', 'getprop', 'sys.boot_completed'], {timeout: 5000});
    return stdout.trim() === '1';
  } catch {
    return false;
  }
}

async function createPhone(id, android) {
  const phones = await listPhones();
  if (phones.some((p) => p.id === id)) return phones.find((p) => p.id === id);
  if (phones.length >= MAX_PHONES) throw Object.assign(new Error('HOST_FULL'), {status: 409});
  const used = new Set(phones.map((p) => p.port));
  let port = PORT_BASE;
  while (used.has(port)) port++;
  const image = IMAGES[String(android || '13')] || IMAGES['13'];
  await docker('run', '-d', '--privileged', '--restart', 'unless-stopped', '--name', name(id),
      '--memory', '3g', '--cpus', '1.5', '-p', `127.0.0.1:${port}:5555`,
      '-v', `phone-data-${id}:/data`, image,
      'androidboot.redroid_width=720', 'androidboot.redroid_height=1280', 'androidboot.redroid_dpi=320');
  return {id, port};
}

async function deletePhone(id) {
  await docker('rm', '-f', name(id)).catch(() => undefined);
  await docker('volume', 'rm', '-f', `phone-data-${id}`).catch(() => undefined);
}

async function portOf(id) {
  return (await listPhones()).find((p) => p.id === id)?.port ?? null;
}

const send = (res, status, body, type = 'application/json') => {
  res.writeHead(status, {'Content-Type': type, 'Cache-Control': 'no-store'});
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
};

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 10000) throw Object.assign(new Error('TOO_LARGE'), {status: 413});
  }
  return raw ? JSON.parse(raw) : {};
}

// A JPEG of the screen, small enough for a live preview (~1 fps).
async function screenJpeg(port) {
  await run('adb', ['connect', adbTarget(port)], {timeout: 5000}).catch(() => undefined);
  const {stdout} = await run('sh', ['-c',
    `adb -s ${adbTarget(port)} exec-out screencap -p | convert png:- -resize 540x -quality 60 jpg:-`],
  {timeout: 15000, encoding: 'buffer', maxBuffer: 16 * 1024 * 1024});
  return stdout;
}

const KEYS = {back: 'KEYCODE_BACK', home: 'KEYCODE_HOME', recents: 'KEYCODE_APP_SWITCH', enter: 'KEYCODE_ENTER'};

// --- page text over the WebView's DevTools socket ---------------------------
// Screenshots miss what's below the fold and blur small text; the page itself
// has the exact words, comments included. The phone's browser is a WebView on a
// debuggable (userdebug) image, so it exposes a DevTools socket: forward it,
// evaluate one read-only script (plus optional clicks on "See more" / "View
// comments"), and drop the forward.
const PAGE_SCRIPT = `(async (expand) => {
  const near = (el) => { const r = el.getBoundingClientRect(); return r.height > 0 && r.bottom > -400 && r.top < innerHeight + 1600; };
  let clicked = 0;
  if (expand) {
    const re = /^(see more|\\u05e8\\u05d0\\u05d4 \\u05e2\\u05d5\\u05d3|\\u05e2\\u05d5\\u05d3|view (all |more )?(\\d+ )?(more )?(comments?|replies)|\\d+ (comments?|replies)|\\u05d4\\u05e6\\u05d2 \\u05e2\\u05d5\\u05d3 \\u05ea\\u05d2\\u05d5\\u05d1\\u05d5\\u05ea|\\d+ \\u05ea\\u05d2\\u05d5\\u05d1\\u05d5\\u05ea|\\d+ \\u05ea\\u05e9\\u05d5\\u05d1\\u05d5\\u05ea|\\u05ea\\u05d2\\u05d5\\u05d1\\u05d5\\u05ea \\u05e0\\u05d5\\u05e1\\u05e4\\u05d5\\u05ea)$/i;
    for (const el of document.querySelectorAll('[role=button], a, span, div')) {
      if (clicked >= 12) break;
      if (el.children.length > 2) continue;
      const t = (el.innerText || '').trim();
      if (t.length < 40 && re.test(t) && near(el)) { el.click(); clicked++; }
    }
    if (clicked) await new Promise((r) => setTimeout(r, 1800));
  }
  const own = (a) => { const c = a.cloneNode(true); c.querySelectorAll('[role=article]').forEach((n) => n.remove()); return (c.innerText || '').trim(); };
  const items = [...document.querySelectorAll('[role=article]')].filter(near).slice(0, 40).map((a) => {
    let depth = 0; for (let p = a.parentElement; p; p = p.parentElement) if (p.getAttribute && p.getAttribute('role') === 'article') depth++;
    const author = (a.querySelector('h2, h3, h4, strong, [data-ad-rendering-role=profile_name]')?.innerText || '').trim().slice(0, 200);
    const link = [...a.querySelectorAll('a[href]')].map((x) => x.href).find((h) => /\\/posts\\/|story_fbid|permalink|comment_id|\\/groups\\/[^/]+\\/(posts|permalink)\\//.test(h)) || null;
    return { kind: depth ? 'comment' : 'post', author, text: own(a).slice(0, 4000), link };
  });
  return { url: location.href, title: document.title, clicked, items, text: (document.body.innerText || '').slice(0, 14000) };
})`;

async function pageOf(port, expand) {
  const target = ['-s', adbTarget(port)];
  const {stdout} = await run('adb', [...target, 'shell', 'cat', '/proc/net/unix'], {timeout: 8000, maxBuffer: 8 * 1024 * 1024});
  const socket = [...new Set(stdout.match(/webview_devtools_remote_\d+|chrome_devtools_remote/g) || [])].pop();
  if (!socket) throw Object.assign(new Error('NO_BROWSER'), {status: 409});
  const fwd = (await run('adb', [...target, 'forward', 'tcp:0', `localabstract:${socket}`], {timeout: 8000})).stdout.trim();
  try {
    const pages = await (await fetch(`http://127.0.0.1:${fwd}/json`, {signal: AbortSignal.timeout(5000)})).json();
    const page = pages.find((p) => p.type === 'page' && /"visible":true/.test(p.description || '')) || pages.find((p) => p.type === 'page');
    if (!page?.webSocketDebuggerUrl) throw Object.assign(new Error('NO_PAGE'), {status: 409});
    return await new Promise((resolve, reject) => {
      const ws = new WebSocket(page.webSocketDebuggerUrl);
      const timer = setTimeout(() => { ws.terminate(); reject(new Error('PAGE_TIMEOUT')); }, 15000);
      ws.on('open', () => ws.send(JSON.stringify({id: 1, method: 'Runtime.evaluate', params: {expression: `${PAGE_SCRIPT}(${expand ? 'true' : 'false'})`, awaitPromise: true, returnByValue: true}})));
      ws.on('message', (m) => {
        const msg = JSON.parse(String(m));
        if (msg.id !== 1) return;
        clearTimeout(timer); ws.close();
        if (msg.result?.result?.value) resolve(msg.result.result.value); else reject(new Error('PAGE_EVAL_FAILED'));
      });
      ws.on('error', (e) => { clearTimeout(timer); reject(e); });
    });
  } finally {
    await run('adb', [...target, 'forward', '--remove', `tcp:${fwd}`], {timeout: 8000}).catch(() => {});
  }
}

// The desktop app's live view: same ticket as the ADB tunnel.
//   GET  /view/:id/screen?ticket=   -> JPEG
//   POST /view/:id/input?ticket=  {tap:[x,y]} | {swipe:[x1,y1,x2,y2]} | {key:'back'|'home'|'recents'|'enter'}
//                                 | {text} | {open:'https://...'}
//   POST /view/:id/page?ticket=   {expand?:true} -> {url, title, items:[{kind,author,text,link}], text}
//   (x, y are 0..1 of the screen; the phone is 720x1280. `open` views an
//   http(s) URL in the phone's browser or the app that handles it; scoutweb.one's
//   AI lead search uses swipe and open.)
async function handleView(req, res, url) {
  const match = url.pathname.match(/^\/view\/([a-z0-9-]{8,64})\/(screen|input|page)$/);
  const ticket = match && readTicket(url.searchParams.get('ticket'));
  const port = ticket && ticket.phone === match[1] ? await portOf(match[1]) : null;
  if (!port) return send(res, 401, {error: 'UNAUTHORIZED'});
  if (match[2] === 'screen' && req.method === 'GET') return send(res, 200, await screenJpeg(port), 'image/jpeg');
  if (match[2] === 'page' && req.method === 'POST') {
    const body = await readJson(req);
    try { return send(res, 200, await pageOf(port, body.expand === true)); }
    catch (e) { return send(res, e.status || 502, {error: e.message}); }
  }
  if (match[2] === 'input' && req.method === 'POST') {
    const body = await readJson(req);
    const target = ['-s', adbTarget(port), 'shell', 'input'];
    if (Array.isArray(body.tap)) {
      const x = Math.round(Math.min(1, Math.max(0, Number(body.tap[0]))) * 720);
      const y = Math.round(Math.min(1, Math.max(0, Number(body.tap[1]))) * 1280);
      await run('adb', [...target, 'tap', String(x), String(y)], {timeout: 8000});
    } else if (Array.isArray(body.swipe) && body.swipe.length === 4) {
      const [x1, y1, x2, y2] = body.swipe.map((v, i) => Math.round(Math.min(1, Math.max(0, Number(v))) * (i % 2 ? 1280 : 720)));
      await run('adb', [...target, 'swipe', String(x1), String(y1), String(x2), String(y2), '400'], {timeout: 8000});
    } else if (typeof body.open === 'string' && /^https?:\/\/[^\s'"`$\\]{1,2000}$/.test(body.open)) {
      // No shell: adb passes argv, and the pattern above keeps quotes and $ out anyway.
      await run('adb', ['-s', adbTarget(port), 'shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', `'${body.open}'`], {timeout: 10000});
    } else if (KEYS[body.key]) {
      await run('adb', [...target, 'keyevent', KEYS[body.key]], {timeout: 8000});
    } else if (typeof body.text === 'string' && body.text.length <= 500) {
      // adb input text: spaces as %s, and nothing the device shell would expand.
      const text = body.text.replace(/[^\p{L}\p{N} .,@_+-]/gu, '').replace(/ /g, '%s');
      if (text) await run('adb', [...target, 'text', text], {timeout: 8000});
    } else {
      return send(res, 400, {error: 'BAD_INPUT'});
    }
    return send(res, 200, {ok: true});
  }
  return send(res, 404, {error: 'NOT_FOUND'});
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://agent');
  try {
    if (url.pathname === '/health') return send(res, 200, {ok: true});
    if (url.pathname.startsWith('/view/')) return await handleView(req, res, url);
    if (!authorized(req)) return send(res, 401, {error: 'UNAUTHORIZED'});
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts[0] !== 'phones') return send(res, 404, {error: 'NOT_FOUND'});
    if (parts.length === 1 && req.method === 'GET') {
      const phones = await listPhones();
      for (const p of phones) {
        p.booted = p.port && p.state === 'running' ? await booted(p.port) : false;
        p.privateIp = p.state === 'running' ? await phoneAddress(p.id) : null;
      }
      return send(res, 200, {phones, max: MAX_PHONES});
    }
    if (parts.length === 1 && req.method === 'POST') {
      const {id, android} = await readJson(req);
      if (!ID.test(String(id))) return send(res, 400, {error: 'BAD_ID'});
      return send(res, 201, await createPhone(id, android));
    }
    const id = parts[1];
    if (!ID.test(String(id))) return send(res, 400, {error: 'BAD_ID'});
    if (parts.length === 2 && req.method === 'DELETE') {
      await deletePhone(id);
      return send(res, 200, {ok: true});
    }
    if (parts[2] === 'screen' && req.method === 'GET') {
      const port = await portOf(id);
      if (!port) return send(res, 404, {error: 'NOT_FOUND'});
      await run('adb', ['connect', adbTarget(port)], {timeout: 5000}).catch(() => undefined);
      const {stdout} = await run('adb', ['-s', adbTarget(port), 'exec-out', 'screencap', '-p'],
          {timeout: 15000, encoding: 'buffer', maxBuffer: 16 * 1024 * 1024});
      return send(res, 200, stdout, 'image/png');
    }
    return send(res, 404, {error: 'NOT_FOUND'});
  } catch (error) {
    console.error(req.method, url.pathname, error.message);
    return send(res, error.status || 500, {error: error.status ? error.message : 'AGENT_ERROR'});
  }
});

// ADB tunnel: the WebSocket carries raw ADB bytes to the phone's local port.
const wss = new WebSocketServer({noServer: true, maxPayload: 4 * 1024 * 1024});
server.on('upgrade', async (req, socket, head) => {
  const url = new URL(req.url, 'http://agent');
  const match = url.pathname.match(/^\/adb\/([a-z0-9-]{8,64})$/);
  const ticket = match && readTicket(url.searchParams.get('ticket'));
  const port = ticket && ticket.phone === match[1] ? await portOf(match[1]) : null;
  if (!port) {
    socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    const tcp = net.connect(port, '127.0.0.1');
    tcp.on('data', (data) => ws.readyState === ws.OPEN && ws.send(data));
    ws.on('message', (data) => tcp.write(data));
    const close = () => { tcp.destroy(); ws.close(); };
    tcp.on('error', close);
    tcp.on('close', close);
    ws.on('close', close);
    ws.on('error', close);
  });
});

server.listen(PORT, '127.0.0.1', () => console.log(`phone agent on 127.0.0.1:${PORT}`));
