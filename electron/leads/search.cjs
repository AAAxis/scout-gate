// Lead finder: one social-network search, run in an open browser profile.
//
// The renderer owns the job (src/hooks/useLeadFinder.ts): it claims the
// lead_jobs row, picks and launches the profile the same way an automation run
// does, and writes the leads. This file only drives the browser -- the main
// process still never talks to Supabase (docs/process-boundary.md).
//
// Ported from the Firebase-era bridge (easyweb-dashboard bridge/scout-bridge.mjs):
// same search URLs, same per-network selectors, same signed-in check, same
// dedupe key. Spoken over raw CDP through cdp-core rather than Playwright,
// which the launcher does not ship.
//
// The search runs in a NEW tab that is closed afterwards, so a profile the
// user already had open keeps the page they were on.

const crypto = require('node:crypto');
const http = require('node:http');
const {Session, connect, loopback} = require('../cdp-core.cjs');

const NAV_TIMEOUT_MS = 45000;
const SETTLE_MS = 5000;
const SCROLLS = 4;
const SCROLL_PAUSE_MS = 1800;
const MAX_POSTS = 30;
// A job search reads deeper: job groups are long and contacts sit in comments.
const JOB_SCROLLS = 10;
const JOB_MAX_POSTS = 120;
// A pasted link must stay on the network it searches.
const START_URL = /^https:\/\/([a-z0-9-]+\.)*(facebook|linkedin|instagram)\.com\//;

const SEARCH_URL = {
  linkedin: (q) => `https://www.linkedin.com/search/results/content/?keywords=${encodeURIComponent(q)}&sortBy=%22date_posted%22`,
  facebook: (q) => `https://www.facebook.com/search/posts/?q=${encodeURIComponent(q)}`,
  instagram: (q) => `https://www.instagram.com/explore/tags/${encodeURIComponent(q.replace(/[^\p{L}\p{N}_]/gu, '').toLowerCase() || 'business')}/`,
};

// Each network's signed-in session cookie. Without it the search page shows a
// login wall or a bare "Not Found", which would otherwise read as "0 posts".
const SESSION_COOKIE = {linkedin: 'li_at', facebook: 'c_user', instagram: 'sessionid'};

const NETWORK_LABEL = {linkedin: 'LinkedIn', facebook: 'Facebook', instagram: 'Instagram'};

