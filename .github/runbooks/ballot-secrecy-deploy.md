# Runbook: deploy ballot secrecy to production

Deploys `vea/main` with the ballot-secrecy fix (`.github/UPSTREAM-PRS.md`, item 8; `SECURITY.md`, "Cast times and ballot order") to the production droplet. It does **not** include `vea/email-templates`.

On its first start, the new image runs a one-time scrub (`docker-entrypoint.sh`, "ballot secrecy scrub"). The scrub:
- clears every stored cast time;
- replaces time-ordered row ids with random UUIDs;
- reduces superseded receipts to a dateless marker;
- rewrites all ballot rows in random order, then vacuums them.

The scrub can't be undone. The old rows still sit in the write-ahead log and in the tables' free space until step (c2) clears them. Any backup taken before (c2) finishes can still link voters to ballots, so step (d) deletes them all.

Run every command from the staging server, in the `vea-votehost` checkout, on branch `vea/main`, with a terminal that can prompt for passphrases. Commands marked "on the droplet" go over SSH to the droplet. The only steps that write to the production database are the deploy itself, step (c2) and the optional rollbacks in (e). Step (c2) needs a database superuser; the `POSTGRES_USER` of the official Postgres image is one.

Rehearsed on staging on 2026-12-15:
- the backup, its test restore, the deploy and every check in (c);
- step (c2), including the write-ahead-log scan before and after;
- the code rollback after the scrub, in (e), on a throwaway copy of the database.

## 0. Before you start

- **Review is done.** `vea/main` is pushed to `origin` (`git push origin vea/main`). That push is the only way the droplet gets the code.
- **Keep clear of the nightly dump.** Root's crontab on the droplet runs a `pg_dump` of `votehost` at 03:00 (droplet time) into `/var/backups/votehost`, keeping 14 days. Don't run steps (b) to (c2) across 03:00: finish c2 well before it, or start after it.
- **Pick a quiet time.** The app is down for about a minute while the new container starts. Voters with an election open at that moment get an error and can retry. Starting the deploy while an election is open is fine: its ballot rows are scrubbed too.
- **Set up the shell.** `PROD` is the droplet's SSH login. If your SSH user needs `sudo` for Docker on the droplet, write `sudo docker` instead of `docker` inside `rsh`, `prod_psql` and `prod_db_cmd` below.

```sh
cd ~/dev/vea-votehost && git checkout vea/main && git pull --ff-only origin vea/main
export PROD='root@64.225.50.11'
export APP_DIR=/opt/votehost
export TS=$(date -u +%Y%m%dT%H%MZ)
export B="$HOME/vea-backups/prod-predeploy-$TS"     # encrypted backup: deleted in step (d)
export L="$HOME/vea-backups/prod-deploy-log-$TS"    # check output, no ballot data: keep
export GPG_TTY=$(tty)
umask 077; mkdir -p "$B" "$L"; chmod 700 "$HOME/vea-backups" "$B" "$L"

rsh()       { ssh "$PROD" "cd $APP_DIR && $1"; }
prod_psql() { rsh "docker compose exec -T db sh -c 'psql -X -At -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\"'"; }
```

Later steps use `$TS`, `$B`, `$L` and, from step (b), `$DEPLOY_START`, so use one shell throughout. If you lose it, run the block above again with `TS` set to the original value (the suffix of `$L`). Then recover `DEPLOY_START` with `rsh "docker inspect -f '{{.State.StartedAt}}' \$(docker compose ps -q app)"`, and after step (c2) `WAL_DONE=$(head -1 "$L/wal-done.txt")`.

**State before the deploy (read-only).** The droplet's checkout should be clean, on `vea/main`, at the commit it runs (`d8902f2` on 2026-12-16), with no uncommitted changes:

