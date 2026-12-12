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
