# Candidate PRs for upstream

Bugs found in [Cableboy1515/VoteHost](https://github.com/Cableboy1515/VoteHost) while working on `vea/main` that are worth sending upstream. See [UPSTREAM.md](UPSTREAM.md) for how `main` and `vea/main` relate.

To send one: branch from `main` (which mirrors upstream), cherry-pick or re-apply the fix, push to `origin`, and open a PR against `Cableboy1515/VoteHost:main`. Update the status here when it is opened or merged.

## 1. Backups omit uploads referenced as `/api/files/<name>`

- **Status:** fixed on `vea/main`, not yet sent upstream.
- **Commit:** `2e8481f` — `fix(backup): include uploads referenced via /api/files/ in backups`. It touches only `app/api/admin/backup/route.ts` and applies cleanly to upstream `main`, so it can be cherry-picked as is.
- **Bug:** the backup route only bundles files from `public/uploads` whose path appears in the dumped data as `/uploads/<name>`. The upload endpoint returns `/api/files/<name>`, so current election logos and candidate photos are silently left out of backup archives and are missing after a restore.
- **Fix:** match both `/api/files/<name>` and the legacy `/uploads/<name>`. Restore already writes every `uploads/` archive entry back, so it needs no change.

## 2. Display time-zone setting is cached per route bundle

- **Status:** not fixed anywhere yet. The same bug in VEA's own branding cache was fixed in `463d1f5` (`lib/systemBranding.ts`); apply the same pattern to `lib/timezone.ts`.
- **Bug:** `lib/timezone.ts` caches the setting in a module-level `let cachedTz`. Next.js bundles each route separately, so every route has its own copy of that variable. Saving System Settings → General calls `invalidateTimezoneCache()` in `app/api/settings/general/route.ts`, which clears only the settings route's copy. Every other route (voter pages, emails, PDF export, cron-triggered sends) keeps formatting times in the old zone until the app restarts.
- **Fix:** keep the cache on `globalThis` (as `lib/db.ts` does for the Prisma client) so invalidation reaches every route in the process, and add a short TTL (60 s in the branding fix) to bound staleness when several app processes run. The existing comment "Single-instance cache" should be updated to match.
- **To verify:** change the display time zone in settings, then load a voter page or send a test invite without restarting; times should use the new zone.

## 3. Settings offers activation the server will refuse, then hides the reason

- **Status:** fixed on `vea/main`, not yet sent upstream.
- **Commit:** `fix(settings): don't offer past-start activation without a ballot and voters; show server errors`. It touches only `components/admin/ElectionForm.tsx`; the two hunks are identical in upstream `main`.
- **Bug:** on a Draft election with Auto-start on and an Opens date already past, Save changes opens an "Activate now?" prompt even when the election has no races or no voters. The Active status pill is disabled in that state, but this prompt doesn't check. Confirming sends `PATCH /api/elections/:id` with `status: "ACTIVE"`, the route answers `409 {"error":"Add at least one race to the ballot before activating."}` (or the no-voters message), and the form replaces that text with "Failed to save election" because it only displays Zod issue arrays. The user stays on Settings with no clue why.
- **Fix:** show the past-start prompt only when `questionCount > 0 && voterCount > 0`, so an unready election saves as Draft (the cron's existing auto-activate-failed notice covers it). When the route returns a string `error`, display it instead of the generic message, which also surfaces the route's other 409/423 messages (locked schedule, past close date).
- **To verify:** Draft election, Auto-start on, Opens yesterday, no races. Save changes should save without a prompt. Add a race and a voter, set Opens back in the past: the prompt appears and activation succeeds.

## 4. Completed-election dashboard tile reads "21h ago ago"

- **Status:** fixed on `vea/main`, not yet sent upstream.
- **Commit:** `fix(dashboard): drop duplicate "ago" on completed-election tiles`. It touches only `app/(authed)/dashboard/page.tsx`, and the code is identical in upstream `main`.
- **Bug:** `formatTimeAgo()` returns "21h ago", and the tile renders it above a separate "ago" caption, so the tile reads "21h ago ago".
- **Fix:** `formatTimeAgo()` returns only the value ("21h", "3d", "< 1h") and the caption supplies "ago". Nothing else calls it.

## 5. "No outbound email is set up" shows for SMTP servers without login

- **Status:** fixed on `vea/main`, not yet sent upstream.
- **Commit:** `fix(email): treat SMTP without credentials as configured`. It touches `lib/email.ts`, `lib/emailVerify.ts` and `app/api/settings/email/verify/route.ts`. The changed lines are identical in upstream `main`.
- **Bug:** `isEmailConfigured()` treats SMTP as set up only when host, username and password are all present. A relay that needs no login (an internal mail relay, or Mailpit in development) sends fine, but every admin page shows the "No outbound email is set up" banner, the setup wizard reopens, and the cron's daily re-verify is skipped. `verifySmtp()` and the Settings verify route also reject a config with no credentials.
- **Fix:** SMTP counts as configured when it has a host and port. Username and password are optional but must be given together. The verifier and the send transport leave out `auth` when there is no username, and the verify route asks for a password only when a username is set.
- **To verify:** set SMTP to a host and port with username and password empty. The banner should be gone and Verify in Settings should succeed. Then set a username with no password: Verify should report the missing password and the banner should come back.

## 6. Any organizer can delete any uploaded image, including the system logo

- **Status:** fixed on `vea/main`, not yet sent upstream.
- **Commit:** `fix(upload): only delete images the caller may manage`. It adds `lib/uploadDeleteAccess.ts` and touches `app/api/upload/image/route.ts` (DELETE) and `app/api/upload/image/[filename]/route.ts` (GET, which also deletes). Both handlers are identical in upstream `main`.
- **Bug:** both delete endpoints accept any filename from any ORGANIZER. Filenames are random UUIDs, but they appear in public ballot pages and emails, so anyone who has seen a ballot knows them. An organizer can delete the system brand logo set by an admin in System Settings, or a candidate photo, with one request.
- **Fix:** before deleting, look up what references the file. If it's the system brand logo setting, only ADMIN may delete it. If an election uses it (email logo, brand logo, candidate photo), the caller needs organizer access to every such election. On VEA that uses the per-election permissions; upstream, where every organizer can manage every election, the election part reduces to the existing ORGANIZER check. If nothing references it yet (a fresh upload being replaced before saving), any organizer may delete it, as before.
- **Upstream version:** keep the system-logo rule and the reference lookup, and replace `getElectionAccess` with the existing role check.
- **To verify:** as an organizer, call `DELETE /api/upload/image/<system logo filename>` (a GET before §7). It should return 403 and the logo should stay. As an admin, replacing the logo in System Settings still deletes the old file.

## 7. A GET request deletes uploaded images

- **Status:** fixed on `vea/main`, not yet sent upstream.
- **Commit:** `fix(upload): delete images with DELETE, not GET`. It touches `app/api/upload/image/[filename]/route.ts` and `lib/imageHost.ts`.
- **Bug:** `GET /api/upload/image/<filename>` deletes the file. It's the `deleteUrl` returned by every upload and what `deleteImage()` calls on replace or remove. Because it's a GET, it has no CSRF check, and the session cookie is `SameSite=Lax`, which is sent on top-level navigation. Any page, email or chat link can delete an image by sending a signed-in organizer to that URL, or by redirecting them there. Filenames are visible in public ballot pages and emails.
- **Fix:** the route now handles only `DELETE`, with `csrfCheck`. GET and the other methods get Next's default 405, and the file stays. `deleteImage()` sends `DELETE`. Stored delete URLs keep the same path, so existing elections and settings need no data change. A stored URL on another host is no longer fetched: the browser couldn't delete it anyway.
- **Upstream version:** the same change. It doesn't depend on §6, but apply §6 too, or any organizer can still delete any image through the DELETE.
- **To verify:** as an organizer, open `/api/upload/image/<filename>` in the browser. It should return 405 and the file should still be served. Replacing or removing an image in the election form, the ballot builder or System Settings still deletes the old file.
