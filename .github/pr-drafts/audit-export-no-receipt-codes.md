# Upstream PR draft: leave receipt codes out of the audit export

- **Target:** `Cableboy1515/VoteHost:main`
- **Branch on the fork:** `upstream-fix/audit-export-no-receipt-codes`, cut from `upstream/main`.
- **Commit to bring over:** "fix(secrecy): leave receipt codes out of the audit export" on `vea/export-no-receipt-codes` (see `.github/UPSTREAM-PRS.md`, item 13; items 10–12 are on `vea/email-templates` and `vea/convention-mode`). The route change, `lib/auditExportReceipts.test.ts` and the `SECURITY.md`/README wording apply nearly as they are; add the test to `npm test` by hand. Leave out VEA-only files (`.github/*`).
- **Overlap with the ballot-secrecy PR** (`.github/pr-drafts/ballot-secrecy.md`): both touch the receipt query's `orderBy`. Upstream orders by `createdAt`; this PR orders by `ballotHash` then `id`. Whichever lands second resolves one line. This PR doesn't depend on the other.
- **Before opening:** run `npm test`, and `node verify.mjs` on an audit export from the branch.
- **Small and separate on purpose:** one query, one test, documentation.

---

**Title:** Audit export: list receipt hashes only, not receipt codes

## Problem

The audit export (`/api/elections/[id]/results/export/audit`) lists every current receipt as `{ receiptCode, ballotHash }`, next to every ballot's choices in `votes`, grouped by `ballotId`. Anyone who has the export and one voter's receipt code can read that voter's ballot:

1. look up the code in `ballotReceipts` to get its `ballotHash`;
2. hash each ballot in `votes` the way `verify.mjs` does;
3. the ballot with the same hash is the voter's.

Receipt codes aren't secret in practice: they're emailed to each voter, so the mail provider holds every voter's address next to their code, and voters forward or show them. `SECURITY.md` currently accepts this ("Anyone who holds a receipt code can learn the content of that ballot by cross-referencing the code against the published audit export").

A per-ballot salt in the hash wouldn't help while the export pairs each code with its hash: the export would still say which ballot belongs to which code.

## Fix

- The receipt query in the audit export selects `ballotHash` only, ordered by hash and then by the receipt's random id. Receipt codes never appear in the export.
- `verify.mjs` is unchanged: it matches receipts to ballots by hash and never read the codes. All its checks (hash match, counts, every ballot has a receipt, every receipt has a ballot) work as before.
- A static test (`lib/auditExportReceipts.test.ts`) fails if the route selects or orders by `receiptCode` again.
- `SECURITY.md`:
  - drops the sentence above;
  - says the export lists hashes, not codes;
  - says the export is still restricted (it holds every ballot's choices): give it to named auditors, don't post it;
  - says plainly that anyone with database access (the database, its backups, disk snapshots) can still link a receipt code to its ballot, because the receipt table stores the code with the hash and ballot id;
  - notes the mail provider sees each voter's address with their receipt code.
- README: the audit-export paragraph says the same, and "anyone can recompute" becomes "an auditor holding the export can recompute".

## What changes for users

- **Voters:** nothing on screen or by email. No voter-facing screen or email ever showed a ballot hash; the receipt code and the public `/verify` lookup work as before.
- **Auditors:** the same checks with `verify.mjs`. A voter can no longer find their own ballot's content in the export from their code. The `/verify` page still confirms the receipt was recorded.
- **Existing exports** already downloaded still contain codes; treat them as before.

## How to verify

1. `npx tsx lib/auditExportReceipts.test.ts` (fails on `main`, passes here).
2. `npx tsx lib/verifyScript.test.ts` passes unchanged.
3. Download an audit export from a closed election: `ballotReceipts` entries have only `ballotHash`, and `node verify.mjs` prints the same results as on an export from `main`.
