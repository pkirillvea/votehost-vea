#!/usr/bin/env bash
# Clears past elections' voting history out of the database files and the
# write-ahead log (WAL), and checks that it's gone. Run it after an election
# closes (SECURITY.md, "After each election closes").
#
# Why: every ballot's transaction (the voter's "voted" update, the ballot rows
# and the commit time) is written to the WAL in pg_wal. Postgres recycles old
# WAL segments by renaming them, so they stay readable until overwritten, which
# on a quiet server can take weeks; anyone with the database volume, or a disk
# backup of it, could link voters to ballots from them. The close-time rewrite
# (lib/rewriteBallotRows.ts) can't reach the WAL. This script:
#   1. rewrites the ballot tables and the column statistics into new files
#      (VACUUM FULL), in case anything was left there;
#   2. writes at least twice max_wal_size of throwaway WAL, so every segment
#      that held earlier history is overwritten or deleted; then CHECKPOINT;
#   3. decodes every file in pg_wal, renamed ones included, before and after
#      (scripts/wal-voting-tx-scan.sh), and fails unless no voting transaction
#      and no WAL from before step 2 remains.
#
# It refuses to run while an election is open or due to open within two hours,
# or while a close-time rewrite is pending (fix that first: the election's page
# has a "Retry secrecy rewrite" button).
#
# Usage, from the app directory (where docker-compose.yml is), as a user who
# can run docker:
#   scripts/post-election-wal-scrub.sh          # scrub and check
#   scripts/post-election-wal-scrub.sh --check  # only the checks and the scan
# DB_CONTAINER=<name or id> picks the database container if it isn't the
# compose service "db". EXTRA_VOTE_FILES="<id> ..." adds earlier file ids
# (relfilenode) of "Vote" to look for, for example ones recorded before an
# upgrade; the script finds the current one and those logged at each close. Takes about a minute and needs free space in the
# database volume for pg_wal to grow to max_wal_size (1 GB by default).
#
# Disk-level backups or snapshots taken before it finished still hold the old
# history: wait for them to expire, or delete them.
set -euo pipefail

MODE=scrub
case "${1:-}" in
  "") ;;
  --check) MODE=check ;;
  -h|--help) sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//'; exit 0 ;;
  *) echo "unknown option: $1 (use --check or --help)" >&2; exit 2 ;;
esac

cd "$(dirname "$0")/.."
die() { echo "post-election-wal-scrub: $*" >&2; exit 1; }
DB=${DB_CONTAINER:-$(docker compose ps -q db 2>/dev/null || true)}
[ -n "$DB" ] || die "database container not found. Run this from the app directory, or set DB_CONTAINER."
q() { printf '%s\n' "$1" | docker exec -i -e PGOPTIONS='-c client_min_messages=warning' "$DB" sh -c 'psql -X -At -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'; }

# --- Preflight -------------------------------------------------------------------
open=$(q "SELECT coalesce(string_agg(title, '; '), '') FROM \"Election\" WHERE status = 'ACTIVE'")
[ -z "$open" ] || die "voting is open in: $open. Run this after every election has closed."
# Drafts set to open automatically (startsAt is stored in UTC). The cron opens one
# as soon as its start time has passed and it has a ballot and voters. One whose
# automatic opening already failed (staff were notified) waits for someone to fix
# it, so it only gets a warning; if it does open meanwhile, the end of the run says so.
drafts="FROM \"Election\" WHERE status = 'DRAFT' AND \"autoActivate\" AND \"startsAt\" < (now() AT TIME ZONE 'UTC') + interval '2 hours'"
label="title || ' (' || to_char(\"startsAt\", 'YYYY-MM-DD HH24:MI') || ' UTC)'"
soon=$(q "SELECT coalesce(string_agg($label, '; '), '') $drafts AND \"autoActivateFailedNoticeSentAt\" IS NULL")
[ -z "$soon" ] || die "an election opens within two hours: $soon. Run this when none is about to open."
stuck=$(q "SELECT coalesce(string_agg($label, '; '), '') $drafts AND \"autoActivateFailedNoticeSentAt\" IS NOT NULL")
[ -z "$stuck" ] || echo "Warning: set to open automatically, but opening failed and is retried every few minutes: $stuck."
pending=$(q "SELECT coalesce(string_agg(title, '; '), '') FROM \"Election\" WHERE \"ballotRewritePending\"")
[ -z "$pending" ] || die "the ballot secrecy rewrite is still pending for: $pending. Retry it from the election's page first."

max_wal=$(q "SELECT pg_size_bytes(current_setting('max_wal_size'))")
avail_kb=$(docker exec "$DB" sh -c 'df -Pk "$PGDATA" | awk "NR==2 {print \$4}"')
need_kb=$(( max_wal / 1024 + 300 * 1024 ))
[ "$avail_kb" -ge "$need_kb" ] || die "only $((avail_kb / 1024)) MB free in the database volume; need about $((need_kb / 1024)) MB."

