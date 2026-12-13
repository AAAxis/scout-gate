// Copied from the website (scout-web lib/runData.ts) so both show and export the same table. Change both.
// Turns automation runs' sealed variables (automation_runs.vars) into dataset
// rows, the way an Apify run turns into dataset items:
//   - JSON strings are parsed, objects spread into "parent.child" columns;
//   - a list (an "All matches" extract, an API's array) becomes one row per
//     item, and lists side by side are zipped by position (names[i] with urls[i]);
//   - plain values repeat on each of that run's rows.

import type { Column } from "./dataset";

export type Run = {
  id: string; started_at: string | null; status: string | null; profile_name: string | null; trigger: string | null;
  vars: Record<string, unknown> | null;
};
// `own` names the columns that belong to the row itself (a record's fields and its group, or the zipped
// list values), not to the whole run; duplicates are judged on those.
export type DataRow = { _run: Run; _i: number; values: Record<string, string | number>; own: string[] };

const MAX_DEPTH = 3;

function parse(v: unknown): unknown {
  if (typeof v !== "string") return v;
  const t = v.trim();
  if (!(t.startsWith("{") || t.startsWith("["))) return v;
  try { return JSON.parse(t); } catch { return v; }
}

const scalar = (v: unknown): string | number => typeof v === "number" ? v
  : v === null || v === undefined ? "" : typeof v === "string" ? v : typeof v === "boolean" ? String(v) : JSON.stringify(v);

// Splits a value into plain columns and lists of items, keyed by column path.
function walk(prefix: string, raw: unknown, depth: number, flat: Record<string, string | number>, lists: Record<string, unknown[]>) {
  const v = parse(raw);
  if (Array.isArray(v)) {
    if (v.length) lists[prefix] = v; // an empty list adds no rows and no column
  } else if (v && typeof v === "object" && depth < MAX_DEPTH) {
    const entries = Object.entries(v as Record<string, unknown>);
    if (!entries.length) flat[prefix] = "";
    for (const [k, x] of entries) walk(prefix ? `${prefix}.${k}` : k, x, depth + 1, flat, lists);
  } else {
    flat[prefix] = scalar(v);
  }
}

const isRecord = (v: unknown) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const parentOf = (path: string) => (path.includes(".") ? path.slice(0, path.lastIndexOf(".")) : "");

// Sets `key` unless an earlier, more specific value already holds it.
const put = (values: Record<string, string | number>, key: string, v: string | number) => { if (!(key in values)) values[key] = v; };

export function rowsOfRun(run: Run): DataRow[] {
  const flat: Record<string, string | number> = {};
  const lists: Record<string, unknown[]> = {};
  for (const [k, v] of Object.entries(run.vars ?? {})) walk(k, v, 0, flat, lists);

  // Lists of records (posts, leads, API results) give one row per record;
  // lists of plain values (an "All matches" extract) are zipped by position.
  const records = Object.entries(lists).filter(([, l]) => l.filter((x) => isRecord(parse(x))).length * 2 >= l.length);
  const plain = Object.entries(lists).filter(([k]) => !records.some(([r]) => r === k));
  const parents = records.map(([k]) => parentOf(k)).filter(Boolean);
  const inParent = (key: string) => parents.some((p) => key.startsWith(`${p}.`));
  const rows: { values: Record<string, string | number>; own: string[] }[] = [];

  for (const [path, list] of records) {
    const parent = parentOf(path);
    for (const raw of list) {
      const item = parse(raw);
      const values: Record<string, string | number> = {};
      if (isRecord(item)) {
        const inner: Record<string, string | number> = {};
        const nested: Record<string, unknown[]> = {};
        walk("", item, 1, inner, nested);
        for (const [k, x] of Object.entries(inner)) put(values, k, x);
        for (const [k, x] of Object.entries(nested)) put(values, k, JSON.stringify(x));
      } else {
        put(values, path.slice(parent ? parent.length + 1 : 0), scalar(item));
      }
      // The record's own group (the object holding the list), then the run's plain values.
      if (parent) for (const [k, x] of Object.entries(flat)) if (k.startsWith(`${parent}.`)) put(values, k.slice(parent.length + 1), x);
      const own = Object.keys(values);
      for (const [k, x] of Object.entries(flat)) if (!inParent(k)) put(values, k, x);
      rows.push({ values, own });
    }
  }

  const count = Math.max(0, ...plain.map(([, l]) => l.length));
  for (let i = 0; i < count; i++) {
    const values: Record<string, string | number> = {};
    for (const [key, list] of plain) values[key] = scalar(parse(list[i]));
    const own = Object.keys(values);
    for (const [k, x] of Object.entries(flat)) put(values, k, x);
    rows.push({ values, own });
  }

  if (!rows.length) rows.push({ values: { ...flat }, own: Object.keys(flat) });
  return rows.map((r, i) => ({ _run: run, _i: i, ...r }));
}

/** Rows from many runs, the columns they use (in first-seen order), and which of them carry information. */
export function dataset(runs: Run[]) {
  const rows = runs.flatMap(rowsOfRun);
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const r of rows) for (const k of Object.keys(r.values)) if (!seen.has(k)) { seen.add(k); keys.push(k); }
  // A column with one value on every row ("ok" from a check step) says nothing
  // about which rows hold data, so it doesn't count when hiding empty rows.
  const informative = keys.filter((k) => {
    const filled = rows.map((r) => String(r.values[k] ?? "")).filter(Boolean);
    return filled.length < 2 || new Set(filled).size > 1;
  });
  const hasData = (r: DataRow) => informative.some((k) => String(r.values[k] ?? "") !== "");
  // Columns with the same value on every row ("ok" from a check step); the view can hide them.
  const constant = rows.length > 1 ? keys.filter((k) => new Set(rows.map((r) => String(r.values[k] ?? ""))).size === 1) : [];
  return { rows, keys, hasData, constant };
}

/** Only rows that hold data, each once (runs are newest first, so the latest sighting stays), without unchanging columns. */
export function collected(runs: Run[]) {
  const { rows, keys, hasData, constant } = dataset(runs);
  const seen = new Set<string>();
  return {
    keys: keys.filter((k) => !constant.includes(k)),
    rows: rows.filter(hasData).filter((r) => {
      const k = JSON.stringify(r.own.map((c) => [c, r.values[c] ?? ""]));
      return seen.has(k) ? false : Boolean(seen.add(k));
    }),
  };
}

const when = (v: string | null) => (v ? new Date(v).toISOString().replace("T", " ").slice(0, 19) : "");

export function columnsFor(keys: string[]): Column<DataRow>[] {
  return [
    { head: "Run started", value: (r) => when(r._run.started_at), width: 20 },
    { head: "Agent", value: (r) => r._run.profile_name, width: 20 },
    { head: "Run status", value: (r) => r._run.status, width: 11 },
    ...keys.map((k) => ({ head: k, value: (r: DataRow) => r.values[k], width: 28 })),
  ];
}
