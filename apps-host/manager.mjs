// Keeps customers' apps: makes their database and container, wakes them on a visit, puts them to sleep,
// switches them off, and stops one that is over its storage. Listens on this machine only; Caddy is in front.
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmod, cp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { promisify } from "node:util";
import pg from "pg";
import { consolePage } from "./console.mjs";

const run = promisify(execFile);
const docker = async (...args) => (await run("docker", args, { timeout: 60_000, maxBuffer: 4 << 20 })).stdout.trim();
const HOME = "/var/lib/scout-apps";
const BASE = process.env.BASE_DOMAIN;
const IDLE_MS = Number(process.env.IDLE_MS ?? 10 * 60_000);
const MAX_AWAKE = 4; // at up to 1 GB each, next to PostgreSQL's 3 GB, on an 8 GB server
const sleepFor = (ms) => new Promise((r) => setTimeout(r, ms));
const secret = () => randomBytes(24).toString("base64url");

// ---- What we know about each app. Passwords are in here: the folder is ours alone (0700).
let apps = {};
try { apps = JSON.parse(await readFile(`${HOME}/apps.json`, "utf8")); } catch (e) { if (e.code !== "ENOENT") throw e; }
let saving = Promise.resolve();
const save = () => (saving = saving.catch(() => {}).then(async () => {
  await writeFile(`${HOME}/apps.new`, JSON.stringify(apps, null, 1), { mode: 0o600 });
  await rename(`${HOME}/apps.new`, `${HOME}/apps.json`);
}));
const live = new Map(); // name -> { awake, waking, open, seen }
const now = (name) => live.get(name) ?? live.set(name, { awake: false, waking: null, open: 0, seen: Date.now() }).get(name);

// ---- Databases
const SOCKET = "/var/run/postgresql";
const admin = new pg.Pool({ host: SOCKET, user: "scoutd", database: "postgres", max: 3 });
admin.on("error", (e) => console.error("admin database:", e.message));
/** As the app's database owner, never as an administrator: the app's own triggers run as whoever touches its tables. */
export async function asOwner(app, fn) {
  const c = new pg.Client({ host: SOCKET, user: app.db, password: app.ownerPassword, database: app.db, statement_timeout: 10_000, connectionTimeoutMillis: 5_000 });
  await c.connect();
  try { return await fn(c); } finally { await c.end().catch(() => {}); }
}
const permit = (app) => `
  grant usage on schema public, auth to ${app.db}_run;
  grant select, insert, update, delete on all tables in schema public, auth to ${app.db}_run;
  grant usage, select on all sequences in schema public, auth to ${app.db}_run;`;

async function create(name, folder) {
  if (!/^[a-z][a-z0-9-]{1,30}$/.test(name) || name === "console") throw new Error("Use a short name in small letters, like salon.");
  if (apps[name]) throw new Error("There is already an app with this name.");
  const used = new Set(Object.values(apps).map((a) => a.n));
  let n = 1; while (used.has(n)) n++;
  if (n > 250) throw new Error("This server is full.");
  // The database name is random because every login can see the names of all databases.
  const app = { n, db: `app_${randomBytes(6).toString("hex")}`, ownerPassword: secret(), runPassword: secret(), limitMb: 1024, off: false, full: false, created: new Date().toISOString() };
  const src = `${HOME}/src/${name}`;
  try {
    await mkdir(`${HOME}/src`, { recursive: true });
    await cp(folder, src, { recursive: true });
    await run("chmod", ["-R", "u=rwX,go=rX", src]);
    await admin.query(`create role ${app.db} login password '${app.ownerPassword}' connection limit 4`);
    await admin.query(`create role ${app.db}_run login password '${app.runPassword}' connection limit 8`);
    await admin.query(`create database ${app.db} owner ${app.db}`);
    await admin.query(`revoke all on database ${app.db} from public`);
    await admin.query(`grant connect on database ${app.db} to ${app.db}_run`);
    const sql = [await readFile("/opt/scout-apps/runtime/auth.sql", "utf8"), await readFile(`${src}/schema.sql`, "utf8")];
    await asOwner(app, async (c) => { for (const s of sql) await c.query(`begin; ${s}; commit;`); await c.query(permit(app)); });
    apps[name] = app;
    await container(name);
    await save();
  } catch (e) { apps[name] = app; await remove(name).catch((x) => console.error("cleaning up:", x.message)); throw e; }
  return `https://${name}.${BASE}`;
}

