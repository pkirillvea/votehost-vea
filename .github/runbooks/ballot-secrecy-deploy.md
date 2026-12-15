# Runbook: deploy ballot secrecy to production

Deploys `vea/main` with the ballot-secrecy fix (`.github/UPSTREAM-PRS.md`, item 8; `SECURITY.md`, "Cast times and ballot order") to the production droplet. It does **not** include `vea/email-templates`.

On its first start, the new image runs a one-time scrub (`docker-entrypoint.sh`, "ballot secrecy scrub"). The scrub:
- clears every stored cast time;
- replaces time-ordered row ids with random UUIDs;
- reduces superseded receipts to a dateless marker;
- rewrites all ballot rows in random order, then vacuums them.

The scrub can't be undone. Any backup taken before it still links voters to ballots, so step (d) deletes them all.

Run every command from the staging server, in the `vea-votehost` checkout, on branch `vea/main`, with a terminal that can prompt for passphrases. Commands marked "on the droplet" go over SSH to the droplet. Nothing here runs a write query against the production database, except the deploy itself and the optional rollbacks in (e).

Rehearsed on staging on 2026-12-15:
- the backup, its test restore, the deploy and every check in (c);
- the code rollback after the scrub, in (e), on a throwaway copy of the database.

## 0. Before you start

- **Review is done.** `vea/main` is pushed to `origin` (`git push origin vea/main`). That push is the only way the droplet gets the code.
- **Pick a quiet time.** The app is down for about a minute while the new container starts. Voters with an election open at that moment get an error and can retry. Starting the deploy while an election is open is fine: its ballot rows are scrubbed too.
- **Set up the shell.** Fill in `PROD`. If your SSH user needs `sudo` for Docker on the droplet, write `sudo docker` instead of `docker` inside `rsh`, `prod_psql` and `prod_db_cmd` below.

```sh
cd ~/dev/vea-votehost && git checkout vea/main && git pull --ff-only origin vea/main
export PROD='<ssh destination of the droplet, e.g. user@droplet-address>'
export APP_DIR=/opt/votehost
export TS=$(date -u +%Y%m%dT%H%MZ)
export B="$HOME/vea-backups/prod-predeploy-$TS"     # encrypted backup: deleted in step (d)
export L="$HOME/vea-backups/prod-deploy-log-$TS"    # check output, no ballot data: keep
export GPG_TTY=$(tty)
umask 077; mkdir -p "$B" "$L"; chmod 700 "$HOME/vea-backups" "$B" "$L"

rsh()       { ssh "$PROD" "cd $APP_DIR && $1"; }
prod_psql() { rsh "docker compose exec -T db sh -c 'psql -X -At -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\"'"; }
```

Later steps use `$TS`, `$B`, `$L` and, from step (b), `$DEPLOY_START`, so use one shell throughout. If you lose it, run the block above again with `TS` set to the original value (the suffix of `$L`). Then recover `DEPLOY_START` with `rsh "docker inspect -f '{{.State.StartedAt}}' \$(docker compose ps -q app)"`.

**State before the deploy (read-only).** The droplet's checkout should be clean, on `vea/main`, at the commit it runs, `a50d3ba` at the time of writing:

```sh
rsh "git status --short; git rev-parse --abbrev-ref HEAD; git log -1 --format='%h %s'" | tee "$L/git-before.txt"
rsh "docker compose ps --format '{{.Service}} {{.Status}}'" | tee "$L/ps-before.txt"
echo "SELECT status, count(*) FROM \"Election\" GROUP BY 1 ORDER BY 1;" | prod_psql | tee "$L/elections-before.txt"
prod_psql < .github/runbooks/ballot-secrecy-checks.sql > "$L/checks-before.txt" 2>&1; cat "$L/checks-before.txt"
```

Before the deploy, section 10 errors because the column doesn't exist yet. Sections 2 to 6 show the linkage the scrub removes:
- times on ballot rows;
- cuid ids;
- voters sharing a transaction id with their ballot.

Keep `$L/checks-before.txt`. It holds counts, election ids and tally hashes, no ballots.

## a. Fresh backup, into restricted storage

The backup is a `pg_dump` of the whole database plus a tar of the uploads volume. Both are streamed from the droplet and encrypted on arrival.

