# Upstream PR draft: `verify.mjs` counts blank ballots

- **Target:** `Cableboy1515/VoteHost:main`
- **Branch on the fork:** `upstream-fix/verify-blank-ballots`, cut from `upstream/main`.
- **Commit to bring over:** "fix(verify): count blank ballots; match receipts to ballots one-to-one" on `vea/main` (from `vea/restore-rewrite`; see `.github/UPSTREAM-PRS.md`, item 9). `verify.mjs`, its README copy and `lib/verifyScript.test.ts` should apply as they are; add the test to `npm test` by hand. Leave out VEA-only files (`.github/*`).
- **Before opening:** run `npm test` on the upstream branch, and `node verify.mjs` on a real audit export.

---

**Title:** verify.mjs: count blank ballots, and match every receipt to a ballot

## Problem

A ballot with every question left blank (possible when all questions are optional, for example a single optional comment question) stores a `BallotReceipt` but no `Vote` rows. `verify.mjs` counts ballots as the distinct `ballotId`s in `votes` and compares that with the number of receipts, so an election with a blank ballot prints `Counts match: NO ✗` although its data is correct.

The receipt check also matched with `some()`, so two identical ballots were both "matched" by a single receipt; only the count comparison caught a missing one.

## Fix

- A blank ballot's receipt holds the hash of an empty ballot, `sha256("[]")` (`computeBallotHash([])`). No ballot with vote rows can have that hash, so `verify.mjs` counts receipts with it as blank ballots, and only those.
- Ballots and receipts are matched one-to-one by hash (counts per hash), in both directions:
  - **All ballots have a receipt:** every ballot in `votes` needs its own receipt;
  - **All receipts have a ballot (new):** every receipt not for a blank ballot needs its own ballot in `votes`.
- **Counts match** now compares ballots in `votes` plus blank ballots with the receipts. The number of blank ballots is printed.

A ballot whose vote rows were deleted keeps a receipt with a non-empty hash, so it fails "All receipts have a ballot" and "Counts match": a blank ballot can't stand in for it. What the script can't do is check a blank ballot against vote rows, since it has none; it prints how many there are, so a reader can judge whether that number is plausible (in an election where every question is required there should be none).

## How to verify

1. Run `npx tsx lib/verifyScript.test.ts`: it runs `verify.mjs` on small audit exports (ordinary, blank, only blank, rows deleted next to a blank ballot, one of two identical ballots deleted, a ballot without a receipt, altered rows), and checks the README copy of the receipt section matches the file.
2. In an election with one optional question, submit one ballot blank and one not; close it and run `node verify.mjs` on its audit export: all checks pass, with `Blank ballots: 1`.
