// Rows that come from outside an app: what an automation's "Save to app" step found.
// Runs as the app's database owner, so it needs neither the app's code nor its container.

/** Something about the rows or the table that the person can put right. */
export class RowProblem extends Error {}

export const MAX_ROWS = 500;
const q = (name) => `"${name.replace(/"/g, '""')}"`;
const plain = (name) => String(name).toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** The app's own tables and the columns that can be filled in. People and sessions (auth) are not among them. */
export async function tables(c) {
  const { rows } = await c.query(`
    select t.relname as table, a.attname as name, format_type(a.atttypid, a.atttypmod) as type, not a.attnotnull as empty, a.atthasdef as has_default
    from pg_class t join pg_attribute a on a.attrelid = t.oid
    where t.relnamespace = 'public'::regnamespace and t.relkind in ('r', 'p') and a.attnum > 0 and not a.attisdropped and a.attidentity <> 'a' and a.attgenerated = ''
    order by t.relname, a.attnum`);
  const out = new Map();
  for (const r of rows) {
    if (!out.has(r.table)) out.set(r.table, { name: r.table, columns: [] });
    out.get(r.table).columns.push({ name: r.name, type: r.type, needed: !r.empty && !r.has_default, empty: r.empty });
  }
  return [...out.values()];
}

function text(v) {
  if (v === null || v === undefined) return "";
  return (typeof v === "object" ? JSON.stringify(v) : String(v)).replaceAll("\0", "").trim();
}

/**
 * Adds rows, [{column: value}], and leaves out those whose `unique` column is already there.
 * A row that doesn't fit is reported and the others are still saved. Returns { added, skipped, failed: [{row, why}] }.
 */
export async function addRows(c, { table, rows, unique }) {
  const all = await tables(c), t = all.find((x) => x.name === table) ?? all.find((x) => plain(x.name) === plain(table));
  if (!t) throw new RowProblem(`The app has no table "${table}". ${all.length ? `It has: ${all.map((x) => x.name).join(", ")}.` : "It has no tables."}`);
  const column = (name) => {
    const found = t.columns.find((x) => x.name === name) ?? t.columns.find((x) => plain(x.name) === plain(name));
    if (!found) throw new RowProblem(`The table "${t.name}" has no column "${name}" to fill in. It has: ${t.columns.map((x) => x.name).join(", ")}.`);
    return found;
  };
  const same = unique ? column(unique) : null;
  const ready = rows.map((row) => {
    const values = new Map();
    for (const [name, value] of Object.entries(row)) {
      const col = column(name), v = text(value);
      if (v) values.set(col, v);
      else if (col.empty) values.set(col, null);
      // Left out otherwise: the column's default is used, or the database says what is missing.
    }
    return values;
  });

  const result = { added: 0, skipped: 0, failed: [] };
  await c.query("begin");
  try {
    if (same) await c.query(`select pg_advisory_xact_lock(hashtext($1))`, [t.name]); // two runs at once never both miss the same row
    for (const [i, values] of ready.entries()) {
      const cols = [...values.keys()], given = [...values.values()], key = same ? values.get(same) : null;
      if (!given.some((v) => v !== null)) { result.failed.push({ row: i + 1, why: "it is empty" }); continue; }
      const args = cols.map((col, n) => `$${n + 1}::${col.type}`);
      const unless = key ? ` where not exists (select 1 from ${q(t.name)} where ${q(same.name)} = ${args[cols.indexOf(same)]})` : "";
      await c.query("savepoint one");
      try {
        const r = await c.query(`insert into ${q(t.name)} (${cols.map((col) => q(col.name)).join(", ")}) select ${args.join(", ")}${unless} on conflict do nothing returning 1`, given);
        if (r.rows.length) result.added++; else result.skipped++;
        await c.query("release savepoint one");
      } catch (e) {
        if (!/^2[23]/.test(e.code ?? "")) throw e; // only what is wrong with the row itself
        await c.query("rollback to savepoint one");
        result.failed.push({ row: i + 1, why: e.message.slice(0, 200) });
      }
    }
    await c.query("commit");
  } catch (e) { await c.query("rollback").catch(() => {}); throw e; }
  return result;
}

/** What Scout Web sent, checked. */
export function readRows(b) {
  const name = (v) => typeof v === "string" && v.trim() && v.length <= 63 ? v.trim() : null;
  const table = name(b.table), unique = b.unique ? name(b.unique) : null;
  const isRow = (r) => r && typeof r === "object" && !Array.isArray(r) && Object.keys(r).length > 0 && Object.keys(r).length <= 60;
  if (!table || (b.unique && !unique) || !Array.isArray(b.rows) || !b.rows.length || b.rows.length > MAX_ROWS || !b.rows.every(isRow)) return null;
  return { table, unique, rows: b.rows };
}
