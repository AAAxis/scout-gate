// Cloud Android phones: the website's /api/phones, called from main (the
// renderer can't: the site sends no CORS headers), and the local ADB tunnel.
//
// A tunnel is a TCP server on 127.0.0.1:<port>. Each connection adb opens
// becomes one WebSocket to the phone host's /adb/<id>, authorized by a ticket
// the website signed; the renderer refreshes the ticket (they last 5 minutes)
// so a reconnect still gets in. Nothing listens beyond loopback.

const net = require('node:net');
const WebSocket = require('ws');

// Only an unpackaged copy can be pointed at a local site, as in webtabs.cjs.
const SITE = (process.env.SCOUT_WEB_TABS_URL && !require('electron').app?.isPackaged && process.env.SCOUT_WEB_TABS_URL ||
  'https://www.scoutweb.one').replace(/\/+$/, '');
const tunnels = new Map(); // phoneId -> {server, port, url, sockets:Set}

async function phonesApi({method = 'GET', path = '', token, body}) {
  if (!/^(\/[0-9a-f-]{36}(\/ticket)?)?$/.test(path) || !['GET', 'POST', 'DELETE'].includes(method)) {
    return {ok: false, status: 400, body: {message: 'Bad request'}};
  }
  if (!token) {
    return {ok: false, status: 401, body: {message: 'Sign in first.'}};
  }
  return siteApi(`/api/phones${path}`, {method, token, body});
}

// Where the workspace's jobs run: its cloud machine or this computer.
async function runnerApi({method = 'GET', token, body}) {
  if (!['GET', 'POST'].includes(method) || !token) {
    return {ok: false, status: 401, body: {message: 'Sign in first.'}};
  }
  return siteApi('/api/runners/mode', {method, token, body});
}

// Fixed environment endpoint; server enforces membership, ownership and entitlement.
async function environmentApi({method = 'GET', token, orgId}) {
  if (!['GET', 'POST'].includes(method) || typeof token !== 'string' || !token ||
      !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(String(orgId))) {
    return {ok: false, status: 400, body: {message: 'Bad environment request'}};
  }
  return siteApi('/api/environments', {method, token, orgId, body: method === 'POST' ? {} : undefined});
}

// Read only, explicitly hosted OpenClaw. Do not change the selected connection,
// send a provider credential or accept a caller-controlled URL.
async function cloudExecutionStatus({token, orgId}) {
  if (typeof token !== 'string' || !token || typeof orgId !== 'string' ||
      !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(orgId)) {
    return {ok: false, status: 400, body: {}};
  }
  const result = await siteApi('/api/openclaw/setup', {
    method: 'GET', token, orgId, connection: 'cloud', redirect: 'error', timeout: 12000,
  });
  if (!result.ok) return {ok: false, status: result.status, body: {}};
  const body = result.body;
  // Only the public, scoped capability flags leave this process. Old servers may
  // omit browserAvailable; omission must not be interpreted as availability.
  return {ok: true, status: result.status, body: {
    mode: body?.mode === 'cloud' ? 'cloud' : null,
    state: ['choose', 'deploy', 'resume', 'starting', 'configure', 'paused', 'ready', 'member', 'unavailable'].includes(body?.state) ? body.state : 'unavailable',
    cloudIncluded: body?.cloudIncluded === true,
    ...(typeof body?.browserAvailable === 'boolean' ? {browserAvailable: body.browserAvailable} : {}),
  }};
}

// "Create with AI" on Automations: a description in, steps out. A hard request
// can take the site two or three tries.
async function createAutomation({token, text}) {
  if (!token) {
    return {ok: false, status: 401, body: {message: 'Sign in first.'}};
  }
  return siteApi('/api/automations/create', {method: 'POST', token, body: {text: String(text || '')}, timeout: 200000});
}