# The files "Vote" has had: now, and before each close-time VACUUM FULL (the WAL
# names rows by file, not by table).
votes=$(q "SELECT string_agg(DISTINCT id, ' ') FROM (
             SELECT pg_relation_filenode('\"Vote\"')::text AS id
             UNION SELECT metadata->'fileIdsBefore'->>'Vote' FROM \"ActivityLog\"
              WHERE action = 'election.ballot_rewrite_completed' AND metadata ? 'fileIdsBefore') x WHERE id IS NOT NULL")
for f in ${EXTRA_VOTE_FILES:-}; do case $f in *[!0-9]*) die "EXTRA_VOTE_FILES must list numbers: $f";; esac; done
votes=$(printf '%s\n' $votes ${EXTRA_VOTE_FILES:-} | sort -un | tr '\n' ' ' | sed 's/ $//')
voter=$(q "SELECT pg_relation_filenode('\"Voter\"')")
vol=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}' "$DB")
img=$(docker inspect -f '{{.Config.Image}}' "$DB")
[ -n "$vol" ] || die "can't find the database volume of container $DB."

scan() { # $1: AFTER_SEGMENT or empty. Prints the scan's summary lines.
  docker run --rm -i -e VOTE="$votes" -e VOTER="$voter" -e AFTER_SEGMENT="${1:-}" -v "$vol:/src:ro" "$img" \
    sh -s < scripts/wal-voting-tx-scan.sh | awk '/^0000/ {n++} /^(OLDER|TOTAL)/ {print} END {print "WAL files scanned: " n+0}'
}

echo "Database container $DB, volume $vol; \"Vote\" files: $votes; \"Voter\" file: $voter"
echo "Before:"
scan "" | sed 's/^/  /'
[ "$MODE" = check ] && exit 0

# --- 1. Rewrite the ballot tables and the statistics catalog into new files --------
echo "Rewriting the ballot tables and pg_statistic into new files..."
q "SET lock_timeout = '10s'; VACUUM (FULL, ANALYZE) \"Vote\"; VACUUM (FULL, ANALYZE) \"BallotReceipt\"; VACUUM FULL pg_statistic;"

# --- 2. Overwrite the write-ahead log ----------------------------------------------
cleanup() { q 'DROP TABLE IF EXISTS "_wal_overwrite"' >/dev/null 2>&1 || true; }
trap cleanup EXIT
start=$(q "SELECT pg_current_wal_lsn()")
after=$(q "SELECT pg_walfile_name('$start')")
target=$(( 2 * max_wal ))
echo "Writing $((target / 1024 / 1024)) MB of throwaway WAL (from $start, segment $after)..."
q 'DROP TABLE IF EXISTS "_wal_overwrite"; CREATE TABLE "_wal_overwrite" (filler text);'
while :; do
  written=$(q "INSERT INTO \"_wal_overwrite\" SELECT repeat(md5(random()::text), 30) FROM generate_series(1, 50000);
               TRUNCATE \"_wal_overwrite\";
               SELECT pg_wal_lsn_diff(pg_current_wal_lsn(), '$start')::bigint;")
  printf '\r  %s of %s MB' "$((written / 1024 / 1024))" "$((target / 1024 / 1024))"
  [ "$written" -ge "$target" ] && break
done
echo
q 'DROP TABLE "_wal_overwrite"; CHECKPOINT;'
trap - EXIT
done_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)

# --- 3. Check ----------------------------------------------------------------------
echo "After:"
result=$(scan "$after")
echo "$result" | sed 's/^/  /'
older=$(echo "$result" | awk -F': ' '/^OLDER/ {print $2}')
total=$(echo "$result" | awk -F': ' '/^TOTAL/ {print $2}')
opened=$(q "SELECT coalesce(string_agg(title, '; '), '') FROM \"Election\" WHERE status = 'ACTIVE'")
[ -z "$opened" ] || echo "Note: voting opened during the run in: $opened. Its ballots so far are in the WAL again."
if [ "$older" = 0 ] && [ "$total" = 0 ]; then
  echo "OK: no voting transaction and no WAL from before $done_at remains in pg_wal."
  echo "Disk-level backups or snapshots taken before $done_at still hold the old history."
  echo "  With 7-day retention they are all gone by $(date -u -d "$done_at + 7 days" +%Y-%m-%d); with 4-week retention by $(date -u -d "$done_at + 28 days" +%Y-%m-%d)."
else
  die "check failed: $older WAL file(s) from before the run, $total voting transaction(s) still readable."
fi
