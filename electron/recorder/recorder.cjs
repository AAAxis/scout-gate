// Record: watch a person use a browser profile and keep what they did.
//
// The renderer opens a debuggable window for the profile (the same seam an
// automation run and a lead search use) and hands this file its CDP address.
// From there the recorder:
//
//   - opens a tab of its own at the start URL, or attaches to the page the
//     profile already shows when no start URL is given;
//   - injects a small listener into an ISOLATED WORLD on every document
//     (Page.addScriptToEvaluateOnNewDocument with a worldName, plus
//     Page.createIsolatedWorld for the document already loaded) and listens
//     on a binding added to that world only (Runtime.addBinding with
//     executionContextName);
//   - reads main-frame navigations from Page events;
//   - takes a small JPEG of the viewport for each action.
//
// WHY CDP AND NOT A CHROME EXTENSION. Every Scout window is already
// debuggable for a run, so injection costs nothing to install, works in every
// profile without touching its extension list, and needs no extension <->
// launcher channel. And it is quieter: an isolated world shares the DOM but
// not the JavaScript globals, so the page cannot see the listeners or the
// binding -- for an anti-detect browser, a recorder the site can detect is a
// recorder that changes the site's behaviour. An extension would also add a
// fingerprintable extension to every profile it was installed in.
//
// SECRETS NEVER LEAVE THE PAGE. The injected script decides what is a secret
// (password inputs, card/OTP-looking fields) and sends `secret: true` with an
// empty value -- the typed text is never put on the CDP socket at all, so it
// cannot end up in a log, a screenshot caption, the AI prompt or a step.
//
// Screenshots can still show a field's dots; they are kept in memory for the
// review list and dropped with the recording. Nothing here writes to disk.

const crypto = require('node:crypto');
const http = require('node:http');
const {Session, connect, loopback, pageTarget} = require('../cdp-core.cjs');

const WORLD = 'scout-recorder';
const BINDING = '__scoutRecord';
const NAV_TIMEOUT_MS = 45000;
// A navigation this soon after a click, Enter or submit is that action's
// consequence, not something the person typed into the address bar.
const CAUSED_WITHIN_MS = 4000;
const MAX_ACTIONS = 400;
// Thumbnails are this many device pixels wide, whatever the screen's density.
const THUMB_WIDTH = 360;