// Only the scoped Meta setup contract: no posting or workspace-wide switch.
async function metaApi({method = 'GET', token, orgId, agentId, body}) {
  const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  if (!['GET', 'POST'].includes(method) || typeof token !== 'string' || !token ||
      !uuid.test(String(orgId)) || !uuid.test(String(agentId))) {
    return {ok: false, status: 400, body: {error: 'BAD_REQUEST'}};
  }
  let payload;
  if (method === 'POST') {
    if (!body || body.agentId !== agentId || !['connect', 'remove'].includes(body.do) ||
        (body.do === 'connect' && (typeof body.token !== 'string' || !/^[\x21-\x7e]{20,1000}$/.test(body.token) ||
          (body.pageId !== undefined && (typeof body.pageId !== 'string' || !/^[0-9]{1,100}$/.test(body.pageId)))))) {
      return {ok: false, status: 400, body: {error: 'BAD_REQUEST'}};
    }
    payload = body.do === 'remove' ? {do: 'remove', agentId} :
      {do: 'connect', agentId, token: body.token, ...(body.pageId ? {pageId: body.pageId} : {})};
  }
  const result = await siteApi('/api/meta', {method, token, orgId, agentId, body: payload, redirect: 'error'});
  // Never surface transport text (or an untrusted response message) that could contain credentials.
  if (!result.ok) return {ok: false, status: result.status, body: {error: result.body?.error || 'FAILED'}};
  return result;
}

// Existing edit service; never accepts a caller-selected URL or arbitrary method.
async function editAutomation({method = 'GET', token, orgId, body}) {
  if (!['GET', 'POST'].includes(method) || typeof token !== 'string' || !token ||
      !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(String(orgId))) {
    return {ok: false, status: 400, body: {message: 'Invalid AI edit request.'}};
  }
  if (method === 'POST' && (!body || typeof body.text !== 'string' || body.text.trim().length < 4 ||
      body.text.length > 4000 || !['deepseek', 'gpt', 'kimi'].includes(body.model) ||
      !body.automation || !Array.isArray(body.automation.steps) || JSON.stringify(body).length > 120000)) {
    return {ok: false, status: 400, body: {message: 'Invalid AI edit request.'}};
  }
  return siteApi('/api/automations/edit', {method, token, orgId,
    body: method === 'POST' ? {text: body.text, model: body.model, automation: body.automation, inputs: body.inputs} : undefined,
    timeout: 300000});
}

// Deletes a chat the person started, with its pages and pictures.
async function deleteChat({id, token}) {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(String(id))) {
    return {ok: false, status: 400, body: {message: 'Bad request'}};
  }
  if (!token) {
    return {ok: false, status: 401, body: {message: 'Sign in first.'}};
  }
  return siteApi(`/api/chats/${id}`, {method: 'DELETE', token, timeout: 30000});
}

// The apps the workspace built in New chat: which there are, an app's tables
// (`app`), and rows a "Save to app" step found (`body`).
async function appsApi({token, orgId, app, body}) {
  if (!token || !/^[0-9a-f-]{36}$/i.test(String(orgId))) {
    return {ok: false, status: 401, body: {message: 'Sign in first.'}};
  }
  const query = !body && app !== undefined ? `?app=${encodeURIComponent(String(app))}` : '';
  return siteApi(`/api/apps${query}`, {method: body ? 'POST' : 'GET', token, body, orgId});
}

// Saves for a run, as the member `who` names. Throws the reason in words.
async function saveToApp(who, request) {
  const out = await appsApi({...who, body: request});
  if (!out.ok || !Array.isArray(out.body?.failed)) {
    throw new Error(out.body?.message || `Scout Web answered ${out.status}`);
  }
  return out.body;
}

