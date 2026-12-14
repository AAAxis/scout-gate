// The only way to an app's database from the internet, for SQL programs such as TablePlus or DBeaver.
// PostgreSQL itself stays closed: this takes encrypted connections only, lets through only the logins made for this
// (app_…_ext, see manager.mjs), and only a few at a time, so strangers can't use up the connections the apps need.
// It knows no passwords: PostgreSQL checks them. It runs as a user of its own that can read nothing but its certificate.
import { readFileSync, statSync } from "node:fs";
import net from "node:net";
import tls from "node:tls";

const { DOOR_PORT = "6432", DOOR_CERT, DOOR_KEY, PG_SOCKET = "/var/run/postgresql/.s.PGSQL.5432" } = process.env;
const ALL = 30, EACH = 8, PER_MINUTE = 60, HELLO_MS = 10_000, IDLE_MS = 60 * 60_000;
const SSL = 80877103, GSS = 80877104;

// The certificate is renewed every two months or so.
let context, read = 0;
function certificate() {
  const at = Math.max(statSync(DOOR_CERT).mtimeMs, statSync(DOOR_KEY).mtimeMs);
  if (at !== read) { context = tls.createSecureContext({ cert: readFileSync(DOOR_CERT), key: readFileSync(DOOR_KEY), minVersion: "TLSv1.2" }); read = at; }
}
certificate();
setInterval(() => { try { certificate(); } catch (e) { console.error("certificate:", e.message); } }, 10 * 60_000).unref();

const open = new Map(), recent = new Map(); // by address
let total = 0;
setInterval(() => recent.clear(), 60_000).unref();

/** A refusal the way PostgreSQL words it, so the program shows it. */
function refuse(socket, message, code = "28000") {
  const text = Buffer.from(`SFATAL\0VFATAL\0C${code}\0M${message}\0\0`), head = Buffer.alloc(5);
  head.write("E"); head.writeInt32BE(text.length + 4, 1);
  socket.end(Buffer.concat([head, text]));
}

/** The first message: which login and which database. Null unless it is one that may come in here. */
export function greeting(b) {
  if (b.readInt32BE(4) >>> 16 !== 3 || b[b.length - 1] !== 0) return null;
  const parts = b.subarray(8, -1).toString("utf8").split("\0"), said = new Map();
  if (parts.at(-1) === "") parts.pop();
  if (parts.length % 2) return null;
  for (let i = 0; i < parts.length; i += 2) { if (said.has(parts[i])) return null; said.set(parts[i], parts[i + 1]); }
  const user = said.get("user") ?? "", app = /^(app_[0-9a-f]{12})_ext$/.exec(user)?.[1];
  return app && said.get("database") === app && !said.has("replication") ? user : null;
}

function inside(secure, done) {
  let had = Buffer.alloc(0);
  const more = (part) => {
    had = Buffer.concat([had, part]);
    if (had.length < 8) return;
    const size = had.readInt32BE(0);
    if (size < 9 || size > 4096) return secure.destroy(); // also what a "cancel" request looks like: not passed on
    if (had.length < size) return;
    secure.off("data", more); secure.pause();
    if (!greeting(had.subarray(0, size))) return refuse(secure, "Check the user name and the database name. Copy the connection string from Scout Web again.");
    const pg = net.connect(PG_SOCKET);
    pg.setTimeout(IDLE_MS, () => pg.destroy());
    pg.on("error", () => secure.destroy()).on("close", () => secure.destroy());
    secure.on("close", () => pg.destroy());
    pg.write(had); had = null;
    done(); // PostgreSQL itself hangs up on a login that takes too long
    secure.pipe(pg); pg.pipe(secure);
  };
  secure.on("data", more);
}

const server = net.createServer({ noDelay: true, keepAlive: true }, (socket) => {
  const from = socket.remoteAddress ?? "?", tries = (recent.get(from) ?? 0) + 1, mine = open.get(from) ?? 0;
  socket.on("error", () => socket.destroy());
  recent.set(from, tries);
  if (total >= ALL || mine >= EACH || tries > PER_MINUTE) return socket.destroy();
  total++; open.set(from, mine + 1);
  socket.on("close", () => { total--; const n = open.get(from) - 1; if (n) open.set(from, n); else open.delete(from); });
  const slow = setTimeout(() => socket.destroy(), HELLO_MS);
  socket.on("close", () => clearTimeout(slow));
  let asked = 0;
  const first = (b) => {
    // Exactly the 8 bytes: anything sent along before the encryption started could have been slipped in by someone on the way.
    const want = b.length === 8 && b.readInt32BE(0) === 8 ? b.readInt32BE(4) : 0;
    if (want === GSS && !asked++) { socket.once("data", first); return socket.write("N"); }
    if (want !== SSL) return refuse(socket, "This database takes encrypted connections only. Turn on SSL (sslmode=require).");
    socket.pause(); socket.write("S");
    const secure = new tls.TLSSocket(socket, { isServer: true, secureContext: context });
    secure.on("error", () => socket.destroy()).on("close", () => socket.destroy());
    secure.once("secure", () => inside(secure, () => clearTimeout(slow)));
  };
  socket.once("data", first);
});
server.on("error", (e) => { console.error(e.message); process.exit(1); });
server.listen(Number(DOOR_PORT), () => console.log(`open on ${DOOR_PORT}`));
