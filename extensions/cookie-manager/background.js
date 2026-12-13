importScripts('cookie-format.js');

const SEED_IMPORTED_KEY = 'scoutSeedCookiesImported';
const SEED_SIGNATURE_KEY = 'scoutSeedCookiesSignature';
const SYNC_STATE_KEY = 'scoutSyncState';

// ---- push cadence -----------------------------------------------------------
// run-token.cjs's COOKIE_RATE allows 12 pushes/token/minute with a sliding 60s
// window. PUSH_DEBOUNCE_MS alone only coalesces bursts closer together than
// itself; changes spaced further apart (ad/analytics/session-refresh churn is
// routinely 3-5s apart) would each fire their own push and can reach the cap.
// PUSH_MIN_INTERVAL_MS is a floor under the debounce for exactly that case,
// with some headroom (10/min).
// PUSH_RETRY_DELAY_MS/PUSH_RATE_LIMIT_RETRY_DELAY_MS back a single bounded
// retry after an automatic push fails outright -- see
// `retryQueued` below for how that stays bounded rather than a hot loop.
const PUSH_DEBOUNCE_MS = 3000;
const PUSH_MIN_INTERVAL_MS = 6000;
const PUSH_RETRY_DELAY_MS = 10000;
const PUSH_RATE_LIMIT_RETRY_DELAY_MS = 65000;

function reportUnhandled(context) {
  return (error) => console.error(`Scout cookie sync: ${context} failed`, error);
}

