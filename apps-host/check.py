#!/usr/bin/env python3
"""Walks through the salon app and the console as a customer and as the owner, on a throwaway copy. Run as root on the host, from this folder."""
import base64, hashlib, hmac, http.client, json, re, subprocess, time, urllib.parse
from concurrent.futures import ThreadPoolExecutor
BASE = next(l.split("=", 1)[1].strip() for l in open("/etc/scout-apps/env") if l.startswith("BASE_DOMAIN="))
ENV = dict(l.strip().split("=", 1) for l in open("/etc/scout-apps/env") if "=" in l)
APP = "checkcopy"
bad = 0
def ok(what, good, note=""):
    global bad
    bad += not good
    print("ok  " if good else "FAIL", what, note)
def ctl(*a): return subprocess.run(["scoutctl", *a], capture_output=True, text=True).stdout.strip()
class Person:
    def __init__(self, app=APP): self.host, self.cookie = f"{app}.{BASE}", ""
    def go(self, path, form=None, origin=None):
        c = http.client.HTTPConnection("127.0.0.1", 8080, timeout=60)
        h = {"Host": self.host, "X-Real-IP": "192.0.2.1"}
        if self.cookie: h["Cookie"] = self.cookie
        if form is not None: h |= {"Content-Type": "application/x-www-form-urlencoded", "Origin": origin or f"https://{self.host}"}
        c.request("POST" if form is not None else "GET", path, urllib.parse.urlencode(form) if form is not None else None, h)
        r = c.getresponse(); body = r.read().decode()
        if r.getheader("set-cookie"): self.cookie = r.getheader("set-cookie").split(";")[0]
        return r.status, r.getheader("location") or "", body
