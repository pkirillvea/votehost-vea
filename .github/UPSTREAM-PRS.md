# Candidate PRs for upstream

Bugs found in [Cableboy1515/VoteHost](https://github.com/Cableboy1515/VoteHost) while working on `vea/main` that are worth sending upstream. See [UPSTREAM.md](UPSTREAM.md) for how `main` and `vea/main` relate.

To send one: branch from `upstream/main`, cherry-pick the fix commit (leave out changes to VEA-only files such as this one), push the branch to the `fork` remote (`pkirillvea/VoteHost`), and open a PR from there against `Cableboy1515/VoteHost:main`. Update the status here when a PR is opened or merged.

## 1. Backups omit uploads referenced as `/api/files/<name>`

- **Status:** fixed on `vea/main`. Upstream PR [#40](https://github.com/Cableboy1515/VoteHost/pull/40) is open (branch `upstream-fix/backup-api-files-uploads` on the fork).
- **Commit:** `2e8481f` — `fix(backup): include uploads referenced via /api/files/ in backups`. It touches only `app/api/admin/backup/route.ts` and applies cleanly to upstream `main`, so it can be cherry-picked as is.
- **Bug:** the backup route only bundles files from `public/uploads` whose path appears in the dumped data as `/uploads/<name>`. The upload endpoint returns `/api/files/<name>`, so current election logos and candidate photos are silently left out of backup archives and are missing after a restore.
- **Fix:** match both `/api/files/<name>` and the legacy `/uploads/<name>`. Restore already writes every `uploads/` archive entry back, so it needs no change.

## 2. Display time-zone setting is cached per route bundle

- **Status:** fixed on `vea/main`. Upstream PR [#35](https://github.com/Cableboy1515/VoteHost/pull/35) is open (branch `upstream-fix/timezone-cache` on the fork).
- **Commit:** `fix(timezone): share the display time-zone cache across routes`. It touches only `lib/timezone.ts`, which is identical in upstream `main`. It follows the pattern of VEA's branding-cache fix in `463d1f5` (`lib/systemBranding.ts`).
- **Bug:** `lib/timezone.ts` caches the setting in a module-level `let cachedTz`. Next.js bundles each route separately, so every route has its own copy of that variable. Saving System Settings → General calls `invalidateTimezoneCache()` in `app/api/settings/general/route.ts`, which clears only the settings route's copy. Every other route (voter pages, emails, PDF export, cron-triggered sends) keeps formatting times in the old zone until the app restarts.
- **Fix:** the cache lives on `globalThis` (as `lib/db.ts` does for the Prisma client), so invalidation reaches every route in the process, with a 60-second TTL to bound staleness when several app processes run.
- **To verify:** change the display time zone in System Settings → General, then load the dashboard without restarting. The zone passed to the page (and so every time it shows) should be the new one. Before the fix, only the settings route saw the change.

## 3. Settings offers activation the server will refuse, then hides the reason

- **Status:** fixed on `vea/main`. Upstream PR [#38](https://github.com/Cableboy1515/VoteHost/pull/38) is open (branch `upstream-fix/settings-activation-prompt` on the fork).
- **Commit:** `fix(settings): don't offer past-start activation without a ballot and voters; show server errors`. It touches only `components/admin/ElectionForm.tsx`; the two hunks are identical in upstream `main`.
- **Bug:** on a Draft election with Auto-start on and an Opens date already past, Save changes opens an "Activate now?" prompt even when the election has no races or no voters. The Active status pill is disabled in that state, but this prompt doesn't check. Confirming sends `PATCH /api/elections/:id` with `status: "ACTIVE"`, the route answers `409 {"error":"Add at least one race to the ballot before activating."}` (or the no-voters message), and the form replaces that text with "Failed to save election" because it only displays Zod issue arrays. The user stays on Settings with no clue why.
- **Fix:** show the past-start prompt only when `questionCount > 0 && voterCount > 0`, so an unready election saves as Draft (the cron's existing auto-activate-failed notice covers it). When the route returns a string `error`, display it instead of the generic message, which also surfaces the route's other 409/423 messages (locked schedule, past close date).
- **To verify:** Draft election, Auto-start on, Opens yesterday, no races. Save changes should save without a prompt. Add a race and a voter, set Opens back in the past: the prompt appears and activation succeeds.

## 4. Completed-election dashboard tile reads "21h ago ago"

- **Status:** fixed on `vea/main`. Upstream PR [#39](https://github.com/Cableboy1515/VoteHost/pull/39) is open (branch `upstream-fix/dashboard-duplicate-ago` on the fork).
- **Commit:** `fix(dashboard): drop duplicate "ago" on completed-election tiles`. It touches only `app/(authed)/dashboard/page.tsx`, and the code is identical in upstream `main`.
- **Bug:** `formatTimeAgo()` returns "21h ago", and the tile renders it above a separate "ago" caption, so the tile reads "21h ago ago".
- **Fix:** `formatTimeAgo()` returns only the value ("21h", "3d", "< 1h") and the caption supplies "ago". Nothing else calls it.

## 5. "No outbound email is set up" shows for SMTP servers without login

- **Status:** fixed on `vea/main`. Upstream PR [#37](https://github.com/Cableboy1515/VoteHost/pull/37) is open (branch `upstream-fix/smtp-without-credentials` on the fork).
- **Commit:** `fix(email): treat SMTP without credentials as configured`. It touches `lib/email.ts`, `lib/emailVerify.ts` and `app/api/settings/email/verify/route.ts`. The changed lines are identical in upstream `main`.
- **Bug:** `isEmailConfigured()` treats SMTP as set up only when host, username and password are all present. A relay that needs no login (an internal mail relay, or Mailpit in development) sends fine, but every admin page shows the "No outbound email is set up" banner, the setup wizard reopens, and the cron's daily re-verify is skipped. `verifySmtp()` and the Settings verify route also reject a config with no credentials.
- **Fix:** SMTP counts as configured when it has a host and port. Username and password are optional but must be given together. The verifier and the send transport leave out `auth` when there is no username, and the verify route asks for a password only when a username is set.
- **To verify:** set SMTP to a host and port with username and password empty. The banner should be gone and Verify in Settings should succeed. Then set a username with no password: Verify should report the missing password and the banner should come back.

## 6. Organizers could delete images from elections they can't manage, including the system logo (VEA only)

- **Status:** fixed on `vea/main`. **Not an upstream candidate.**
- **Commit:** `fix(upload): only delete images the caller may manage`. It adds `lib/uploadDeleteAccess.ts` and touches `app/api/upload/image/route.ts` and `app/api/upload/image/[filename]/route.ts`.
- **Why it isn't sent upstream:** the bug only exists because of VEA features. Upstream has no system brand logo setting, no per-election brand logo, and no per-election access: every organizer can manage every election, so an organizer deleting any election's image is allowed by design. On VEA, an organizer limited to some elections could delete images from other elections, or the admin-set system logo, because the delete endpoints checked only the ORGANIZER role. The fix depends on `lib/electionAccess` and `lib/systemBranding`, neither of which exists upstream.
- **Fix (VEA):** before deleting, look up what references the file. The system brand logo: ADMIN only. An image an election uses (email logo, brand logo, candidate photo): organizer access to every such election. An unreferenced file (a fresh upload being replaced before saving): any organizer, as before.
- **To verify:** as an organizer assigned only to election A, call `DELETE /api/upload/image/<filename>` for an image used by election B, or for the system logo. It should return 403 and the file should stay. As an admin, replacing the logo in System Settings still deletes the old file.

## 7. A GET request deletes uploaded images

- **Status:** fixed on `vea/main`. Upstream PR [#36](https://github.com/Cableboy1515/VoteHost/pull/36) is open (branch `upstream-fix/upload-delete-via-get` on the fork).
- **Commit:** `fix(upload): delete images with DELETE, not GET`. It touches `app/api/upload/image/[filename]/route.ts` and `lib/imageHost.ts`.
- **Bug:** `GET /api/upload/image/<filename>` deletes the file. It's the `deleteUrl` returned by every upload and what `deleteImage()` calls on replace or remove. Because it's a GET, it has no CSRF check, and the session cookie is `SameSite=Lax`, which is sent on top-level navigation. Any page, email or chat link can delete an image by sending a signed-in organizer to that URL, or by redirecting them there. Filenames are visible in public ballot pages and emails.
- **Fix:** the route now handles only `DELETE`, with `csrfCheck`. GET and the other methods get Next's default 405, and the file stays. `deleteImage()` sends `DELETE`. Stored delete URLs keep the same path, so existing elections and settings need no data change. A stored URL on another host is no longer fetched: the browser couldn't delete it anyway.
- **Upstream version:** the same change, with the access check from §6 left out (upstream doesn't have it).
- **To verify:** as an organizer, open `/api/upload/image/<filename>` in the browser. It should return 405 and the file should still be served. Replacing or removing an image in the election form, the ballot builder or System Settings still deletes the old file.

## 8. Voters can be linked to their ballots by cast time and order

- **Status:** fixed on `vea/main` (merged from `vea/ballot-secrecy`, 2026-12-15); deployed to production 2026-12-16 (see `.github/runbooks/ballot-secrecy-deploy.md`; WAL cleared at 18:19 UTC). Not sent upstream yet. Draft: `.github/pr-drafts/ballot-secrecy.md`.
- **Commits:** six starting `fix(secrecy):` and one `docs(security):`:
  - "stop recording when a ballot was cast";
  - "never list ballots in the order they were cast";
  - "rewrite an election's ballot rows when voting closes";
  - "scrub cast times and insertion order from existing data";
  - "keep no date, hash or voter time on replaced ballots";
  - "don't let a failed close-time rewrite go unnoticed";
  - "replaced ballots, failed rewrites and the write-ahead log" (docs);
  - later on `vea/main`: "rewrite ballot rows in SQL and VACUUM FULL them at close" (`fix(secrecy)`) and "script to clear voting history from the WAL after an election" (`feat(secrecy)`, `scripts/`, generic enough for upstream).

  They don't cherry-pick cleanly: `app/api/elections/[id]/route.ts`, the backup files and `docker-entrypoint.sh` differ from upstream, so the hunks need re-applying by hand (see the draft).
- **Bug:** a voter's "voted" update and their ballot's inserts happen in one transaction. The ballot side kept the time and order, which link each voter to their ballot:
  - `Vote.createdAt` and `BallotReceipt.createdAt` match `Voter.votedAt` to the millisecond;
  - `cuid()` ids embed the same time;
  - the audit JSON, BLT export and backups list ballots in insertion (casting) order;
  - each ballot's rows share a Postgres transaction id (`xmin`) with the voter's update;
  - the public receipt lookup returns the receipt's exact creation time.
  - a replacement moves `Voter.votedAt` to the time of the `ballot.replaced` activity entry, and the superseded receipt keeps its date and the old ballot's hash, which reverses to the first ballot.

  Anyone with a backup, database access, or a receipt code plus the voter list could link voters to ballots.
- **Fix:**
  - no cast times and random ids on ballot rows;
  - random-key order in exports, backups and restores;
  - replacements leave no date, hash or voter time;
  - a rewrite of the election's ballot rows in SQL when voting closes, then `VACUUM (FULL, ANALYZE)` of the ballot tables and `VACUUM FULL pg_statistic`; a failure of either is flagged on the election, retried from a button and on app start;
  - `scripts/post-election-wal-scrub.sh` clears the WAL after an election, and checks it;
  - a one-time scrub of existing data in the entrypoint;
  - `SECURITY.md` describes what is and isn't covered.
- **To verify:** see "How to verify" in the draft.
- **Gap found later (2026-12-16, by the convention-mode e2e run):** a backup restore inserts the whole archive in one transaction, so every restored voter and ballot row shares one `xmin`, and section 5 of `ballot-secrecy-checks.sql` fails after any restore. It isn't a per-voter link (every row shares it, and ballots are inserted in random-key order), but it defeats the check. Fix: commit "fix(secrecy): rewrite ballot rows after a backup restore" marks closed elections with ballots as pending and runs the close-time rewrite right after the restore. On `vea/main` since 2026-12-18 (from `vea/restore-rewrite`) and deployed to production that day; added to the draft.

## 9. `verify.mjs` reports a count mismatch for blank ballots

- **Status:** fixed on `vea/main` (from `vea/restore-rewrite`, 2026-12-18) and deployed to production that day; `verify.mjs` passed on the production election's audit export (0 blank ballots). Not sent upstream yet. Draft: `.github/pr-drafts/verify-blank-ballots.md`.
- **Commit:** "fix(verify): count blank ballots; match receipts to ballots one-to-one".
- **Bug:** a ballot submitted with every question left blank (possible when all questions are optional, such as a single optional comment question) stores a `BallotReceipt` but no `Vote` rows. `verify.mjs` counts ballots as the distinct `ballotId`s in the audit export's `votes` (`const uniqueBallots = groups.size`, line 386 on upstream `main`) and compares that with the number of receipts, so it prints `Counts match: NO ✗` for an election whose data is correct. Found on production during the deploy's verification: an election with one optional comment question and one blank ballot showed 0 ballots against 1 receipt, while its hash matched. Also, receipts were matched with `some()`, so one receipt "matched" two identical ballots.
- **Fix:** receipts whose hash is the empty ballot's, `sha256("[]")`, count as blank ballots; no ballot with vote rows can have that hash. Ballots and receipts are matched one-to-one by hash both ways, with a new "All receipts have a ballot" line, so a ballot whose rows are missing still fails. The README copy is updated, and `lib/verifyScript.test.ts` runs the script on fixtures. Upstream has the same code.

## 10. Results email shows HTML entities in the election title

- **Status:** fixed on branch `vea/email-templates` (under review). Not sent upstream yet.
- **Commit:** `fix(email): escape the election title once in the results email`. It touches `lib/email.ts` only.
- **Bug:** `buildResultsHtml` escapes the title into `title` and then escapes `title` again in the intro line. A title containing `&`, `<`, `>`, `"` or `'` arrives as entities: "Board & Officers" shows as "Board &amp; Officers has closed." The subject line is not affected.
- **Fix:** use the already-escaped `title` in the intro line.
- **To verify:** name an election `A & B`, close it with results emails on, and open the email: the intro reads "A & B has closed."

## 11. Receipt-code box border is written in oklch

- **Status:** fixed on branch `vea/email-templates` (under review). Not sent upstream yet.
- **Commit:** `fix(email): hex border on the receipt-code box`. It touches `lib/email.ts` only.
- **Bug:** the receipt and ballot-replaced emails draw the receipt-code box with `border:1px solid oklch(0.85 0.05 255)`. Email clients that don't support oklch (Outlook, older Gmail and Yahoo) drop the declaration, so the box loses its border. Every other email colour is a hex value from the `C` table for this reason.
- **Fix:** a new `C.accentLine` entry, `#b8d0ef`, which is the same colour converted to sRGB.
- **To verify:** cast a ballot and open the receipt email in Outlook or the Gmail web app: the code box has a light blue border.

## 13. The audit export lets anyone holding a receipt code read that ballot

- **Status:** fixed on `vea/export-no-receipt-codes` (2026-12-18), not merged to `vea/main` or sent upstream yet. Draft: `.github/pr-drafts/audit-export-no-receipt-codes.md`.
- **Commit:** "fix(secrecy): leave receipt codes out of the audit export".
- **Bug:** the audit export lists every current receipt as `{ receiptCode, ballotHash }`, next to every ballot's choices in `votes`, grouped by `ballotId`. Anyone with the export and a voter's receipt code finds the code's hash, hashes each ballot the way `verify.mjs` does, and reads that voter's choices. Receipt codes travel by email, so the mail provider holds every voter's address next to their code. Upstream's `SECURITY.md` states this ("cross-referencing the code against the published audit export") as accepted. The ballot hash is unsalted, but salting wouldn't help while the export pairs each code with its hash.
- **Fix:** the export selects only `ballotHash` (ordered by hash, then the random row id), never `receiptCode`. `verify.mjs` matches receipts to ballots by hash and never read the codes, so it and its tests are unchanged. A static test (`lib/auditExportReceipts.test.ts`) keeps codes out of the route. `SECURITY.md` says the export is restricted to named auditors and that database access can still link a code to its ballot; the README says the same. Upstream has the same code.
