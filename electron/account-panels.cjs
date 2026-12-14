// The Gmail, WhatsApp and Google Calendar extensions (extensions/gmail and so
// on): how a side panel in an agent's browser reaches the workspace's accounts
// without that browser ever holding a sign-in.
//
// The panel posts {runToken, op, args} to the loopback API. The token is made
// here at launch, for ONE extension in ONE window, and is not the start page's
// run token: that one sits in a page every launch opens, and must not read
// mail. The renderer then says who is signed in and whether the extension is
// still enabled, and this file asks the website, as that person, through a web
// session of its own that stays in the app's memory.
//
// Only the calls listed in OPS can be made, each to one fixed address.
const crypto = require('node:crypto');

const TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RATE = {perTokenPerMin: 60, globalPerMin: 600};
const ROUTE = '/v1/accounts/from-page';

const text = (value, max) => String(value ?? '').slice(0, max);
// An id becomes part of an address, so it may hold nothing that could change the address.
const id = (value) => {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(String(value ?? ''))) throw Object.assign(new Error('Not allowed'), {status: 400});
  return value;
};
const OPS = {
  gmail: {
    list: (a) => ({path: `/api/inbox/email?${new URLSearchParams({q: text(a.q, 200), ...(a.page ? {page: text(a.page, 200)} : {})})}`}),
    thread: (a) => ({path: `/api/inbox/email/${id(a.id)}`}),
    reply: (a) => ({path: `/api/inbox/email/${id(a.id)}/reply`, body: {text: text(a.text, 20001)}}),
  },
  whatsapp: {
    status: () => ({path: '/api/whatsapp'}),
    list: () => ({path: '/api/inbox/whatsapp'}),
    send: (a) => ({path: '/api/whatsapp/send', body: {to: text(a.to, 40), text: text(a.text, 4001)}}),
  },
  google_calendar: {
    list: () => ({path: '/api/calendar'}),
    add: (a) => ({path: '/api/calendar', body: {
      title: text(a.title, 201), start: text(a.start, 20), minutes: Number(a.minutes), place: text(a.place, 301),
      timeZone: text(a.timeZone, 61), key: text(a.key, 33),
    }}),
  },
};

/** One live token per extension and profile. Kept in memory: after the app restarts, the panel asks to reopen the window. */
function createPanelTokens({now = () => Date.now()} = {}) {
  const tokens = new Map();
  let hits = [];
  return {
    mint({profileId, orgId, app}) {
      if (!OPS[app] || !profileId || !orgId) return '';
      for (const [token, entry] of tokens) {
        if (entry.expiresAt <= now() || (entry.profileId === profileId && entry.app === app)) tokens.delete(token);
      }
      const token = crypto.randomBytes(32).toString('hex');
      tokens.set(token, {profileId, orgId, app, expiresAt: now() + TTL_MS});
      return token;
    },
    /** Every refusal is the same one, so an answer tells nothing about the token. */
    authorizePanel(payload) {
      const token = typeof payload.runToken === 'string' ? payload.runToken : '';
      hits = hits.filter((hit) => now() - hit.at < 60000);
      if (hits.length >= RATE.globalPerMin || hits.filter((hit) => hit.token === token).length >= RATE.perTokenPerMin) {
        return {ok: false, status: 429, body: {status: false, msg: 'Too many requests'}};
      }
      hits.push({token, at: now()});
      const entry = tokens.get(token);
      const op = entry && entry.expiresAt > now() && typeof payload.op === 'string' && Object.hasOwn(OPS[entry.app], payload.op) ?
        OPS[entry.app][payload.op] : null;
      return op ? {ok: true, entry, op} : {ok: false, status: 403, body: {status: false, msg: 'Not allowed'}};
    },
    dropForProfile(profileId) {
      for (const [token, entry] of tokens) if (entry.profileId === profileId) tokens.delete(token);
    },
    clear: () => tokens.clear(),
  };
}

/** The website as the signed-in person. `fetchSite` is a fetch with its own cookie jar, `forget` empties that jar. */
function createSite({site, fetchSite, forget = async () => {}}) {
  let signedIn = '';
  let signing = null;
  const unreachable = () => Object.assign(new Error('Couldn’t reach scoutweb.one. Check your connection and try again.'), {status: 502});

  async function signIn({token, user}) {
    await forget();
    const response = await fetchSite(`${site}/auth/app`, {
      method: 'POST', credentials: 'include',
      headers: {'Content-Type': 'application/x-www-form-urlencoded', 'x-scout-app': '1'},
      body: new URLSearchParams({token, tab: 'integrations'}).toString(),
    }).catch(() => { throw unreachable(); });
    if (!response.ok) throw Object.assign(new Error('Couldn’t open your account just now. Try again.'), {status: 502});
    signedIn = user;
  }
  const ready = async (who) => {
    while (signing) await signing.catch(() => undefined);
    if (signedIn === who.user) return;
    signing = signIn(who);
    try {
      await signing;
    } finally {
      signing = null;
    }
  };

  return {
    async call(who, org, {path, body}) {
      for (let again = false; ; again = true) {
        await ready(who);
        const response = await fetchSite(site + path, {
          method: body ? 'POST' : 'GET', credentials: 'include', cache: 'no-store',
          headers: {'x-scout-org': org, ...(body ? {'Content-Type': 'application/json'} : {})},
          ...(body ? {body: JSON.stringify(body)} : {}),
        }).catch(() => { throw unreachable(); });
        // The web session ended: nothing was done yet, so it is safe to ask once more.
        if (response.status === 401 && !again) {
          if (signedIn === who.user) signedIn = '';
          continue;
        }
        if (response.status === 204) return {data: null};
        // A website without this page yet answers with a web page, not with data.
        const json = /json/.test(response.headers.get('content-type') || '') ? await response.json().catch(() => null) : null;
        if (response.ok && json) return {data: json};
        // Answered as data rather than as a failed request: the panel shows the website's own words.
        return {error: {code: text(json?.error, 40), message: text(json?.message, 300) || 'That didn’t work. Try again in a minute.'}};
      }
    },
    async clear() {
      signedIn = '';
      await forget();
    },
  };
}

module.exports = {OPS, RATE, ROUTE, TTL_MS, createPanelTokens, createSite};