// Runs in the page's isolated world, serialized with toString -- so it must be
// self-contained. Guarded so a second injection into the same world is inert.
function recorderScript(bindingName) {
  if (globalThis.__scoutRecorderInstalled) return;
  globalThis.__scoutRecorderInstalled = true;
  const send = (payload) => {
    try {
      globalThis[bindingName](JSON.stringify(payload));
    } catch {
      // Binding not there yet (very early in a document): drop it.
    }
  };
  const clip = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
  const q = (v) => String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const unique = (sel) => {
    try {
      return document.querySelectorAll(sel).length === 1;
    } catch {
      return false;
    }
  };
  // Ids and classes that a framework generated, and that will be different
  // the next time the page renders.
  const generated = (v) => /\d{4,}|[0-9a-f]{6,}|^[:_]|^(ember|react|radix|mui|headlessui|ng-|v-)|__|--[a-z0-9]{5,}$/i.test(v) ||
    // Short machine ids such as MediaWiki's "mwGQ": a lowercase stem, then a
    // capital or digit, and no word break anywhere.
    /^[a-z]{1,3}[A-Z0-9][A-Za-z0-9]{0,4}$/.test(v) ||
    v.length > 40;
  const goodClass = (c) => /^[a-zA-Z][\w-]{1,30}$/.test(c) && !generated(c) && !/^(active|focus|hover|selected|open|show|is-|has-)/.test(c);

  // The runner's type step and waitFor read the FIRST match, and click reads
  // match `nth` (0 unless told otherwise). So a selector is usable when the
  // recorded element is its first match; a unique one is better still.
  const firstIs = (sel, el) => {
    try {
      return document.querySelector(sel) === el;
    } catch {
      return false;
    }
  };
  // Wikipedia-style access-key hints ("Search Wikipedia [alt-shift-f]") change
  // with the operating system -- and so with the profile's fingerprint.
  const unstableValue = (v) => /\[[a-z]+(-[a-z]+)*\]\s*$/i.test(v);

  function candidates(el) {
    const tag = el.tagName.toLowerCase();
    const out = [];
    if (el.id && !generated(el.id)) out.push('#' + CSS.escape(el.id));
    for (const a of ['data-testid', 'data-test', 'data-test-id', 'data-qa', 'data-cy']) {
      const v = el.getAttribute(a);
      if (v) out.push(`[${a}="${q(v)}"]`);
    }
    for (const a of ['name', 'aria-label', 'placeholder', 'title', 'alt']) {
      const v = el.getAttribute(a);
      if (v && v.length <= 80 && !unstableValue(v)) out.push(`${tag}[${a}="${q(v)}"]`);
    }
    if (tag === 'a') {
      const href = el.getAttribute('href');
      if (href && href.length <= 120 && !/^javascript:/i.test(href)) out.push(`a[href="${q(href)}"]`);
    }
    const type = el.getAttribute('type');
    if (type && (tag === 'input' || tag === 'button')) out.push(`${tag}[type="${q(type)}"]`);
    return out;
  }

  function anchor(el) {
    const list = candidates(el);
    return list.find(unique) || list.find((sel) => firstIs(sel, el)) || null;
  }

  function part(node) {
    let p = node.tagName.toLowerCase();
    const classes = [...node.classList].filter(goodClass).slice(0, 2);
    if (classes.length) p += classes.map((c) => '.' + CSS.escape(c)).join('');
    const parent = node.parentElement;
    if (parent) {
      const same = [...parent.children].filter((c) => c.tagName === node.tagName);
      if (same.length > 1) p += `:nth-of-type(${same.indexOf(node) + 1})`;
    }
    return p;
  }

  // A CSS selector the runner can find again, and which match it is. The
  // runner's `type` step reads the FIRST match only, so this tries hard for a
  // unique selector and only falls back to an index when it cannot have one.
  function selectorFor(el) {
    // A link is best found again by where it goes -- ids on links are the
    // first thing a CMS regenerates. When the same href appears more than
    // once, the click step's match index picks the one that was clicked.
    const testId = ['data-testid', 'data-test', 'data-test-id', 'data-qa', 'data-cy'].some((a) => el.hasAttribute(a));
    const href = el.tagName === 'A' ? el.getAttribute('href') : null;
    if (href && !testId && href.length <= 200 && !/^(javascript:|#$)/i.test(href)) {
      const sel = `a[href="${q(href)}"]`;
      try {
        const all = [...document.querySelectorAll(sel)];
        if (all.length >= 1 && all.length <= 20) return {selector: sel, nth: Math.max(0, all.indexOf(el))};
      } catch {
        // fall through
      }
    }
    const direct = anchor(el);
    if (direct) return {selector: direct, nth: 0};
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      const a = node === el ? null : anchor(node);
      if (a) {
        parts.unshift(a);
        break;
      }
      parts.unshift(part(node));
      const sel = parts.join(' > ');
      if (unique(sel)) return {selector: sel, nth: 0};
      node = node.parentElement;
    }
    const sel = parts.join(' > ');
    let all = [];
    try {
      all = [...document.querySelectorAll(sel)];
    } catch {
      // fall through with an index of 0
    }
    return {selector: sel, nth: Math.max(0, all.indexOf(el))};
  }

  function labelOf(el) {
    const aria = el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('title');
    if (aria) return clip(aria, 80);
    if (el.id) {
      const forLabel = document.querySelector(`label[for="${q(el.id)}"]`);
      if (forLabel) return clip(forLabel.innerText, 80);
    }
    const wrap = el.closest('label');
    if (wrap) return clip(wrap.innerText, 80);
    return clip(el.getAttribute('name') || '', 80);
  }

  function describe(el) {
    const r = el.getBoundingClientRect();
    const {selector, nth} = selectorFor(el);
    return {
      selector,
      nth,
      tag: el.tagName.toLowerCase(),
      text: clip(el.innerText || (el.tagName === 'INPUT' && /^(submit|button)$/i.test(el.type) ? el.value : ''), 120),
      label: labelOf(el),
      role: el.getAttribute('role') || '',
      href: el.tagName === 'A' ? clip(el.href, 300) : '',
      rect: {x: r.left, y: r.top, w: r.width, h: r.height},
      vw: innerWidth,
      vh: innerHeight,
    };
  }

  const base = () => ({url: location.href, title: clip(document.title, 120), ts: Date.now()});

  const SECRET_RE = /pass|pwd|secret|token|otp|one-time|2fa|mfa|cvc|cvv|card|cc-|iban|ssn/i;
  function isSecret(el) {
    if (el.type === 'password') return true;
    const hints = [el.getAttribute('autocomplete'), el.name, el.id, el.getAttribute('aria-label')].join(' ');
    return SECRET_RE.test(hints);
  }
  const isTextField = (el) => el && (
    (el.tagName === 'INPUT' && !/^(button|submit|reset|checkbox|radio|file|image|range|color|hidden)$/i.test(el.type)) ||
    el.tagName === 'TEXTAREA' || el.isContentEditable);

  // Typing is reported once per field, with its final value, when the person
  // leaves it or presses Enter -- not once per key.
  const dirty = new Map();
  function flushField(el) {
    if (!dirty.has(el)) return;
    dirty.delete(el);
    const secret = isSecret(el);
    const value = el.isContentEditable ? el.innerText : el.value;
    send({
      ...base(),
      kind: 'type',
      ...describe(el),
      fieldType: el.isContentEditable ? 'contenteditable' : (el.type || el.tagName.toLowerCase()),
      autocomplete: el.getAttribute('autocomplete') || '',
      secret,
      // Never the secret itself: only whether something was typed.
      value: secret ? '' : String(value).slice(0, 2000),
      length: String(value).length,
    });
  }
  const flushAll = () => {
    for (const el of [...dirty.keys()]) flushField(el);
  };

  document.addEventListener('input', (e) => {
    if (!e.isTrusted) return;
    const el = e.composedPath()[0];
    if (isTextField(el)) dirty.set(el, true);
  }, true);
  document.addEventListener('change', (e) => {
    if (!e.isTrusted) return;
    const el = e.target;
    if (el.tagName === 'SELECT') {
      const opt = el.selectedOptions && el.selectedOptions[0];
      send({...base(), kind: 'select', ...describe(el), value: el.value, optionText: clip(opt ? opt.text : '', 80)});
      return;
    }
    if (isTextField(el)) flushField(el);
  }, true);
  document.addEventListener('blur', (e) => {
    if (isTextField(e.target)) flushField(e.target);
  }, true);

  // Enter in a form "clicks" its submit button (implicit submission), and that
  // click is trusted. It is the Enter's consequence, not a second action.
  let lastEnterAt = 0;
  document.addEventListener('keydown', (e) => {
    if (!e.isTrusted || e.key !== 'Enter' || e.shiftKey) return;
    const el = e.composedPath()[0];
    if (!isTextField(el) || el.tagName === 'TEXTAREA') return;
    flushField(el);
    lastEnterAt = Date.now();
    send({...base(), kind: 'key', key: 'Enter', ...describe(el)});
  }, true);

  const CLICKABLE = 'a,button,input,select,textarea,label,summary,option,[role=button],[role=link],[role=menuitem],' +
    '[role=tab],[role=option],[role=checkbox],[role=radio],[role=switch],[onclick],[tabindex]';
  document.addEventListener('click', (e) => {
    if (!e.isTrusted || e.button !== 0) return;
    if (e.detail === 0 && Date.now() - lastEnterAt < 1000) return;
    const raw = e.composedPath()[0];
    if (!raw || raw.nodeType !== 1) return;
    // Alt/Option-click marks something to READ, not to click: it becomes an
    // Extract step. Swallowed so the page never sees it.
    if (e.altKey) {
      e.preventDefault();
      e.stopImmediatePropagation();
      flushAll();
      const d = describe(raw);
      send({...base(), kind: 'extract', ...d, text: clip(raw.innerText || raw.value || raw.getAttribute('alt') || '', 300),
        src: raw.tagName === 'IMG' ? clip(raw.src, 300) : ''});
      return;
    }
    const el = raw.closest(CLICKABLE) || raw;
    // Clicking into a text field is focus, which the Type step does itself;
    // a select is reported on change.
    if (isTextField(el) || el.tagName === 'SELECT' || el.tagName === 'OPTION') return;
    flushAll();
    send({...base(), kind: 'click', ...describe(el)});
  }, true);

  let scrollTimer = 0;
  document.addEventListener('scroll', () => {
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      const se = document.scrollingElement || document.documentElement;
      const max = Math.max(0, se.scrollHeight - innerHeight);
      send({...base(), kind: 'scroll', y: Math.round(se.scrollTop), max: Math.round(max),
        atBottom: max > 0 && se.scrollTop >= max - 40});
    }, 700);
  }, true);

  addEventListener('pagehide', flushAll, true);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function devtoolsHttp(cdpUrl, method, pathname) {
  const baseUrl = new URL(loopback(cdpUrl));
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: baseUrl.hostname, port: baseUrl.port, path: pathname, method, timeout: 10000,
    }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        body += chunk;
      });
      response.on('end', () => {
        if (response.statusCode !== 200) {
          reject(new Error(`${pathname} answered ${response.statusCode}`));
          return;
        }
        try {
          resolve(body ? JSON.parse(body) : null);
        } catch {
          resolve(null);
        }
      });
    });
    request.on('timeout', () => request.destroy(new Error(`Timed out on ${pathname}`)));
    request.on('error', reject);
    request.end();
  });
}

function normalizeUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
  const url = new URL(withScheme);
  if (!/^https?:$/.test(url.protocol)) {
    throw new Error('Start the recording on an http(s) address');
  }
  return url.href;
}

// The one field the page sends that we pass along -- anything else it puts in
// the payload is dropped, so a hostile page cannot grow the record.
const KEEP = ['kind', 'url', 'title', 'ts', 'selector', 'nth', 'tag', 'text', 'label', 'role', 'href', 'rect', 'vw', 'vh',
  'fieldType', 'autocomplete', 'secret', 'value', 'length', 'key', 'optionText', 'src', 'y', 'max', 'atBottom'];
const KINDS = new Set(['click', 'type', 'key', 'select', 'scroll', 'extract']);

function sanitize(raw) {
  const out = {};
  for (const key of KEEP) {
    if (raw[key] !== undefined) out[key] = raw[key];
  }
  if (out.secret) out.value = '';
  for (const key of ['url', 'title', 'selector', 'text', 'label', 'href', 'value', 'optionText', 'src']) {
    if (out[key] !== undefined) out[key] = String(out[key]).slice(0, key === 'value' ? 2000 : 600);
  }
  return out;
}

class Recording {
  constructor({id, cdpUrl, onAction, onEnded}) {
    this.id = id;
    this.cdpUrl = cdpUrl;
    this.onAction = onAction;
    this.onEnded = onEnded;
    this.actions = [];
    this.session = null;
    this.targetId = null;
    this.ownTab = false;
    this.lastCauseAt = 0;
    this.lastUrl = '';
    this.shots = Promise.resolve();
    this.stopped = false;
  }

