// Keeps customers' apps: makes their database and container, wakes them on a visit, puts them to sleep,
// switches them off, and stops one that is over its storage. Listens on this machine only; Caddy is in front.
import { execFile } from "node:child_process";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import http from "node:http";
import { promisify } from "node:util";
import pg from "pg";
import { domainManager, DomainProblem } from "./domains.mjs";
import { consolePage } from "./console.mjs";
import { addRows, readRows, RowProblem, tables } from "./rows.mjs";
import { AS_TEXT, runSql, SqlProblem } from "./sql.mjs";

const run = promisify(execFile);
const docker = async (...args) => (await run("docker", args, { timeout: 60_000, maxBuffer: 4 << 20 })).stdout.trim();
const HOME = "/var/lib/scout-apps";
const BASE = process.env.BASE_DOMAIN;
const OLD = process.env.OLD_DOMAIN || null; // where apps were before: links there still work, and so does the API
const GOOGLE = process.env.GOOGLE_URL || null; // Scout Web's address that signs people in with Google for us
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
const domains = domainManager({ apps, save, base: BASE, old: OLD });
const live = new Map(); // name -> { awake, waking, open, seen }
const now = (name) => live.get(name) ?? live.set(name, { awake: false, waking: null, open: 0, seen: Date.now() }).get(name);

// ---- Databases
const SOCKET = "/var/run/postgresql";
const admin = new pg.Pool({ host: SOCKET, user: "scoutd", database: "postgres", max: 3 });
admin.on("error", (e) => console.error("admin database:", e.message));
/** As the app's database owner, never as an administrator: the app's own triggers run as whoever touches its tables. */
export async function asOwner(app, fn, db = app.db) {
  const c = new pg.Client({ host: SOCKET, user: app.db, password: app.ownerPassword, database: db, statement_timeout: 10_000, connectionTimeoutMillis: 5_000 });
  await c.connect();
  try { return await fn(c); } finally { await c.end().catch(() => {}); }
}
/** A change to the app's tables: all of it, or nothing. */
const migrate = (app, sql, db) => asOwner(app, async (c) => { await c.query("begin"); await c.query(sql); await c.query("commit"); await c.query(permit(app)); }, db);
/** Only the app's own logins may open its database. */
async function lock(app, db = app.db) {
  await admin.query(`revoke all on database ${db} from public`);
  await admin.query(`grant connect on database ${db} to ${[`${app.db}_run`, ...(db === app.db ? guests(app) : [])].join(", ")}`);
}
const permit = (app) => `
  grant usage on schema public, auth to ${app.db}_run;
  grant select, insert, update, delete on all tables in schema public, auth to ${app.db}_run;
  grant usage, select on all sequences in schema public, auth to ${app.db}_run;${guests(app).map((g) => `
  grant usage on schema public, auth to ${g};
  grant select, insert, update, delete on all tables in schema public to ${g};
  grant usage, select on all sequences in schema public to ${g};
  grant select (id, email, name, role, created_at) on auth.users to ${g};`).join("")}`;

// ---- Two more logins, made when they are first needed. Both read and change rows in the app's own tables and see its people
// without their passwords; neither can change tables. "ext" is for the owner's SQL program and comes in through door.mjs,
// only while remote access is on. "sql" is for Scout Web's chat and only works on this machine.
const guests = (app) => Object.keys(app.guests ?? {}).map((kind) => `${app.db}_${kind}`);
async function guest(app, kind) {
  if (app.guests?.[kind]) return;
  const role = `${app.db}_${kind}`, password = secret();
  if (!(await admin.query(`select 1 from pg_roles where rolname = $1`, [role])).rows.length) await admin.query(`create role ${role} nologin connection limit ${kind === "ext" ? 5 : 2}`);
  app.guests = { ...app.guests, [kind]: { password } };
  try {
    await lock(app); await asOwner(app, (c) => c.query(permit(app)));
    if (app.full) await asOwner(app, (c) => c.query(noNewData(app)));
    if (kind === "sql") await admin.query(`alter role ${role} login password '${password}'`);
  } catch (e) { delete app.guests[kind]; throw e; }
  await save();
}
const noNewData = (app) => `revoke insert, update on all tables in schema public, auth from ${[`${app.db}_run`, ...guests(app)].join(", ")}`;
const DOOR = `db.${BASE}:6432`;
const remoteUrl = (app) => (app.remote ? `postgresql://${app.db}_ext:${app.guests.ext.password}@${DOOR}/${app.db}?sslmode=require` : null);
const hangUp = (app) => admin.query(`select pg_terminate_backend(pid) from pg_stat_activity where usename = $1`, [`${app.db}_ext`]);
/** Switched on, it has a new password every time, so an old connection string never works again. */
async function remote(app, on) {
  await guest(app, "ext");
  app.remote = false; await save();
  await admin.query(`alter role ${app.db}_ext nologin`); await hangUp(app);
  if (!on) return;
  app.guests.ext.password = secret();
  await admin.query(`alter role ${app.db}_ext login password '${app.guests.ext.password}'`);
  app.remote = true; await save();
}
/** SQL programs connect again by themselves, which would get in the way of copying the database. */
async function holdRemote(app, hold) {
  if (!app.remote) return;
  await admin.query(`alter role ${app.db}_ext ${hold ? "nologin" : "login"}`);
  if (hold) await hangUp(app);
}
/** As the chat's login. Nothing it sends is trusted: the model wrote it, maybe after reading what strangers typed into the app. */
async function asChat(app, fn) {
  await guest(app, "sql");
  const c = new pg.Client({ host: SOCKET, user: `${app.db}_sql`, password: app.guests.sql.password, database: app.db, statement_timeout: 10_000, connectionTimeoutMillis: 5_000, types: AS_TEXT });
  await c.connect();
  try { return await fn(c); } finally { await c.end().catch(() => {}); }
}