```sh
rsh "git status --short; git rev-parse --abbrev-ref HEAD; git log -1 --format='%h %s'" | tee "$L/git-before.txt"
rsh "docker compose ps --format '{{.Service}} {{.Status}}'" | tee "$L/ps-before.txt"
echo "SELECT status, count(*) FROM \"Election\" GROUP BY 1 ORDER BY 1;" | prod_psql | tee "$L/elections-before.txt"
prod_psql < .github/runbooks/ballot-secrecy-checks.sql > "$L/checks-before.txt" 2>&1; cat "$L/checks-before.txt"
# For the WAL scan in step c2: the file id "Vote" had when the pre-deploy transactions were written
echo "SELECT relfilenode FROM pg_class WHERE relname = 'Vote';" | prod_psql | tee "$L/vote-file-before.txt"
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
rsh "git merge-base --is-ancestor 94ac11d HEAD && git merge-base --is-ancestor 0e2c61d HEAD && test -f lib/rewriteBallotRows.ts && test -x scripts/post-election-wal-scrub.sh && test ! -e lib/emailTemplates.ts && echo 'OK: ballot secrecy in, email templates not'"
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

## c2. Clear pre-deploy leftovers from the database files and the write-ahead log

After the scrub, the old ballot rows are gone from the tables but not from the disk:
- **The write-ahead log.** `pg_wal` still holds every pre-deploy voting transaction: the voter's update, the ballot rows and the commit time. Recycled segments are only renamed, so they still decode. A `CHECKPOINT` doesn't change that.
- **The table files.** VACUUM frees the old row versions' slots but leaves their bytes in the files' free space, including the old cast time, the old id and the original transaction id. A full-page image of such a page, written to the WAL after any later change, copies them again.
- **The column statistics.** `pg_statistic` keeps samples of each column, including old `createdAt` values and ids.

This step removes all three, with `scripts/post-election-wal-scrub.sh`, the same script that is run after each election closes (SECURITY.md, "After each election closes"):
1. it rewrites the two ballot tables and `pg_statistic` into new files (`VACUUM FULL`);
2. it pushes at least 2 × `max_wal_size` of throwaway WAL through `pg_wal`, so every segment holding pre-deploy history is either overwritten or deleted, then runs `CHECKPOINT`;
3. it decodes every file in `pg_wal` before and after, renamed ones included (`scripts/wal-voting-tx-scan.sh`), and fails unless none holds a voting transaction or WAL from before step 2.

It refuses to start while an election is open, due to open within two hours, or has a pending secrecy rewrite. A draft whose automatic opening already failed only gets a warning.

**What it costs:**
- Rehearsed on staging, it took about 1.5 minutes and wrote 2 GB of WAL.
- `VACUUM FULL` locks `Vote` and `BallotReceipt` while it rewrites them, under a second at these sizes. With no election open, nothing waits for it.
- The disk needs room for `pg_wal` to grow to `max_wal_size` (1 GB by default), plus about 300 MB. The script checks this first.

```sh
VOTE_BEFORE=$(cat "$L/vote-file-before.txt"); echo "pre-deploy Vote file: $VOTE_BEFORE"     # must be a number
rsh "EXTRA_VOTE_FILES=$VOTE_BEFORE scripts/post-election-wal-scrub.sh" 2>&1 | tee "$L/wal-scrub.txt"
WAL_DONE=$(sed -n 's/^OK: no voting transaction and no WAL from before \([^ ]*\) remains.*/\1/p' "$L/wal-scrub.txt"); echo "$WAL_DONE" | tee "$L/wal-done.txt"