async function container(name) {
  const app = apps[name], id = `app-${name}`, ip = `10.90.${app.n}`;
  await docker("rm", "-f", id).catch(() => {});
  await docker("network", "inspect", id).catch(() => docker("network", "create", "--internal", "--subnet", `${ip}.0/28`, "--gateway", `${ip}.1`, "-o", `com.docker.network.bridge.name=app${app.n}`, id));
  const env = `${HOME}/${name}.env`;
  await writeFile(env, `PGHOST=${ip}.1\nPGDATABASE=${app.db}\nPGUSER=${app.db}_run\nPGPASSWORD=${app.runPassword}\nNODE_ENV=production\n`, { mode: 0o600 });
  try {
    await docker("create", "--name", id, "--runtime", "runsc", "--network", id, "--ip", `${ip}.2`, "--env-file", env,
      "--memory", "1g", "--memory-swap", "1g", "--cpus", "0.75", "--pids-limit", "256", "--ulimit", "nofile=4096:4096",
      "--read-only", "--tmpfs", "/tmp:rw,noexec,nosuid,size=64m", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
      "--mount", `type=bind,src=${HOME}/src/${name},dst=/app,readonly`, "scout-app-runtime");
  } finally { await rm(env, { force: true }); }
  now(name).awake = false;
}

async function update(name, folder) {
  const src = `${HOME}/src/${name}`;
  await cp(folder, `${src}.new`, { recursive: true });
  await run("chmod", ["-R", "u=rwX,go=rX", `${src}.new`]);
  await rm(src, { recursive: true, force: true });
  await rename(`${src}.new`, src);
  await container(name);
}

async function remove(name) {
  const app = apps[name];
  await docker("rm", "-f", `app-${name}`).catch(() => {});
  await docker("network", "rm", `app-${name}`).catch(() => {});
  await admin.query(`drop database if exists ${app.db} with (force)`);
  await admin.query(`drop role if exists ${app.db}_run`);
  await admin.query(`drop role if exists ${app.db}`);
  await rm(`${HOME}/src/${name}`, { recursive: true, force: true });
  delete apps[name]; live.delete(name);
  await save();
}

// ---- Waking and sleeping
const ask = (name, path, ms) => new Promise((ok, no) => {
  const r = http.get({ host: `10.90.${apps[name].n}.2`, port: 3000, path, timeout: ms }, (res) => { res.resume(); ok(res.statusCode); });
  r.on("timeout", () => r.destroy(new Error("slow"))).on("error", no);
});
async function wake(name) {
  const s = now(name);
  if (s.awake) return;
  return s.waking ??= (async () => {
    const awake = [...live].filter(([n, x]) => n !== name && (x.awake || x.waking));
    if (awake.length >= MAX_AWAKE) {
      const idle = awake.filter(([, x]) => x.awake && !x.open).sort((a, b) => a[1].seen - b[1].seen)[0];
      if (!idle) throw new Error("busy");
      await nap(idle[0]);
    }
    await docker("start", `app-${name}`);
    for (const end = Date.now() + 25_000; ;) {
      if (await ask(name, "/healthz", 1000).catch(() => 0) === 200) break;
      if (Date.now() > end) { await nap(name); throw new Error("did not start"); }
      await sleepFor(100);
    }
    s.awake = true; s.seen = Date.now();
  })().finally(() => { s.waking = null; });
}
async function nap(name) { now(name).awake = false; await docker("stop", "-t", "3", `app-${name}`); }
async function turn(name, off) { apps[name].off = off; await save(); if (off) await nap(name); }

// ---- Every few seconds: storage limits, runaway queries, sleep
async function watch() {
  // An app can lift its own query time limit, so it is enforced from here.
  await admin.query(`select pg_terminate_backend(pid) from pg_stat_activity where usename like 'app\\_%\\_run' and state <> 'idle' and now() - coalesce(query_start, xact_start) > interval '30 seconds'`);
  const { rows } = await admin.query(`select datname, pg_database_size(datname)::float8 / 1048576 as mb from pg_database where datname like 'app\\_%'`);
  const mb = Object.fromEntries(rows.map((r) => [r.datname, r.mb]));
  for (const [name, app] of Object.entries(apps)) {
    const s = now(name); s.mb = mb[app.db] ?? 0;
    if (s.mb > app.limitMb && !app.full) {
      console.log(`${name}: over ${app.limitMb} MB, no new data`);
      await asOwner(app, (c) => c.query(`revoke insert, update on all tables in schema public, auth from ${app.db}_run`));
      await admin.query(`select pg_terminate_backend(pid) from pg_stat_activity where usename = $1`, [`${app.db}_run`]);
      app.full = true; await save();
    } else if (app.full) {
      // Deleted rows give their space back only after a full vacuum; try when something was deleted, or the limit was raised.
      const { rows: [d] } = await admin.query(`select tup_deleted::float8 n from pg_stat_database where datname = $1`, [app.db]);
      if (d.n !== s.deleted) { s.deleted = d.n; await asOwner(app, async (c) => { await c.query("set statement_timeout = '5min'"); await c.query("vacuum full"); }); }
      else if (s.mb < app.limitMb * 0.95) { await asOwner(app, (c) => c.query(permit(app))); app.full = false; await save(); console.log(`${name}: has room again`); }
    }
    if (s.awake && !s.open && Date.now() - s.seen > IDLE_MS) { console.log(`${name}: asleep`); await nap(name); }
  }
}
(async () => {
  for (;;) { await watch().catch((e) => console.error("watch:", e.message)); await sleepFor(10_000); }
})();

