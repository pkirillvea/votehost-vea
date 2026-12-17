# Upstream PR draft: ballot secrecy (cast times and ballot order)

- **Target:** `Cableboy1515/VoteHost:main`
- **Branch on the fork:** `upstream-fix/ballot-secrecy`, cut from `upstream/main`.
- **Commits to bring over:** the `fix(secrecy)` and `docs(security)` commits on `vea/ballot-secrecy` (see `.github/UPSTREAM-PRS.md`, item 8), plus the later ones on `vea/main`: the close-time `VACUUM FULL` (`fix(secrecy)`), the rewrite after a restore (`fix(secrecy)`, from `vea/restore-rewrite`; `lib/backup/restoreRewrite.ts` and its test carry over as they are, the `restoreData.ts` hunks by hand) and `scripts/post-election-wal-scrub.sh` with `scripts/wal-voting-tx-scan.sh` (`feat(secrecy)`). Leave out VEA-only files (`.github/*`).
- **The script is generic enough for upstream.** It uses only upstream's compose service `db`, the `POSTGRES_USER`/`POSTGRES_DB` variables, the `ActivityLog` entries this PR adds and Docker, and its output names no hosting provider. `SECURITY.md`'s "After each election closes" names DigitalOcean's backup retention as an example; keep or generalise it.
- **Cherry-picking:** the commits won't apply as-is. `app/api/elections/[id]/route.ts`, the backup files and `docker-entrypoint.sh` differ between `vea/main` and upstream (permissions, backup format, the `AdminUser.global` migration). The secrecy hunks are small and self-contained; re-apply them by hand on the upstream versions.
- **Before opening:** run `npm test` and the checks under "How to verify" on the upstream branch.

---

**Title:** Stop storing when, and in what order, each ballot was cast

## Problem

A voter's `hasVoted`/`votedAt` update and their ballot's `Vote` and `BallotReceipt` inserts happen in the same transaction (`app/api/vote/route.ts`). The ballot side records when that happened in several ways, each of which links voters to ballots:

1. **Timestamps.** `Vote.createdAt` and `BallotReceipt.createdAt` default to `now()`, which matches `Voter.votedAt` to the millisecond. Anyone with database access or a VoteHost backup (`lib/backup/dumpData.ts` dumps `Voter`, `Vote` and `BallotReceipt` whole) can join them.
2. **Ids.** `Vote.id` and `BallotReceipt.id` are `cuid()`, which embeds a timestamp.
3. **Order.** Without an `ORDER BY`, Postgres returns rows in insertion order, which is casting order. The voter list with "voted at" is exportable, so the order alone matches ballots to voters:
   - the audit JSON lists votes per question in insertion order, and receipts `orderBy createdAt`;
   - the BLT export writes ballot lines in insertion order;
   - backups dump ballot rows in insertion order.
4. **Transaction ids.** Each ballot's rows carry the same Postgres `xmin` as the voter's update, so direct SQL access links them exactly, even with no timestamps.
5. **The public receipt lookup** (`/api/verify/[electionId]/receipt`) returns the receipt's exact `createdAt`. Anyone holding a receipt code can compare it with the voter list.
6. **Replacements.** Replacing a ballot moves `Voter.votedAt` to the replacement time, which matches the time of the `ballot.replaced` activity entry, so staff can see who replaced. The superseded receipt keeps `supersededAt` and the old `ballotHash`, so that voter's old receipt can be picked out by time, and the hash of a small ballot can be reversed by hashing every possible ballot. In a test election with a two-question ballot (30 possible ballots), this recovered each replacing voter's first ballot.

The published audit JSON contains none of the timestamps, but its ordering does leak.

## Fix

- `Vote` and `BallotReceipt` use `@default(uuid())`. Their `createdAt` becomes optional and is no longer written. The columns are kept, not dropped.
- Replacing a ballot no longer updates the voter row; `votedAt` stays the time of the first ballot.
- A superseded receipt keeps only the fact: `supersededAt` is set to a fixed marker (`1970-01-01`) rather than a date, and its `ballotHash` and `ballotId` are cleared. Only whether `supersededAt` is set was ever read, and the old hash was never used once the receipt was superseded. A marker in the existing column, rather than a new boolean, keeps the schema unchanged and older code reading it correctly.
- The receipt lookup returns `{ found: true }` without a time. The verify page drops the "Recorded <date>" line.
- New `lib/ballotRows.ts`: sort ballot rows by random keys (ballot id, receipt code, random id) and strip cast times and old ids. It is used by:
  - the audit export;
  - the BLT export;
  - backups;
  - restore, so restoring an older archive also drops its cast times.

  The CVR export already sorted by ballot id.