# Read-only
echo "SELECT tablename, attname, null_frac FROM pg_stats WHERE tablename IN ('Vote','BallotReceipt') AND attname = 'createdAt';" | prod_psql
```

**Pass criteria:**
- The "Before" scan finds voting transactions (`TOTAL voting transactions readable in pg_wal:` more than 0). If it finds none, check that the `"Vote" files` line includes `$VOTE_BEFORE`.
- The "After" scan shows `OLDER files holding ... or earlier: 0` and `TOTAL voting transactions readable in pg_wal: 0`, and the script ends with `OK: ...` (exit status 0).
- `$WAL_DONE` is set. If it's empty, the script didn't pass: read `$L/wal-scrub.txt`.
- `createdAt` shows `null_frac` 1 for each table that has rows.

Afterwards `pg_wal` stays at about `max_wal_size` (1 GB). That is normal after heavy writing; Postgres trims it back toward `min_wal_size` over later checkpoints.

**If it's interrupted,** for example by Ctrl-C or a lost SSH session, run it again. It drops its scratch table `_wal_overwrite` on exit and on the next start; to drop it by hand, `echo 'DROP TABLE IF EXISTS "_wal_overwrite";' | prod_psql`. Nothing else needs undoing.

**Rehearsed on staging on 2026-12-15.**
- Before the step, 35 voting transactions decoded from `pg_wal`, 6 of them from a renamed file holding an old segment.
- After it, 0 decoded in all 64 files, 63 of which were renamed. Every file held only segments written during the step.
- The only bytes of the deleted test elections left anywhere in `pg_wal` were inside full-page images of `pg_statistic`. Staging's statistics still held them because its ballot tables were empty by then, so ANALYZE had nothing to replace them with.
- The script was then run on staging (1m23s; after: 0 older files, 0 voting transactions, 64 files) and on an isolated copy with 50,000 `Vote` rows (617 voting transactions before, 0 after, 1m16s).
- In a separate test with 5,000 scrubbed rows, the old ids were still in the table file, its index and `pg_statistic` after a plain VACUUM. After step 1 they were in no file under `base` or `global`.

## d. Once verified: delete every backup made before step c2 finished

Until step c2 finished, the droplet's disk held the pre-deploy voting history in `pg_wal` and in the table files. Any copy made before then is affected:
- a database dump or app backup from before the deploy holds the cast times and the insertion order;
- a disk-level copy made before `$WAL_DONE` holds the write-ahead log and the old row bytes, even if it was taken after the deploy.

Anyone holding one can link voters to their ballots for every election in it. The cutoff below is `$WAL_DONE`, also saved in `$L/wal-done.txt`.

**1. The pre-deploy backup from (a):**

```sh
rm -rf -- "${B:?}"; ls "$HOME/vea-backups"
```

**2. App backups (`.vhbak`) that admins downloaded.** They live wherever each admin saved them: downloads folders, email, cloud drives. This lists every download in the activity log:

```sh
echo "SELECT \"createdAt\", \"actorEmail\", metadata FROM \"ActivityLog\" WHERE action = 'admin.backup_download' AND \"createdAt\" < '$WAL_DONE' ORDER BY 1;" | prod_psql
```

Ask each admin listed to delete those files and any copies.

**3. Backup files on the droplet**, for example from earlier manual `pg_dump`s. This only lists them; review the list before deleting anything:

```sh
rsh "sudo find / -xdev -type f \( -name '*.vhbak' -o -name '*.dump' -o -name '*.sql' -o -name '*.sql.gz' -o -name '*.tar.gz' \) -not -path '*/node_modules/*' -not -path '/proc/*' -not -path '/var/lib/docker/overlay2/*' 2>/dev/null"
```

**3a. The nightly dumps in `/var/backups/votehost`.** Root's crontab writes one at 03:00 and keeps 14 days. Every dump written before `$WAL_DONE` holds cast times (if from before the deploy) and must go. List them first, then delete exactly that list:

```sh
rsh "crontab -l | grep -n pg_dump; date; ls -l --time-style=full-iso /var/backups/votehost/"
rsh "find /var/backups/votehost -maxdepth 1 -type f ! -newermt '$WAL_DONE' -printf '%TY-%Tm-%Td %TH:%TM  %s  %p\n' | sort" | tee "$L/cron-dumps-to-delete.txt"
# after reviewing the list:
rsh "find /var/backups/votehost -maxdepth 1 -type f ! -newermt '$WAL_DONE' -print -delete"
rsh "ls -l --time-style=full-iso /var/backups/votehost/"
```

**Check the first dump written after `$WAL_DONE`** (the next 03:00 run). Restore it into a throwaway local container, as in step (a), and run the checks on it. The cron job writes plain SQL (`votehost-YYYYMMDD.sql`), so it's piped to `psql`; for a custom-format dump use `pg_restore -U votehost -d votehost --no-owner` instead:

```sh
D=$(rsh "find /var/backups/votehost -maxdepth 1 -type f -newermt '$WAL_DONE' -printf '%T@ %p\n' | sort -n | head -1 | cut -d' ' -f2"); echo "$D"
docker run -d --rm --name vh-dumpcheck -e POSTGRES_PASSWORD=x -e POSTGRES_USER=votehost -e POSTGRES_DB=votehost postgres:16-alpine
until docker exec vh-dumpcheck pg_isready -U votehost -q; do sleep 1; done; sleep 2
rsh "cat '$D'" | docker exec -i vh-dumpcheck psql -X -q -v ON_ERROR_STOP=1 -U votehost -d votehost > /dev/null
docker exec -i vh-dumpcheck psql -X -At -U votehost -d votehost < .github/runbooks/ballot-secrecy-checks.sql | sed -n '/== 2\./,/== 5\./p'
docker stop vh-dumpcheck
```

Sections 2 to 4 must pass as in step (c): no cast times, UUID ids, superseded receipts reduced to the marker. (Sections 5 and 6 say nothing about a restored copy: every restored row shares one transaction id.)

**4. Any other copies of the database you know of:** other hosts, off-site storage, laptops.

**5. DigitalOcean snapshots.** Delete every droplet or volume snapshot taken before `$WAL_DONE`. List them with `doctl compute snapshot list --resource droplet` and `doctl compute snapshot list --resource volume`, or on the control panel's **Backups & Snapshots → Snapshots** tab. Delete each one from its **… → Delete** menu or with `doctl compute snapshot delete <id>`.

**6. DigitalOcean automated backups: leave them on and wait out the old ones.**
- They can't be deleted one by one: DigitalOcean documents no delete action for them, and turning backups off keeps the existing ones until they expire anyway.
- Daily backups are kept 7 days and weekly backups 4 weeks. Don't convert any backup taken before `$WAL_DONE` into a snapshot.
- List them with `doctl compute droplet backups <droplet-id>`, or on the droplet's **Backups & Snapshots** tab.
- The last affected backup is the last one taken before `$WAL_DONE`. Every affected backup is gone by:

```sh
echo "daily backups:  all affected ones gone by $(date -u -d "$WAL_DONE + 7 days" +%Y-%m-%d)"
echo "weekly backups: all affected ones gone by $(date -u -d "$WAL_DONE + 28 days" +%Y-%m-%d)" | tee -a "$L/wal-done.txt"
```

Use the date for your droplet's schedule; if unsure, the weekly one. Until then, don't restore from or download a backup taken before `$WAL_DONE`. A restore would bring back the pre-deploy data.

**7. The rollback image tag.** It holds code, not data. Remove it once you're sure you won't roll back:

```sh
rsh "docker rmi votehost-rollback:pre-secrecy-$TS"
```

**Still present after this step** (see `SECURITY.md`, "not covered"):
- **Freed disk blocks.** The WAL segments and table files that step c2 deleted are freed by the filesystem, not wiped. Their blocks keep the old bytes until the filesystem reuses them, and a block-level disk image could include them.
- **Later elections.** Their voting transactions are in the WAL until it turns over. Run `scripts/post-election-wal-scrub.sh` after each election closes (`SECURITY.md`, "After each election closes").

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