  async start(startUrl) {
    const url = normalizeUrl(startUrl);
    let target;
    if (url) {
      target = await devtoolsHttp(this.cdpUrl, 'PUT', '/json/new?about:blank');
      if (!target?.webSocketDebuggerUrl) {
        throw new Error('The browser did not open a tab to record in');
      }
      this.ownTab = true;
    } else {
      target = await pageTarget(this.cdpUrl);
    }
    this.targetId = target.id;
    const session = new Session(await connect(target.webSocketDebuggerUrl));
    this.session = session;
    session.socket.on('close', () => {
      if (!this.stopped) {
        this.stopped = true;
        this.onEnded?.('The browser window closed');
      }
    });
    await session.send('Page.enable');
    await session.send('Runtime.enable');
    await session.send('Runtime.addBinding', {name: BINDING, executionContextName: WORLD});
    const source = `(${recorderScript.toString()})(${JSON.stringify(BINDING)})`;
    await session.send('Page.addScriptToEvaluateOnNewDocument', {source, worldName: WORLD, runImmediately: true});

    session.on('Runtime.bindingCalled', (event) => {
      if (event.name !== BINDING) return;
      let payload;
      try {
        payload = JSON.parse(event.payload);
      } catch {
        return;
      }
      if (!payload || !KINDS.has(payload.kind)) return;
      this.record(sanitize(payload));
    });
    session.on('Page.frameNavigated', ({frame}) => {
      if (!frame || frame.parentId) return;
      this.navigated(frame.url, false);
    });
    session.on('Page.navigatedWithinDocument', ({frameId, url: next}) => {
      if (this.mainFrameId && frameId !== this.mainFrameId) return;
      this.navigated(next, true);
    });

    const {frameTree} = await session.send('Page.getFrameTree');
    this.mainFrameId = frameTree?.frame?.id;
    if (url) {
      const loaded = session.once('Page.loadEventFired', NAV_TIMEOUT_MS).catch(() => undefined);
      const nav = await session.send('Page.navigate', {url}, NAV_TIMEOUT_MS);
      if (nav.errorText) {
        throw new Error(`Could not open ${url}: ${nav.errorText}`);
      }
      await loaded;
    } else {
      // The document already showing: give it the listener too, and record
      // where we started as the first step.
      const world = await session.send('Page.createIsolatedWorld', {
        frameId: this.mainFrameId, worldName: WORLD, grantUniveralAccess: false,
      });
      await session.send('Runtime.evaluate', {expression: source, contextId: world.executionContextId});
      this.navigated(frameTree?.frame?.url || '', false);
    }
    // Bring the tab to the front, so the person records where they look.
    await session.send('Page.bringToFront').catch(() => undefined);
  }

