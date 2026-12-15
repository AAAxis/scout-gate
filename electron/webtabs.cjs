// New chat, Extensions and My Library: the website's own pages, shown in the app.
//
// The renderer mounts one <webview>; this module decides everything about it.
// The page is ordinary web content and is treated as such: its own storage
// partition, sandboxed, no preload and no Node, so it can reach neither the
// local API's key nor anything in the launcher. It may only ever show the
// dashboard. Links to anywhere else open in the person's browser.
//
// Sign-in: the app posts its access token to /auth/app, which gives the page a
// web session of its own. The token travels in the request body, never in an
// address.
const {app, session, shell, systemPreferences} = require('electron');

const PARTITION = 'persist:scout-web';
// Paid GitHub management lives in the shared Extensions ('integrations') page;
// entitlement checks and upgrade/disconnect controls remain server-owned.
// 'inbox' is opened from the website's Extensions page; older links still name it.
const TABS = new Set(['scrapers', 'inbox', 'integrations', 'apps']);
const PROD = 'https://www.scoutweb.one';
// Only an unpackaged copy can be pointed at a local site.
const SITE = (!app.isPackaged && process.env.SCOUT_WEB_TABS_URL || PROD).replace(/\/+$/, '');
const ORIGINS = new Set(SITE === PROD ? [PROD, 'https://scoutweb.one'] : [new URL(SITE).origin]);

const EXTENSION_WRITES = ['rpc/set_built_in_extensions', 'shared_extensions']
    .map((path) => `*://*/rest/v1/${path}*`);

// Extensions opens this address to ask for the browser. Nothing is
// loaded from it: the app downloads its own, checksummed build.
const INSTALL_HELPER_PATH = '/app/install-helper';
// And this one to look for a newer build, without downloading it.
const CHECK_HELPER_PATH = '/app/check-helper';

let helper = null;
let installHelper = () => undefined;
let checkHelper = () => undefined;
let guest = null;
let shownFor = '';
let userId = '';

/** 'stay' in the page, open 'outside', sign in 'again', or 'block'. */
function decide(raw, origins = ORIGINS) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return 'block';
  }
  if (!origins.has(url.origin)) return url.protocol === 'https:' ? 'outside' : 'block';
  if (url.pathname === '/login') return 'again';
  // Google refuses to sign anyone in inside an embedded page.
  if (url.pathname === '/api/google/connect') return 'outside';
  return /^\/(dashboard|auth\/app|checkout|api)(\/|$)/.test(url.pathname) ? 'stay' : 'outside';
}

/** What the page asks of the browser: 'install', 'check', or nothing. */
function asksForHelper(raw, origins = ORIGINS) {
  try {
    const url = new URL(raw);
    if (!origins.has(url.origin)) return null;
    return url.pathname === INSTALL_HELPER_PATH ? 'install' : url.pathname === CHECK_HELPER_PATH ? 'check' : null;
  } catch {
    return null;
  }
}

/** What Extensions shows on the Scout Browser card: whether its browser is on this computer. */
function helperState(resource) {
  const status = resource.browserStatus;
  const busy = status === 'downloading' || status === 'installing';
  return {
    status: busy || status === 'error' || status === 'missing' ? status : status === 'ready' ? 'ready' : 'checking',
    percent: status === 'downloading' ? Math.floor(resource.progress?.percent || 0) : 0,
    megabytes: Math.round((resource.availableSize || 0) / 1e6),
    update: Boolean(status === 'ready' && resource.updateAvailable),
    // Without the stack that comes after it.
    error: status === 'error' || status === 'ready' ? (resource.error || '').split('\n')[0] : '',
    version: resource.installedVersion || '',
    // Being here at all tells the page that this app can check by hand.
    checkedAt: resource.lastCheckedAt || '',
  };
}

function sendHelper() {
  if (!helper || !guest || guest.isDestroyed() || !ORIGINS.has(safeOrigin(guest.getURL()))) return;
  guest.executeJavaScript(`window.scoutHelper = ${helper}; dispatchEvent(new Event('scout:helper')); undefined`)
      .catch(() => undefined);
}

function safeOrigin(raw) {
  try {
    return new URL(raw).origin;
  } catch {
    return '';
  }
}

/** Called for every chunk of a download; the page only hears about a change it would show. */
function showHelper(resource) {
  const next = JSON.stringify(helperState(resource));
  if (next === helper) return;
  helper = next;
  sendHelper();
}

/** The page's address for a tab: New chat can also name the chat to show. */
function hashFor(tab, chat) {
  const id = tab === 'scrapers' && /^[0-9a-f-]{36}$/i.test(chat || '') ? `/${chat}` : '';
  return `#${tab}${id}`;
}

function openOutside(raw) {
  const url = new URL(raw);
  // The browser may be signed in to another account; the site checks it's the same one.
  if (ORIGINS.has(url.origin) && url.pathname === '/api/google/connect' && userId) url.searchParams.set('as', userId);
  void shell.openExternal(url.toString());
}

/** What the page may use: copying, and the microphone (never the camera) for the chat's voice button. */
function mayUse(permission, from, media) {
  if (permission === 'clipboard-sanitized-write') return true;
  if (permission !== 'media' || media?.length !== 1 || media[0] !== 'audio') return false;
  try {
    return ORIGINS.has(new URL(from).origin);
  } catch {
    return false;
  }
}

