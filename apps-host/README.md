# Apps host

Runs full-stack apps for customers on one server: each gets a sandboxed container, its own database and sign-in. A test for now:
one password is in front of everything, and Scout Web doesn't use it yet.

- **App** = a folder with `app.mjs` and `schema.sql` (see `apps/salon`). It gets pages, forms, a database and signed-in people from
  `runtime/server.mjs`. Passwords, sessions and cross-site checks are the runtime's job, so app code never has them. No npm install per app.
- **Container**: gVisor, 1 GB memory, read-only, no network except its own database. It sleeps after 10 quiet minutes and wakes on a visit.
- **Database**: one PostgreSQL, a database per app, 1 GB each. The app's login can only read and write rows; tables are made by a second login.
  Size is checked every 10 seconds, so a fast writer can go over by a few hundred MB before it is stopped.
- **Console** at `console.<domain>`: each app's size, its tables (look, add, change, delete), the owner link and the off switch.
- **Backups** nightly at 00:30 UTC, kept 30 days, in another region. The server's key can only add files; restoring needs the storage account's own key.

## Managing it

No SSH is open. Run commands with `az vm run-command`. `scoutctl` on the server: `list`, `create <name> <folder>`, `update`, `on`, `off`,
`sleep`, `wake`, `limit <name> <MB>`, `owner-link`, `remove` (deletes its data). The folder must be readable by `scoutd`, outside `/home` and `/tmp`.

`setup.sh` installs or updates everything and can be run again. `BACKUP_SAS` in `/etc/scout-apps/backup.env` expires on 14 December 2027.

## Checks

- `attack.sh`: a hostile app (`apps/attacker`) tries to get out, reach other apps and use up memory, processes and storage.
- `check.py`: the salon app and the console, as a customer and as the owner.

## Before customers use it

- A proper domain (now `sslip.io`), away from `scoutweb.one`: an app must never share a site with Scout's own sign-in.
- Apps share one PostgreSQL. Limits held in the checks, but a heavy app can still slow the others; a database per container would end that.
- `schema.sql` runs once, when an app is created. Changing tables later needs migrations.
- Email confirmation and password reset for the apps' users. Alerts when a backup or the server fails.