  navigated(url, sameDocument) {
    if (!/^https?:/i.test(url || '') || url === this.lastUrl) return;
    this.lastUrl = url;
    const caused = Date.now() - this.lastCauseAt < CAUSED_WITHIN_MS;
    this.record({kind: 'navigate', url, ts: Date.now(), cause: this.actions.length === 0 ? 'start' : caused ? 'action' : 'typed',
      sameDocument});
  }

  record(action) {
    if (this.stopped || this.actions.length >= MAX_ACTIONS) return;
    if (action.kind === 'click' || action.kind === 'key' || action.kind === 'select') {
      this.lastCauseAt = Date.now();
    }
    // A scroll right after a scroll replaces it: only where the person stopped
    // matters.
    const last = this.actions[this.actions.length - 1];
    const index = last && last.kind === 'scroll' && action.kind === 'scroll' ?
      this.actions.length - 1 : this.actions.length;
    const entry = {...action, index};
    this.actions[index] = entry;
    if (action.kind === 'navigate') {
      // The page is mid-load; a picture of it now is a picture of the old one.
      this.emit(entry, 1200);
    } else {
      this.emit(entry, 0);
    }
  }

  emit(entry, delayMs) {
    this.shots = this.shots.then(async () => {
      if (delayMs) await sleep(delayMs);
      const jpeg = await this.thumbnail();
      if (!this.stopped || entry.kind !== 'navigate') this.onAction?.(entry, jpeg);
    }).catch(() => undefined);
  }

  async thumbnail() {
    if (!this.session || this.session.closed) return null;
    try {
      const metrics = await this.session.send('Page.getLayoutMetrics', {}, 3000);
      const view = metrics.cssVisualViewport || metrics.layoutViewport;
      // clip.scale is in CSS pixels and the capture is multiplied by the
      // device pixel ratio on top, so a retina screen doubles it unasked.
      if (!this.dpr) {
        const dpr = await this.session.send('Runtime.evaluate', {expression: 'devicePixelRatio', returnByValue: true}, 3000);
        this.dpr = Number(dpr?.result?.value) || 1;
      }
      const scale = Math.min(1, THUMB_WIDTH / (view.clientWidth * this.dpr));
      const shot = await this.session.send('Page.captureScreenshot', {
        format: 'jpeg',
        quality: 50,
        clip: {x: view.pageX || 0, y: view.pageY || 0, width: view.clientWidth, height: view.clientHeight, scale},
      }, 5000);
      return shot?.data || null;
    } catch {
      return null;
    }
  }

  // Ends the recording and answers the actions. Any field still being typed
  // in is flushed first; the tab stays open -- it is the person's browsing now.
  async stop() {
    if (this.session && !this.session.closed) {
      await this.session.send('Runtime.evaluate', {
        expression: 'document.activeElement && document.activeElement.blur && document.activeElement.blur()',
      }).catch(() => undefined);
      await sleep(250);
    }
    this.stopped = true;
    await Promise.race([this.shots, sleep(3000)]);
    if (this.session) this.session.close();
    return this.actions.slice();
  }

  async cancel() {
    this.stopped = true;
    if (this.session) this.session.close();
    if (this.ownTab && this.targetId) {
      await devtoolsHttp(this.cdpUrl, 'GET', `/json/close/${this.targetId}`).catch(() => undefined);
    }
  }
}

const recordings = new Map();

async function startRecording({cdpUrl, startUrl, onAction, onEnded}) {
  const id = crypto.randomUUID();
  const recording = new Recording({id, cdpUrl, onAction, onEnded});
  recordings.set(id, recording);
  try {
    await recording.start(startUrl);
  } catch (error) {
    recordings.delete(id);
    await recording.cancel();
    throw error;
  }
  return recording;
}

async function stopRecording(id) {
  const recording = recordings.get(id);
  if (!recording) throw new Error('That recording is no longer running');
  recordings.delete(id);
  return recording.stop();
}

async function cancelRecording(id) {
  const recording = recordings.get(id);
  if (!recording) return;
  recordings.delete(id);
  await recording.cancel();
}

module.exports = {startRecording, stopRecording, cancelRecording, recorderScript, sanitize, normalizeUrl};