ctl("remove", APP); ctl("create", APP, "/opt/scout-src/apps/salon")
try:
    PW = "check-" + str(time.time_ns())
    a, b = Person(), Person()
    t = time.time(); s, *_ = a.go("/"); ok("first visit wakes the app", s == 200, f"{time.time() - t:.1f} s")
    for p, n in ((a, "Dana <b>"), (b, "Noa")): ok("sign up", p.go("/signup", {"name": n, "email": f"{n[:3].lower()}@example.com", "password": PW})[0] == 303)
    ok("same email twice refused", "already an account" in Person().go("/signup", {"name": "x", "email": "DAN@example.com", "password": PW})[2])
    ok("short password refused", Person().go("/signup", {"name": "x", "email": "x@example.com", "password": "short"})[0] == 400)
    ok("wrong password refused", Person().go("/login", {"email": "dan@example.com", "password": "nope"})[0] == 401)
    ok("booking needs sign-in", "/login" in Person().go("/book/1", {"at": "x"})[1])
    day = re.findall(r'href="\?day=([\d-]+)"', a.go("/book/1")[2])[2]
    at = re.findall(r'name="at" value="([^"]+)"', a.go(f"/book/1?day={day}")[2])
    with ThreadPoolExecutor(8) as ex: got = [r[0] for r in ex.map(lambda i: (a, b)[i % 2].go("/book/1", {"at": at[0]}), range(8))]
    ok("8 people press Book at once: one gets it", got.count(303) == 1 and got.count(409) == 7, got)
    ok("a made-up time is refused", a.go("/book/1", {"at": "2030-01-01T03:00:00Z"})[0] == 409)
    ok("form on another site refused", a.go("/book/1", {"at": at[4]}, "https://evil.example")[0] == 403)
    ok("customer can't open Manage", a.go("/manage")[0] == 403)
    winner, other = (a, b) if "Cancel" in a.go("/my")[2] else (b, a)
    bid = re.search(r"/cancel/(\d+)", winner.go("/my")[2])[1]
    other.go(f"/cancel/{bid}", {}); ok("can't cancel someone else's booking", "Cancel" in winner.go("/my")[2])
    link = urllib.parse.urlparse(ctl("owner-link", APP)); token = urllib.parse.parse_qs(link.query)["token"][0]
    o = Person(); f = {"name": "Owner", "email": "owner@example.com", "password": PW, "token": token}
    ok("owner link works", o.go("/setup", f)[0] == 303 and o.go("/manage")[0] == 200)
    ok("owner link works only once", Person().go("/setup", f | {"email": "two@example.com"})[0] == 400)
    link = urllib.parse.urlparse(ctl("owner-link", APP)); tok = urllib.parse.parse_qs(link.query)["token"][0]
    n = Person(); n.go("/signup", {"name": "Gil", "email": "gil@example.com", "password": PW})
    ok("an existing account can become the owner", "gil@example.com" in n.go("/setup?" + link.query)[2] and n.go("/setup", {"token": tok})[0] == 303 and n.go("/manage")[0] == 200)
    ok("but not without a good link", a.go("/setup", {"token": tok})[0] == 400 and a.go("/manage")[0] == 403)
    ok("owner adds a service", o.go("/services", {"name": "<script>x</script>", "minutes": 30, "price": 50})[0] == 303)
    home = a.go("/")[2]; ok("it shows, as plain text", "<script" not in home and "script&#62;" in home)
    c = Person("console"); dl = urllib.parse.urlparse(ctl("data-link", APP))
    ok("Data pages are closed without a link from Scout", c.go(f"/{APP}")[0] == 403 and c.go("/")[0] == 403 and c.go(f"/{APP}?open=x.y")[0] == 403)
    ok("the link opens them, for this app only", c.go(f"{dl.path}?{dl.query}")[0] == 303 and c.go(f"/{APP}")[0] == 200 and c.go(f"/salon?{dl.query}")[0] == 403)
    page = c.go(f"/{APP}?t=public.services")[2]
    ok("Data tab shows the tables", all(x in page for x in (">bookings<", ">hours<", ">services<", ">People<", "Haircut")))
    ppl = c.go(f"/{APP}?t=auth.users")[2]; ok("People without passwords", "dan@example.com" in ppl and "password" not in ppl and "<b>" not in ppl)
    T = f"/{APP}?t=public.services"
    ok("Data tab adds a row", c.go(T, {"do": "add", "v.name": "Nails", "v.minutes": "60", "v.price": "80", "v.active": ""})[0] == 303 and "Nails" in a.go("/")[2])
    ok("Data tab changes a row", c.go(T, {"do": "save", "k.id": "1", "v.name": "Cut", "v.minutes": "45", "v.price": "130.5", "v.active": "true"})[0] == 303 and "₪130.5" in a.go("/")[2])
    s, _, body = c.go(T, {"do": "save", "k.id": "1", "v.name": "Cut", "v.minutes": "abc", "v.price": "1", "v.active": "true"}); ok("a wrong value is explained", s == 400 and "invalid input syntax" in body)
    ok("SQL in a value stays a value", c.go(T, {"do": "save", "k.id": "2", "v.name": "x'; drop table hours; --", "v.minutes": "45", "v.price": "1", "v.active": "true"})[0] == 303 and c.go(f"/{APP}?t=public.hours")[0] == 200)
    ok("Data tab deletes a row", c.go(T, {"do": "delete", "k.id": "3"})[0] == 303 and "Blow dry" not in a.go("/")[2])
    ok("console refuses forms from an app", c.go(T, {"do": "delete", "k.id": "1"}, f"https://{APP}.{BASE}")[0] == 403)
    if ENV.get("GOOGLE_URL"):
        def note(purpose, d, secs=60):
            b = base64.urlsafe_b64encode(json.dumps({**d, "exp": (time.time() + secs) * 1000}).encode()).decode().rstrip("=")
            k = hashlib.sha256(f"scout-apps:{purpose}:{ENV['SCOUT_KEY']}".encode()).digest()
            return b + "." + base64.urlsafe_b64encode(hmac.new(k, b.encode(), "sha256").digest()).decode().rstrip("=")
        def start(p, nxt="/my"):
            s, to, _ = p.go("/auth/google?next=" + urllib.parse.quote(nxt)); go = urllib.parse.parse_qs(urllib.parse.urlparse(to).query)["go"][0].split(".")[0]
            return json.loads(base64.urlsafe_b64decode(go + "=="))
        back = lambda p, d, **k: p.go("/auth/google/done?who=" + note(k.pop("purpose", "google-back"), {"id": "g1", "email": "gina@example.com", "name": "Gina", **d}, **k))
        g = Person(); d = start(g); ok("Google button on the page", "/auth/google" in g.go("/signup")[2] and d["host"] == g.host)
        good = {"host": d["host"], "code": d["code"]}; keep = g.cookie
        ok("refused: another browser", "failed" in back(Person(), good)[1])
        for what, x, k in (("another app", good | {"host": "salon." + BASE}, {}), ("too old", good, {"secs": -1}), ("signed for something else", good, {"purpose": "google-go"})):
            g.cookie = keep; ok("refused: " + what, "failed" in back(g, x, **k)[1])
        g.cookie = keep; s, to, _ = back(g, good); ok("Google makes an account and goes on", s == 303 and to == "/my" and "Gina" in g.go("/my")[2], to)
        g2 = Person(); d = start(g2, "https://evil.example/x"); ok("same person next time, never sent elsewhere", back(g2, d)[1] in ("/", "/x") and "Gina" in g2.go("/my")[2])
        pw = Person(); pw.go("/signup", {"name": "Early", "email": "late@example.com", "password": PW}); h = Person(); d = start(h); back(h, d | {"id": "g2", "email": "Late@example.com"})
        ok("Google takes over an unproven password account", "/login" in pw.go("/my")[1] and Person().go("/login", {"email": "late@example.com", "password": PW})[0] == 401 and h.go("/my")[0] == 200)
        h = Person(); d = start(h); ok("but never the owner's", "password" in back(h, d | {"id": "g3", "email": "owner@example.com"})[1])
        x = Person(); ok("the inner address is closed", x.go("/_scout/google", {"id": "z", "email": "z@example.com", "name": "z"})[0] == 404)
    # Remote access and the chat's SQL, over the internet address, as a SQL program would.
    import os
    def api(**b):
        r = http.client.HTTPConnection("127.0.0.1", 8080, timeout=120); r.request("POST", "/", json.dumps({"ref": REF, **b}), {"Host": f"api.{BASE}", "x-scout-key": ENV["SCOUT_KEY"]}); x = r.getresponse(); return x.status, json.loads(x.read())
    def psql(url, q, **env): x = subprocess.run(["psql", "-XqAt", url, "-c", q], capture_output=True, text=True, env={"PATH": os.environ["PATH"], **env}); return (x.stdout + x.stderr).strip()
    CODE = """export const name = "Remote check";
export default ({ get, html, db }) => { get("/", async () => { const notes = await db("select id, t from notes order by id limit 20"); return { title: "Notes", body: html`
  <section class="hero"><h1>Notes for everyone</h1><p>Short notes that everybody can read, the newest ones last.</p><div class="actions"><a class="btn" href="/">See the notes</a></div></section>
  <div class="grid">${notes.map((n) => html`<div class="card"><h3>${n.t}</h3><p class="muted">Note number ${n.id}</p></div>`)}<div class="card"><h3>Read</h3><p>Open the page and read what is new.</p></div><div class="card"><h3>Share</h3><p>Send the address to a friend.</p></div></div>` }; }); };"""
    REF = "00000000-0000-0000-0000-0000000000cc/00000000-0000-0000-0000-0000000000cc"
    s, app = api(do="save", title="Remote check", name="remote-check", code=CODE, sql="create table notes (id int generated always as identity primary key, t text not null); insert into notes (t) values ('one');")
    try:
        ok("remote access is off at first", s == 200 and app["remote"] is False, app)
        url = api(do="remote", on=True)[1]["remoteUrl"]; strict = url.replace("sslmode=require", "sslmode=verify-full&sslrootcert=/etc/ssl/certs/ca-certificates.crt")
        ok("a SQL program connects, with the real certificate", psql(strict, "select t from notes") == "one", psql(strict, "select 1"))
        ok("it adds rows", psql(url, "insert into notes (t) values ('two') returning id") == "2")
        for q in ("drop table notes", "create table x (i int)", "select password_hash from auth.users", "select * from auth.sessions", "copy notes to program 'id'"): ok("refused: " + q, "permission denied" in (o := psql(url, q)) or "must be owner" in o, o)
        ok("refused: without encryption", "encrypted connections only" in psql(url.replace("require", "disable"), "select 1"))
        ok("refused: another database", "Check the user name" in psql(url.split("?")[0].rsplit("/", 1)[0] + "/postgres?sslmode=require", "select 1"))
        s, r = api(do="sql", sql="select count(*) from notes"); ok("the chat reads", r.get("rows") == [["2"]], r)
        s, r = api(do="sql", sql="delete from notes"); ok("the chat changes nothing unasked", s == 422, r)
        s, r = api(do="save", title="Remote check", code=CODE.replace("Notes for everyone", "Notes for all"), sql="create table more (id int)")
        ok("a new version goes through while remote access is on", s == 200 and r["version"] == 2, r)
        ok("the same connection string still works, also for the new table", psql(url, "select count(*) from more") == "0", psql(url, "select count(*) from more"))
        api(do="remote", on=False); ok("switched off, it is refused", "not permitted to log in" in psql(url, "select 1"))
    finally: ok("the check's app is removed", api(do="remove")[1]["removed"])
    ctl("off", APP); ok("switched off", a.go("/")[0] == 503)
    ctl("on", APP); t = time.time(); ok("switched on, still signed in", "My bookings" in a.go("/")[2], f"woke in {time.time() - t:.1f} s")
    for _ in range(11): s = Person().go("/login", {"email": "dan@example.com", "password": "nope"})[0]
    ok("password guessing is slowed down", s == 429)
    ctl("sleep", APP)
    with ThreadPoolExecutor(20) as ex: r = [x[0] for x in ex.map(lambda _: Person().go("/"), range(20))]
    ok("20 visitors wake it together", r == [200] * 20)
finally: ctl("remove", APP)
print("all good" if not bad else f"{bad} FAILED")