// Runs in the page (serialized with toString), so it must be self-contained.
// Reads post cards with generic, network-tolerant selectors: every card yields
// an author, their link, the post text and the post's own link.
function readPosts(network) {
  const clean = (s) => String(s ?? '').replace(/\s+\n/g, '\n').replace(/[ \t]+/g, ' ').trim();
  const abs = (h) => {
    try {
      return new URL(h, location.href).href.split('?')[0];
    } catch {
      return null;
    }
  };
  const out = [];
  if (network === 'linkedin') {
    // Current LinkedIn (late 2026): obfuscated classes; a post is a list item
    // whose componentkey starts "update-card", its text an expandable box. The
    // card carries no link to the post itself, so the author's link stands in.
    const isTime = (t) => /^\d+\s*(s|m|h|d|w|mo|y|yr)\b/i.test(t);
    for (const el of document.querySelectorAll('[role="listitem"][componentkey^="update-card"]')) {
      const people = [...el.querySelectorAll('a[href*="/in/"], a[href*="/company/"]')];
      const author = people[0] ? people[0].getAttribute('href') : null;
      const own = people.filter((a) => a.getAttribute('href') === author)
          .map((a) => clean(a.innerText).split('\n')[0]).filter(Boolean);
      const name = own.find((t) => !isTime(t)) || '';
      const headline = own.find((t) => t !== name && !isTime(t) && t.length > 15) || '';
      const text = el.querySelector('[data-testid="expandable-text-box"]');
      const photo = [...el.querySelectorAll('img')].find((img) => /^View /.test(img.alt || ''));
      out.push({
        name,
        headline,
        profileUrl: author ? abs(author) : null,
        url: null,
        text: clean(text?.innerText ?? ''),
        photo: photo?.src ?? null,
      });
    }
    // The older markup, while LinkedIn still serves it to some accounts.
    for (const el of document.querySelectorAll('[data-urn^="urn:li:activity"], .feed-shared-update-v2')) {
      const urn = el.getAttribute('data-urn') || el.querySelector('[data-urn]')?.getAttribute('data-urn');
      const actor = el.querySelector('.update-components-actor__title span[aria-hidden="true"], .update-components-actor__name span[aria-hidden="true"], .update-components-actor__title');
      const link = el.querySelector('a[href*="/in/"], a[href*="/company/"]');
      const text = el.querySelector('.update-components-text, .feed-shared-update-v2__description, .feed-shared-text');
      out.push({
        name: clean(actor?.textContent).split('\n')[0],
        headline: clean(el.querySelector('.update-components-actor__description')?.textContent).split('\n')[0],
        profileUrl: link ? abs(link.getAttribute('href')) : null,
        url: urn ? `https://www.linkedin.com/feed/update/${urn}/` : null,
        text: clean(text?.innerText ?? ''),
        photo: el.querySelector('.update-components-actor__avatar img, img.presence-entity__image')?.src ?? null,
      });
    }
    // Comments under the posts (both markups name them comments-comment-*).
    for (const el of document.querySelectorAll('article[class*="comments-comment-entity"], article.comments-comment-item, [componentkey*="comment"][role="article"]')) {
      const who = el.querySelector('a[href*="/in/"], a[href*="/company/"]');
      const body = el.querySelector('.comments-comment-item__main-content, [class*="comment-item__main-content"], [data-testid="expandable-text-box"], .update-components-text');
      const card = el.closest('[role="listitem"], [data-urn^="urn:li:activity"], .feed-shared-update-v2');
      out.push({
        kind: 'comment',
        name: clean(el.querySelector('.comments-comment-meta__description-title, .comments-post-meta__name-text, [class*="comment-meta__description-title"]')?.textContent || who?.innerText).split('\n')[0],
        profileUrl: who ? abs(who.getAttribute('href')) : null,
        url: null,
        text: clean(body?.innerText ?? '').slice(0, 2000),
        context: clean(card?.querySelector('[data-testid="expandable-text-box"], .update-components-text')?.innerText ?? '').slice(0, 600),
      });
    }
  } else if (network === 'facebook') {
    // A card's own text, without the comments nested inside it.
    const own = (el) => {
      const copy = el.cloneNode(true);
      copy.querySelectorAll('[role="article"]').forEach((n) => n.remove());
      return copy.innerText;
    };
    for (const el of document.querySelectorAll('[role="article"]')) {
      const parent = el.parentElement?.closest('[role="article"]');
      const author = el.querySelector('h2 a, h3 a, h4 a, strong a, a[role="link"] span[dir="auto"]')?.closest('a') || el.querySelector('a[role="link"]');
      if (parent) {
        // A comment: leads and job contacts are often here. Its link is the
        // comment's own (comment_id) when Facebook gives one.
        const link = el.querySelector('a[href*="comment_id"]');
        const top = parent.closest('[role="article"]:not([role="article"] [role="article"])') || parent;
        const name = clean(author?.textContent || el.getAttribute('aria-label')?.replace(/^Comment by /, '').split(/ \d/)[0]);
        out.push({
          kind: 'comment',
          name,
          profileUrl: author ? abs(author.getAttribute('href')) : null,
          url: link ? new URL(link.getAttribute('href'), location.href).href : null,
          text: clean(own(el)).replace(name, '').trim().slice(0, 2000),
          context: clean(top.querySelector('[data-ad-preview="message"], [data-ad-comet-preview="message"]')?.innerText ?? own(top)).slice(0, 600),
        });
        continue;
      }
      const post = el.querySelector('a[href*="/posts/"], a[href*="/permalink/"], a[href*="story_fbid"], a[href*="/groups/"][href*="/posts/"]');
      const msg = el.querySelector('[data-ad-preview="message"], [data-ad-comet-preview="message"]');
      // The post's own photos (rent listings show them): big CDN images, not
      // avatars, emoji or the photos inside nested comments.
      const images = [...el.querySelectorAll('img')]
        .filter((img) => !img.closest('[role="article"] [role="article"]') && /scontent|fbcdn/.test(img.src) && (img.naturalWidth || img.width) >= 200)
        .map((img) => img.src);
      out.push({
        kind: 'post',
        name: clean(author?.textContent),
        profileUrl: author ? abs(author.getAttribute('href')) : null,
        url: post ? abs(post.getAttribute('href')) : null,
        text: clean(msg?.innerText ?? own(el)).slice(0, 3000),
        images: [...new Set(images)].slice(0, 8),
      });
    }
  } else {
    for (const a of document.querySelectorAll('a[href^="/p/"], a[href^="/reel/"]')) {
      out.push({name: '', url: abs(a.getAttribute('href')), text: clean(a.querySelector('img')?.alt ?? '')});
    }
  }
  return out.filter((p) => (p.kind === 'comment' ? p.text && p.text.length > 3 : (p.text && p.text.length > 15) || p.url));
}

