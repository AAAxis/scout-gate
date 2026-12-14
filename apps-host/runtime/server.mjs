// Runs one app. Gives its code pages, forms, a database and signed-in people, and nothing else:
// passwords, sessions and cross-site checks are handled here so app code never has to.
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { promisify } from "node:util";
import pg from "pg";

const scrypt = promisify(scryptCb);
const COST = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const COOKIE = "__Host-session";
const DAYS = 30;

const pool = new pg.Pool({ max: 5, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 5_000, statement_timeout: 10_000 });
pool.on("error", (e) => console.error("database:", e.message));

const db = async (sql, params = []) => (await pool.query(sql, params)).rows;
db.tx = async (fn) => {
  const c = await pool.connect();
  try {
    await c.query("begin");
    const out = await fn(async (sql, params = []) => (await c.query(sql, params)).rows);
    await c.query("commit");
    return out;
  } catch (e) {
    await c.query("rollback").catch(() => {});
    throw e;
  } finally { c.release(); }
};

// ---- Pages. Anything put into html`` is escaped unless it is html`` itself.
class Html { constructor(s) { this.s = s; } toString() { return this.s; } }
const esc = (v) => v instanceof Html ? v.s : Array.isArray(v) ? v.map(esc).join("") : v == null || v === false ? ""
  : String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const html = (strings, ...values) => new Html(strings.reduce((out, s, i) => out + esc(values[i - 1]) + s));
class Redirect { constructor(to) { this.to = to; } }
const redirect = (to) => new Redirect(to);
class Problem extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

// ---- Sign-in
const hash = (t) => createHash("sha256").update(t).digest("hex");
async function hashPassword(password) {
  const salt = randomBytes(16);
  return `${salt.toString("base64")}.${(await scrypt(password, salt, 32, COST)).toString("base64")}`;
}
async function passwordMatches(password, stored) {
  const [salt, want] = stored.split(".").map((p) => Buffer.from(p, "base64"));
  return timingSafeEqual(await scrypt(password, salt, 32, COST), want);
}
const NOBODY = await hashPassword(randomBytes(16).toString("hex")); // so an unknown email takes as long as a wrong password

async function userFrom(req) {
  const token = (req.headers.cookie ?? "").split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  if (!token) return [null, null];
  const [user] = await db(`select u.id, u.email, u.name, u.role from auth.sessions s join auth.users u on u.id = s.user_id
    where s.token_hash = $1 and s.expires_at > now()`, [hash(token)]);
  return [user ?? null, token];
}
async function signIn(res, userId, q = db) {
  const token = randomBytes(32).toString("base64url");
  await q(`insert into auth.sessions (token_hash, user_id, expires_at) values ($1, $2, now() + make_interval(days => $3))`, [hash(token), userId, DAYS]);
  res.setHeader("set-cookie", `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${DAYS * 86400}`);
}
async function slowDown(...keys) {
  await db(`delete from auth.attempts where at < now() - interval '15 minutes'`);
  const [{ n }] = await db(`select coalesce(max(c), 0)::int n from (select count(*) c from auth.attempts where key = any($1) group by key) t`, [keys]);
  if (n >= 10) throw new Problem("Too many tries. Wait 15 minutes and try again.", 429);
  await db(`insert into auth.attempts (key) select unnest($1::text[])`, [keys]);
}
const clean = (form) => {
  const email = (form.email ?? "").trim().toLowerCase(), name = (form.name ?? "").trim(), password = form.password ?? "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) throw new Problem("Enter a valid email.");
  if (!name || name.length > 100) throw new Problem("Enter your name.");
  if (password.length < 10 || password.length > 200) throw new Problem("Use a password of at least 10 characters.");
  return { email, name, password };
};
// Only a path on this site, so a link can't send people elsewhere after signing in.
const nextPath = (v) => { try { const u = new URL(v ?? "/", "http://x"); return u.host === "x" ? u.pathname + u.search : "/"; } catch { return "/"; } };

const form = (title, action, fields, button, note, error) => ({ title, body: html`
  <section class="card narrow"><h1>${title}</h1>${error && html`<p class="error" role="alert">${error}</p>`}
  <form method="post" action="${action}">${fields}<button>${button}</button></form>${note && html`<p class="muted">${note}</p>`}</section>` });
const field = (label, name, type, auto, value = "") => html`<label>${label}<input name="${name}" type="${type}" autocomplete="${auto}" value="${value}" required></label>`;

const loginPage = ({ query }, f = {}, error) => form("Sign in", "/login", html`<input type="hidden" name="next" value="${nextPath(f.next ?? query.next)}">
  ${field("Email", "email", "email", "username", f.email)}${field("Password", "password", "password", "current-password")}`, "Sign in",
  html`New here? <a href="/signup?next=${encodeURIComponent(nextPath(f.next ?? query.next))}">Create an account</a>`, error);
