// One SQL command from Scout Web's chat, run on an app's database with a login that can only read and change rows
// (guest() in manager.mjs): never the tables themselves, passwords, sessions or another app.

/** Something about the command that its writer can put right. */
export class SqlProblem extends Error {}

/** A change to more rows than this happens only when the person was told how many. */
export const MANY = 50;
const ROWS = 200, CELL = 500, CHARS = 20_000, BYTES = 4 << 20;
/** Every value as PostgreSQL writes it. */
export const AS_TEXT = { getTypeParser: () => (v) => v };

/** Returns { command, count, changed, columns, rows, cut }. Without `change` the database itself refuses to change anything. */
export async function runSql(c, { sql, change, many }) {
  // The answer is kept in this server's memory, so one that is far too long is cut off on the way.
  let size = 0, tooLong = false;
  c.on("error", () => {});
  c.connection.stream.on("data", (b) => { if ((size += b.length) > BYTES) { tooLong = true; c.connection.stream.destroy(); } });
  try {
    await c.query(change ? "begin" : "begin read only");
    // "extended" takes exactly one command, so nothing can follow a "commit".
    const r = await c.query({ text: sql, rowMode: "array", queryMode: "extended" });
    // What PostgreSQL really did, so also rows that went along with a deleted one, or a change inside a "with".
    const changed = change ? Number((await c.query("select coalesce(sum(n_tup_ins + n_tup_upd + n_tup_del), 0) as n from pg_stat_xact_user_tables")).rows[0].n) : 0;
    if (changed > MANY && !many) {
      await c.query("rollback");
      throw new SqlProblem(`Nothing was changed: this would change ${changed} rows, counting rows in other tables that go along with them. Tell the user how many and ask first.`);
    }
    await c.query("commit");
    const columns = (r.fields ?? []).map((f) => f.name), rows = [];
    let chars = 0;
    for (const row of (r.rows ?? []).slice(0, ROWS)) {
      const short = row.map((v) => (typeof v === "string" && v.length > CELL ? `${v.slice(0, CELL)}…` : v));
      if ((chars += JSON.stringify(short).length) > CHARS) break;
      rows.push(short);
    }
    return { command: r.command ?? "", count: r.rowCount ?? r.rows?.length ?? 0, changed, columns, rows, cut: rows.length < (r.rows?.length ?? 0) };
  } catch (e) {
    if (e instanceof SqlProblem) throw e;
    if (tooLong) throw new SqlProblem("The answer is too long. Choose fewer columns or add a limit.");
    if (!e.code || !/^[0-9A-Z]{5}$/.test(e.code)) throw e;
    if (e.code === "25006") throw new SqlProblem("Nothing was changed: this was run for reading only.");
    throw new SqlProblem(`${e.message}${e.detail ? ` (${e.detail})` : ""}${e.hint ? ` Hint: ${e.hint}` : ""}`);
  }
}