// ---- Pictures from the chat that an app shows, at /photo/<8 letters>. Kept by workspace and chat, as they come before the app's first version.
const PHOTOS = 60;
const photoDir = (ref) => `${HOME}/photos/${createHash("sha256").update(ref).digest("hex").slice(0, 32)}`;
const kindOf = (b) => (b.length > 100 && b.readUInt32BE(0) === 0x89504e47 ? "image/png" : b.length > 100 && b.readUIntBE(0, 3) === 0xffd8ff ? "image/jpeg" : null);
const photosOf = (ref) => readdir(photoDir(ref)).catch(() => []);
async function showPhoto(req, res, app, id) {
  const bytes = app.ref && /^[0-9a-f]{8}$/.test(id) && ["GET", "HEAD"].includes(req.method) ? await readFile(`${photoDir(app.ref)}/${id}`).catch(() => null) : null;
  if (!bytes) return say(res, 404, "Nothing here", "There is no picture at this address.");
  res.writeHead(200, { "content-type": kindOf(bytes), "content-length": bytes.length, "cache-control": "public, max-age=86400", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'" }).end(req.method === "HEAD" ? undefined : bytes);
}

/** One change at a time: each needs memory and database copies. */
const started = Promise.withResolvers(); // nothing is changed before the last run's leftovers are dealt with
let queue = started.promise;
const inTurn = (fn) => { const p = queue.then(fn); queue = p.catch(() => {}); return p; };

const RESERVED = ["console", "api", "www", "db"];
async function create(name, folder, more = {}) {
  if (!/^[a-z][a-z0-9-]{1,30}$/.test(name) || RESERVED.includes(name)) throw new Error("Use a short name in small letters, like salon.");
  if (apps[name]) throw new Error("There is already an app with this name.");
  const used = new Set(Object.values(apps).map((a) => a.n));
  let n = 1; while (used.has(n)) n++;
  if (n > 250) throw new Error("This server is full.");
  // The database name is random because every login can see the names of all databases.
  const app = { n, db: `app_${randomBytes(6).toString("hex")}`, ownerPassword: secret(), runPassword: secret(), limitMb: 1024, off: false, full: false, created: new Date().toISOString(), version: 1, ...more };
  const src = `${HOME}/src/${name}`;
  try {
    await mkdir(`${HOME}/src`, { recursive: true });
    await cp(folder, src, { recursive: true });
    await run("chmod", ["-R", "u=rwX,go=rX", src]);
    await admin.query(`create role ${app.db} login password '${app.ownerPassword}' connection limit 4`);
    await admin.query(`create role ${app.db}_run login password '${app.runPassword}' connection limit 8`);
    await admin.query(`create database ${app.db} owner ${app.db}`);
    await lock(app);
    const sql = [await readFile("/opt/scout-apps/runtime/auth.sql", "utf8"), await readFile(`${src}/schema.sql`, "utf8")];
    for (const s of sql) await migrate(app, s);
    apps[name] = app;
    await container(name);
    await save();
  } catch (e) { apps[name] = app; await remove(name).catch((x) => console.error("cleaning up:", x.message)); throw e; }
  return `https://${name}.${BASE}`;
}

/** trial: the same app next to the real one, with its own code folder and a copy of the database. */
async function container(name, trial = false) {
  const app = apps[name], net = `app-${name}`, id = trial ? `trial-${name}` : net, ip = `10.90.${app.n}`;
  await docker("rm", "-f", id).catch(() => {});
  await docker("network", "inspect", net).catch(() => docker("network", "create", "--internal", "--subnet", `${ip}.0/28`, "--gateway", `${ip}.1`, "-o", `com.docker.network.bridge.name=app${app.n}`, net));
  const env = `${HOME}/${id}.env`;
  await writeFile(env, `PGHOST=${ip}.1\nPGDATABASE=${app.db}${trial ? "_new" : ""}\nPGUSER=${app.db}_run\nPGPASSWORD=${app.runPassword}\nNODE_ENV=production\n${trial ? `TRIAL=${app.version === 0 ? "new" : "1"}\n` : ""}`, { mode: 0o600 });
  try {
    await docker("create", "--name", id, "--runtime", "runsc", "--network", net, "--ip", `${ip}.${trial ? 3 : 2}`, "--env-file", env,
      "--memory", "1g", "--memory-swap", "1g", "--cpus", "0.75", "--pids-limit", "256", "--ulimit", "nofile=4096:4096",
      "--read-only", "--tmpfs", "/tmp:rw,noexec,nosuid,size=64m", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
      "--mount", `type=bind,src=${HOME}/src/${name}${trial ? ".new" : ""},dst=/app,readonly`, "scout-app-runtime");
  } finally { await rm(env, { force: true }); }
  if (!trial) now(name).awake = false;
}

/** A mistake in the app's code or tables, worded for whoever wrote it. */
class AppProblem extends Error {}
const sqlProblem = (what) => (e) => { throw new AppProblem(`${what}: ${e.message}${e.detail ? ` (${e.detail})` : ""}${e.hint ? ` Hint: ${e.hint}` : ""}`); };
const dropDb = (db) => admin.query(`drop database if exists ${db} with (force)`);
const writeApp = async (dir, code, schema) => {
  await rm(dir, { recursive: true, force: true }); await mkdir(dir, { recursive: true });
  await writeFile(`${dir}/app.mjs`, code); await writeFile(`${dir}/schema.sql`, schema);
  await run("chmod", ["-R", "u=rwX,go=rX", dir]);
};

/**
 * A new version. It first runs next to the real app on a copy of the database, where every page is opened and every form
 * is tried. Only if nothing breaks does the real app change, and if that fails the old code and data come back.
 */
async function deploy(name, code, change) {
  const app = apps[name], src = `${HOME}/src/${name}`, copy = `${app.db}_new`;
  const schema = `${await readFile(`${src}/schema.sql`, "utf8")}${change ? `\n\n-- version ${app.version + 1}\n${change}\n` : ""}`;
  const hold = now(name); // visitors wait while this is set
  let open; hold.updating = new Promise((r) => { open = r; });
  try {
    await writeApp(`${src}.new`, code, schema);
    await holdRemote(app, true);
    await dropDb(copy);
    await nap(name); await admin.query(`select pg_terminate_backend(pid) from pg_stat_activity where datname = $1`, [app.db]);
    await admin.query(`create database ${copy} template ${app.db} owner ${app.db}`);
    await lock(app, copy);
    open(); hold.updating = null; // the old version can be used during the trial
    if (change) await migrate(app, change, copy).catch(sqlProblem("The table changes failed"));
    await trial(name);

    hold.updating = new Promise((r) => { open = r; });
    await nap(name); await admin.query(`select pg_terminate_backend(pid) from pg_stat_activity where datname = $1`, [app.db]);
    await dropDb(copy); await dropDb(`${app.db}_old`);
    await admin.query(`create database ${app.db}_old template ${app.db} owner ${app.db}`);
    await rm(`${src}.old`, { recursive: true, force: true }); await cp(src, `${src}.old`, { recursive: true });
    app.changing = true; await save(); // after a crash from here on, the old version is put back
    try {
      if (change) await migrate(app, change).catch(sqlProblem("The table changes failed"));
      await rm(src, { recursive: true }); await rename(`${src}.new`, src);
      await container(name);
      open(); hold.updating = null;
      await wake(name);
    } catch (e) { await putBack(name); throw e; }
    app.version++; app.changing = false; app.full = false; await save(); // the size is judged again in a moment
    await dropDb(`${app.db}_old`); await rm(`${src}.old`, { recursive: true, force: true });
  } finally {
    open(); hold.updating = null;
    await docker("rm", "-f", `trial-${name}`).catch(() => {});
    await dropDb(copy).catch((e) => console.error(`${name}: ${e.message}`));
    await rm(`${src}.new`, { recursive: true, force: true });
    await holdRemote(app, false).catch((e) => console.error(`${name}: ${e.message}`));
  }
}
async function putBack(name) {
  const app = apps[name], src = `${HOME}/src/${name}`;
  await nap(name).catch(() => {});
  const { rows } = await admin.query(`select 1 from pg_database where datname = $1`, [`${app.db}_old`]);
  if (rows.length) { await dropDb(app.db); await admin.query(`alter database ${app.db}_old rename to ${app.db}`); await lock(app); }
  await rm(src, { recursive: true, force: true }); await cp(`${src}.old`, src, { recursive: true });
  await container(name);
  app.changing = false; await save();
  console.error(`${name}: the old version is back`);
}

/** Runs the trial container's own check (runtime/trial.mjs) and reports what broke. */
async function trial(name) {
  const id = `trial-${name}`, host = `10.90.${apps[name].n}.3`;
  await container(name, true);
  await docker("start", id);
  for (const end = Date.now() + 20_000; ;) {
    if (await ask(host, "/healthz", 1000).catch(() => 0) === 200) break;
    if (await docker("container", "inspect", "-f", "{{.State.Running}}", id) !== "true" || Date.now() > end) {
      const { stdout, stderr } = await run("docker", ["logs", "--tail", "25", id]).catch((e) => e);
      throw new AppProblem(`The app didn't start:\n${`${stdout}${stderr}`.slice(-1800)}`);
    }
    await sleepFor(100);
  }
  const report = await new Promise((ok, no) => {
    const r = http.get({ host, port: 3000, path: "/trial", timeout: 45_000, headers: { "x-forwarded-host": `${name}.${BASE}` } }, (res) => {
      let body = ""; res.setEncoding("utf8").on("data", (d) => { body += d; if (body.length > 1e6) r.destroy(); }).on("end", () => { try { ok(JSON.parse(body)); } catch (e) { no(e); } }).on("error", no);
    });
    r.on("timeout", () => r.destroy(new Error("slow"))).on("error", no);
  }).catch(() => { throw new AppProblem("The app stopped or took too long while its pages and forms were tried. Look for an endless loop or a very slow query."); });
  if (!Array.isArray(report.problems)) throw new AppProblem("The app didn't answer its check.");
  if (report.problems.length) throw new AppProblem(`These broke when every page was opened and every form was sent:\n${report.problems.slice(0, 8).map((p) => `- ${String(p).slice(0, 400)}`).join("\n")}`);
}

/** A new app, tried on a copy like any other version. If anything breaks, nothing is left of it. */
async function createFrom(name, code, schema, more) {
  const dir = `${HOME}/src/${name}.in`;
  try { await writeApp(dir, code, schema); await create(name, dir, more).catch(sqlProblem("The tables couldn't be made")); } finally { await rm(dir, { recursive: true, force: true }); }
  try { apps[name].version = 0; await deploy(name, code, ""); } catch (e) { await remove(name); throw e; }
}
const update = async (name, folder) => deploy(name, await readFile(`${folder}/app.mjs`, "utf8"), await readFile(`${folder}/change.sql`, "utf8").catch(() => ""));

async function remove(name) {
  const app = apps[name];
  await docker("rm", "-f", `app-${name}`, `trial-${name}`).catch(() => {});
  await docker("network", "rm", `app-${name}`).catch(() => {});
  for (const db of [app.db, `${app.db}_new`, `${app.db}_old`]) await dropDb(db);
  for (const role of ["run", "ext", "sql"]) await admin.query(`drop role if exists ${app.db}_${role}`);
  await admin.query(`drop role if exists ${app.db}`);
  for (const end of ["", ".new", ".old"]) await rm(`${HOME}/src/${name}${end}`, { recursive: true, force: true });
  if (app.ref) await rm(photoDir(app.ref), { recursive: true, force: true });
  delete apps[name]; live.delete(name);
  await save();
}

// ---- Waking and sleeping
const addressOf = (name) => `10.90.${apps[name].n}.2`;
const ask = (host, path, ms) => new Promise((ok, no) => {
  const r = http.get({ host, port: 3000, path, timeout: ms }, (res) => { res.resume(); ok(res.statusCode); });
  r.on("timeout", () => r.destroy(new Error("slow"))).on("error", no);
});
async function wake(name) {
  const s = now(name);
  if (s.updating) await s.updating;
  if (s.awake) return;
  return s.waking ??= (async () => {
    const awake = [...live].filter(([n, x]) => n !== name && (x.awake || x.waking));
    if (awake.length >= MAX_AWAKE) {
      const idle = awake.filter(([, x]) => x.awake && !x.open).sort((a, b) => a[1].seen - b[1].seen)[0];
      if (!idle) throw new Error("busy");
      await nap(idle[0]);
    }
    // A newer runtime reaches an app the next time it wakes, and a container that went missing is made again.
    const [mine, newest] = await Promise.all([docker("container", "inspect", "-f", "{{.Image}}", `app-${name}`).catch(() => "gone"), docker("image", "inspect", "-f", "{{.Id}}", "scout-app-runtime")]);
    if (mine !== newest) await container(name);
    await docker("start", `app-${name}`);
    for (const end = Date.now() + 25_000; ;) {
      if (await ask(addressOf(name), "/healthz", 1000).catch(() => 0) === 200) break;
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
  await admin.query(`select pg_terminate_backend(pid) from pg_stat_activity where usename like 'app\\_%' and state <> 'idle' and now() - coalesce(query_start, xact_start) > case when usename ~ '_(run|sql)$' then interval '30 seconds' when usename ~ '_ext$' then interval '1 minute' else interval '6 minutes' end`);
  const { rows } = await admin.query(`select datname, pg_database_size(datname)::float8 / 1048576 as mb from pg_database where datname like 'app\\_%'`);
  const mb = Object.fromEntries(rows.map((r) => [r.datname, r.mb]));
  for (const [name, app] of Object.entries(apps)) {
    const s = now(name); s.mb = mb[app.db] ?? 0;
    if (s.mb > app.limitMb && !app.full) {
      console.log(`${name}: over ${app.limitMb} MB, no new data`);
      await asOwner(app, (c) => c.query(noNewData(app)));
      await admin.query(`select pg_terminate_backend(pid) from pg_stat_activity where usename = any($1)`, [[`${app.db}_run`, ...guests(app)]]);
      app.full = true; await save();
    } else if (app.full) {
      // Deleted rows give their space back only after a full vacuum; try when something was deleted, or the limit was raised.
      const { rows: [d] } = await admin.query(`select tup_deleted::float8 n from pg_stat_database where datname = $1`, [app.db]);
      if (d.n !== s.deleted) { s.deleted = d.n; await asOwner(app, async (c) => { await c.query("set statement_timeout = '5min'"); await c.query("vacuum full"); }); }
      else if (s.mb < app.limitMb * 0.95) { await asOwner(app, (c) => c.query(permit(app))); app.full = false; await save(); console.log(`${name}: has room again`); }
    }
    if (s.awake && !s.open && !s.updating && Date.now() - s.seen > IDLE_MS) { console.log(`${name}: asleep`); await nap(name); }
  }
}
(async () => {
  for (;;) { await watch().catch((e) => console.error("watch:", e.message)); await sleepFor(10_000); }
})();

// ---- Visitors
const plain = (title, text) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><body style="font:16px/1.5 system-ui;display:grid;place-items:center;min-height:90vh;margin:0;text-align:center"><div><h1 style="font-size:22px">${title}</h1><p>${text}</p></div>`;
const say = (res, status, title, text) => res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...(status === 503 && { "retry-after": "20" }) }).end(plain(title, text));
const HOP = ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "authorization"];

const CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

// ---- Notes signed with the key shared with Scout Web: short-lived, for one purpose, one app and one browser.
const sign = (purpose, text) => createHmac("sha256", createHash("sha256").update(`scout-apps:${purpose}:${KEY}`).digest()).update(text).digest("base64url");
const note = (purpose, data, seconds) => { const b = Buffer.from(JSON.stringify({ ...data, exp: Date.now() + seconds * 1000 })).toString("base64url"); return `${b}.${sign(purpose, b)}`; };
function readNote(purpose, text) {
  const [b, mac] = String(text ?? "").split(".");
  if (!KEY || !b || !mac || !timingSafeEqual(digest(mac), digest(sign(purpose, b)))) return null;
  try { const d = JSON.parse(Buffer.from(b, "base64url")); return d.exp > Date.now() ? d : null; } catch { return null; }
}
const cookieOf = (req, name) => (req.headers.cookie ?? "").split(/;\s*/).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1) ?? "";
const PRIVATE = "Path=/; HttpOnly; Secure; SameSite=Lax";
const inside = (v) => { try { const u = new URL(v ?? "/", "http://x"); return u.host === "x" ? u.pathname + u.search : "/"; } catch { return "/"; } };

/**
 * Google sign-in, the same for every app and never in its hands: Scout Web asks Google and sends back a signed note with who it was.
 * The random code in the cookie ties that note to the browser that started.
 */
function google(req, res, name, host, url) {
  const away = (to, ...cookies) => { res.writeHead(303, { location: to, "cache-control": "no-store", "referrer-policy": "no-referrer", "set-cookie": cookies }).end(); };
  if (url.pathname === "/auth/google") {
    const code = secret(), next = Buffer.from(inside(url.searchParams.get("next")).slice(0, 1000)).toString("base64url");
    away(`${GOOGLE}?go=${note("google-go", { host, code }, 600)}`, `__Host-google=${code}.${next}; ${PRIVATE}; Max-Age=600`);
    return null;
  }
  const [code, next] = cookieOf(req, "__Host-google").split("."), who = readNote("google-back", url.searchParams.get("who"));
  if (!who || !code || who.host !== host || who.code !== code || !who.id || !who.email) { away("/login?google=failed", `__Host-google=; ${PRIVATE}; Max-Age=0`); return null; }
  return new URLSearchParams({ id: who.id, email: who.email, name: String(who.name || who.email.split("@")[0]).slice(0, 100), next: Buffer.from(next ?? "", "base64url").toString() || "/" }).toString();
}

const server = http.createServer(async (req, res) => {
  try {
    const host = (req.headers.host ?? "").toLowerCase(), base = [BASE, OLD].find((b) => b && host.endsWith(`.${b}`));
    const name = base ? host.slice(0, -base.length - 1) : domains.owner(host) ?? "";
    if (name === "api") return await api(req, res);
    if (base && base !== BASE) return res.writeHead(308, { location: `https://${name}.${BASE}${req.url}`, "cache-control": "no-store" }).end();
    if (name === "console") return await consolePage(req, res, { apps, asOwner, base: BASE, may: mayOpen });
    if (!Object.hasOwn(apps, name)) return say(res, 404, "Nothing here", "There is no app at this address.");
    if (apps[name].off) return say(res, 503, "Switched off", "This app is switched off.");
    const s = now(name), url = new URL(req.url, "http://x");
    if (url.pathname.startsWith("/photo/")) return await showPhoto(req, res, apps[name], url.pathname.slice(7)); // without waking the app
    let known = null; // a person Google vouched for, to hand to the app
    if (url.pathname.startsWith("/auth/google")) {
      if (!GOOGLE || !KEY || req.method !== "GET" || !["/auth/google", "/auth/google/done"].includes(url.pathname)) return say(res, 404, "Nothing here", "There is nothing at this address.");
      if (!(known = google(req, res, name, host, url))) return;
    } else if (url.pathname.startsWith("/_scout")) return say(res, 404, "Nothing here", "There is nothing at this address.");
    if (s.open >= 40) return say(res, 503, "Busy", "Too many visitors right now. Try again in a minute.");
    s.open++; s.seen = Date.now();
    let closed = false;
    res.on("close", () => { if (!closed) { closed = true; s.open--; s.seen = Date.now(); } });
    try { await wake(name); } catch (e) { console.error(`${name}: ${e.message}`); return say(res, 503, "Not ready", "This app couldn't start. Try again in a minute."); }
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !HOP.includes(k) && !k.startsWith("x-scout-") && !k.startsWith("x-forwarded-")));
    const extra = { "x-forwarded-host": host, "x-forwarded-proto": "https", ...(GOOGLE && KEY && { "x-scout-google": "1" }),
      ...(known && { "x-scout-trusted": "1", origin: `https://${host}`, "content-type": "application/x-www-form-urlencoded", "content-length": String(Buffer.byteLength(known)) }) };
    const up = http.request({ host: `10.90.${apps[name].n}.2`, port: 3000, method: known ? "POST" : req.method, path: known ? "/_scout/google" : req.url, headers: { ...headers, ...extra }, timeout: 30_000 }, (r) => {
      const out = Object.fromEntries(Object.entries(r.headers).filter(([k]) => !HOP.includes(k) && k !== "strict-transport-security"));
      // Apps share a domain with Scout Web, and their code isn't ours: no scripts, and no cookies for anyone but themselves.
      out["content-security-policy"] = CSP; out["x-content-type-options"] = "nosniff";
      const cookies = (r.headers["set-cookie"] ?? []).filter((c) => /^__Host-/.test(c) && !/;\s*domain\s*=/i.test(c));
      if (known) cookies.push(`__Host-google=; ${PRIVATE}; Max-Age=0`);
      delete out["set-cookie"]; if (cookies.length) out["set-cookie"] = cookies;
      res.writeHead(r.statusCode, out);
      r.pipe(res); r.on("error", () => res.destroy());
    });
    up.on("timeout", () => up.destroy(new Error("slow")));
    up.on("error", (e) => {
      console.error(`${name}: ${e.message}`);
      if (e.code) s.awake = false; // it stopped by itself: the next visit starts it again
      if (res.headersSent) res.destroy(); else say(res, 502, "Something went wrong", "This app didn't answer. Try again.");
    });
    res.on("close", () => up.destroy());
    if (known) up.end(known); else req.pipe(up);
  } catch (e) { console.error(e); if (!res.headersSent) say(res, 500, "Something went wrong", "Try again in a minute."); else res.destroy(); }
});