const signupPage = ({ query }, f = {}, error) => form("Create an account", "/signup", html`<input type="hidden" name="next" value="${nextPath(f.next ?? query.next)}">
  ${field("Name", "name", "text", "name", f.name)}${field("Email", "email", "email", "username", f.email)}${field("Password", "password", "password", "new-password")}`, "Create account",
  html`Already have one? <a href="/login">Sign in</a>`, error);
const setupPage = ({ query, user }, f = {}, error) => {
  const token = f.token ?? query.token;
  if (user) return form("Become the owner", "/setup", html`<input type="hidden" name="token" value="${token}"><p>Your account ${user.email} will run this app.</p>`, "Make me the owner", null, error);
  return form("Set up your owner account", "/setup", html`<input type="hidden" name="token" value="${token}">
  ${field("Name", "name", "text", "name", f.name)}${field("Email", "email", "email", "username", f.email)}${field("Password", "password", "password", "new-password")}`, "Create owner account",
  html`Already have an account here? <a href="/login?next=${encodeURIComponent(`/setup?token=${encodeURIComponent(token ?? "")}`)}">Sign in first</a>`, error);
};

const taken = (e) => { if (e.code === "23505") throw new Problem("There is already an account with this email."); throw e; };
const builtIn = {
  "GET /login": loginPage, "GET /signup": signupPage, "GET /setup": setupPage,
  "POST /login": async (c) => {
    const email = (c.form.email ?? "").trim().toLowerCase();
    try {
      await slowDown(`login:${c.ip}`, `login:${email}:${c.ip}`);
      const [u] = await db(`select id, password_hash from auth.users where lower(email) = $1`, [email]);
      const ok = await passwordMatches(String(c.form.password ?? "").slice(0, 200), u?.password_hash ?? NOBODY);
      if (!u || !ok) throw new Problem("Wrong email or password.", 401);
      await db(`delete from auth.attempts where key = any($1)`, [[`login:${c.ip}`, `login:${email}:${c.ip}`]]);
      await signIn(c.res, u.id);
      return redirect(nextPath(c.form.next));
    } catch (e) { if (!(e instanceof Problem)) throw e; c.res.statusCode = e.status; return loginPage(c, c.form, e.message); }
  },
  "POST /signup": async (c) => {
    try {
      const { email, name, password } = clean(c.form);
      await slowDown(`signup:${c.ip}`);
      const [u] = await db(`insert into auth.users (email, name, password_hash) values ($1, $2, $3) returning id`, [email, name, await hashPassword(password)]).catch(taken);
      await signIn(c.res, u.id);
      return redirect(nextPath(c.form.next));
    } catch (e) { if (!(e instanceof Problem)) throw e; c.res.statusCode = e.status; return signupPage(c, c.form, e.message); }
  },
  "POST /setup": async (c) => {
    try {
      const { email, name, password } = c.user ? {} : clean(c.form);
      await slowDown(`setup:${c.ip}`);
      const pw = c.user ? null : await hashPassword(password);
      await db.tx(async (q) => {
        const used = await q(`delete from auth.invites where token_hash = $1 and expires_at > now() returning 1`, [hash(String(c.form.token ?? ""))]);
        if (!used.length) throw new Problem("This link was already used or has expired. Make a new one.");
        if (c.user) return q(`update auth.users set role = 'owner' where id = $1`, [c.user.id]);
        const [u] = await q(`insert into auth.users (email, name, password_hash, role) values ($1, $2, $3, 'owner') returning id`, [email, name, pw]).catch(taken);
        await signIn(c.res, u.id, q);
      });
      return redirect("/");
    } catch (e) { if (!(e instanceof Problem)) throw e; c.res.removeHeader("set-cookie"); c.res.statusCode = e.status; return setupPage(c, c.form, e.message); }
  },
  "POST /logout": async (c) => {
    if (c.token) await db(`delete from auth.sessions where token_hash = $1`, [hash(c.token)]);
    c.res.setHeader("set-cookie", `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
    return redirect("/");
  },
};

// ---- The app
const broke = []; // what went wrong during a trial, with the reason visitors never see
const routes = [];
const add = (method) => (path, opts, fn) => {
  if (typeof opts === "function") [fn, opts] = [opts, {}];
  const names = [];
  const re = new RegExp(`^${path.replace(/:(\w+)/g, (_, n) => (names.push(n), "([^/]+)"))}$`);
  routes.push({ method, path, re, names, fn, role: opts.role });
};
const { default: define, name = "App", nav = () => "", css = "" } = await import("/app/app.mjs");
define({ get: add("GET"), post: add("POST"), html, db, redirect, Problem });

const BASE_CSS = `:root{color-scheme:light dark;--bg:light-dark(#f7f7f5,#161616);--card:light-dark(#fff,#202020);--ink:light-dark(#1c1c1a,#eee);--soft:light-dark(#6b6b66,#a3a3a3);--line:light-dark(#e2e2dd,#383838);--brand:light-dark(#3b5bdb,#8ea2ff);--on:light-dark(#fff,#111)}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,sans-serif}a{color:var(--brand)}header.top{display:flex;flex-wrap:wrap;gap:8px 18px;align-items:center;padding:14px 20px;border-bottom:1px solid var(--line);background:var(--card)}header.top strong a{color:inherit;text-decoration:none}header.top nav{display:flex;flex-wrap:wrap;gap:6px 16px;margin-left:auto;align-items:center}header.top form{margin:0}
main{max-width:860px;margin:0 auto;padding:28px 20px 60px}h1{font-size:26px;line-height:1.2;margin:0 0 14px}h2{font-size:18px;margin:28px 0 10px}.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:20px}.narrow{max-width:420px;margin:24px auto}.muted{color:var(--soft)}.error{color:light-dark(#b3261e,#ff9b93)}
label{display:block;margin:0 0 12px;font-size:14px}input,select{display:block;width:100%;margin-top:4px;padding:10px 12px;font:inherit;color:inherit;background:var(--bg);border:1px solid var(--line);border-radius:9px}button,.btn{display:inline-block;font:inherit;font-weight:600;padding:10px 16px;border:0;border-radius:9px;background:var(--brand);color:var(--on);cursor:pointer;text-decoration:none}button.quiet{background:none;color:var(--soft);border:1px solid var(--line);font-weight:500;padding:6px 12px}button.link{background:none;color:var(--brand);padding:0;font-weight:400}:focus-visible{outline:2px solid var(--brand);outline-offset:2px}
table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:10px 8px;border-bottom:1px solid var(--line)}.scroll{overflow-x:auto}`;

function page({ title, body }, user) {
  return html`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title} · ${name}</title><style>${new Html(BASE_CSS + css)}</style>
<header class="top"><strong><a href="/">${name}</a></strong><nav>${nav({ user, html })}${user
    ? html`<form method="post" action="/logout"><button class="link">Sign out</button></form>` : html`<a href="/login">Sign in</a>`}</nav></header><main>${body}</main></html>`;
}

async function readForm(req) {
  let size = 0; const parts = [];
  for await (const chunk of req) { size += chunk.length; if (size > 1_000_000) throw new Problem("That is too much at once.", 413); parts.push(chunk); }
  return Object.fromEntries(new URLSearchParams(Buffer.concat(parts).toString()));
}

createServer(async (req, res) => {
  const send = (status, body, type = "text/html; charset=utf-8") => { res.statusCode = status; res.setHeader("content-type", type); res.end(String(body)); };
  if (req.url === "/healthz") return send(200, "ok", "text/plain");
  if (process.env.TRIAL && req.url === "/trial") return send(200, JSON.stringify(await (await import("./trial.mjs")).tryEverything({ db, hash, routes, broke })), "application/json");
  res.setHeader("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("referrer-policy", "same-origin");
  res.setHeader("cache-control", "no-store");
  let user = null;
  const show = (status, p) => send(status, p instanceof Html ? p : page(p, user));
  const message = (status, title, text) => show(status, { title, body: html`<section class="card narrow"><h1>${title}</h1><p>${text}</p><a href="/">Back to the start</a></section>` });
  try {
    const url = new URL(req.url, "http://app");
    if (!["GET", "HEAD", "POST"].includes(req.method)) return message(405, "Not allowed", "This page can't do that.");
    // A form on another site can't act as someone signed in here.
    if (req.method === "POST" && req.headers.origin !== `https://${req.headers["x-forwarded-host"]}`) return message(403, "Not allowed", "Open the page again and retry.");
    const [u, token] = await userFrom(req); user = u;
    const c = { res, user, token, ip: req.headers["x-real-ip"] ?? "", query: Object.fromEntries(url.searchParams), form: req.method === "POST" ? await readForm(req) : {}, params: {} };
    const method = req.method === "HEAD" ? "GET" : req.method;
    let fn = builtIn[`${method} ${url.pathname}`];
    if (!fn) for (const r of routes) {
      const m = r.method === method && r.re.exec(url.pathname);
      if (!m) continue;
      if (r.role && !user) return res.writeHead(303, { location: `/login?next=${encodeURIComponent(method === "GET" ? url.pathname + url.search : "/")}` }).end();
      if (r.role === "owner" && user.role !== "owner") return message(403, "Not allowed", "Only the owner can open this page.");
      c.params = Object.fromEntries(r.names.map((n, i) => [n, decodeURIComponent(m[i + 1])]));
      fn = r.fn; break;
    }
    if (!fn) return message(404, "Page not found", "There is nothing at this address.");
    const out = await fn(c);
    if (out instanceof Redirect) return res.writeHead(303, { location: out.to }).end();
    show(res.statusCode, out);
  } catch (e) {
    if (res.headersSent) return res.destroy();
    if (e instanceof Problem) return message(e.status, "That didn't work", e.message);
    if (e.code === "42501" && !process.env.TRIAL) return message(507, "Storage is full", "This app can't save anything new right now.");
    console.error(e);
    if (process.env.TRIAL) broke.push(`${req.method} ${req.url}: ${e.message} ${String(e.stack).match(/app\.mjs:\d+/)?.[0] ?? ""}`.trim());
    message(500, "Something went wrong", "Try again in a minute.");
  }
}).listen(3000, "0.0.0.0", () => console.log("ready"));