// Opens what is folded: "See more" on long posts and the comments under them
// (Hebrew and English labels), at most a dozen clicks a pass.
const EXPAND_JS = `(async () => {
  const re = /^(see more|\u05e8\u05d0\u05d4 \u05e2\u05d5\u05d3|\u05e2\u05d5\u05d3|view (all |more )?(\\d+ )?(more )?(comments?|replies)|\\d+ (comments?|replies)|\u05d4\u05e6\u05d2 \u05e2\u05d5\u05d3 \u05ea\u05d2\u05d5\u05d1\u05d5\u05ea|\\d+ \u05ea\u05d2\u05d5\u05d1\u05d5\u05ea|\\d+ \u05ea\u05e9\u05d5\u05d1\u05d5\u05ea|\u05ea\u05d2\u05d5\u05d1\u05d5\u05ea \u05e0\u05d5\u05e1\u05e4\u05d5\u05ea|load more comments|show more comments|\u2026more|\u2026 more)$/i;
  let n = 0;
  for (const el of document.querySelectorAll('[role="button"], button, a, span, div')) {
    if (n >= 12) break;
    if (el.children.length > 2) continue;
    const t = (el.innerText || '').trim();
    const r = el.getBoundingClientRect();
    if (t.length < 40 && re.test(t) && r.height > 0 && r.bottom > -400 && r.top < innerHeight + 1600 && !el.closest('a[href*="/hashtag/"]')) { el.click(); n++; }
  }
  return n;
})()`;

// The same key the bridge used: a post found twice is one lead.
function dedupeKey(post) {
  // A comment's link may be missing or shared with its post: key it by its text.
  const basis = (post.kind !== 'comment' && post.url) || (post.profileUrl || '') + '\n' + (post.text || '');
  return crypto.createHash('sha1').update(basis).digest('hex').slice(0, 24);
}

