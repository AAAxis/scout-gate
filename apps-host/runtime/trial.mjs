// Runs only in a trial container, on a copy of the data: opens every page it can find as a visitor, a member and the
// owner, and sends every form on them with believable values. Anything the app's code throws is reported.
import { randomBytes } from "node:crypto";

const MAX_STEPS = 250;
const text = (s) => s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const attrs = (tag) => Object.fromEntries([...tag.matchAll(/([a-z-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/gi)].slice(1).map((m) => [m[1].toLowerCase(), text(m[2] ?? m[3] ?? m[4] ?? "")]));
const shape = (path) => path.split("?")[0].replace(/[0-9a-f]{8}-[0-9a-f-]{27}|\d+/g, ":");

function forms(page) {
  return [...page.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/gi)].map((m) => {
    const f = attrs(m[0].slice(0, m[0].indexOf(">"))), fields = {}, day = new Date(Date.now() + 2 * 86_400_000).toISOString();
    for (const [tag, inner] of [...m[1].matchAll(/<(?:input|textarea|button)\b[^>]*>/gi)].map((t) => [t[0]]).concat([...m[1].matchAll(/<select\b[^>]*>([\s\S]*?)<\/select>/gi)].map((t) => [t[0].slice(0, t[0].indexOf(">")), t[1]]))) {
      const a = attrs(tag), type = (a.type ?? "text").toLowerCase();
      if (!a.name) continue;
      if (inner !== undefined) { const o = [...inner.matchAll(/<option\b[^>]*>([^<]*)/gi)].map((x) => attrs(x[0].slice(0, x[0].indexOf(">"))).value ?? text(x[1]).trim()).filter(Boolean); if (o.length) fields[a.name] = o[0]; continue; }
      if (type === "radio" && fields[a.name]) continue;
      fields[a.name] = a.value || ({ number: a.min || "1", range: a.min || "1", date: day.slice(0, 10), time: "10:00", "datetime-local": day.slice(0, 16), month: day.slice(0, 7), email: "trial@example.com", tel: "0501234567", url: "https://example.com", checkbox: "on", color: "#336699" }[type] ?? "Trial");
    }
    return { action: f.action ?? "", post: (f.method ?? "get").toLowerCase() === "post", fields };
  });
}

export async function tryEverything({ db, hash, routes, broke, isNew }) {
  broke.length = 0;
  const problems = new Set();
  const who = { visitor: "" };
  for (const role of ["member", "owner"]) {
    const token = randomBytes(32).toString("base64url");
    const [u] = await db(`insert into auth.users (email, name, password_hash, role) values ($1, $2, 'x', $3) returning id`, [`trial-${role}-${token.slice(0, 8).toLowerCase()}@example.com`, `Trial ${role}`, role]);
    await db(`insert into auth.sessions (token_hash, user_id, expires_at) values ($1, $2, now() + interval '1 hour')`, [hash(token), u.id]);
    who[role] = `__Host-session=${token}`;
  }
  const HOST = "trial.example";
  let steps = 0;
  const call = async (role, path, fields) => {
    if (++steps > MAX_STEPS) return "";
    const res = await fetch(`http://127.0.0.1:3000${path}`, { redirect: "manual", method: fields ? "POST" : "GET", headers: { cookie: who[role], "x-forwarded-host": HOST, "x-real-ip": "127.0.0.1", ...(fields && { origin: `https://${HOST}`, "content-type": "application/x-www-form-urlencoded" }) }, body: fields && new URLSearchParams(fields).toString(), signal: AbortSignal.timeout(15_000) })
      .catch((e) => { problems.add(`${fields ? "POST" : "GET"} ${path}: no answer (${e.message})`); return null; });
    if (!res) return "";
    const page = await res.text();
    if (res.status >= 300 && res.status < 400) { const to = res.headers.get("location") ?? ""; if (!to.startsWith("/")) problems.add(`${path} sends people to "${to}". Use a path starting with /.`); else if (fields) await call(role, to); }
    return page;
  };
  const local = (from, to) => { try { const u = new URL(to, `http://x${from}`); return u.host === "x" && !["/login", "/signup", "/logout", "/setup", "/auth/google"].includes(u.pathname) ? u.pathname + u.search : null; } catch { return null; } };
  const tour = async (role, send) => {
    const seen = new Map(), sent = new Set();
    const todo = ["/", ...routes.filter((r) => r.method === "GET" && !r.names.length).map((r) => r.path)];
    while (todo.length && steps < MAX_STEPS) {
      const path = todo.shift(), kind = shape(path);
      if ((seen.get(kind) ?? 0) >= 2 || seen.has(`=${path}`)) continue;
      seen.set(kind, (seen.get(kind) ?? 0) + 1); seen.set(`=${path}`, 1);
      const page = await call(role, path);
      for (const m of page.matchAll(/<a\b[^>]*>/gi)) {
        const href = attrs(m[0]).href, to = href && local(path, href);
        if (!to) continue;
        if (!routes.some((r) => r.method === "GET" && r.re.exec(to.split("?")[0])) && to.split("?")[0] !== "/") problems.add(`A link on ${path} goes to ${to}, which doesn't exist.`);
        todo.push(to);
      }
      if (send) for (const f of forms(page)) {
        const to = local(path, f.action || path); if (!to) continue;
        if (!routes.some((r) => r.method === (f.post ? "POST" : "GET") && r.re.exec(to.split("?")[0]))) { problems.add(`A form on ${path} goes to ${f.post ? "POST" : "GET"} ${to}, which doesn't exist.`); continue; }
        const key = `${f.post} ${shape(to)} ${Object.keys(f.fields).sort()}`;
        if (sent.has(key)) continue; sent.add(key);
        if (f.post) await call(role, to, f.fields); else await call(role, `${to.split("?")[0]}?${new URLSearchParams(f.fields)}`);
      }
    }
  };
  if (isNew) { // a first version has to look like something: models like to start with a heading and a button
    const home = (await call("visitor", "/")).match(/<main>([\s\S]*)<\/main>/)?.[1] ?? "", words = text(home.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
    const parts = new Set([...home.matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/)).filter((c) => ["hero", "grid", "card", "stats", "list", "split", "cover", "empty"].includes(c)));
    if (home && (!parts.has("hero") || parts.size < 3 || words.length < 180)) problems.add("The start page looks empty to a visitor. Give it a section.hero with a heading, a sentence and buttons, then real content in a div.grid of cards: what is offered (read from the database), or what people can do here.");
  }
  await tour("visitor", false);
  await tour("owner", true);
  await tour("member", true);
  await tour("owner", false); // again, now that there is data to show
  for (const b of broke) problems.add(b);
  return { problems: [...problems], steps };
}