async function hashText(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

// ---- launch config ---------------------------------------------------------
// scout-launch.json is written per launch by built-in-extensions.cjs and only
// when the launcher minted a run token. Absent file => the extension is
// running outside a profile launch (or minting failed): nothing is auto-saved,
// everything else still works.
async function launchConfig() {
  try {
    const response = await fetch(chrome.runtime.getURL('scout-launch.json'));
    if (!response.ok) return null;
    const parsed = await response.json();
    return parsed.token && parsed.apiPort ? parsed : null;
  } catch {
    return null;
  }
}

// The theme this launch was opened with, written by built-in-extensions.cjs.
// Absent when the extension is running outside a profile launch.
async function sessionData() {
  try {
    const response = await fetch(chrome.runtime.getURL('scout-session.json'));
    if (!response.ok) return null;
    const parsed = await response.json();
    return parsed || null;
  } catch {
    return null;
  }
}

// ---- sync state --------------------------------------------------------------
// Everything auto-save and its badge need lives here, not in module-scope
// variables: a service worker can be evicted between any two lines, and the
// next event wakes a fresh instance with no memory of what this one was doing.
//
//   reachable       true unless the last launcher round trip's fetch() itself
//                    threw (nothing was listening). An HTTP error status
//                    (403/429/5xx) still counts as reachable:true -- the
//                    launcher answered, it just refused or rejected.
//   lastErrorKind    '' | 'network' | 'refused' | 'server-error' |
//                    'rate-limited' | 'other-workspace' | 'saved-none' |
//                    'internal'. 'network' is the only kind that pairs with
//                    reachable:false; the rest are answered rejections of
//                    one shape or another. 'refused' (HTTP 403, "Not
//                    allowed") is specifically a dead/invalid run token;
//                    'server-error' is everything else non-2xx (5xx, or an
//                    unparseable body) and says nothing about the token.
//   signature        SHA-256 hex digest of ScoutCookieFormat.jarSignature(),
//                    not the raw tab-separated dump: that string is
//                    hundreds of KB for a real jar and this is rewritten on
//                    close to every cookie change. Opaque outside this file;
//                    only ever compared for equality.
//   pushTokenHash    SHA-256 hex digest of the run token signature/inSync
//                    above were captured under. A fresh token is minted every
//                    launch but this record's directory (and its storage)
//                    survives into the next one; compared against the current
//                    token on every push so a stale watermark from a
//                    previous launch can never short-circuit a real push.
//   lastAttemptAt    epoch ms of the last actual network push attempt (not
//                    the time it was scheduled); backs PUSH_MIN_INTERVAL_MS.
const DEFAULT_SYNC = {
  available: false, inSync: false, reachable: true, lastError: '', lastErrorKind: '',
  signature: '', pushTokenHash: '', pushPending: false, lastAttemptAt: 0,
};

async function getSyncState() {
  const stored = await chrome.storage.local.get(SYNC_STATE_KEY);
  return {...DEFAULT_SYNC, ...(stored[SYNC_STATE_KEY] || {})};
}

// Writes are serialized through one promise chain rather than each doing its
// own get-then-set: two overlapping calls (e.g. schedulePush's fire-and-forget
// `pushPending:true` landing mid-flight of a push's terminal patch) would
// otherwise both read the same "before" state and the later set() would
// silently discard whatever the earlier one wrote. The chain link that fails
// is still reported to ITS caller (the returned promise rejects normally);
// only the shared `syncStateChain` itself is normalized back to resolved so
// one bad write cannot wedge every write after it.
let syncStateChain = Promise.resolve();

function setSyncState(patch) {
  const result = syncStateChain.then(async () => {
    const next = {...await getSyncState(), ...patch};
    await chrome.storage.local.set({[SYNC_STATE_KEY]: next});
    await updateBadge(next);
    return next;
  });
  syncStateChain = result.catch(() => undefined);
  return result;
}

// ---- badge -----------------------------------------------------------------
// One glance at the toolbar answers "did my session make it to the launcher".
// reachable:false, lastErrorKind:'refused', and lastErrorKind:'rate-limited'
// are kept visually distinct (Important 3): a dead token, a live-but-refused
// server error, and a throttled-but-self-clearing connection are all very
// different from the launcher process not answering at all, and collapsing
// them into one red bang was actively misleading for the one class of bug
// this whole feature exists to fix (a stale/expired run token).
//
// The '×' glyph specifically means "your run token looks dead". 'server-error'
// (any 5xx, or an unparseable body) never gets a dedicated glyph -- it falls
// through to pending/inSync, same as the app-level kinds.
async function updateBadge(sync) {
  const state = sync || await getSyncState();
  let text = '';
  let color = '#1a7f3c';
  if (state.available) {
    if (!state.reachable) {
      text = '!';
      color = '#d53c32';
    } else if (state.lastErrorKind === 'refused') {
      text = '×';
      color = '#d53c32';
    } else if (state.lastErrorKind === 'rate-limited') {
      text = '⏱';
      color = '#b45309';
    } else if (state.pushPending) {
      text = '…';
      color = '#b45309';
    }
    // In-sync deliberately shows NO badge. A steady-state green check on the
    // toolbar icon reads as clutter, not information -- the badge exists to
    // flag problems.
  }
  try {
    await chrome.action.setBadgeText({text});
    await chrome.action.setBadgeBackgroundColor({color});
  } catch (error) {
    // Badge is decoration; never let it fail a sync. Still logged (not a bare
    // catch) so a broken action API is not invisible.
    console.error('Scout cookie sync: failed to update badge', error);
  }
}

// ---- launcher round trip -----------------------------------------------------
// Classifies every failure: a thrown fetch (nothing answered) is 'network'.
// A response that parses but carries status:false or a non-2xx is split three ways by status
// code: 429 is 'rate-limited' (self-clearing, unlike a dead token); 403 is
// 'refused', run-token.cjs's one and only "Not allowed" refusal, i.e.
// specifically a dead/invalid/expired run token; everything else (5xx, or a
// 200 whose body would not parse) is 'server-error' and says nothing about
// the token -- run-token.cjs's own work() failures (a dead proxy, a
// renderer-side throw like loadEntries) surface as exactly this, not as 403.
// 409 is the one refusal that is not a fault: the launcher has moved to a
// different workspace, so this profile's sets are not the ones it can write.
// Kept distinct from 'refused' because the remedy is the opposite -- relaunching
// is what fixes a dead token and is exactly the wrong advice here, where
// switching the workspace back resumes a session that is otherwise fine.
function classifyStatus(status) {
  if (status === 429) return 'rate-limited';
  if (status === 403) return 'refused';
  if (status === 409) return 'other-workspace';
  return 'server-error';
}

async function fetchLauncher(url, payload) {
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(payload),
    });
  } catch (error) {
    return {ok: false, kind: 'network', message: error && error.message ? error.message : String(error)};
  }
  let body;
  try {
    body = await response.json();
  } catch {
    return {
      ok: false, kind: classifyStatus(response.status),
      message: `Launcher answered HTTP ${response.status} with a response that could not be parsed.`,
    };
  }
  if (response.ok && body && body.status) {
    return {ok: true, body};
  }
  return {
    ok: false,
    kind: classifyStatus(response.status),
    message: (body && body.msg) || `Launcher answered HTTP ${response.status}`,
  };
}

