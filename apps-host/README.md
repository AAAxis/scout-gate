# Apps host

Runs full-stack apps for customers on one server: each gets a sandboxed container, its own database and sign-in. Scout Web's chat builds apps here (Apps, `lib/assistants/app.ts` in scout-web).

- **App** = a folder with `app.mjs` and `schema.sql` (see `apps/salon`). It gets pages, forms, a database and signed-in people from
  `runtime/server.mjs`. Passwords, sessions and cross-site checks are the runtime's job, so app code never has them. No npm install per app.
  `runtime/look.mjs` is the design every app starts from: frame, colours, dark mode, phone layout, right-to-left for Hebrew and Arabic.
- **Google sign-in**: the app's server never talks to Google. `/auth/google` goes to Scout Web (`GOOGLE_URL`), which asks Google and sends back
  a note signed with the shared key, good for a minute, one app and the browser that started. An owner's password account is never taken over this way.
- **Pictures** attached in the chat come from Scout Web before the version that shows them, and are public at `/photo/<8 letters>`. 60 per app, 4 MB each.
- **Container**: gVisor, 1 GB memory, read-only, no network except its own database. It sleeps after 10 quiet minutes and wakes on a visit.
- **Database**: one PostgreSQL, a database per app, 1 GB each. The app's login can only read and write rows; tables are made by a second login.
  Size is checked every 10 seconds, so a fast writer can go over by a few hundred MB before it is stopped.
- **Console** at `console.<domain>`: each app's size, its tables (look, add, change, delete), the owner link. It opens only with a short-lived link from Scout Web or `scoutctl data-link`.
- **Backups** (databases, code and pictures) nightly at 00:30 UTC, kept 30 days, in another region. The server's key can only add files; restoring needs the storage account's own key.

- **Scout Web** calls `https://api.<domain>` with a key (`SCOUT_KEY`). It names an app by workspace and chat, and is trusted to know who may
  touch which. At most 5 apps per workspace.
- **Rows from automations** (`rows.mjs`): the "Save to app" step sends what it found to Scout Web, which checks the workspace and passes it on
  (`tables`, `add`). Only the app's own tables, never people or sessions. A row that doesn't fit is reported; the others are saved.
- **Remote access**: `db.<domain>:6432`, off for each app until its owner turns it on (`remote` in `manager.mjs`). PostgreSQL itself stays closed to the
  internet; `door.mjs` takes only encrypted connections and only the logins made for this, 30 at once and 8 from one address. That login reads and changes
  rows; it can't change tables or see passwords, sessions or other apps. Turning it on always makes a new password. `door-cert.sh` renews the certificate daily.
- **SQL from Scout Web's chat** (`sql.mjs`): one command at a time with a third login, only on this machine. It reads unless told to change, and stops
  above 50 changed rows until the person has agreed.
- **A new version** first runs on a copy of the data (`deploy` in `manager.mjs`, `runtime/trial.mjs`): every page is opened as a visitor, a member
  and the owner, and every form is sent. Only then does the real app change; if that fails, or the server stops halfway, the old code and data come back.

## Custom domains

Scout Web's Domain settings call `domain-connect`, `domain-check`, `domain-status`, and `domain-remove` with the app's workspace/chat ref. Each app stores one domain in `apps.json`. The user adds the displayed ownership TXT and A records (full DNS names are shown; panels that append the zone need only the relative label, or @ for the zone itself). Only a verified domain pointing to this host can route to an app or pass Caddy's certificate check. Once DNS is correct, a local TLS handshake asks Caddy to obtain the certificate automatically; the UI reports connected only after certificate and hostname verification succeed. Caddy renews certificates automatically. Disconnecting immediately removes routing and permission for future issuance. No changes to database schemas or Caddy configuration are needed.

Deploy `domains.mjs` together with the updated `manager.mjs`; keep them in the same directory. Run `node --test domains.test.mjs` before deploying. The first certificate can take longer than the check timeout; checking again completes setup once Caddy has it.

## Managing it

No SSH is open. Run commands with `az vm run-command`. `scoutctl` on the server: `list`, `create <name> <folder>`, `update` (a folder with `app.mjs` and, for new tables, `change.sql`), `on`, `off`,
`sleep`, `wake`, `limit <name> <MB>`, `owner-link`, `data-link`, `remove` (deletes its data). The folder must be readable by `scoutd`, outside `/home` and `/tmp`.

Settings are in `/etc/scout-apps/env`; run `setup.sh` after changing them:

- `BASE_DOMAIN`: apps answer at `<app>.BASE_DOMAIN`. `OLD_DOMAIN`: the one before; its links go to the new one, and its `api.` keeps working.
- `GATED_DOMAIN`: the domain that asks everyone for one password (`GATE_HASH`) first. `gate.invalid` for none: then apps are open to anyone with the link.
- `GOOGLE_URL`: Scout Web's `/api/apps/google`. Without it there is no Google button.

`setup.sh` installs or updates everything and can be run again. `BACKUP_SAS` in `/etc/scout-apps/backup.env` expires on 14 December 2027.

## Checks

- `attack.sh`: a hostile app (`apps/attacker`) tries to get out, reach other apps and use up memory, processes and storage.
- `rows.test.mjs`: saving rows, in a small database of its own. Runs anywhere.
- `check.py`: the salon app and the console, as a customer and as the owner.

## Before customers use it

- Under a domain shared with Scout Web, an app is the same site to a browser. So the manager removes every script and every cookie that isn't the app's
  own (`__Host-`), and Scout Web checks where requests come from. A domain of its own would be safer still.
- Apps share one PostgreSQL. Limits held in the checks, but a heavy app can still slow the others; a database per container would end that.
- The trial finds what crashes, not what is wrong: an app can still show one member's data to another if the AI wrote it that way.
- Limits on sign-ups by robots, and a way to report a bad app.
- Email confirmation and password reset for the apps' users. Alerts when a backup or the server fails.
