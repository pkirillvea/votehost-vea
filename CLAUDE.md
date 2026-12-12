# VoteHost (VEA fork)

Next.js (App Router) + Prisma/Postgres election app. This is VEA's fork of Cableboy1515/VoteHost; see `.github/UPSTREAM.md`.

## Branches
- `main` mirrors upstream exactly; never commit to it.
- `vea/main` carries VEA changes and is what production runs.
- Feature work goes on `vea/<topic>` branches cut from `vea/main`. Commit in logical chunks. Don't push until the change has been reviewed.
- Fixes for upstream bugs get their own commit whose message says so, and an entry in `.github/UPSTREAM-PRS.md`.

## Environments
- **Staging:** this machine, at `~/dev/vea-votehost`, running the docker compose stack (app, db, cron, mailpit). The app is on 127.0.0.1:3000 and Mailpit is on :8025.
  - `docker-compose.override.yml` is local-only (excluded via `.git/info/exclude`).
  - Rebuild after changes with `docker compose up -d --build app`.
- **Production:** the DigitalOcean droplet at `/opt/votehost`, running `vea/main`. Don't touch it from here.
- Temporary test admins and test elections may be created directly in the staging DB, never in production. Name them obviously (e.g. `claude-staging-test-admin@example.invalid`) and delete them, with their elections, when done.

## Checks before committing
- `npx prisma generate`. The client goes to `lib/generated/prisma`, which is not committed.
- `npx tsc --noEmit`
- `npm run lint`. There are about 35 existing warnings. Add none, and don't fix unrelated ones in feature commits.
- `npm test` (small tsx unit tests).

## Schema
- The container runs `prisma db push --accept-data-loss` on start. `prisma/migrations` is historical, so keep schema changes additive.
- Tables included in backups are listed explicitly in `lib/backup/dumpData.ts`.

## Conventions
- Gate admin API routes with `requireRole("ORGANIZER" | "ADMIN" | ...)` from `lib/auth`.
- Record admin-visible actions with `recordActivity`. A new action needs an entry in the `ActivityAction` union (`lib/recordActivity.ts`) and in `lib/activityLabels.ts` (label and category).
- Next.js bundles each route separately, so a module-level cache or Map is per route. Put shared in-process state on `globalThis` (see `lib/db.ts`, `lib/systemBranding.ts`) or in the DB.
- Long sends run after the response via `after()` from `next/server`, as in the `activate` and `resume-invitations` routes.
- Voter emails go through `sendBallotInvitation(payload, mode)` in `lib/email.ts`, followed by `recordVoterSendResult`. Each send mints a new voter token, and only the newest 3 are kept (`lib/voterToken.ts`).
- Emails use inline hex colours from the `C` table in `lib/email.ts`. Never use CSS variables or oklch in emails.
- Voter-facing and email logos resolve via `getResolvedBranding()` in `lib/systemBranding.ts` (election override, then system logo, then the VoteHost mark).