// ---- The Data pages open from Scout Web, with a link that works briefly and for one app; then a cookie for 12 hours.
const dataLink = (name, seconds = 120) => `https://console.${BASE}/${name}?open=${note("data-link", { db: apps[name].db }, seconds)}`;
/** true: let in. "opened": answered with the cookie. false: no. */
function mayOpen(req, res, name, url) {
  const cookie = `__Host-data-${name}`;
  if (readNote("data", cookieOf(req, cookie))?.db === apps[name].db) return true;
  if (req.method !== "GET" || readNote("data-link", url.searchParams.get("open"))?.db !== apps[name].db) return false;
  res.writeHead(303, { location: `/${name}`, "cache-control": "no-store", "referrer-policy": "no-referrer", "set-cookie": `${cookie}=${note("data", { db: apps[name].db }, 12 * 3600)}; ${PRIVATE}; Max-Age=${12 * 3600}` }).end();
  return "opened";
}
server.requestTimeout = 60_000;
server.listen(8080, "127.0.0.1");

// Caddy asks this before getting a certificate, so strangers' names can't use up our quota.
http.createServer((req, res) => {
  const d = new URL(req.url, "http://x").searchParams.get("domain") ?? "", base = [BASE, OLD].find((b) => b && d.endsWith(`.${b}`));
  const name = base && d.slice(0, -base.length - 1);
  res.writeHead((base && (name === "console" || name === "db" || (KEY && name === "api") || Object.hasOwn(apps, name))) || domains.owner(d) ? 200 : 404).end();
}).listen(8081, "127.0.0.1");

