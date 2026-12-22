#!/usr/bin/env bash
# =============================================================================
# NRR commissioning: apply the 21 outstanding migrations to the PRODUCTION
# database, straight from this repository's files (no copy/paste).
#
# Run from a checkout of the tested commit, on a machine with psql 17+:
#   bash scripts/db/commissioning/03-apply-to-production.sh
# It asks for the Session pooler connection string (hidden; never echoed,
# saved or logged).
#
# Refuses to run unless ALL of these hold:
#   * the migration files are byte-identical to the rehearsed commit 082b29c;
#   * the connection string names the Production project and the server is PostgreSQL 17;
#   * the migration history is exactly the expected 17 entries, ending at
#     20261212120000 (or a clean, in-order partial run of the 21, to resume);
#   * the verified in-database backup (nrr_backup_20261222c) exists with all 26 tables;
#   * you type the confirmation phrase.
# Each migration runs in ONE transaction together with its history record, so
# a failing migration leaves nothing behind; the run stops at the first error.
# Afterwards it prints the read-only verification (02-verify-after-migrations.sql).
# Nothing here enables sending, runs the grant script or schedules anything.
# =============================================================================
set -euo pipefail
cd "$(dirname "$0")/../../.."
TESTED_COMMIT="082b29c"
EXPECTED_REF="owjllllafgxokjwuqjlr"
BACKUP_SCHEMA="${NRR_BACKUP_SCHEMA:-nrr_backup_20261222c}"
LAST_APPLIED="20261212120000"
# Local rehearsal only: a different reference is accepted for a localhost database.
if [ -n "${NRR_REHEARSAL_REF:-}" ]; then EXPECTED_REF="$NRR_REHEARSAL_REF"; fi

command -v psql >/dev/null || { echo "psql is required (macOS: brew install libpq && brew link --force libpq)."; exit 1; }
git diff --quiet "$TESTED_COMMIT" -- supabase/migrations || { echo "REFUSED: supabase/migrations differs from the rehearsed commit $TESTED_COMMIT."; exit 1; }

PENDING=()
for f in supabase/migrations/*.sql; do v=$(basename "$f" | cut -d_ -f1); [[ "$v" > "$LAST_APPLIED" ]] && PENDING+=("$f"); done
[ "${#PENDING[@]}" -eq 21 ] || { echo "REFUSED: expected 21 outstanding migration files, found ${#PENDING[@]}."; exit 1; }

echo "Paste the Production connection string (Supabase > Connect > Session pooler)."
read -r -s -p "Connection string (hidden): " DB_URL; echo
case "$DB_URL" in *"$EXPECTED_REF"*) ;; *) echo "REFUSED: the connection string doesn't name project $EXPECTED_REF."; exit 1;; esac
if [ -n "${NRR_REHEARSAL_REF:-}" ]; then case "$DB_URL" in *localhost*|*127.0.0.1*) ;; *) echo "REFUSED: rehearsal references are for localhost only."; exit 1;; esac; fi
export PGCONNECT_TIMEOUT=15
q() { psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 "$@"; }

VER=$(q -At -c "show server_version_num")
[ "${VER:0:2}" = "17" ] || { echo "REFUSED: server is not PostgreSQL 17 ($VER)."; exit 1; }

# Migration history: the expected 17, possibly followed by an in-order prefix of the 21 (resume).
APPLIED=$(q -At -c "select version from supabase_migrations.schema_migrations order by version")
BASE_COUNT=$(echo "$APPLIED" | awk -v l="$LAST_APPLIED" '$1 <= l' | wc -l | tr -d ' ')
[ "$BASE_COUNT" = "17" ] || { echo "REFUSED: expected 17 history entries up to $LAST_APPLIED, found $BASE_COUNT."; exit 1; }
DONE=$(echo "$APPLIED" | awk -v l="$LAST_APPLIED" '$1 > l')
i=0
for v in $DONE; do
  want=$(basename "${PENDING[$i]}" | cut -d_ -f1)
  [ "$v" = "$want" ] || { echo "REFUSED: history has $v where $want was expected (not an in-order partial run)."; exit 1; }
  i=$((i + 1))
done
if [ "$i" -gt 0 ]; then echo "Resuming: $i of 21 already applied."; fi
if [ "$i" -eq 21 ]; then echo "All 21 migrations are already applied. Nothing to do; read-only verification:"; q -f scripts/db/commissioning/02-verify-after-migrations.sql; exit 0; fi

# The verified in-database backup must be there.
TABLES=$(q -At -c "select count(*) from information_schema.tables where table_schema = '$BACKUP_SCHEMA' and table_name like '%\_\_%'")
[ "$TABLES" = "26" ] || { echo "REFUSED: backup schema $BACKUP_SCHEMA has $TABLES copied tables (expected 26)."; exit 1; }

echo "Checks passed: PostgreSQL $VER; 17 baseline history entries (to $LAST_APPLIED); $i of 21 already applied; backup $BACKUP_SCHEMA present."
echo "About to apply $((21 - i)) migration(s) to project $EXPECTED_REF:"
for ((k = i; k < 21; k++)); do printf '  %s  %s\n' "$(sha256sum "${PENDING[$k]}" | cut -c1-12)" "$(basename "${PENDING[$k]}")"; done
read -r -p "Type APPLY TO PRODUCTION to continue: " CONFIRM
[ "$CONFIRM" = "APPLY TO PRODUCTION" ] || { echo "Not confirmed. Nothing was done."; exit 1; }

for ((k = i; k < 21; k++)); do
  f="${PENDING[$k]}"; base=$(basename "$f" .sql); version=${base%%_*}; name=${base#*_}
  printf '  %-58s ' "$base"
  { echo "begin;"; cat "$f"; echo; echo "insert into supabase_migrations.schema_migrations (version, name, created_by) values ('$version', '$name', 'nrr-commissioning');"; echo "commit;"; } \
    | q -f - >/dev/null || { echo "FAILED. This migration was rolled back; nothing after it was applied. Stop and report."; exit 1; }
  echo ok
done
echo "All 21 migrations applied."
echo
q -f scripts/db/commissioning/02-verify-after-migrations.sql