// ---- push (browser -> launcher) --------------------------------------------
async function pushToLauncher() {
  try {
    const config = await launchConfig();
    if (!config) {
      await setSyncState({available: false, pushPending: false});
      return {ok: false, error: 'This window was not launched from Scout Web.'};
    }
    let state = await setSyncState({available: true});

    // A fresh run token is minted every launch, but this state record's
    // storage survives into the next one (Important 8). If the token this
    // watermark was captured under does not match the current launch's, the
    // watermark cannot be trusted -- it may describe a set that was deleted
    // or reassigned since. Reset before the unchanged-shortcut below ever
    // gets a chance to read it.
    const tokenHash = await hashText(config.token);
    if (state.pushTokenHash !== tokenHash) {
      // The error fields go with the watermark: they describe an attempt made
      // against a token that no longer exists.
      state = await setSyncState({
        inSync: false, signature: '', pushTokenHash: tokenHash,
        lastError: '', lastErrorKind: '',
      });
    }

    if (state.lastAttemptAt) {
      const elapsed = Date.now() - state.lastAttemptAt;
      // A negative elapsed value only happens if the system clock moved
      // backwards (NTP correction) -- treat that as "the floor is already
      // satisfied" rather than computing a wait as large as the rollback
      // itself, which would otherwise recompute identically (blocking
      // automatic sync for the rollback's whole duration) on every re-entry.
      if (elapsed >= 0 && elapsed < PUSH_MIN_INTERVAL_MS) {
        queuePush(Math.min(PUSH_MIN_INTERVAL_MS - elapsed, PUSH_MIN_INTERVAL_MS));
        return {ok: false, error: 'Waiting for the minimum interval between pushes.'};
      }
    }

    const cookies = await chrome.cookies.getAll({});
    const signature = await hashText(ScoutCookieFormat.jarSignature(cookies));
    // The shortcut requires a clean last attempt, not just a matching
    // signature: skipping the fetch while an unresolved lastErrorKind sits in
    // state would let a transient failure (network blip, a 5xx) stick
    // forever once the jar goes quiet, since nothing would ever run the real
    // request that could clear it.
    if (state.inSync && state.signature === signature && !state.lastErrorKind) {
      await setSyncState({pushPending: false});
      return {ok: true, unchanged: true};
    }

    await setSyncState({lastAttemptAt: Date.now()});
    const result = await fetchLauncher(
        `http://127.0.0.1:${config.apiPort}/v1/cookies/push-from-profile`,
        {runToken: config.token, cookies});

    if (!result.ok) {
      await setSyncState({
        reachable: result.kind !== 'network', pushPending: false,
        lastError: result.message, lastErrorKind: result.kind,
      });
      queueRetry(result.kind);
      return {ok: false, error: result.message};
    }
    retryQueued = false;

    const saved = Number(result.body.saved) || 0;
    // useAutomationBridge.ts refuses to persist a push that normalizes to
    // zero cookies (guards against wiping a saved set from a transient empty
    // jar) and answers 200 {status:true, saved:0} for it -- indistinguishable
    // from a real success by status code alone. Treating that as synced would
    // advance the watermark past a jar that was never actually saved, and a
    // later push of the *same* jar would then be skipped as "unchanged"
    // forever. Only a genuinely empty local jar (nothing was ever going to be
    // saved) is allowed to count as in sync.
    if (saved === 0 && cookies.length > 0) {
      const message = 'Launcher did not save the pushed cookies (none were recognizable).';
      await setSyncState({
        reachable: true, inSync: false, pushPending: false,
        lastError: message, lastErrorKind: 'saved-none',
      });
      return {ok: false, error: message};
    }
    await setSyncState({
      reachable: true, inSync: true, signature, pushPending: false,
      lastError: '', lastErrorKind: '',
    });
    return {ok: true};
  } catch (error) {
    // Nothing above this point (config/state lookups, chrome.cookies.getAll,
    // hashing) was inside a catch -- a throw there used to escape as an
    // unhandled rejection from the fire-and-forget `void pushToLauncher()`
    // callers, leaving `pushPending:true` stuck with no lastError to explain
    // it. Wrapping the whole body closes that.
    const message = error && error.message ? error.message : String(error);
    console.error('Scout cookie sync: push crashed', error);
    await setSyncState({
      pushPending: false, lastError: message, lastErrorKind: 'internal',
    }).catch(reportUnhandled('persisting push crash state'));
    return {ok: false, error: message};
  }
}

// A single bounded retry after an automatic push fails outright -- not a
// backoff sequence, exactly one attempt (Important 4), so it can never become
// a hot loop: `retryQueued` blocks a second retry from being queued off the
// first retry's own failure, and any genuine cookie change (schedulePush)
// clears it, since a real change deserves its own fresh attempt rather than
// counting against this budget.
let retryQueued = false;