async function siteApi(route, {method, token, body, orgId, agentId, connection, redirect = 'follow', timeout = 90000}) {
  try {
    const res = await fetch(`${SITE}${route}`, {
      method,
      credentials: 'omit',
      redirect,
      headers: {
        'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json',
        ...(orgId ? {'x-scout-org': orgId} : {}),
        ...(agentId ? {'x-scout-agent': agentId} : {}),
        ...(connection ? {'x-scout-connection': connection} : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeout),
    });
    return {ok: res.ok, status: res.status, body: await res.json().catch(() => ({}))};
  } catch (error) {
    return {ok: false, status: 0, body: {message: `Can't reach Scout Web: ${error.message}`}};
  }
}

function pipe(sock, url) {
  const ws = new WebSocket(url, {handshakeTimeout: 15000});
  const pending = [];
  ws.on('open', () => {
    for (const chunk of pending) ws.send(chunk);
    pending.length = 0;
  });
  sock.on('data', (data) => (ws.readyState === WebSocket.OPEN ? ws.send(data) : pending.push(data)));
  ws.on('message', (data) => sock.write(data));
  const close = () => {
    sock.destroy();
    ws.terminate();
  };
  ws.on('close', close);
  ws.on('error', close);
  sock.on('close', close);
  sock.on('error', close);
}

// Start (or refresh the ticket of) a phone's tunnel. Resolves with its port.
function openTunnel(phoneId, url) {
  if (!/^[0-9a-f-]{36}$/.test(String(phoneId)) || !/^wss:\/\/[^/]+\/adb\//.test(String(url))) {
    return Promise.resolve({ok: false, error: 'Bad tunnel request'});
  }
  const existing = tunnels.get(phoneId);
  if (existing) {
    existing.url = url;
    return Promise.resolve({ok: true, port: existing.port});
  }
  return new Promise((resolve) => {
    const entry = {url, port: 0, sockets: new Set(), server: null};
    entry.server = net.createServer((sock) => {
      entry.sockets.add(sock);
      sock.on('close', () => entry.sockets.delete(sock));
      pipe(sock, entry.url);
    });
    entry.server.on('error', (error) => resolve({ok: false, error: error.message}));
    entry.server.listen(0, '127.0.0.1', () => {
      entry.port = entry.server.address().port;
      tunnels.set(phoneId, entry);
      resolve({ok: true, port: entry.port});
    });
  });
}

function closeTunnel(phoneId) {
  const entry = tunnels.get(phoneId);
  if (!entry) return;
  tunnels.delete(phoneId);
  for (const sock of entry.sockets) sock.destroy();
  entry.server.close();
}

// The live preview: the host's /view endpoints, authorized by the same ticket
// as the tunnel. `ticketUrl` is the wss://host/adb/<id>?ticket=... the site gave.
async function phoneView({ticketUrl, action, body}) {
  const m = String(ticketUrl || '').match(/^wss:\/\/([^/]+)\/adb\/([0-9a-f-]{36})\?ticket=([A-Za-z0-9_.-]+)$/);
  if (!m || !['screen', 'input'].includes(action)) {
    return {ok: false, error: 'Bad view request'};
  }
  const [, host, phoneId, ticket] = m;
  try {
    const res = await fetch(`https://${host}/view/${phoneId}/${action}?ticket=${ticket}`, {
      method: action === 'screen' ? 'GET' : 'POST',
      headers: {'Content-Type': 'application/json'},
      body: action === 'input' ? JSON.stringify(body || {}) : undefined,
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) return {ok: false, status: res.status, error: `Phone host answered ${res.status}`};
    if (action === 'screen') {
      return {ok: true, jpeg: Buffer.from(await res.arrayBuffer()).toString('base64')};
    }
    return {ok: true};
  } catch (error) {
    return {ok: false, error: error.message};
  }
}

const openTunnels = () => Object.fromEntries([...tunnels].map(([id, t]) => [id, t.port]));

function closeAll() {
  for (const id of [...tunnels.keys()]) closeTunnel(id);
}

module.exports = {metaApi, editAutomation, environmentApi, cloudExecutionStatus, appsApi, saveToApp, phoneView, phonesApi, runnerApi, createAutomation, deleteChat, openTunnel, closeTunnel, openTunnels, closeAll};