- New `lib/rewriteBallotRows.ts`: when voting stops (manual close or auto-complete, to COMPLETED or PENDING_REVIEW), the election's ballot rows are deleted and re-inserted in one transaction, in random-key order. Afterwards, the physical order and `xmin` say nothing about casting order. The contents are unchanged, so the tally hash is unchanged.
  - The rewrite is done in SQL inside the transaction: copy the rows to temp tables, delete them, give them new UUID ids and re-insert them sorted by ballot id. An earlier version that read and re-created the rows through Prisma blocked the Node event loop for about 30 seconds at 50,000 rows, and ballots in other elections timed out (Prisma's 5-second interactive transaction limit). In SQL it takes about 12 seconds at that size without blocking the app.
  - The close sets a new `Election.ballotRewritePending` flag in the same update. A failure doesn't block the close: it's recorded in the activity log, the election's settings page shows a warning with a **Retry secrecy rewrite** button (`POST /api/elections/[id]/ballot-rewrite`), and `instrumentation.ts` retries pending rewrites on start.
  - If the delete counts differ from what was read (a ballot committed during the rewrite), it rolls back instead of losing that ballot.
  - Afterwards it runs `VACUUM (FULL, ANALYZE)` on `"Vote"` and `"BallotReceipt"`, then `VACUUM FULL pg_statistic` if the database user is a superuser (it is in the compose setup). The deleted row versions keep their original `xmin`, and a plain `VACUUM` frees their slots but leaves their bytes, cast time and old id included, in the pages; in a test, all 5,000 old ids were still in the `Vote` file after one. `VACUUM FULL` writes new files without them, and `pg_statistic` drops its samples of old values.
  - `VACUUM FULL` takes an exclusive lock on each table. It runs on its own connection with `lock_timeout` 2 s, so it never queues for long behind a reader and in turn holds up voting. If it fails or times out, the election stays `ballotRewritePending` with the warning and retry button, as for a failed rewrite.
  - A restore inserts the whole archive in one transaction, which would give every restored voter and ballot row the same `xmin`. Closed elections with ballot rows in the archive (receipts alone count: blank ballots) are restored with `ballotRewritePending` set and rewritten right after the restore commits, with the same fallback (warning, retry button, startup retry) if that fails. The restore result reports `ballotRewrites` and `ballotRewritesFailed`. Draft and active elections are rewritten when they close.
  - A completed rewrite is recorded as `election.ballot_rewrite_completed`, with the trigger (close, manual retry, startup, restore), the row counts, the time the rewrite and each `VACUUM FULL` took, and the tables' file ids before the `VACUUM FULL` (the WAL names rows by file id; the script below uses them).
- `docker-entrypoint.sh` (pre-push, once per install while `Vote.createdAt` is still `NOT NULL`) applies the same treatment to existing data:
  - makes `createdAt` nullable and clears it;
  - replaces ids with `gen_random_uuid()`;
  - reduces superseded receipts to the marker (no date, hash or ballot id);
  - rewrites both tables in random order;
  - runs `VACUUM`.

  This needs Postgres 13+ (the compose file uses 16).
- New `scripts/post-election-wal-scrub.sh`, for operators to run after an election closes: it repeats the `VACUUM FULL`, writes at least twice `max_wal_size` of throwaway WAL and `CHECKPOINT`s, and checks with `scripts/wal-voting-tx-scan.sh` (which decodes every file in `pg_wal` with `pg_waldump`, renamed segments included) that no voting transaction and no WAL from before the run is left. It refuses to run while an election is open, due to open within two hours, or has a pending rewrite. `--check` only scans.
- `SECURITY.md` gains a section on what is and isn't covered, and an "After each election closes" section.

Tallies don't depend on row order: IRV and STV tie-breaks are deterministic, and `verify.mjs` and `computeTallyHash` sort votes themselves. So results and tally hashes are unchanged.

## What this does not cover

These are spelled out in `SECURITY.md`:
- live database access while voting is open;
- the write-ahead log, unless the operator runs `scripts/post-election-wal-scrub.sh`. With the default compose settings (no archiving, `wal_keep_size` 0), the voting transactions stay readable in `pg_wal` until new WAL overwrites them, which on a quiet server can take weeks. A `CHECKPOINT` after the rewrite doesn't help: recycled segments are renamed, not cleared, and a test decoded every voting transaction from one after a segment switch and `CHECKPOINT`. The script isn't run automatically at close because it writes 2 GB of WAL and, with another election open, would put that election's ballots straight back in. Disk snapshots and server backups taken before it ran carry the same data;
- backups made before this change;
- mail server logs of receipt and "ballot replaced" emails;
- replacements made before the upgrade: their voters' `votedAt` was already moved to the replacement time, so the activity log still shows who replaced, though no longer which receipt was theirs.

## Behaviour changes

- The verify page no longer shows the date a receipt was recorded.
- `Voter.votedAt` (the "Voted" tooltip and spreadsheet column) stays the time of the voter's first ballot when they replace it.
- A closed election whose rewrite failed shows a warning on its settings page until a retry succeeds.
- Existing elections lose their stored vote and receipt timestamps at upgrade. No page displayed them except the verify date above.

## Cost of the close-time `VACUUM FULL`

Measured on a copy with 50,000 `Vote` rows and 10,050 receipts, closing that election while another, open election received a steady stream of ballots (625 in all):
- the close request took 14.7 s: the SQL rewrite 12.3 s, then `VACUUM FULL` 0.79 s on `Vote`, 0.27 s on `BallotReceipt` and 0.05 s on `pg_statistic`;
- up to 8 ballot submissions in the open election waited on the `Vote` lock at once, for at most about 0.3 s, then went through. All 625 returned 200, with no transaction timeouts. Median latency during the `VACUUM FULL` was 248 ms (max 632), against 235 ms (max 629) before the close;
- the tally hash and `verify.mjs` were unchanged.

With a reader holding a lock on `"Vote"` for 8 s, the close returned in 2.3 s with the election pending, the warning shown and `election.ballot_rewrite_failed` logged ("canceling statement due to lock timeout"); the retry button succeeded once the lock was released.

## How to verify

1. Before upgrading, on a database with votes: note the tally hash and the audit export of a completed election, and run `verify.mjs` on it.
2. Upgrade. The entrypoint logs `Ballot secrecy scrub: Vote: N row(s) rewritten`.
3. Check:
   - `SELECT count(*) FROM "Vote" WHERE "createdAt" IS NOT NULL` returns 0;
   - ids are UUIDs;
   - `SELECT DISTINCT xmin FROM "Vote"` returns one value;
   - the tally hash is unchanged, and `verify.mjs` still passes on a fresh audit export;
   - old receipt codes still verify.
4. Cast new votes in an active election: they have no `createdAt` and UUID ids. Close it: the election's rows now share one `xmin` and are stored in ballot-id order.
5. Restore an older backup: its ballot rows come back without `createdAt`, with new ids, sorted. For each closed election with ballots, the activity log has `election.ballot_rewrite_completed` with trigger `restore`, and no voter shares an `xmin` with a ballot row of its election:
   ```sql
   SELECT count(*) FROM "Voter" v JOIN "Vote" b ON b."electionId" = v."electionId" AND b.xmin = v.xmin;
   ```
   returns 0 (the same for `"BallotReceipt"`).
6. Replace a ballot: the voter's `votedAt` doesn't change, and the old receipt has `supersededAt = 1970-01-01`, `ballotHash = 'superseded'` and no `ballotId`, while still verifying.
7. Make the rewrite fail (in a test database, e.g. a `BEFORE DELETE` trigger on `"Vote"` that raises) and close an election: it closes, `ballotRewritePending` stays true, the activity log has `election.ballot_rewrite_failed`, and the settings page shows the warning. The button returns 500 while the failure persists; drop the trigger and it succeeds and the warning goes. Restarting the app with an election still pending retries it.
8. Close an election with ballots: the activity log has `election.ballot_rewrite_completed` with timings, and `pg_relation_filenode('"Vote"')` has changed. Hold `BEGIN; LOCK "Vote" IN ACCESS SHARE MODE;` in another session and close another election: it stays pending with the warning; release it and retry.
9. With no election open, run `scripts/post-election-wal-scrub.sh --check` (it reports voting transactions readable in `pg_wal`), then `scripts/post-election-wal-scrub.sh`: it ends with `OK` and 0 for both counts.
10. `npm test` includes `lib/ballotRows.test.ts`, `lib/rewriteBallotRows.test.ts` (the failure path, against an in-memory client) and `lib/backup/restoreRewrite.test.ts` (which restored elections are rewritten, and that it happens after the restore transaction).