function queueRetry(kind) {
  if (retryQueued) {
    // This failure WAS the retry attempt, and it failed too: stop here
    // rather than queue another, and wait for the next real cookies.onChanged
    // (schedulePush resets this flag) instead of looping.
    retryQueued = false;
    return;
  }
  retryQueued = true;
  queuePush(kind === 'rate-limited' ? PUSH_RATE_LIMIT_RETRY_DELAY_MS : PUSH_RETRY_DELAY_MS);
  void setSyncState({pushPending: true}).catch(reportUnhandled('marking retry pending'));
}

let pushTimer = 0;

function queuePush(delayMs) {
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    pushTimer = 0;
    void pushToLauncher().catch(reportUnhandled('automatic push'));
  }, delayMs);
}

function schedulePush() {
  // Only write when the flag is actually changing: an idle jar generates two
  // onChanged events per imported cookie, and re-persisting the same
  // multi-field state record (Important 6) on every single one of them for no
  // observable change is the write-volume problem, not just the signature
  // field's size.
  if (!pushTimer) void setSyncState({pushPending: true}).catch(reportUnhandled('marking push pending'));
  retryQueued = false;
  queuePush(PUSH_DEBOUNCE_MS);
}

// ---- import ----------------------------------------------------------------
function cookieUrl(cookie) {
  if (cookie.url) return cookie.url;
  const domain = String(cookie.domain || '').replace(/^\./, '');
  const path = cookie.path || '/';
  return `${cookie.secure ? 'https' : 'http'}://${domain}${path}`;
}

// Returns both how many cookies actually made it into the browser and how
// many did not (a raw entry that failed to normalize counts the same as one
// chrome.cookies.set rejected): a caller that only reads `count` must not be
// able to mistake "500 sent, 500 failed" for "the source had nothing"
// (Important 2).
async function importCookies(rawCookies) {
  let imported = 0;
  let failed = 0;
  for (const raw of rawCookies) {
    const cookie = ScoutCookieFormat.normalizeCookie(raw);
    if (!cookie) {
      failed++;
      continue;
    }
    try {
      const details = {
        url: cookieUrl(cookie),
        name: cookie.name,
        value: cookie.value,
        path: cookie.path,
        secure: cookie.secure,
        httpOnly: cookie.httpOnly,
        sameSite: cookie.sameSite,
      };
      // A __Host- cookie belongs to one exact host, and Chrome refuses to set it
      // when any domain is given. Sites keep sign-ins in these.
      if (cookie.domain && !cookie.name.startsWith('__Host-')) details.domain = cookie.domain;
      if (cookie.expirationDate) details.expirationDate = cookie.expirationDate;
      await chrome.cookies.set(details);
      imported++;
    } catch (error) {
      failed++;
      console.warn('Scout cookie import failed', cookie.domain, cookie.name, error);
    }
  }
  return {count: imported, failed};
}

// ---- messages --------------------------------------------------------------
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  void (async () => {
    try {
      switch (message && message.type) {
        case 'toolbar-theme':
          // The panel telling us what prefers-color-scheme actually resolved to
          // in this browser, which beats the appearance the launcher guessed at
          // launch. Sent on open and on every flip while it is open.
          applyActionIcon(Boolean(message.dark));
          sendResponse({ok: true});
          return;
        case 'import-cookies':
          sendResponse(await importCookies(message.cookies));
          return;
        default:
          sendResponse({ok: false, error: 'Unknown message'});
      }
    } catch (error) {
      // A handler throwing here (rather than returning an error shape) would
      // leave sendResponse uncalled and the panel's await hanging forever with
      // nothing on screen -- the same class of silent failure this rewrite
      // exists to close, just one layer up from the network calls.
      const errorMessage = error && error.message ? error.message : String(error);
      console.error('Scout cookie sync: message handler failed', message && message.type, error);
      sendResponse({ok: false, error: errorMessage});
    }
  })();
  return true;
});

