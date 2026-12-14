# VoteHost (VEA fork)

Next.js (App Router) + Prisma/Postgres election app. This is VEA's fork of Cableboy1515/VoteHost; see `.github/UPSTREAM.md`.

Environment specifics (hosts, ports, paths) are kept out of this file. If `CLAUDE.local.md` exists, read it: it says where the staging server and production host are and how to reach them. It is not committed.

## Branches
- `main` mirrors upstream exactly; never commit to it.
- `vea/main` carries VEA changes and is what production runs.
- Feature work goes on `vea/<topic>` branches cut from `vea/main`. Commit in logical chunks. Don't push until the change has been reviewed.
- Fixes for upstream bugs get their own commit whose message says so, and an entry in `.github/UPSTREAM-PRS.md`.

## Environments
- **Staging:** the staging server, running the docker compose stack (app, db, cron, mailpit).
  - Rebuild after changes with `docker compose up -d --build app`.
- **Production:** the production host, running `vea/main`. Don't touch it from the staging server.
- Temporary test admins and test elections may be created directly in the staging DB, never in production. Name them obviously (e.g. `claude-staging-test-admin@example.invalid`) and delete them, with their elections, when done.

## Checks before committing
- `npx prisma generate`. The client goes to `lib/generated/prisma`, which is not committed.
- `npx tsc --noEmit`
- `npm run lint`. There are about 34 existing warnings. Add none, and don't fix unrelated ones in feature commits.
- `npm test` (small tsx unit tests).

## Browser checks on staging
Playwright is used for clicking through the UI headlessly. It is not a project dependency, so keep it out of `package.json`.
- Run it in the Docker image `mcr.microsoft.com/playwright:v1.66.0-noble`, pointed at the staging app.
- Put the script and `npm i playwright@1.66.0` in a scratch folder outside the repo, mount it into the container (`-v dir:dir -w dir`), and run `node script.mjs`. The npm version must match the image tag.
- Log in by POSTing to `/api/auth/login` from the browser context (`ctx.request.post`) as a temporary test admin, then drive pages with `getByRole`.
- Log in once and reuse the session. Login is rate-limited to 5 a minute per IP and 20 an hour per email, and a run that logs in per script or per export download hits the limit. Save the session with `ctx.storageState({ path: "state.json" })` and start later contexts with `browser.newContext({ storageState: "state.json" })`. Delete `state.json` when done.
- Some state-changing API routes check the `Origin` header against `NEXTAUTH_URL` (`lib/csrf.ts`). When calling them from `ctx.request`, send an `Origin` matching `NEXTAUTH_URL`. A browser check that changes anything must load the app at the `NEXTAUTH_URL` origin too, or every POST, PATCH and DELETE from the UI gets 403.
- To see real errors behind toast text, log the status and body of every non-GET `/api/` response (`page.on("response")`).
- To control reminder or auto-activate timing, run `docker compose stop cron` and trigger a tick yourself: `docker compose exec -T app sh -c 'wget -qO- --header="Authorization: Bearer $CRON_SECRET" --post-data="" http://127.0.0.1:3000/api/reminders/run'`. Run `docker compose start cron` afterwards.
- Count and delete only your own test emails in Mailpit, using its search API (for example `DELETE /api/v1/search?query=subject:"<test title>"`). Never clear the whole mailbox.

## Schema
- The container runs `prisma db push --accept-data-loss` on start. `prisma/migrations` is historical, so keep schema changes additive.
- Tables included in backups are listed explicitly in `lib/backup/dumpData.ts`.
- One-off data migrations that restore also needs (because older backup archives carry the old shape) live in `lib/startupMigrations.ts`, which `instrumentation.ts` runs at server start, in production and under `npm run dev`. Each is idempotent, guarded by its own `Setting` marker, and restore applies the same function to older archives. Example: the old per-election email subject/intro/footer becoming email-template overrides.
- `docker-entrypoint.sh` is for schema and environment work that must happen before `db push` (renames, backfills of columns `db push` would otherwise drop or default). Running `npm run dev` against an existing database skips it. For per-election permissions, existing organizers and viewers must be marked global, or they lose access: `UPDATE "AdminUser" SET "global" = true WHERE role IN ('ORGANIZER','VIEWER');` (run once, right after the first `db push` that adds the column).

## Conventions
- Gate admin API routes with `requireRole("ORGANIZER" | "ADMIN" | ...)` from `lib/auth`. Routes and pages under `/elections/[id]` use `requireElectionAccess` / `requireElectionPageAccess` from `lib/electionAccess`, and election lists use `electionScopeWhere`; `npm test` fails if one is missing (`lib/electionAccessCoverage.test.ts`).
- Record admin-visible actions with `recordActivity`. A new action needs an entry in the `ActivityAction` union (`lib/recordActivity.ts`) and in `lib/activityLabels.ts` (label and category).
- Next.js bundles each route separately, so a module-level cache or Map is per route. Put shared in-process state on `globalThis` (see `lib/db.ts`, `lib/systemBranding.ts`) or in the DB.
- Long sends run after the response via `after()` from `next/server`, as in the `activate` and `resume-invitations` routes.
- Voter emails go through `sendBallotInvitation(payload, mode)` in `lib/email.ts`, followed by `recordVoterSendResult`. Each send mints a new voter token, and only the newest 3 are kept (`lib/voterToken.ts`).
- Emails use inline hex colours from the `C` table in `lib/email.ts`. Never use CSS variables or oklch in emails.
- Voter email wording (subject, intro, closing) is editable: built-in text and placeholders in `lib/emailTemplates.ts`, stored per system and per election in `lib/emailTemplateStore.ts`. Change wording there, not in the builders; built-in wording must keep rendering byte-identical, which `lib/emailGolden.test.ts` checks (`UPDATE_GOLDEN=1` re-records after an intended change).
- Voter-facing and email logos resolve via `getResolvedBranding()` in `lib/systemBranding.ts` (election override, then system logo, then the VoteHost mark).
