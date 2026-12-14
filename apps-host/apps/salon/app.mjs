export const name = "Bloom Salon";
const TZ = "Asia/Jerusalem";
export const nav = ({ user, html }) => user && html`${user.role === "owner" && html`<a href="/manage">Manage</a>`}<a href="/my">My bookings</a>`;
export const css = `.services{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(220px,1fr))}.services h2{margin:0 0 4px}.days,.slots{display:flex;flex-wrap:wrap;gap:8px;margin:14px 0}.days a{padding:8px 12px;border:1px solid var(--line);border-radius:9px;text-decoration:none;color:inherit;background:var(--card)}.days a[aria-current]{border-color:var(--brand);color:var(--brand);font-weight:600}.slots form{margin:0}`;

const when = (d) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(d);
const time = (d) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit" }).format(d);
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v ?? "") && !isNaN(Date.parse(v));
const id = (v) => /^\d{1,9}$/.test(v) ? Number(v) : 0;

export default ({ get, post, html, db, redirect, Problem }) => {
  const freeTimes = (q, service, day) => q(`
    select g as at from hours h, generate_series(($1::date + h.opens) at time zone $3, ($1::date + h.closes) at time zone $3 - make_interval(mins => $2), interval '30 minutes') g
    where h.weekday = extract(dow from $1::date) and g > now() and $1::date <= (now() at time zone $3)::date + 30
      and not exists (select 1 from bookings b where b.status = 'booked' and b.during && tstzrange(g, g + make_interval(mins => $2)))
    order by g`, [day, service.minutes, TZ]);
  const serviceOr404 = async (v) => {
    const [s] = await db(`select * from services where id = $1 and active`, [id(v)]);
    if (!s) throw new Problem("This service isn't offered.", 404);
    return s;
  };

  get("/", async () => ({ title: "Book a visit", body: html`<h1>Book a visit</h1><div class="services">${(await db(`select * from services where active order by name`)).map((s) => html`
    <section class="card"><h2>${s.name}</h2><p class="muted">${s.minutes} min · ₪${Number(s.price)}</p><a class="btn" href="/book/${s.id}">Choose a time</a></section>`)}</div>` }));

  get("/book/:service", async ({ params, query }) => {
    const s = await serviceOr404(params.service);
    const days = await db(`select to_char(d, 'YYYY-MM-DD') as key, to_char(d, 'Dy DD Mon') as label from generate_series((now() at time zone $1)::date, (now() at time zone $1)::date + 13, interval '1 day') d
      where extract(dow from d) in (select weekday from hours)`, [TZ]);
    const day = isDay(query.day) ? query.day : days[0]?.key;
    const times = day ? await freeTimes(db, s, day) : [];
    return { title: s.name, body: html`<h1>${s.name}</h1><p class="muted">${s.minutes} min · ₪${Number(s.price)}</p>
      <nav class="days" aria-label="Day">${days.map((d) => html`<a href="?day=${d.key}" ${d.key === day && html`aria-current="date"`}>${d.label}</a>`)}</nav>
      ${times.length ? html`<div class="slots">${times.map((t) => html`<form method="post" action="/book/${s.id}"><input type="hidden" name="at" value="${t.at.toISOString()}"><button class="quiet">${time(t.at)}</button></form>`)}</div>`
        : html`<p>No free times on this day. Try another one.</p>`}` };
  });

  post("/book/:service", { role: "member" }, async ({ params, form, user }) => {
    const s = await serviceOr404(params.service);
    const at = new Date(form.at);
    if (isNaN(at)) throw new Problem("Choose a time again.");
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(at);
    if (!(await freeTimes(db, s, day)).some((t) => +t.at === +at)) throw new Problem("That time was just taken. Choose another one.", 409);
    const [{ n }] = await db(`select count(*)::int n from bookings where user_id = $1 and status = 'booked' and lower(during) > now()`, [user.id]);
    if (n >= 5) throw new Problem("You already have 5 bookings. Cancel one first.");
    try {
      await db(`insert into bookings (user_id, service_id, during) values ($1, $2, tstzrange($3::timestamptz, $3::timestamptz + make_interval(mins => $4)))`, [user.id, s.id, at.toISOString(), s.minutes]);
    } catch (e) { if (e.code === "23P01") throw new Problem("That time was just taken. Choose another one.", 409); throw e; }
    return redirect("/my");
  });

  get("/my", { role: "member" }, async ({ user }) => {
    const rows = await db(`select b.id, lower(b.during) as at, s.name from bookings b join services s on s.id = b.service_id where b.user_id = $1 and b.status = 'booked' and lower(b.during) > now() order by at`, [user.id]);
    return { title: "My bookings", body: html`<h1>My bookings</h1>${rows.length ? html`<div class="scroll"><table>${rows.map((b) => html`<tr><td>${when(b.at)}</td><td>${b.name}</td><td><form method="post" action="/cancel/${b.id}"><button class="quiet">Cancel</button></form></td></tr>`)}</table></div>`
      : html`<p>Nothing booked yet. <a href="/">Book a visit</a></p>`}` };
  });

  post("/cancel/:id", { role: "member" }, async ({ params, user }) => {
    await db(`update bookings set status = 'cancelled' where id = $1 and (user_id = $2 or $3)`, [id(params.id), user.id, user.role === "owner"]);
    return redirect(user.role === "owner" ? "/manage" : "/my");
  });

  get("/manage", { role: "owner" }, async () => {
    const rows = await db(`select b.id, lower(b.during) as at, s.name, u.name as who, u.email from bookings b join services s on s.id = b.service_id join auth.users u on u.id = b.user_id where b.status = 'booked' and upper(b.during) > now() order by at limit 200`);
    const services = await db(`select * from services order by active desc, name`);
    return { title: "Manage", body: html`<h1>Coming up</h1>${rows.length ? html`<div class="scroll"><table><tr><th>When</th><th>Service</th><th>Who</th><th></th></tr>${rows.map((b) => html`<tr><td>${when(b.at)}</td><td>${b.name}</td><td>${b.who}<br><span class="muted">${b.email}</span></td><td><form method="post" action="/cancel/${b.id}"><button class="quiet">Cancel</button></form></td></tr>`)}</table></div>` : html`<p>No bookings yet.</p>`}
      <h2>Services</h2><div class="scroll"><table>${services.map((s) => html`<tr><td>${s.name}</td><td>${s.minutes} min</td><td>₪${Number(s.price)}</td><td><form method="post" action="/services/${s.id}"><button class="quiet">${s.active ? "Hide" : "Show"}</button></form></td></tr>`)}</table></div>
      <h2>Add a service</h2><form class="card" method="post" action="/services"><label>Name<input name="name" required maxlength="80"></label><label>Minutes<input name="minutes" type="number" min="15" max="240" step="15" value="30" required></label><label>Price, ₪<input name="price" type="number" min="0" max="99999" required></label><button>Add</button></form>` };
  });

  post("/services", { role: "owner" }, async ({ form }) => {
    const minutes = Number(form.minutes), price = Number(form.price), title = (form.name ?? "").trim();
    if (!title || title.length > 80 || !Number.isInteger(minutes) || minutes < 15 || minutes > 240 || !(price >= 0 && price <= 99999)) throw new Problem("Check the name, minutes and price.");
    await db(`insert into services (name, minutes, price) values ($1, $2, $3)`, [title, minutes, price]);
    return redirect("/manage");
  });
  post("/services/:id", { role: "owner" }, async ({ params }) => { await db(`update services set active = not active where id = $1`, [id(params.id)]); return redirect("/manage"); });
};