// ---- per-profile auto-seed on first launch ---------------------------------
// Unchanged contract from v1: electron bundles seed-cookies.json only when the
// profile has a cookie source assigned; imported once per signature.
async function importSeedCookiesIfPresent() {
  let response;
  try {
    response = await fetch(chrome.runtime.getURL('seed-cookies.json'));
  } catch {
    // No seed-cookies.json bundled for this profile -- nothing to seed, the
    // normal case for a profile with no cookie source assigned.
    return;
  }
  if (!response.ok) return;
  let payload;
  try {
    payload = await response.json();
  } catch (error) {
    // The file exists but is not valid JSON, unlike the two returns above:
    // that is a packaging bug, not "nothing to seed", and silently dropping
    // every seed cookie here would be indistinguishable from the normal case.
    console.error('Scout cookie sync: seed-cookies.json is present but could not be parsed', error);
    return;
  }
  const cookies = Array.isArray(payload) ? payload :
    Array.isArray(payload && payload.cookies) ? payload.cookies : [];
  const signature = ScoutCookieFormat.jarSignature(cookies);
  const state = await chrome.storage.local.get([SEED_IMPORTED_KEY, SEED_SIGNATURE_KEY]);
  if (state[SEED_IMPORTED_KEY] && state[SEED_SIGNATURE_KEY] === signature) return;
  const result = await importCookies(cookies);
  if (!result.count) return;
  await chrome.storage.local.set({
    [SEED_IMPORTED_KEY]: true,
    [SEED_SIGNATURE_KEY]: signature,
  });
}

// ---- side panel on toolbar click ---------------------------------------------
// The action has no default_popup, so without this the toolbar button does
// nothing at all. Registered on both lifecycle events for the reason
// extensions/onlinesim-sms/background.js does: onInstalled fires once for a
// freshly copied extension directory, onStartup on every later browser start,
// and a worker evicted between them has to re-assert the behaviour.
//
// chrome.sidePanel.open() is not usable here instead: it requires a user
// gesture, which is why the panel cannot be opened for the user at launch.
function registerPanelBehavior() {
  if (!chrome.sidePanel) return;
  chrome.sidePanel.setPanelBehavior({openPanelOnActionClick: true})
      .catch(reportUnhandled('registering side panel behavior'));
}

// ---- action icon, per toolbar theme -----------------------------------------
// Chrome never re-tints an extension's action icon, and the toolbar is
// near-white in one theme and near-charcoal in the other, so one bitmap is
// legible in at most one of them. We ship both inks (see
// scripts/panel-icon-art.cjs) and choose here.
//
// Two signals, in order of when they become available:
//
//   1. `toolbarDark` in scout-session.json -- the appearance the launcher
//      resolved at launch, written by built-in-extensions.cjs. Available before
//      anything is opened, which is the only moment that matters for an icon
//      the user has not clicked yet.
//   2. the panel's own prefers-color-scheme, messaged in by sidepanel.js when
//      it opens and whenever it flips. Strictly better evidence -- it is the
//      rendering engine's own answer rather than another process's guess -- but
//      it does not exist until the user opens the panel once.
//
// Wrong-but-visible is the failure mode either way: both inks are legible
// enough to click, so a mis-guess is a cosmetic mismatch and never a lost
// button. That is why 1 is allowed to be a guess at all.
const ICON_SIZES = [16, 32, 48, 128];
let appliedIconDark = null;

function applyActionIcon(dark) {
  if (dark === appliedIconDark) return;
  appliedIconDark = dark;
  const dir = dark ? 'on-dark' : 'on-light';
  const path = {};
  for (const size of ICON_SIZES) {
    path[size] = `icons/${dir}/icon-${size}.png`;
  }
  // Callback form, not the promise: setIcon resolves through a callback on
  // every Chrome that has it, and the promise overload is newer than the floor
  // this extension supports.
  try {
    chrome.action.setIcon({path}, () => void chrome.runtime.lastError);
  } catch (error) {
    console.warn('Scout: could not set the action icon', error);
  }
}

async function applyActionIconFromSession() {
  const data = await sessionData();
  // No session file means this window was not launched from the launcher, and
  // there is nothing to read a theme from. Leave the manifest's default in
  // place rather than guessing dark.
  if (data && typeof data.toolbarDark === 'boolean') {
    applyActionIcon(data.toolbarDark);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  registerPanelBehavior();
  void applyActionIconFromSession().catch(reportUnhandled('action icon (onInstalled)'));
  void importSeedCookiesIfPresent().catch(reportUnhandled('seed import (onInstalled)'));
});
chrome.runtime.onStartup.addListener(() => {
  registerPanelBehavior();
  void applyActionIconFromSession().catch(reportUnhandled('action icon (onStartup)'));
  void importSeedCookiesIfPresent().catch(reportUnhandled('seed import (onStartup)'));
});
registerPanelBehavior();
void applyActionIconFromSession().catch(reportUnhandled('action icon (initial)'));
void importSeedCookiesIfPresent().catch(reportUnhandled('seed import (initial)'));
chrome.cookies.onChanged.addListener(() => schedulePush());
void pushToLauncher().catch(reportUnhandled('initial push'));