/** A link, good once and for an hour, that makes the person who opens it the app's owner. */
async function ownerLink(name) {
  const token = secret();
  await asOwner(apps[name], (c) => c.query(`insert into auth.invites (token_hash, expires_at) values ($1, now() + interval '1 hour')`, [createHash("sha256").update(token).digest("hex")]));
  return `https://${name}.${BASE}/setup?token=${token}`;
}

// ---- For Scout Web's server, which knows who may touch which app and names it by workspace and chat. The key is the only way in.
const KEY = process.env.SCOUT_KEY ?? "";
const PER_WORKSPACE = 5;
const digest = (v) => createHash("sha256").update(String(v)).digest();
const REF = /^[0-9a-f-]{36}\/[0-9a-f-]{36}$/;
const about = (name) => { const a = apps[name]; return { name, title: a.title, version: a.version, url: `https://${name}.${BASE}`, data: dataLink(name, 3600), off: a.off, full: a.full, mb: Math.round(now(name).mb ?? 0), limitMb: a.limitMb, remote: Boolean(a.remote) }; };
async function api(req, res) {
  const send = (status, body) => res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
  if (!KEY || !timingSafeEqual(digest(req.headers["x-scout-key"] ?? ""), digest(KEY))) return send(401, { error: "KEY" });
  if (req.method !== "POST") return send(405, { error: "METHOD" });
  const q = new URL(req.url, "http://x").searchParams, photo = q.get("photo");
  if (photo !== null) {
    const ref = q.get("ref") ?? "", parts = []; let size = 0;
    if (!REF.test(ref) || !/^[0-9a-f]{8}$/.test(photo)) return send(400, { error: "BAD" });
    for await (const c of req) { parts.push(c); if ((size += c.length) > 4 << 20) return send(413, { error: "TOO_BIG" }); }
    const bytes = Buffer.concat(parts), there = await photosOf(ref);
    if (!kindOf(bytes)) return send(415, { error: "BAD_PHOTO" });
    if (!there.includes(photo) && there.length >= PHOTOS) return send(409, { error: "TOO_MANY" });
    await mkdir(photoDir(ref), { recursive: true }); await writeFile(`${photoDir(ref)}/${photo}`, bytes, { mode: 0o600 });
    return send(200, { saved: true });
  }
  let text = ""; req.setEncoding("utf8"); for await (const c of req) { text += c; if (text.length > 500_000) return send(413, { error: "TOO_BIG" }); }
  let b; try { b = JSON.parse(text); } catch { return send(400, { error: "JSON" }); }
  const str = (v, max) => typeof v === "string" && v.trim() && v.length <= max ? v : null;
  if (!REF.test(b?.ref ?? "")) return send(400, { error: "REF" });
  const find = () => Object.keys(apps).find((n) => apps[n].ref === b.ref);
  const room = () => Object.values(apps).filter((a) => a.ref?.split("/")[0] === b.ref.split("/")[0]).length < PER_WORKSPACE;
  try {
    if (b.do === "save") {
      const title = str(b.title, 80), code = str(b.code, 200_000), sql = typeof b.sql === "string" && b.sql.length <= 100_000 ? b.sql : null;
      if (!title || !code || sql === null) return send(400, { error: "BAD" });
      return await inTurn(async () => {
        let name = find();
        if (name) { await deploy(name, code, sql.trim()); apps[name].title = title; await save(); return send(200, about(name)); }
        if (!room()) return send(409, { error: "TOO_MANY" });
        const base = String(b.name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+|-+$/g, "").slice(0, 24).replace(/-+$/, "") || "app";
        name = base.length > 1 && !RESERVED.includes(base) ? base : `${base}-app`;
        while (Object.hasOwn(apps, name)) name = `${base}-${randomBytes(2).toString("hex")}`;
        await createFrom(name, code, sql, { ref: b.ref, title });
        send(200, about(name));
      });
    }
    if (b.do === "remove") return await inTurn(async () => { const n = find(); if (n) await remove(n); send(200, { removed: Boolean(n) }); });
    if (b.do === "photos") return send(200, { photos: await photosOf(b.ref) });
    const name = find();
    if (!name) return send(404, { error: "NO_APP", room: room() });
    if (b.do === "read") return send(200, { ...about(name), code: await readFile(`${HOME}/src/${name}/app.mjs`, "utf8"), schema: await readFile(`${HOME}/src/${name}/schema.sql`, "utf8") });
    if (b.do === "status") return send(200, about(name));
    if (b.do === "domain-status") return send(200, domains.status(name));
    if (["domain-connect", "domain-check", "domain-remove"].includes(b.do)) return await inTurn(async () => {
      const result = b.do === "domain-connect" ? await domains.connect(name, b.domain)
        : b.do === "domain-remove" ? await domains.remove(name) : await domains.check(name);
      return send(200, result);
    });
    if (b.do === "on" || b.do === "off") { await turn(name, b.do === "off"); return send(200, about(name)); }
    if (b.do === "data") return send(200, { link: dataLink(name) });
    if (b.do === "owner") return send(200, { link: await ownerLink(name) });
    if (b.do === "tables") return send(200, { tables: await asOwner(apps[name], tables) });
    if (b.do === "add") { // also while the app is asleep or switched off: the data is there all the same
      const given = readRows(b);
      if (!given) return send(400, { error: "BAD" });
      if (now(name).updating) await now(name).updating;
      if (apps[name].full) return send(422, { error: "ROWS", problem: `The app's storage is full (${apps[name].limitMb} MB). Delete something in it first.` });
      return send(200, await asOwner(apps[name], (c) => addRows(c, given)));
    }
    if (b.do === "remote") return await inTurn(async () => { await remote(apps[name], b.on === true); send(200, { ...about(name), remoteUrl: remoteUrl(apps[name]) }); });
    if (b.do === "remote-url") return send(200, { remoteUrl: remoteUrl(apps[name]) });
    if (b.do === "sql") {
      const sql = str(b.sql, 20_000);
      if (!sql) return send(400, { error: "BAD" });
      if (now(name).updating) await now(name).updating;
      if (apps[name].full && b.change === true && /^\s*(insert|update|merge)\b/i.test(sql)) return send(422, { error: "SQL", problem: `The app's storage is full (${apps[name].limitMb} MB), so only deleting works.` });
      if (!apps[name].guests?.sql) await inTurn(() => guest(apps[name], "sql"));
      return send(200, await asChat(apps[name], (c) => runSql(c, { sql, change: b.change === true, many: b.many === true })));
    }
    send(400, { error: "DO" });
  } catch (e) {
    if (e instanceof DomainProblem) return send(409, { error: e.code });
    if (e instanceof AppProblem) return send(422, { error: "APP", problem: e.message.slice(0, 4000) });
    if (e instanceof SqlProblem) return send(422, { error: "SQL", problem: e.message.slice(0, 2000) });
    if (e instanceof RowProblem) return send(422, { error: "ROWS", problem: e.message.slice(0, 2000) });
    console.error("api:", e); send(500, { error: "FAILED" });
  }
}

