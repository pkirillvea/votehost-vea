# Security Policy

## Threat model

VoteHost is designed for **small-organisation elections** (HOAs, clubs, small nonprofits) where one or more of the following threats are realistic:

- A voter who tries to cast a ballot more than once
- An insider with read access to the database who tries to impersonate another voter
- An internet attacker who finds the admin login page

It is **not** designed to defend against:

- Nation-state adversaries or targeted APTs
- Coercion attacks (vote-buying or voter intimidation)
- Malicious server administrators (VoteHost uses a *server-trust model* — whoever operates the server can see the underlying data)

## What this platform is and is not

| Property | VoteHost |
|---|---|
| Ballot anonymity | ✓ — votes are not linked to voter identity in the database |
| Voter authenticity | ✓ — magic-link tokens are SHA-256 hashed; plain tokens are never stored |
| Tally integrity | ✓ — SHA-256 tally hash published at election close; an auditor holding the (restricted) audit export can recompute it |
| End-to-end verifiability | ✗ — not provided; see Helios or Belenios for E2E-verifiable voting |
| Coercion resistance | ✗ — not provided |
| Multi-admin collusion resistance | ✗ — not provided (server-trust model) |

VoteHost is similar in model to a **trusted ballot box** administered by a known organisation, not a cryptographic voting protocol.

## Weighted voting and anonymity

When weighted voting is enabled, each `Vote` row stores the voter's weight at cast time. The weight is denormalized onto the anonymous vote — no `voterId` is ever written to the `Vote` table, so the core anonymity guarantee holds.

**Caveat:** if voter weights are near-unique (e.g. every voter has a distinct fractional share), a third party with read access to the vote table could potentially narrow down which ballot belongs to which voter by matching the weight value. To reduce this risk:

- Prefer grouped/bucketed weights (e.g. 1, 2, 5, 10) rather than unique fractional values.
- The audit export surfaces weighted *aggregates* only — it never reveals per-ballot weight in a way that can be directly matched to a named voter.
- This risk is inherent to any weighted ballot system and is documented here for transparency.

## Cast times and ballot order

A voter's "voted" flag and time (`Voter.votedAt`) are written in the same database transaction as their ballot's `Vote` rows and `BallotReceipt`. Anything on the ballot side that records *when*, or *in what order*, a ballot was cast would therefore link each voter to their ballot. VoteHost does not record either:

- `Vote` and `BallotReceipt` store no cast time (`createdAt` is always null) and use random UUID ids (a `cuid()` id embeds a timestamp).
- The public receipt lookup says whether a receipt exists, not when it was recorded.
- Exports (audit JSON, BLT, CVR) and backups list ballots and receipts by random keys (ballot id, receipt code), never in insertion order. Restoring an archive made before this protection stores its ballots without cast times or insertion order.
- When voting closes, the election's ballot rows are rewritten in random order in one transaction (`lib/rewriteBallotRows.ts`). Then `VACUUM (FULL, ANALYZE)` rewrites `Vote` and `BallotReceipt` into new files, and `VACUUM FULL pg_statistic` does the same for the column statistics, so the old row versions' bytes don't stay behind in free space. Afterwards the stored order and the rows' Postgres transaction ids (`xmin`) no longer reflect when each ballot was cast. The write-ahead log still holds them; see "After each election closes".
  - `VACUUM FULL` locks each table while it rewrites it, under a second at 50,000 ballot rows (about 0.8 s for `Vote` in testing). Ballots being cast in another election wait for it and then go through. It gives up after 2 seconds of waiting for a lock rather than hold up voting. `pg_statistic` is rewritten only if the database user is a superuser, as it is in the compose setup.
  - The activity log records each completed rewrite (`election.ballot_rewrite_completed`) with how long the rewrite and each `VACUUM FULL` took.
  - The election is marked `ballotRewritePending` in the same update that closes it, and is cleared only when the rewrite and the `VACUUM FULL` have both finished. Closing never waits on them: if either fails, the election closes anyway, the failure is recorded in the activity log, and the election's settings page shows a warning with a **Retry secrecy rewrite** button. The app also retries every pending rewrite when it starts.
  - If a ballot arrives while the rewrite runs (a request that passed the "voting is open" check just before the close), the rewrite rolls back rather than lose it, and stays pending.