**Where it's stored:**
- `$B` on the staging server, that is `~veadeveloper/vea-backups/prod-predeploy-<time>/`.
- Directory mode is 700 and files are 600, owned by `veadeveloper`.
- It is **not** on the droplet. Its disk goes into DigitalOcean backups, which can't be deleted one by one (see d).

**Who can read it:**
- The files can be read by the `veadeveloper` account and by root on the staging server.
- Only someone holding the passphrase can decrypt them. Choose a new passphrase now and keep it in your password manager, never in a file on either machine. Without it the backup can't be restored, so don't lose it before step (d).
- The unencrypted data never touches either disk.

```sh
# Database (gpg asks for the passphrase twice)
rsh "docker compose exec -T db sh -c 'pg_dump -Fc -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\"'" \
  | gpg --symmetric --cipher-algo AES256 --output "$B/db.dump.gpg"
# Uploads (same passphrase)
rsh "docker compose exec -T app tar -C /app/public -cf - uploads" \
  | gpg --symmetric --cipher-algo AES256 --output "$B/uploads.tar.gpg"
( cd "$B" && sha256sum *.gpg > SHA256SUMS ); ls -l "$B"
```

**Check the backup restores.** This restores into a throwaway local container, not production, and compares row counts with production:

```sh
docker run -d --rm --name vh-prodcheck -e POSTGRES_PASSWORD=x -e POSTGRES_USER=votehost -e POSTGRES_DB=votehost postgres:16-alpine
until docker exec vh-prodcheck pg_isready -U votehost -q; do sleep 1; done; sleep 2
gpg --decrypt "$B/db.dump.gpg" | docker exec -i vh-prodcheck pg_restore -U votehost -d votehost --no-owner
Q='SELECT (SELECT count(*) FROM "Election"),(SELECT count(*) FROM "Voter"),(SELECT count(*) FROM "Vote"),(SELECT count(*) FROM "BallotReceipt"),(SELECT count(*) FROM "ActivityLog")'
echo "backup:     $(docker exec vh-prodcheck psql -U votehost -d votehost -Atc "$Q")"
echo "production: $(echo "$Q;" | prod_psql)"
docker stop vh-prodcheck
gpg --decrypt "$B/uploads.tar.gpg" | tar -tf - | wc -l     # number of upload entries
```

The two lines must match. The test container is removed when stopped. If an election is open, `Vote`, `BallotReceipt` and `ActivityLog` may have grown by a few rows in between; rerun the comparison.

## b. Deploy `vea/main`

On the droplet:
- record the commit and the running image for rollback;
- update the checkout;
- confirm it holds the fix and not the email templates.

```sh
rsh "git rev-parse HEAD" | tee "$L/rollback-commit.txt"
rsh "IMG=\$(docker inspect --format '{{.Config.Image}}' \$(docker compose ps -q app)); echo \$IMG; docker tag \$IMG votehost-rollback:pre-secrecy-$TS" | tee "$L/rollback-image.txt"

rsh "git fetch origin && git checkout vea/main && git merge --ff-only origin/vea/main && git log -1 --format='%h %s'"
rsh "git merge-base --is-ancestor 94ac11d HEAD && git merge-base --is-ancestor 0e2c61d HEAD && test -f lib/rewriteBallotRows.ts && test ! -e lib/emailTemplates.ts && echo 'OK: ballot secrecy in, email templates not'"
```

Stop if the last line doesn't print `OK`. Then build and start:

```sh
DEPLOY_START=$(date -u +%Y-%m-%dT%H:%M:%SZ)
rsh "GIT_SHA=\$(git rev-parse --short HEAD) docker compose up -d --build app"
rsh "for i in \$(seq 1 40); do s=\$(docker inspect -f '{{.State.Health.Status}}' \$(docker compose ps -q app)); echo \$s; [ \$s = healthy ] && break; sleep 5; done"
rsh "docker compose logs app --since $DEPLOY_START" | grep -E "secrecy|data loss|Error|error|Schema applied|Ready" | tee "$L/deploy-log.txt"
```

**Expected log lines.** The numbers are the row counts in production:

```
Running pre-push migration: ballot secrecy scrub...
Ballot secrecy scrub: Vote: <n> row(s) rewritten
Ballot secrecy scrub: BallotReceipt: <n> row(s) rewritten
Schema applied.
✓ Ready in ...
```

`Ballot secrecy scrub: no action needed` means the scrub had already run before. That is fine only if this isn't the first deploy of the fix. `Pre-push ballot secrecy scrub error` means the scrub failed and rolled back: go to (e), case 2.

## c. Verification (read-only)

```sh
prod_psql < .github/runbooks/ballot-secrecy-checks.sql > "$L/checks-after.txt" 2>&1; cat "$L/checks-after.txt"
diff <(sed -n '/== 9\./,/== 10\./p' "$L/checks-before.txt") <(sed -n '/== 9\./,/== 10\./p' "$L/checks-after.txt") && echo "tally hashes unchanged"
```

| Section | Pass |
|---|---|
| 1 | `Vote` and `BallotReceipt` `createdAt` show `YES` (nullable, no default). `Election.ballotRewritePending` exists. |
| 2 | `0|0`: no cast times left. |
| 3 | `0|0`: every ballot row id is a random UUID. |
| 4 | `bad` is 0 and `distinct_values` is 1 (or 0 if there are no superseded receipts). |
| 5 | `0|0`: no voter shares a transaction id with a ballot row. |
| 6 | `vote_xmins` and `receipt_xmins` are 1 for every election (more only for an open election that received votes after the deploy). |
| 7 | Informational. On staging it showed stale non-zero counts for a few minutes; a copy of the heap had 0 dead versions. |
| 8 | Informational: replacements made before the upgrade. Their voters' `votedAt` was moved by the old code, which shows that they replaced, not which ballot is theirs. |
| 9 | Identical to before (the `diff` prints "tally hashes unchanged"). |
| 10 | No rows. |

**`verify.mjs` on closed elections.** As an admin, for each closed election:
1. open **Results → Export → "Audit export (JSON)"**;
2. save the file as `audit.json` in a scratch folder;
3. run `node ~/dev/vea-votehost/verify.mjs` there.

Both `Hash match` and `Counts match` must say `YES`. Delete the downloaded `audit.json` files afterwards.

The app should still work: the dashboard, an election page and the public `/verify/<election id>` page load. No election should show the "Ballot secrecy rewrite didn't finish" warning.

## d. Once verified: delete every backup made before this deploy

All of these hold the old cast times and the insertion order. Anyone holding one can link voters to their ballots for every election in it.

**1. The pre-deploy backup from (a):**

```sh
rm -rf -- "${B:?}"; ls "$HOME/vea-backups"
```

**2. App backups (`.vhbak`) that admins downloaded.** They live wherever each admin saved them: downloads folders, email, cloud drives. This lists every download in the activity log:

```sh
echo "SELECT \"createdAt\", \"actorEmail\", metadata FROM \"ActivityLog\" WHERE action = 'admin.backup_download' AND \"createdAt\" < '$DEPLOY_START' ORDER BY 1;" | prod_psql
```

Ask each admin listed to delete those files and any copies.

**3. Backup files on the droplet**, for example from earlier manual `pg_dump`s. This only lists them; review the list before deleting anything:

```sh
rsh "sudo find / -xdev -type f \( -name '*.vhbak' -o -name '*.dump' -o -name '*.sql' -o -name '*.sql.gz' -o -name '*.tar.gz' \) -not -path '*/node_modules/*' -not -path '/proc/*' -not -path '/var/lib/docker/overlay2/*' 2>/dev/null"
```

**4. Any other copies of the database you know of:** other hosts, off-site storage, laptops.

**5. DigitalOcean.** These can't be deleted from here; do them in the control panel or with `doctl`.
- **Snapshots** (droplet and volume) taken before `$DEPLOY_START` contain the old data. List them with `doctl compute snapshot list --resource droplet` and `doctl compute snapshot list --resource volume`, or on the control panel's **Backups & Snapshots → Snapshots** tab. Delete each one from its **… → Delete** menu or with `doctl compute snapshot delete <id>`.
- **Automated droplet backups** can't be deleted one by one. DigitalOcean documents no delete action for them, and turning backups off keeps the existing ones until they expire. They expire after 7 days (daily backups) or 4 weeks (weekly backups). List them with `doctl compute droplet backups <droplet-id>` or on the droplet's **Backups & Snapshots** tab, note when the last one taken before `$DEPLOY_START` expires, and don't convert any of them to a snapshot.