// ---- scoutctl, for administrators on this machine (the socket's folder is 0700)
const actions = {
  list: async () => Object.entries(apps).map(([n, a]) => `${n}\t${a.off ? "off" : now(n).awake ? "awake" : "asleep"}\t${(now(n).mb ?? 0).toFixed(0)}/${a.limitMb} MB${a.full ? " FULL" : ""}\thttps://${n}.${BASE}`).join("\n"),
  create: (n, dir) => inTurn(() => create(n, dir)), update: (n, dir) => inTurn(() => update(n, dir)), remove: (n) => inTurn(() => remove(n)), wake, sleep: nap, "owner-link": ownerLink, "data-link": async (n) => dataLink(n),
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

// After a restart: undo a version that was cut off halfway, then go by what is really running.
for (const [name, app] of Object.entries(apps)) if (app.version === 0) await remove(name).catch((e) => console.error(`${name}: ${e.message}`)); // never finished
  else if (app.changing) await putBack(name).catch((e) => console.error(`${name}: ${e.message}`));
// Sign-in tables gained columns over time; this adds what an older app is missing.
const authSql = await readFile("/opt/scout-apps/runtime/auth.sql", "utf8");
for (const [name, app] of Object.entries(apps)) await migrate(app, authSql).catch((e) => console.error(`${name}: ${e.message}`));
for (const name of Object.keys(apps)) now(name).awake = await ask(addressOf(name), "/healthz", 1000).then((s) => s === 200, () => false);
// Pictures sent for an app that was never finished.
const kept = new Set(Object.values(apps).filter((a) => a.ref).map((a) => photoDir(a.ref)));
for (const d of await readdir(`${HOME}/photos`).catch(() => [])) {
  const dir = `${HOME}/photos/${d}`;
  if (!kept.has(dir) && Date.now() - (await stat(dir)).mtimeMs > 86_400_000) await rm(dir, { recursive: true, force: true });
}
for (const [name, app] of Object.entries(apps)) await holdRemote(app, false).catch((e) => console.error(`${name}: ${e.message}`)); // cut off during a new version
started.resolve();
console.log(`ready, ${Object.keys(apps).length} apps`);
