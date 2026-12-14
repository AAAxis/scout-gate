// The owner's console: their apps, and each app's tables to look at and change. Plain forms, no scripts.
const esc = (v) => v == null ? "" : String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const q = (name) => `"${name.replace(/"/g, '""')}"`;
const PAGE = 50;
const CSS = `:root{color-scheme:light dark;--bg:light-dark(#f7f7f5,#161616);--card:light-dark(#fff,#1f1f1f);--ink:light-dark(#1c1c1a,#eee);--soft:light-dark(#6b6b66,#a3a3a3);--line:light-dark(#e2e2dd,#363636);--brand:light-dark(#3b5bdb,#8ea2ff);--on:light-dark(#fff,#111)}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,sans-serif}main{max-width:1100px;margin:0 auto;padding:28px 20px 60px}h1{font-size:24px;margin:0 0 4px}a{color:var(--brand)}.soft{color:var(--soft)}.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px 18px;margin:14px 0}.row{display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center}.row form{margin:0}.grow{flex:1;min-width:180px}button,.btn{font:inherit;padding:7px 13px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--ink);cursor:pointer;text-decoration:none}.main{background:var(--brand);color:var(--on);border-color:transparent;font-weight:600}.danger{color:light-dark(#b3261e,#ff9b93)}nav.tabs{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0}nav.tabs a{padding:6px 12px;border:1px solid var(--line);border-radius:8px;text-decoration:none;color:inherit}nav.tabs a[aria-current]{border-color:var(--brand);color:var(--brand);font-weight:600}.scroll{overflow-x:auto;background:var(--card);border:1px solid var(--line);border-radius:12px}table{border-collapse:collapse;width:100%;font-size:14px}td,th{text-align:left;padding:8px 12px;border-bottom:1px solid var(--line);white-space:nowrap;max-width:320px;overflow:hidden;text-overflow:ellipsis}label{display:block;margin:0 0 12px;font-size:14px}textarea{display:block;width:100%;margin-top:4px;padding:8px 10px;font:inherit;color:inherit;background:var(--bg);border:1px solid var(--line);border-radius:8px;field-sizing:content}:focus-visible{outline:2px solid var(--brand);outline-offset:2px}`;

/** The app's own tables with their columns. Sign-in tables are left out, except people without their password. */
async function tables(c) {
  const { rows } = await c.query(`
    select n.nspname as schema, t.relname as name, a.attname as col, format_type(a.atttypid, a.atttypmod) as type,
      not a.attnotnull as nullable, a.atthasdef or a.attidentity <> '' as auto, a.attidentity = 'a' or a.attgenerated <> '' as fixed,
      coalesce(a.attnum = any(i.indkey), false) as key
    from pg_class t join pg_namespace n on n.oid = t.relnamespace join pg_attribute a on a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped
    left join pg_index i on i.indrelid = t.oid and i.indisprimary
    where t.relkind = 'r' and (n.nspname = 'public' or (n.nspname = 'auth' and t.relname = 'users' and a.attname <> 'password_hash'))
    order by n.nspname desc, t.relname, a.attnum`);
  const out = new Map();
  for (const r of rows) {
    const id = `${r.schema}.${r.name}`;
    if (!out.has(id)) out.set(id, { id, sql: `${q(r.schema)}.${q(r.name)}`, label: r.schema === "auth" ? "People" : r.name, people: r.schema === "auth", cols: [] });
    out.get(id).cols.push(r);
  }
  return out;
}