**6. The rollback image tag.** It holds code, not data. Remove it once you're sure you won't roll back:

```sh
rsh "docker rmi votehost-rollback:pre-secrecy-$TS"
```

**Still present after this step** (see `SECURITY.md`, "not covered"):
- The droplet's write-ahead log (`pg_wal`) holds the pre-deploy voting transactions until new WAL overwrites them, which on a quiet server can take weeks.
- Any DigitalOcean backup taken in that period copies it, so even backups taken after the deploy can contain pre-deploy cast order until the WAL has turned over.
- Recycling the WAL to shorten this was considered and declined.

## e. Rollback

**Case 1: the build fails.** `docker compose up --build` builds before replacing the container, so the old container keeps running and nothing has changed. Put the checkout back:

```sh
rsh "git checkout --detach $(cat "$L/rollback-commit.txt") && git log -1 --format='%h %s'"
```

**Case 2: the new container fails before the scrub completes.** The scrub runs in one transaction, so an error rolls it back and leaves the data untouched. Confirm the scrub didn't run: `Vote.createdAt` still shows `NO`.

```sh
echo "SELECT is_nullable FROM information_schema.columns WHERE table_name='Vote' AND column_name='createdAt';" | prod_psql
```

Then start the old image again:

```sh
rsh "git checkout --detach $(cat "$L/rollback-commit.txt")"
rsh "docker tag votehost-rollback:pre-secrecy-$TS $(head -1 "$L/rollback-image.txt") && docker compose up -d --no-build app"
```

**Case 3: the scrub has run.** This is not reversible. The cast times, original ids, insertion order and the superseded receipts' dates and hashes are gone from the live database. "Rolling back" means one of two things.

**3a. Code rollback, keeping the scrubbed data.** Use this if the new code misbehaves.

The old code can't start on scrubbed data as it is. Its `db push` refuses to make `createdAt` required while it holds NULLs, and the container exits ("Made the column `createdAt` on table `Vote` required, but there are N existing NULL values"). So first fill the NULLs with one constant. A fixed 1970-01-01 on every row links nothing.

```sh
prod_db_cmd() { rsh "docker compose exec -T db sh -c 'psql -X -v ON_ERROR_STOP=1 -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\"'"; }
prod_db_cmd <<'SQL'
BEGIN;
UPDATE "Vote" SET "createdAt" = '1970-01-01T00:00:00Z' WHERE "createdAt" IS NULL;
UPDATE "BallotReceipt" SET "createdAt" = '1970-01-01T00:00:00Z' WHERE "createdAt" IS NULL;
COMMIT;
SQL
```

Then run the two commands of case 2. The old code then:
- drops `Election.ballotRewritePending`, which is harmless;
- records real cast times for new ballots again;
- leaves rows in casting order.

Re-deploying the fix later runs the scrub again, because `createdAt` is NOT NULL again, and clears those times. Rehearsed on a copy of the scrubbed staging database: the old image started and passed its health check.

**3b. Data rollback from the pre-deploy backup.** Use this only if the data itself was damaged. It brings back the cast times, the linkage this deploy removed. It also loses everything since the backup: votes, voters, settings and activity. If you do it, the backup from (a) must not be deleted yet; repeat the whole runbook later.

```sh
rsh "docker compose stop app cron"
rsh "docker compose exec -T db sh -c 'dropdb -U \"\$POSTGRES_USER\" \"\$POSTGRES_DB\" && createdb -U \"\$POSTGRES_USER\" \"\$POSTGRES_DB\"'"
gpg --decrypt "$B/db.dump.gpg" | rsh "docker compose exec -T db sh -c 'pg_restore --no-owner -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\"'"
# Uploads are untouched by the deploy; restore them only if they were lost:
# gpg --decrypt "$B/uploads.tar.gpg" | rsh "docker compose run --rm --no-deps -T --entrypoint tar app -C /app/public -xf -"
```

Then run the two commands of case 2 (old code), and `rsh "docker compose start cron"`. Starting the new code on the restored data would scrub it again.
