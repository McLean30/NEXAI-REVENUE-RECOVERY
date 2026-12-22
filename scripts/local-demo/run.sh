#!/usr/bin/env bash
# =============================================================================
# Populated LOCAL demo of Revenue Intelligence with fictional Glasgow data.
#
# Safety: everything runs on this machine.
#  * The database is a local PostgreSQL database (nrr_local_demo) built from the
#    migration files; the shared Supabase project is never contacted.
#  * The app runs from a separate git worktree that has NO .env.local, so no
#    real Supabase, Brevo, Make, push or AI credentials are loaded.
#  * NEXT_PUBLIC_SUPABASE_URL points at a gateway on 127.0.0.1; the script
#    refuses to start if any Supabase URL is hosted.
#  * Sending switches stay off; nothing is emailed, texted or invoiced.
#
# Usage (as root in the dev container):  bash scripts/local-demo/run.sh
#   Runs the last committed code of this checkout (in a separate worktree).
# Stop:                                  bash scripts/local-demo/run.sh stop
# =============================================================================
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
STATE=/tmp/nrr-local-demo
WT="${NRR_DEMO_WORKTREE:-$(dirname "$ROOT")/nrr-local-demo/app}"
BIN="${NRR_DEMO_BIN:-$(dirname "$ROOT")/nrr-local-demo/bin/postgrest}"
mkdir -p "$STATE"