- At upgrade, `docker-entrypoint.sh` applies the same treatment once to ballots stored by earlier versions.

### Replaced ballots

The activity log records each replacement (`ballot.replaced`) with its time, though not the voter. So that this time can't be used to find the voter or their ballots:

- Replacing a ballot doesn't touch the voter's row: `Voter.votedAt` stays the time of their first ballot, and the voter's row isn't part of the replacement's transaction.
- A superseded receipt keeps only the fact that it was superseded: `supersededAt` holds the same fixed marker (1970-01-01) on every superseded receipt, never a date, and the replaced ballot's hash and id are cleared. Otherwise the date would single out a receipt when only one replacement happened that day, and the hash of a small ballot can be reversed by hashing every possible ballot, revealing what the voter first chose.

The activity log still shows how many replacements happened and when, which the audit export's `supersededReceiptCount` matches. It never named the voter.

What this does **not** cover:

- **Live database access while voting is open.** Someone who can read the database during voting can watch ballots arrive. This is the server-trust model above.
- **The write-ahead log and leftover bytes on disk.**
  - **The WAL.** Postgres's write-ahead log holds every voting transaction: the voter's update, the ballot's rows and the commit time. With the compose file's settings (no WAL archiving, no replicas or replication slots, `wal_keep_size` 0), it exists only in the database volume's `pg_wal` directory. Postgres recycles old segments by renaming them, so their contents stay readable until new WAL overwrites them. On a lightly used server that can be weeks. Running `CHECKPOINT`, even with a segment switch, doesn't erase them: the renamed file still decodes.
  - **The table files.** A plain `VACUUM` leaves the bytes of deleted rows, including their transaction ids, in the table files' free space, and a full-page image in the WAL can copy them again later. The close-time `VACUUM FULL` removes them for closed elections; an open election's rows stay as written until it closes.
  - **Column statistics.** `pg_statistic` keeps per-column samples of stored values, such as old `createdAt` values. It never stores two columns of the same row together, so it can't pair a voter with a ballot.
  - **Cleared at the upgrade.** The deploy runbook (`.github/runbooks/ballot-secrecy-deploy.md`, step c2) clears this once the scrub has run, with `scripts/post-election-wal-scrub.sh`:
    - `VACUUM (FULL, ANALYZE)` on `Vote` and `BallotReceipt`, and `VACUUM FULL pg_statistic`, write new files without the old bytes;
    - then at least twice `max_wal_size` of throwaway WAL is written, so every segment that held earlier history is overwritten or deleted.
    - Rehearsed on staging, no voting transaction from before the step decoded from any file in `pg_wal` afterwards, renamed segments included. **Backups taken after this step don't hold pre-deploy history in the WAL.**
  - **Not covered by that step:**
    - the deleted files' disk blocks are freed, not wiped, so a block-level image of the disk may contain them until the filesystem reuses them;
    - later elections' voting transactions stay in the WAL until it turns over. See "After each election closes".

  Anyone who can read the database volume, or a disk snapshot or server backup of it, can link voters to ballots from whatever of this remains.
- **Backups made before this protection** contain cast times, and disk-level backups taken before the step above contain the pre-upgrade WAL. Replace them with new backups and delete the old ones.
- **Mail.** The mail server sees each recipient's address next to their receipt code. Together with database access, that links the voter to their ballot (see "Receipt codes and the audit export"). It also sees who received a "ballot replaced" notice, and when. Keep the mail provider's stored-message retention short, or off, around an election.

### After each election closes

The close-time rewrite can't reach the write-ahead log. Once every election has closed, clear it on the server:

1. From the app directory, run `scripts/post-election-wal-scrub.sh`. It refuses to start while an election is open, due to open within two hours, or has a pending secrecy rewrite. It takes about a minute and a half. It ends with `OK: no voting transaction and no WAL from before <time> remains in pg_wal`, or fails and says why. `--check` only reports what is readable, without changing anything.
2. Disk-level backups and snapshots taken before that time still hold the history. Delete the snapshots. Automated backups that can't be deleted one by one must be waited out: on DigitalOcean, daily backups are kept 7 days and weekly ones 4 weeks, so the last affected one is gone 7 or 28 days after the time the script printed (it prints both dates). Until then, don't restore from or download one of them.

## Supported versions

Only the latest release is supported with security fixes.

## Reporting a vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities. Use GitHub's private vulnerability reporting feature from the repository's **Security** tab to send a private report instead.

Include:
- A description of the vulnerability and its impact
- Steps to reproduce
- Any proof-of-concept code

We aim to acknowledge reports within 48 hours and resolve critical issues within 14 days. We follow a **90-day disclosure policy**: if a fix is not released within 90 days of the initial report, you are free to disclose publicly.

## Implemented hardening (since initial release)

- **TOTP 2FA** — recommended for ADMIN and ORGANIZER roles; optional for all
- **Voter token hashing** — SHA-256 hash stored, plain UUID never persisted
- **HTTP security headers** — CSP, HSTS, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy
- **CSRF fail-closed** — state-changing requests without an Origin header are rejected
- **Magic-byte file validation** — uploaded images validated against actual file contents, not client-supplied MIME type
- **Sealed election tally** — completed elections cannot be reopened; tally hash is immutable
- **8-hour session TTL** — sessions expire after 8 hours of inactivity
- **Session revocation** — token version bump immediately invalidates all active sessions

## Ballot replacement and receipt codes

When ballot replacement is enabled for an election (the default), a voter's receipt code is a **bearer credential**. The following properties must be understood:

- Anyone who holds a receipt code can replace the corresponding ballot **using any valid voting link for that election** — they do not need the original voter's own link. This means a leaked receipt code allows an attacker to silently delete another voter's ballot while the attacker's own ballot remains (effectively a double-count suppression). This cannot be prevented without breaking ballot anonymity, since the system cannot link a receipt to a specific voter at replacement time.
- Voters should keep their receipt confirmation emails strictly private. A compromised mailbox typically exposes both the magic link and the receipt code, which together give full control of that ballot.
- A voter is notified by email whenever their ballot is replaced — this is the detection channel for an unexpected replacement. (The `/verify` page deliberately does not reveal replacement; see below.)
- This feature improves coercion resistance: a voter who was coerced into voting a certain way can privately replace their ballot using their own receipt code before the election closes.
- The system does not provide receipt-freeness. A receipt code alone no longer shows how a ballot voted to someone without database access, but a voter can still show their ballot some other way (a photo of the screen), and anyone with database access can read the ballot behind a code.
- Organizers can disable ballot replacement mid-election (via the election settings) if a receipt leak is suspected — this is exactly when the kill switch matters.
- There is **no recovery for a lost receipt code**. Receipts are not linked to voters (that is the anonymity guarantee), so an organizer cannot look one up or reset a single voter's ballot. The original ballot still counts; it simply can no longer be replaced. The only administrative remedy is the election-wide ballot reset, which deletes every ballot and re-invites every voter.

### Receipt codes and the audit export

- **The audit export lists ballot hashes, not receipt codes.** Each current receipt appears only as the hash of its ballot, so a receipt code can't be looked up in the export, and the export can't tell anyone how the ballot behind a given code voted. `verify.mjs` matches receipts to ballots by hash and doesn't need the codes.
- **The audit export is restricted all the same.** It holds every ballot's choices, grouped by ballot. Give it to named auditors only; never post it publicly or send it to voters. The app allows only accounts with access to the election to download it.
- **Anyone with database access can still link a receipt code to a ballot.** The receipt table stores each code with its ballot hash and ballot id. That covers the live database, its backups (in-app backups and `pg_dump`s), disk snapshots, and anyone who can run queries on the server. Protect those as you protect the ballots themselves.
- **No voter-facing screen or email shows a ballot hash.** Voters see only their receipt code (confirmation screen, kiosk receipt screen, receipt email), and the public `/verify` page answers only whether a code exists, plus the election's overall tally hash.

