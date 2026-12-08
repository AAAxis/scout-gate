#!/usr/bin/env bash
# Checks that the Scout Web desktop app's local API is reachable with the key in
# $SCOUT_API_TOKEN. Prints only the HTTP status and a profile count: never the key,
# never profile data.
set -euo pipefail

base="${SCOUT_API_BASE:-http://127.0.0.1:39219}"

if [[ -z "${SCOUT_API_TOKEN:-}" ]]; then
  echo "SCOUT_API_TOKEN is not set. Connect from the Scout Web app's Integrations tab." >&2
  exit 2
fi

body="$(mktemp)"
trap 'rm -f "$body"' EXIT

# The header goes in through a file descriptor so the key never appears in argv (ps).
status="$(curl -sS -o "$body" -w '%{http_code}' --max-time 10 \
  -H @<(printf 'Authorization: Bearer %s\n' "$SCOUT_API_TOKEN") \
  "$base/v1/profiles" 2>/dev/null)" || {
  echo "Can't reach $base. Is the Scout Web desktop app open and signed in?" >&2
  exit 1
}

case "$status" in
  200)
    count="$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); p=d.get("profiles", d) if isinstance(d, dict) else d; print(len(p) if isinstance(p, list) else "?")' "$body" 2>/dev/null || echo "?")"
    echo "OK: connected to $base, $count profiles visible to this key."
    ;;
  401) echo "401: key rejected (wrong or revoked). Reconnect in the Integrations tab." >&2; exit 1 ;;
  403) echo "403: key is scoped and can't list profiles here." >&2; exit 1 ;;
  *)   echo "Unexpected HTTP $status from $base." >&2; exit 1 ;;
esac