if [ "${1:-}" = "stop" ]; then
  for p in "$STATE"/*.pid; do [ -f "$p" ] && kill "$(cat "$p")" 2>/dev/null || true; rm -f "$p"; done
  pkill -f "next dev -p 3200" 2>/dev/null || true
  pkill -f "next start -p 3200" 2>/dev/null || true
  pkill -f "next build" 2>/dev/null || true
  # next start runs as a "next-server" process: free the demo port whatever its name.
  fuser -k 3200/tcp 2>/dev/null || true
  echo "Local demo stopped."; exit 0
fi

[ -x "$BIN" ] || { echo "PostgREST not found at $BIN (download v12.2.3 from github.com/PostgREST/postgrest/releases)."; exit 1; }

rand() { head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c "$1"; }
JWT_SECRET=$(rand 48); DB_PW=$(rand 24); OWNER_PASSWORD="glasgow-demo-$(rand 8)"
OWNER_ID=$(cat /proc/sys/kernel/random/uuid); SESSION_ID=$(cat /proc/sys/kernel/random/uuid); OWNER_EMAIL="owner@glasgow-demo.test"

pg_ctlcluster 16 main start 2>/dev/null || true
THROTTLE=$(su postgres -c "cd '$ROOT' && bash scripts/local-demo/setup-db.sh '$DB_PW' '$OWNER_ID' '$OWNER_EMAIL'" | tail -1)
su postgres -c "psql -q -d nrr_local_demo -c \"insert into auth.sessions (id, user_id) values ('$SESSION_ID', '$OWNER_ID')\""

cat > "$STATE/postgrest.conf" <<EOF
db-uri = "postgres://nrr_demo_authenticator:$DB_PW@127.0.0.1:5432/nrr_local_demo"
db-schemas = "public"
db-anon-role = "anon"
jwt-secret = "$JWT_SECRET"
server-host = "127.0.0.1"
server-port = 54331
EOF
"$BIN" "$STATE/postgrest.conf" > "$STATE/postgrest.log" 2>&1 & echo $! > "$STATE/postgrest.pid"

DEMO_JWT_SECRET=$JWT_SECRET DEMO_OWNER_ID=$OWNER_ID DEMO_OWNER_EMAIL=$OWNER_EMAIL DEMO_OWNER_PASSWORD=$OWNER_PASSWORD DEMO_SESSION_ID=$SESSION_ID \
  node "$ROOT/scripts/local-demo/gateway.mjs" > "$STATE/gateway.log" 2>&1 & echo $! > "$STATE/gateway.pid"

# The anonymous (publishable) key for the local gateway.
ANON=$(DEMO_JWT_SECRET=$JWT_SECRET node -e '
const { createHmac } = require("node:crypto"); const b = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
const h = b({ alg: "HS256", typ: "JWT" }), p = b({ role: "anon", iss: "nrr-local-demo", iat: 1700000000, exp: 4102444800 });
console.log(`${h}.${p}.${createHmac("sha256", process.env.DEMO_JWT_SECRET).update(`${h}.${p}`).digest("base64url")}`);')
# For the local integration tests (fictional, per-run, local only).
printf '%s\n' "$ANON" > "$STATE/anon.key"; chmod 600 "$STATE/anon.key"

# A clean worktree of this branch, without .env.local; dependencies hard-linked from the main checkout.
if [ ! -d "$WT" ]; then
  git -C "$ROOT" worktree add --detach "$WT" HEAD >/dev/null
  cp -al "$ROOT/node_modules" "$WT/node_modules"
else
  # The demo runs the last COMMITTED code of this checkout.
  git -C "$WT" checkout --detach -q "$(git -C "$ROOT" rev-parse HEAD)"
fi
[ -f "$WT/.env.local" ] && { echo "Refusing: $WT/.env.local exists (real credentials must not be loaded)."; exit 1; }

URL="http://127.0.0.1:54321"
case "$URL" in *supabase.co*|*supabase.com*) echo "Refusing: hosted Supabase URL."; exit 1;; esac

# NRR_DEMO_PROD=1 serves a production build (next build + next start) instead of next dev.
if [ "${NRR_DEMO_PROD:-}" = "1" ]; then NEXT_CMD="npx next build > $STATE/build.log 2>&1 && npx next start -p 3200"; MODE_ENV=production; else NEXT_CMD="npx next dev -p 3200"; MODE_ENV=development; fi
# NRR_DEMO_UNSUBSCRIBE_TEST=1: throwaway LOCAL secrets so the recipient unsubscribe page and one-click
# endpoint can be exercised end to end against the local database (nothing leaves the machine).
EXTRA=()
if [ "${NRR_DEMO_UNSUBSCRIBE_TEST:-}" = "1" ]; then
  INT_SECRET=$(openssl rand -hex 24); UNSUB_SECRET=$(openssl rand -hex 24)
  su postgres -c "psql -q -d nrr_local_demo -c \"update nrr_private.integration_config set secret_sha256 = encode(sha256(convert_to('$INT_SECRET', 'UTF8')), 'hex')\"" >/dev/null
  su postgres -c "psql -q -d nrr_local_demo -f $(pwd)/scripts/db/live-integration-grant-service-functions.sql" >/dev/null
  printf '%s\n%s\n' "$INT_SECRET" "$UNSUB_SECRET" > "$STATE/unsubscribe-test.secrets"; chmod 600 "$STATE/unsubscribe-test.secrets"
  EXTRA=(NRR_INTEGRATION_DB_SECRET="$INT_SECRET" NRR_UNSUBSCRIBE_SECRET="$UNSUB_SECRET" NRR_PUBLIC_BASE_URL="http://127.0.0.1:3200")
fi
( cd "$WT" && env -i PATH="$PATH" HOME="$HOME" NODE_ENV=$MODE_ENV NEXT_TELEMETRY_DISABLED=1 \
  NEXT_PUBLIC_SUPABASE_URL="$URL" NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY="$ANON" \
  NRR_OWNER_EMAIL="$OWNER_EMAIL" NRR_LOGIN_THROTTLE_SECRET="$THROTTLE" "${EXTRA[@]}" \
  bash -c "$NEXT_CMD" > "$STATE/next.log" 2>&1 & echo $! > "$STATE/next.pid" )

cat > "$STATE/credentials.txt" <<EOF
URL: http://127.0.0.1:3200/sign-in
Owner password (fictional, this run only): $OWNER_PASSWORD
EOF
chmod 600 "$STATE/credentials.txt"
echo "Local demo starting on http://127.0.0.1:3200 (fictional data). Password in $STATE/credentials.txt"