export async function consolePage(req, res, { apps, now, asOwner, turn, ownerLink, base }) {
  const url = new URL(req.url, "http://x");
  const send = (status, title, body) => res.writeHead(status, {
    "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "same-origin", "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  }).end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title><style>${CSS}</style><main>${body}</main></html>`);
  const go = (to) => res.writeHead(303, { location: to }).end();

  let form = null;
  if (req.method === "POST") {
    // The browser sends the password by itself, also for a form on another site or in one of the apps.
    if (req.headers.origin !== `https://console.${base}`) return send(403, "Not allowed", "<h1>Not allowed</h1>");
    let body = ""; for await (const c of req) { body += c; if (body.length > 2_000_000) return send(413, "Too big", "<h1>That is too much at once</h1>"); }
    form = Object.fromEntries(new URLSearchParams(body));
  } else if (!["GET", "HEAD"].includes(req.method)) return send(405, "Not allowed", "<h1>Not allowed</h1>");

  if (url.pathname === "/") {
    return send(200, "Apps", `<h1>Apps</h1>${Object.entries(apps).map(([name, a]) => `<section class="card row"><div class="grow"><strong>${esc(name)}</strong><br>
      <span class="soft">${a.off ? "Off" : now(name).awake ? "Awake" : "Asleep"} · ${(now(name).mb ?? 0).toFixed(0)} of ${a.limitMb} MB${a.full ? " · full, saves nothing new" : ""}</span></div>
      <a class="btn" href="https://${esc(name)}.${base}">Open</a><a class="btn main" href="/${esc(name)}">Data</a>
      <form method="post" action="/${esc(name)}/owner"><button>Owner link</button></form>
      <form method="post" action="/${esc(name)}/${a.off ? "on" : "off"}"><button class="${a.off ? "" : "danger"}">${a.off ? "Switch on" : "Switch off"}</button></form></section>`).join("") || "<p>No apps yet.</p>"}`);
  }

  const [, name, what] = url.pathname.split("/");
  if (!Object.hasOwn(apps, name)) return send(404, "Not found", `<h1>Not found</h1><a href="/">All apps</a>`);
  const app = apps[name];
  if (form && (what === "on" || what === "off")) { await turn(name, what === "off"); return go("/"); }
  if (form && what === "owner") {
    const link = await ownerLink(name);
    return send(200, "Owner link", `<h1>Owner link for ${esc(name)}</h1><p>Opens once, within an hour. Whoever opens it can become this app's owner.</p><p class="card"><a href="${esc(link)}">Set up the owner account</a></p><a href="/">All apps</a>`);
  }

  return asOwner(app, async (c) => {
    const all = await tables(c);
    const t = all.get(url.searchParams.get("t")) ?? [...all.values()][0];
    if (!t) return send(200, name, `<p><a href="/">All apps</a></p><h1>${esc(name)}</h1><p>This app has no tables.</p>`);
    const at = (extra = {}) => `/${name}?${new URLSearchParams({ t: t.id, ...extra })}`;
    const keys = t.cols.filter((x) => x.key);
    const pick = (src, from) => [keys.map((k, i) => `${q(k.col)} = $${from + i}::text::${k.type}`).join(" and "), keys.map((k) => src[`k.${k.col}`] ?? null)];
    const editable = t.cols.filter((x) => !x.fixed);
    const head = `<p><a href="/">All apps</a></p><div class="row"><h1 class="grow">${esc(name)}</h1><a class="btn" href="https://${esc(name)}.${base}">Open app</a></div>
      <nav class="tabs" aria-label="Tables">${[...all.values()].map((x) => `<a href="/${esc(name)}?t=${encodeURIComponent(x.id)}" ${x === t ? 'aria-current="page"' : ""}>${esc(x.label)}</a>`).join("")}</nav>`;
    const fields = (row, values) => editable.map((x) => `<label>${esc(x.col)} <span class="soft">${esc(x.type)}${x.nullable || (!row && x.auto) ? ", can be empty" : ""}</span><textarea rows="1" name="v.${esc(x.col)}">${esc(values?.[`v.${x.col}`] ?? row?.[x.col])}</textarea></label>`).join("");
    const hidden = (row) => keys.map((k) => `<input type="hidden" name="k.${esc(k.col)}" value="${esc(row[k.col])}">`).join("");
    const asText = t.cols.map((x) => `${q(x.col)}::text as ${q(x.col)}`).join(", ");
    const editor = (status, row, values, error) => send(status, name, `${head}<section class="card"><h2>${row ? "Change row" : "Add row"}</h2>${error ? `<p class="danger" role="alert">${esc(error)}</p>` : ""}
      <form method="post" action="${esc(at())}">${row ? hidden(row) : ""}${fields(row, values)}<div class="row"><button class="main" name="do" value="${row ? "save" : "add"}">Save</button><a class="btn" href="${esc(at())}">Cancel</a>${row ? `<button class="danger" name="do" value="delete">Delete row</button>` : ""}</div></form></section>`);

    if (form) {
      let row = null;
      try {
        if (form.do === "add") {
          if (t.people) throw new Error("People join by creating an account in the app.");
          const given = editable.filter((x) => form[`v.${x.col}`] || !(x.auto || x.nullable));
          const sql = given.length ? `(${given.map((x) => q(x.col)).join(", ")}) values (${given.map((x, i) => `$${i + 1}::text::${x.type}`).join(", ")})` : "default values";
          await c.query(`insert into ${t.sql} ${sql}`, given.map((x) => form[`v.${x.col}`] ?? ""));
        } else if (keys.length && (form.do === "save" || form.do === "delete")) {
          const [where, ids] = pick(form, 1);
          row = (await c.query(`select ${asText} from ${t.sql} where ${where}`, ids)).rows[0];
          if (!row) throw new Error("This row is gone.");
          if (form.do === "delete") await c.query(`delete from ${t.sql} where ${where}`, ids);
          else await c.query(`update ${t.sql} set ${editable.map((x, i) => `${q(x.col)} = $${ids.length + i + 1}::text::${x.type}`).join(", ")} where ${where}`,
            [...ids, ...editable.map((x) => { const v = (form[`v.${x.col}`] ?? "").replace(/\r\n/g, "\n"); return v === "" && x.nullable ? null : v; })]);
        }
        return go(at());
      } catch (e) { return editor(400, row, form, e.message); }
    }
    if (url.searchParams.has("new") && !t.people) return editor(200, null);
    if (url.searchParams.has("edit") && keys.length) {
      const [where, ids] = pick(Object.fromEntries(url.searchParams), 1);
      const row = (await c.query(`select ${asText} from ${t.sql} where ${where}`, ids).catch(() => ({ rows: [] }))).rows[0];
      if (row) return editor(200, row);
    }
    const page = Math.min(Math.max(Number.parseInt(url.searchParams.get("p")) || 1, 1), 100_000);
    const { rows } = await c.query(`select ${asText} from ${t.sql} ${keys.length ? `order by ${keys.map((k) => `${q(k.col)} desc`).join(", ")}` : ""} limit ${PAGE + 1} offset ${(page - 1) * PAGE}`);
    const link = (r) => at({ edit: "1", ...Object.fromEntries(keys.map((k) => [`k.${k.col}`, r[k.col]])) });
    send(200, name, `${head}<div class="row"><h2 class="grow">${esc(t.label)}</h2>${t.people ? "" : `<a class="btn main" href="${esc(at({ new: "1" }))}">Add row</a>`}</div>
      <div class="scroll"><table><tr>${keys.length ? "<th></th>" : ""}${t.cols.map((x) => `<th>${esc(x.col)}</th>`).join("")}</tr>
      ${rows.slice(0, PAGE).map((r) => `<tr>${keys.length ? `<td><a href="${esc(link(r))}">Edit</a></td>` : ""}${t.cols.map((x) => `<td title="${esc(r[x.col]?.slice(0, 500))}">${r[x.col] == null ? '<span class="soft">empty</span>' : esc(r[x.col].slice(0, 200))}</td>`).join("")}</tr>`).join("") || `<tr><td colspan="${t.cols.length + 1}" class="soft">No rows yet.</td></tr>`}</table></div>
      <p class="row">${page > 1 ? `<a href="${esc(at({ p: page - 1 }))}">Newer</a>` : ""}${rows.length > PAGE ? `<a href="${esc(at({ p: page + 1 }))}">Older</a>` : ""}</p>`);
  });
}