// ---- Visitors
const plain = (title, text) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><body style="font:16px/1.5 system-ui;display:grid;place-items:center;min-height:90vh;margin:0;text-align:center"><div><h1 style="font-size:22px">${title}</h1><p>${text}</p></div>`;
const say = (res, status, title, text) => res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...(status === 503 && { "retry-after": "20" }) }).end(plain(title, text));
const HOP = ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "authorization"];

const server = http.createServer(async (req, res) => {
  try {
    const host = (req.headers.host ?? "").toLowerCase();
    if (host === `console.${BASE}`) return await consolePage(req, res, { apps, now, asOwner, turn, ownerLink, base: BASE });
    const name = host.endsWith(`.${BASE}`) ? host.slice(0, -BASE.length - 1) : "";
    if (!Object.hasOwn(apps, name)) return say(res, 404, "Nothing here", "There is no app at this address.");
    if (apps[name].off) return say(res, 503, "Switched off", "This app is switched off.");
    const s = now(name);
    if (s.open >= 40) return say(res, 503, "Busy", "Too many visitors right now. Try again in a minute.");
    s.open++; s.seen = Date.now();
    let closed = false;
    res.on("close", () => { if (!closed) { closed = true; s.open--; s.seen = Date.now(); } });
    try { await wake(name); } catch (e) { console.error(`${name}: ${e.message}`); return say(res, 503, "Not ready", "This app couldn't start. Try again in a minute."); }
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !HOP.includes(k)));
    const up = http.request({ host: `10.90.${apps[name].n}.2`, port: 3000, method: req.method, path: req.url, headers: { ...headers, "x-forwarded-host": host, "x-forwarded-proto": "https" }, timeout: 30_000 }, (r) => {
      res.writeHead(r.statusCode, Object.fromEntries(Object.entries(r.headers).filter(([k]) => !HOP.includes(k) && k !== "strict-transport-security")));
      r.pipe(res); r.on("error", () => res.destroy());
    });
    up.on("timeout", () => up.destroy(new Error("slow")));
    up.on("error", (e) => {
      console.error(`${name}: ${e.message}`);
      if (e.code) s.awake = false; // it stopped by itself: the next visit starts it again
      if (res.headersSent) res.destroy(); else say(res, 502, "Something went wrong", "This app didn't answer. Try again.");
    });
    res.on("close", () => up.destroy());
    req.pipe(up);
  } catch (e) { console.error(e); if (!res.headersSent) say(res, 500, "Something went wrong", "Try again in a minute."); else res.destroy(); }
});
server.requestTimeout = 60_000;
server.listen(8080, "127.0.0.1");

// Caddy asks this before getting a certificate, so strangers' names can't use up our quota.
http.createServer((req, res) => {
  const d = new URL(req.url, "http://x").searchParams.get("domain") ?? "";
  res.writeHead(d === `console.${BASE}` || (d.endsWith(`.${BASE}`) && Object.hasOwn(apps, d.slice(0, -BASE.length - 1))) ? 200 : 404).end();
}).listen(8081, "127.0.0.1");

/** A link, good once and for an hour, that makes the person who opens it the app's owner. */
async function ownerLink(name) {
  const token = secret();
  await asOwner(apps[name], (c) => c.query(`insert into auth.invites (token_hash, expires_at) values ($1, now() + interval '1 hour')`, [createHash("sha256").update(token).digest("hex")]));
  return `https://${name}.${BASE}/setup?token=${token}`;
}

// ---- scoutctl, for administrators on this machine (the socket's folder is 0700)
const actions = {
  list: async () => Object.entries(apps).map(([n, a]) => `${n}\t${a.off ? "off" : now(n).awake ? "awake" : "asleep"}\t${(now(n).mb ?? 0).toFixed(0)}/${a.limitMb} MB${a.full ? " FULL" : ""}\thttps://${n}.${BASE}`).join("\n"),
  create, update, remove, wake, sleep: nap, "owner-link": ownerLink,
  on: (n) => turn(n, false), off: (n) => turn(n, true),
  limit: async (n, mb) => { if (!(Number(mb) >= 10)) throw new Error("Give a size in MB."); apps[n].limitMb = Number(mb); await save(); },
};
const SOCK = "/run/scout-apps/ctl.sock";
await rm(SOCK, { force: true });
http.createServer(async (req, res) => {
  let body = ""; for await (const c of req) body += c;
  const f = new URLSearchParams(body), what = f.get("do"), name = f.get("app");
  try {
    if (!Object.hasOwn(actions, what)) throw new Error("Unknown command.");
    if (!["list", "create"].includes(what) && !Object.hasOwn(apps, name)) throw new Error("No such app.");
    res.end(`${await actions[what](name, f.get("arg")) ?? "done"}\n`);
  } catch (e) { console.error(`${what}:`, e.stderr || e.message); res.writeHead(400).end(`${e.stderr || e.message}\n`); }
}).listen(SOCK, () => chmod(SOCK, 0o600));

// After a restart, go by what is really running.
for (const name of Object.keys(apps)) now(name).awake = await ask(name, "/healthz", 1000).then((s) => s === 200, () => false);
console.log(`ready, ${Object.keys(apps).length} apps`);