// Scroll whatever actually scrolls: LinkedIn now scrolls <main id="workspace">,
// not the window, so window.scrollBy alone moved nothing.
const SCROLL_JS = `(() => {
  const all = [document.scrollingElement, ...document.querySelectorAll('main, [role="main"], div')];
  const box = all.filter((e) => e && e.scrollHeight > e.clientHeight + 200 &&
      (e === document.scrollingElement || /(auto|scroll)/.test(getComputedStyle(e).overflowY)))
      .sort((a, b) => b.clientHeight - a.clientHeight)[0];
  (box || document.scrollingElement).scrollBy(0, 2500);
  window.scrollBy(0, 2500);
})()`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// /json/new must be PUT on current Chromium; /json/close is happy either way.
function devtoolsHttp(cdpUrl, method, pathname) {
  const base = new URL(loopback(cdpUrl));
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: base.hostname, port: base.port, path: pathname, method, timeout: 10000,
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

async function evaluate(session, expression) {
  const result = await session.send('Runtime.evaluate', {
    expression, returnByValue: true, awaitPromise: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description ||
      result.exceptionDetails.text || 'The page threw');
  }
  return result.result?.value;
}

function notSignedIn(profileName, network) {
  return new Error(`Profile "${profileName}" isn't signed in to ${NETWORK_LABEL[network] || network}`);
}

// Searches `network` for `query` in the browser at `cdpUrl` and returns the
// posts it read, each with its dedupe key. Throws a sentence a person can act
// on ("Profile X isn't signed in to LinkedIn") rather than a protocol error
// where it can.
// `onStep(label, jpegBase64)` is told about each step with a screenshot of the
// tab, for the website's live view. Never fatal: a failed capture is skipped.
// A headless browser announces itself as "HeadlessChrome" in its user agent,
// which the networks treat as a bot. Use the page's own (fingerprinted) agent,
// or the same string with "Headless" removed. A windowed browser is untouched.
async function hideHeadless(session) {
  try {
    const version = await session.send('Browser.getVersion');
    if (!/Headless/i.test(version?.userAgent || '')) return;
    const page = await session.send('Runtime.evaluate', {expression: 'navigator.userAgent', returnByValue: true});
    const own = String(page?.result?.value || '');
    const userAgent = own && !/Headless/i.test(own) ? own : version.userAgent.replace(/HeadlessChrome/g, 'Chrome');
    await session.send('Network.setUserAgentOverride', {userAgent});
  } catch {
    // Best effort: the search still runs with the browser's own agent.
  }
}

async function runLeadSearch({cdpUrl, network, query, profileName, onStep, startUrl, purpose}) {
  // Job and rent posts sit in busy Facebook groups: read deeper than for leads.
  const jobs = purpose === 'jobs' || purpose === 'rent';
  const scrolls = jobs ? JOB_SCROLLS : SCROLLS;
  const maxPosts = jobs ? JOB_MAX_POSTS : MAX_POSTS;
  const openUrl = startUrl && START_URL.test(startUrl) && startUrl.length <= 2000 ? startUrl : SEARCH_URL[network] && SEARCH_URL[network](query);
  if (!SEARCH_URL[network]) {
    throw new Error(`Unknown network: ${network}`);
  }
  const target = await devtoolsHttp(cdpUrl, 'PUT', '/json/new?about:blank');
  if (!target?.webSocketDebuggerUrl) {
    throw new Error('The browser did not open a tab for the search');
  }
  const session = new Session(await connect(target.webSocketDebuggerUrl));
  const step = async (label) => {
    if (!onStep) return;
    let jpeg = null;
    try {
      const shot = await session.send('Page.captureScreenshot', {format: 'jpeg', quality: 55}, 10000);
      jpeg = shot?.data || null;
    } catch {
      // A tab that can't paint right now still reports the step.
    }
    try {
      await onStep(label, jpeg);
    } catch {
      // The live view is best effort.
    }
  };
  try {
    await session.send('Page.enable');
    await session.send('Runtime.enable');
    await session.send('Network.enable');
    await hideHeadless(session);

    const host = `https://www.${network}.com`;
    const {cookies = []} = await session.send('Network.getCookies', {urls: [host]});
    if (!cookies.some((cookie) => cookie.name === SESSION_COOKIE[network])) {
      throw notSignedIn(profileName, network);
    }

    const loaded = session.once('Page.loadEventFired', NAV_TIMEOUT_MS).catch(() => undefined);
    const nav = await session.send('Page.navigate', {url: openUrl}, NAV_TIMEOUT_MS);
    if (nav.errorText) {
      throw new Error(`Could not open ${NETWORK_LABEL[network]}: ${nav.errorText}`);
    }
    await loaded;
    await sleep(SETTLE_MS);
    await step(openUrl === startUrl ? `Opened the pasted ${NETWORK_LABEL[network]} link` : `Opened ${NETWORK_LABEL[network]} search for "${query}"`);

    const href = String(await evaluate(session, 'location.href') || '');
    if (/login|checkpoint|signin|authwall/i.test(href)) {
      await step(`Not signed in to ${NETWORK_LABEL[network]}`);
      throw notSignedIn(profileName, network);
    }
    // Read after every scroll: feeds drop cards that scroll far away, so a
    // single read at the end would miss the first posts and their comments.
    const seen = new Set();
    const out = [];
    const read = async () => {
      await evaluate(session, EXPAND_JS).catch(() => 0);
      await sleep(1200);
      const posts = await evaluate(session, `(${readPosts.toString()})(${JSON.stringify(network)})`) || [];
      for (const post of posts) {
        const key = dedupeKey(post);
        if (seen.has(key) || out.length >= maxPosts) continue;
        seen.add(key);
        out.push({...post, dedupeKey: key});
      }
    };
    await read();
    for (let i = 0; i < scrolls && out.length < maxPosts; i++) {
      await evaluate(session, SCROLL_JS);
      await sleep(SCROLL_PAUSE_MS);
      await read();
      const comments = out.filter((p) => p.kind === 'comment').length;
      await step(`Scrolled results (${i + 1}/${scrolls}) · ${out.length - comments} posts, ${comments} comments`);
    }
    const comments = out.filter((p) => p.kind === 'comment').length;
    await step(`Read ${out.length - comments} ${out.length - comments === 1 ? 'post' : 'posts'} and ${comments} ${comments === 1 ? 'comment' : 'comments'}`);
    return out;
  } finally {
    session.close();
    await devtoolsHttp(cdpUrl, 'GET', `/json/close/${target.id}`).catch(() => undefined);
  }
}

module.exports = {SEARCH_URL, SESSION_COOKIE, dedupeKey, readPosts, runLeadSearch};
