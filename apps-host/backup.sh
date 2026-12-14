#!/bin/bash
# Saves every app's database, code and pictures to Azure Blob storage. BACKUP_URL and BACKUP_SAS come from /etc/scout-apps/backup.env;
# the key can only add new files, so nobody on this server can read, change or delete an old backup.
set -euo pipefail
umask 077
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
DAY=$(date -u +%Y-%m-%d/%H%M%S); FAILED=0
node -e 'for (const [n, a] of Object.entries(JSON.parse(require("fs").readFileSync("/var/lib/scout-apps/apps.json")))) console.log(n, a.db, a.ownerPassword, a.ref ? require("crypto").createHash("sha256").update(a.ref).digest("hex").slice(0, 32) : "none")' > "$T/apps"
while read -r NAME DB PW PHOTOS; do
  # As the app's own database login, so nothing in its database runs as an administrator.
  if PGPASSWORD=$PW pg_dump -h /var/run/postgresql -U "$DB" -Fc --no-owner --no-privileges -f "$T/db" "$DB" </dev/null \
    && mkdir -p "/var/lib/scout-apps/photos/$PHOTOS" && tar -czf "$T/src" -C /var/lib/scout-apps/src "$NAME" -C ../photos "$PHOTOS" \
    && curl -fsS -o /dev/null -T "$T/db" -H 'x-ms-blob-type: BlockBlob' "$BACKUP_URL/$DAY/$NAME.dump?$BACKUP_SAS" </dev/null \
    && curl -fsS -o /dev/null -T "$T/src" -H 'x-ms-blob-type: BlockBlob' "$BACKUP_URL/$DAY/$NAME.tgz?$BACKUP_SAS" </dev/null
  then echo "$NAME saved to $DAY"; else echo "$NAME FAILED"; FAILED=1; fi
done < "$T/apps"
exit $FAILED
