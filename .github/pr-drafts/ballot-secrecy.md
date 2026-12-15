# Upstream PR draft: ballot secrecy (cast times and ballot order)

- **Target:** `Cableboy1515/VoteHost:main`
- **Branch on the fork:** `upstream-fix/ballot-secrecy`, cut from `upstream/main`.
- **Commits to bring over:** the four `fix(secrecy)` commits on `vea/ballot-secrecy` (see `.github/UPSTREAM-PRS.md`, item 8). Leave out VEA-only files (`.github/*`).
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

The published audit JSON contains none of the timestamps, but its ordering does leak.

## Fix

- `Vote` and `BallotReceipt` use `@default(uuid())`. Their `createdAt` becomes optional and is no longer written. The columns are kept, not dropped.
- A superseded receipt stores the UTC day, not the time. Only whether it's set is ever used.
- The receipt lookup returns `{ found: true }` without a time. The verify page drops the "Recorded <date>" line.
- New `lib/ballotRows.ts`: sort ballot rows by random keys (ballot id, receipt code, random id) and strip cast times and old ids. It is used by:
  - the audit export;
  - the BLT export;
  - backups;
  - restore, so restoring an older archive also drops its cast times.

  The CVR export already sorted by ballot id.
- New `lib/rewriteBallotRows.ts`: when voting stops (manual close or auto-complete, to COMPLETED or PENDING_REVIEW), the election's ballot rows are deleted and re-inserted in one transaction, in random-key order. Afterwards, the physical order and `xmin` say nothing about casting order. The contents are unchanged, so the tally hash is unchanged. A failure is logged and doesn't block the close.
- `docker-entrypoint.sh` (pre-push, once per install while `Vote.createdAt` is still `NOT NULL`) applies the same treatment to existing data:
  - makes `createdAt` nullable and clears it;
  - replaces ids with `gen_random_uuid()`;
  - truncates `supersededAt` to the day;
  - rewrites both tables in random order;
  - runs `VACUUM`.

  This needs Postgres 13+ (the compose file uses 16).
- `SECURITY.md` gains a section on what is and isn't covered.

Tallies don't depend on row order: IRV and STV tie-breaks are deterministic, and `verify.mjs` and `computeTallyHash` sort votes themselves. So results and tally hashes are unchanged.

## What this does not cover

These are spelled out in `SECURITY.md`:
- live database access while voting is open;
- disk snapshots and WAL taken while voting was open;
- backups made before this change;
- mail server logs of receipt emails;
- the activity log showing who replaced a ballot (though not its contents).

## Behaviour changes

- The verify page no longer shows the date a receipt was recorded.
- Existing elections lose their stored vote and receipt timestamps at upgrade. No page displayed them except the verify date above.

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
5. Restore an older backup: its ballot rows come back without `createdAt`, with new ids, sorted.
6. `npm test` includes `lib/ballotRows.test.ts`.
