// node rows.test.mjs, with @electric-sql/pglite installed next to it. Needs no server.
import { PGlite } from "@electric-sql/pglite";
import assert from "node:assert/strict";
import { addRows, readRows, tables } from "./rows.mjs";

const c = new PGlite();
await c.exec(`
  create schema auth; create table auth.users (id int);
  create table leads (id int generated always as identity primary key, name text not null check (length(name) <= 20), phone text, price numeric(10,2),
    link text unique, source text not null default 'manual', found_at timestamptz not null default now(), "First Name" text);
  create table jobs (id int primary key);`);

const t = await tables(c);
assert.deepEqual(t.map((x) => x.name), ["jobs", "leads"], "only the app's own tables");
assert(!t[1].columns.some((x) => x.name === "id"), "ids are the database's job");
assert.deepEqual(t[1].columns.filter((x) => x.needed).map((x) => x.name), ["name"]);

let r = await addRows(c, { table: "Leads", unique: "phone", rows: [
  { Name: " Dana ", phone: "050-1", price: 12.5, "first-name": "D" }, { name: "Noa", phone: "050-1" },
  { name: "Gil", phone: "", source: "" }, { name: "Gal", phone: null },
  { name: "x".repeat(30), phone: "9" }, { name: "", phone: "8" }, { name: "Bad", phone: "7", price: "lots" }, { name: "x'); select 1;--", phone: "6" },
] });
assert.equal(r.added, 4); assert.equal(r.skipped, 1);
assert.deepEqual(r.failed.map((f) => f.row), [5, 6, 7], "rows that don't fit are named, the rest are saved");

r = await addRows(c, { table: "leads", rows: [{ name: "L1", link: "a" }, { name: "L2", link: "a" }] });
assert.deepEqual([r.added, r.skipped], [1, 1], "the table's own unique columns count too");

const saved = (await c.query(`select name, phone, price, source, "First Name" as first from leads order by id`)).rows;
assert.deepEqual(saved[0], { name: "Dana", phone: "050-1", price: "12.50", source: "manual", first: "D" });
assert.equal(saved[1].source, "manual", "an empty value leaves the default");
assert.equal(saved[3].name, "x'); select 1;--", "SQL in a value stays a value");

for (const [given, why] of [
  [{ table: "nope", rows: [{ a: 1 }] }, /no table "nope".*jobs, leads/], [{ table: "users", rows: [{ id: 1 }] }, /no table/], [{ table: "auth.users", rows: [{ id: 1 }] }, /no table/],
  [{ table: "leads", rows: [{ phne: 1 }] }, /no column "phne".*phone/], [{ table: "leads", rows: [{ id: 5, name: "a" }] }, /no column "id"/], [{ table: "leads", unique: "zz", rows: [{ name: "a" }] }, /"zz"/],
]) await assert.rejects(addRows(c, given), why);

for (const bad of [{ table: "a", rows: [] }, { table: "a", rows: [[1]] }, { table: "a", rows: [{}] }, { rows: [{ a: 1 }] }, { table: "a", rows: Array(501).fill({ a: 1 }) }]) assert.equal(readRows(bad), null);
assert(readRows({ table: "a", rows: [{ a: 1 }] }));
console.log("all good");