/** Locks down whatever the renderer asks to attach. */
function prepare(win) {
  const ses = session.fromPartition(PARTITION);
  ses.setPermissionRequestHandler((_wc, permission, done, details) => {
    if (!mayUse(permission, details.requestingUrl, details.mediaTypes)) return done(false);
    // macOS asks the person once, for the whole app.
    if (permission !== 'media' || process.platform !== 'darwin') return done(true);
    systemPreferences.askForMediaAccess('microphone').then(done, () => done(false));
  });
  ses.setPermissionCheckHandler((_wc, permission, origin, details) =>
    mayUse(permission, origin, [details.mediaType]));

  // The page saves extension switches straight to the database, while agents
  // launch from the app's own copy: say when one was saved, so it is read again.
  ses.webRequest.onCompleted({urls: EXTENSION_WRITES}, (done) => {
    if (done.method === 'OPTIONS' || done.method === 'GET' || done.statusCode >= 300) return;
    if (!win.isDestroyed()) win.webContents.send('scout:web-tab', {extensionsChanged: true});
  });

  win.webContents.on('will-attach-webview', (event, prefs, params) => {
    if (params.partition !== PARTITION || params.src !== 'about:blank') {
      event.preventDefault();
      return;
    }
    delete prefs.preload;
    prefs.nodeIntegration = false;
    prefs.nodeIntegrationInSubFrames = false;
    prefs.contextIsolation = true;
    prefs.sandbox = true;
    prefs.webSecurity = true;
    prefs.webviewTag = false;
  });

  win.webContents.on('did-attach-webview', (_event, contents) => {
    guest = contents;
    shownFor = '';
    contents.setUserAgent(`${contents.getUserAgent()} ScoutDesktop/${app.getVersion()} ScoutMic/1`);
    contents.on('dom-ready', sendHelper);
    contents.on('destroyed', () => {
      if (guest === contents) guest = null;
    });
    const tell = (payload) => {
      if (!win.isDestroyed()) win.webContents.send('scout:web-tab', payload);
    };
    const guard = (event, url, _inPlace, isMainFrame) => {
      if (isMainFrame === false) return; // page previews inside the page
      const what = decide(url);
      if (what === 'stay') return;
      event.preventDefault();
      if (what === 'outside') openOutside(url);
      // Only for a page that had opened: signing in again while still opening
      // would go round for ever. open() reports that one as an error.
      if (what === 'again' && shownFor) {
        shownFor = '';
        tell({signedOut: true});
      }
    };
    contents.on('will-navigate', guard);
    contents.on('will-redirect', guard);
    contents.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (!isMainFrame) return;
      const [tab, chat] = new URL(url).hash.slice(1).split('/');
      tell({tab, chat: chat || null});
    });
    contents.setWindowOpenHandler(({url}) => {
      const ask = asksForHelper(url);
      if (ask === 'install') installHelper();
      else if (ask === 'check') checkHelper();
      else if (decide(url) !== 'block') openOutside(url);
      return {action: 'deny'};
    });
  });
}

/** Shows one tab as the person signed in to the app, reloading only for another person or workspace. */
async function open({token, tab, chat, user, org, context} = {}) {
  if (!guest || guest.isDestroyed()) return {ok: false, error: 'The page is still starting.'};
  if (!token || !TABS.has(tab)) return {ok: false, error: 'Sign in first.'};
  const key = `${user}:${org}`;
  userId = String(user || '');
  const onDashboard = () => guest && !guest.isDestroyed() && new URL(guest.getURL() || 'about:blank').pathname === '/dashboard';
  if (key === shownFor && onDashboard()) {
    await show(tab, chat, context);
    return {ok: true};
  }
  shownFor = '';
  try {
    await guest.loadURL(`${SITE}/auth/app`, {
      extraHeaders: 'Content-Type: application/x-www-form-urlencoded\nx-scout-app: 1',
      postData: [{type: 'rawData', bytes: Buffer.from(new URLSearchParams({token, tab}).toString())}],
    });
  } catch (error) {
    // ERR_ABORTED: a newer load replaced this one.
    if (error?.code !== 'ERR_ABORTED') return {ok: false, error: 'Couldn’t reach scoutweb.one. Check your connection and try again.'};
  }
  if (!onDashboard()) return {ok: false, error: 'Couldn’t open your account just now. Try again.'};
  shownFor = key;
  if (chat || context === "new-automation") await show(tab, chat, context);
  return {ok: true};
}

async function show(tab, chat, context) {
  if (tab === "scrapers" && !chat && context === "new-automation") {
    await guest.executeJavaScript(`sessionStorage.setItem("scout:new-automation", "pending"); dispatchEvent(new Event("scout:new-automation")); undefined`);
    return;
  }
  const hash = JSON.stringify(hashFor(tab, chat));
  await guest.executeJavaScript(`if (location.hash !== ${hash}) location.hash = ${hash}; undefined`);
}

/** Signing out of the app signs the page out too. */
async function clear() {
  shownFor = '';
  userId = '';
  if (guest && !guest.isDestroyed()) await guest.loadURL('about:blank').catch(() => undefined);
  await session.fromPartition(PARTITION).clearStorageData();
}

module.exports = {
  SITE, prepare, open, clear, decide, hashFor, showHelper, helperState, asksForHelper,
  onInstallHelper: (run) => {
    installHelper = run;
  },
  onCheckHelper: (run) => {
    checkHelper = run;
  },
};