### Deniable replacement

When a ballot is replaced, the old receipt is **superseded, not deleted**: the public `/verify` endpoint keeps answering "found" for it, attesting only that *a ballot with this receipt was recorded* — never whether it is still the counted one. A coercer who collected a voter's receipt code at vote time therefore cannot detect, by polling the verify page, that the voter later replaced their ballot.

Residual limitations, accepted and documented rather than solved (full coercion resistance would require JCJ-style fake credentials):

- An **active** attacker holding the old receipt code *and* a valid voting link can learn of supersession by attempting a replacement, which fails with a distinct error. Replacement attempts are rate-limited (3/hour per voter) and require the voting-link credential, a far higher bar than polling a public endpoint.
- The post-election **audit export** lists only current receipts (superseded receipts would reference deleted ballots and break the receipts↔ballots invariant; only an aggregate `supersededReceiptCount` is included). If an organizer publishes the audit export, a coercer can check whether a collected code appears in it. Deniability therefore holds during the voting window — when re-voting decisions are made — but not against an adversary who obtains a published post-election export.

Organizers who want to eliminate the replacement credential risk entirely can disable ballot replacement in the election settings before or after voting starts.

## Known accepted advisories

The following advisories appear in `npm audit` but have been triaged and accepted. Revisit when upstream packages release fixes.

| Advisory | Package | Reason accepted |
|---|---|---|
| GHSA-w5hq-g745-h8pq (`uuid` bounds check) | `exceljs → uuid@8` | Only affects `uuid.v3/v5/v6` when a `buf` argument is provided. `exceljs` uses `uuid.v4` (random) internally; this code path is not reachable. |
| GHSA-92pp-h63x-v22m (`@hono/node-server` path bypass) | `prisma → @prisma/dev → @hono/node-server` | `@prisma/dev` is the WASM-Postgres dev server used only by `prisma dev` (local development). Production deployments use `@prisma/client` + `prisma db push`, which do not load `@hono/node-server`. |
| GHSA-wwfh-h76j-fc44 (`hono` serve-static Windows path traversal) | `prisma → @prisma/dev → hono` and `shadcn → @modelcontextprotocol/sdk → hono` | Both chains are dev tooling (`@prisma/dev` local dev server; `shadcn` is a devDependency). Neither loads in the production container. Windows-only path anyway. |
| GHSA-88fw-hqm2-52qc (`hono` CORS wildcard reflects credentials) | same chains as above | Dev tooling only — not loaded in production. |
| GHSA-j6c9-x7qj-28xf (`hono` AWS Lambda Set-Cookie merge) | same chains as above | Dev tooling only; also not applicable (not deployed on AWS Lambda). |
| GHSA-wgpf-jwqj-8h8p (`hono` Lambda@Edge header dedup) | same chains as above | Dev tooling only; also not applicable (not deployed on Lambda@Edge). |
| GHSA-rv63-4mwf-qqc2 (`hono` Body Limit bypass on Lambda) | same chains as above | Dev tooling only; also not applicable (not deployed on AWS Lambda). |
| GHSA-4x5r-pxfx-6jf8 (`@babel/core` sourceMappingURL file read) | `eslint-config-next → eslint-plugin-react-hooks → @babel/core` and `shadcn → @babel/core` | Both chains are devDependencies (linting and scaffolding tooling). Not present in the production build or container image. |
| GHSA-h67p-54hq-rp68 (`js-yaml` merge key DoS) | `eslint → @eslint/eslintrc → js-yaml` and `shadcn → cosmiconfig → js-yaml` | Both chains are devDependencies. Not present in the production build or container image. |
