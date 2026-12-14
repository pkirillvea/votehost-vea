# Per-election permissions: design

Status: **draft for review**. No application code has changed yet.
Branch: `vea/permissions`, cut from `vea/main` at `afc4bcd`.

## 0. Summary

| | Today | After |
|---|---|---|
| ADMIN | everything | unchanged |
| ORGANIZER | every election; **can create elections** | `global = true`: every election, but **can't create elections**. `global = false`: only elections they're assigned to |
| VIEWER | every non-archived ACTIVE/COMPLETED election; **live results** | `global = true`: unchanged (see decision D1). `global = false`: only assigned elections; results only once COMPLETED |
| Upgrade | — | every existing ORGANIZER and VIEWER gets `global = true`, so nobody's access changes |
| Who sees what | the role check alone | role check **plus** an election-scope check on every list and every `[id]` route; a non-member gets 404 |

Decisions for you are marked **D1–D8** in §6.

---

## 1. Schema and upgrade path

### 1.1 Prisma changes (all additive)

```prisma
enum ElectionMemberRole {
  ORGANIZER
  VIEWER
}

model ElectionMember {
  id         String             @id @default(cuid())
  electionId String
  election   Election           @relation(fields: [electionId], references: [id], onDelete: Cascade)
  userId     String
  user       AdminUser          @relation(fields: [userId], references: [id], onDelete: Cascade)
  role       ElectionMemberRole
  addedById  String?            // no FK, like AdminUser.invitedById: deleting the adder keeps the row
  createdAt  DateTime           @default(now())

  @@unique([electionId, userId])
  @@index([userId])
}

model AdminUser {
  // ...existing fields...
  global      Boolean          @default(false) // ORGANIZER/VIEWER only: access to every election. Ignored for ADMIN.
  memberships ElectionMember[]
}

model Election {
  // ...existing fields...
  members ElectionMember[]
}
```

- **Default `false` fails closed.** A user created by any code path that forgets the flag gets less access, not more. The alternative (a "scoped" flag defaulting to false) needs no backfill but fails open, so I rejected it.
- **Effective role on an election** = `min(user.role, member.role)`. A VIEWER account with an ORGANIZER membership row acts as a viewer. Writes enforce `member.role ≤ user.role`. Demoting a user caps their membership rows in the same transaction.
- `onDelete: Cascade` on both sides. Deleting an election or a user removes their memberships.
- ADMIN users never need membership rows. The UI offers only ORGANIZER and VIEWER accounts. Rows left over after promoting someone to ADMIN are ignored.

### 1.2 Backfilling `global` on first start

The container runs `prisma db push` from `docker-entrypoint.sh`. If `db push` adds the column, every existing organizer and viewer gets `false` and loses access before anything can fix it. So the backfill runs **before** `db push`, following the existing pre-push migrations in that file (token hash, token history, WRITE_IN rename):

```
if table "AdminUser" exists AND column "AdminUser"."global" does not exist:
  BEGIN
    ALTER TABLE "AdminUser" ADD COLUMN "global" BOOLEAN NOT NULL DEFAULT false;
    UPDATE "AdminUser" SET "global" = true WHERE role IN ('ORGANIZER', 'VIEWER');
  COMMIT
```

| Case | Result |
|---|---|
| Existing install, first start on the new image | column added, organizers and viewers set global, then `db push` creates `ElectionMember` and finds `global` already matching |
| Later starts | column exists, step skipped (detected by schema shape, so no marker setting is needed) |
| Fresh install | no `AdminUser` table, step skipped, `db push` creates everything; the setup admin is ADMIN |
| `npm run dev` outside Docker (no entrypoint) | **not covered**: existing dev organizers and viewers become scoped. Documented in DEPLOY.md; dev databases only |

To verify on staging: `db push` must not try to alter the pre-created column (same type, nullability and default). If it does, change the step to match exactly what Prisma emits.

### 1.3 Backups (schema version 4 → 5)

| Item | Change |
|---|---|
| `lib/backup/format.ts` | `CURRENT_SCHEMA_VERSION = "5"`, `SUPPORTED_SCHEMA_VERSIONS` adds `"5"`. The comment records that v5 adds `ElectionMember` and `AdminUser.global`. |
| `dumpData.ts` | add `electionMembers` to **both** backup types (full and elections-only), plus a count |
| Full restore, v5 | delete (cascade) → create elections… → adminUsers → electionMembers |
| Full restore, v1–4 | archive users have no `global`: set `global = role ∈ {ORGANIZER, VIEWER}`, matching the upgrade. No memberships. Nobody's access changes. |
| Elections-only restore, v5 | the restore deletes all elections, which cascades their memberships. Restored memberships are **filtered to users who exist** in this database. Skipped rows are counted and reported. |
| Elections-only restore, v1–4 | no memberships. Restored elections are visible only to admins and global accounts. The restore result says so: "Restored elections have no assigned organizers or viewers; assign them from each election's People tab." |
| Older build restoring a v5 archive | refused with the existing "created by a newer version, upgrade first" message |

---

## 2. Authorization helpers

New file `lib/electionAccess.ts`. Everything election-scoped goes through it. Role checks stay in `lib/auth.ts`.

### 2.1 Session

`getSession()` already loads the user row on every call to check `tokenVersion`. It will also select `role` and `global` and return the **database** values. Changing the global flag or a membership then takes effect on the next request, with no re-login and no new token. Changing a role already bumps `tokenVersion`, which is unchanged.

### 2.2 API

```ts
type ElectionRole = "VIEWER" | "ORGANIZER" | "ADMIN"
type ElectionAccess = { session: SessionPayload; role: ElectionRole; via: "admin" | "global" | "member" }

// null = no session, no such election, OR not allowed. Callers must not tell these apart.
getElectionAccess(electionId: string): Promise<ElectionAccess | null>   // React cache() per request

// Route-handler wrapper:
//   no session              → 401
//   access null             → 404 {"error":"Not found"}   (same body whether the election exists or not)
//   access.role < min       → 403 {"error":"Forbidden"}   (member, so existence isn't a secret)
requireElectionAccess(electionId, min: ElectionRole):
  Promise<{ ok: true; access: ElectionAccess } | { ok: false; response: Response }>

// Prisma filter for every list query.  {} for ADMIN / global, else { members: { some: { userId } } }
electionScopeWhere(session): Prisma.ElectionWhereInput

canCreateElections(session) = session.role === "ADMIN"
canManageUsers(session)     = session.role === "ADMIN"
canSeeTally(access, status) // table 2.4
getElectionStaffRecipients(electionId, kind: "action" | "info"): Promise<{ email: string }[]>
```

How the role is resolved, in one query (`adminUser` + `memberships where electionId` + election existence):

| User | Effective role on election E |
|---|---|
| ADMIN | ADMIN (if E exists) |
| ORGANIZER/VIEWER, `global` | their user role |
| ORGANIZER/VIEWER, member of E | `min(user.role, member.role)` |
| otherwise | null → 404 |

Pages use `getElectionAccess` and call `notFound()` on null. The current "organizer-only page → redirect a viewer to /results" behaviour stays, keyed on `access.role`.

### 2.3 Guard against missed routes

A unit test (`npm test`) walks `app/api/elections/[id]/**/route.ts` and `app/(authed)/elections/[id]/**/page.tsx` and fails if a file doesn't call `requireElectionAccess` / `getElectionAccess`. A new route can't ship without a check, or without an explicit allowlist entry.

### 2.4 Results visibility

"Tally" means vote counts and winners, on the results page, `/results`, `/results/stream` and the dashboard tiles. Turnout (X of Y voted) is listed separately.

| Effective role | DRAFT | ACTIVE | PENDING_REVIEW | COMPLETED |
|---|---|---|---|---|
| ADMIN | tally | live tally | tally + write-in review | tally + exports |
| ORGANIZER (global or member) | tally | live tally | tally | tally + exports |
| VIEWER, global | as today: live tally (**D1**) | | | tally + exports |
| VIEWER, member | not listed | status + turnout, "Results are published when voting closes" (**D2**) | same, "…after write-in review" | tally + exports |

Exports already require COMPLETED (`lib/exportData.ts`, audit/blt/cvr routes). No change there beyond the scope check.

---

## 3. Inventory

Legend:
- **F** = filter the list with `electionScopeWhere`.
- **M(x)** = `requireElectionAccess(id, x)` / `getElectionAccess`.
- **S** = system only (cron secret / background job).
- **U** = unchanged (reason given).
- **N** = recipients change (§3.5).

"Today" is the current check.

### 3.1 API routes, election-scoped (`app/api/elections/[id]/…`)

| Route | Method | Today | After | Notes |
|---|---|---|---|---|
| `[id]` | GET | session | M(VIEWER) | |
| `[id]` | PATCH | ORGANIZER | M(ORGANIZER) | settings, activate via status, close, archive |
| `[id]` | DELETE | ORGANIZER (Drafts); ADMIN (archived) | M(ORGANIZER) + **D5** | |
| `activate` | POST | ORGANIZER | M(ORGANIZER) | N: started notice |
| `activation-status` | GET | ORGANIZER | M(ORGANIZER) | |
| `activity` | GET | ORGANIZER | M(ORGANIZER) | per-election log |
| `cancel-activation` | POST | ORGANIZER | M(ORGANIZER) | admin notice stays admin-only (§3.5) |
| `dismiss-hero` | POST | ORGANIZER | M(ORGANIZER) | dismissal is per election, shared by all users (§6 R7) |
| `finalize` | POST | ADMIN | M(ADMIN) | non-member 404, member 403. N: completed notice |
| `invite` | POST | ORGANIZER | M(ORGANIZER) | |
| `invite/test` | POST | ORGANIZER | M(ORGANIZER) | |
| `purge-images` | POST | ORGANIZER | M(ORGANIZER) | |
| `questions` | GET | session | M(VIEWER) | |
| `questions` | PUT | ORGANIZER | M(ORGANIZER) | ids are scoped by `electionId` (delete and recreate); checked, no IDOR |
| `reminders` | GET, POST | ORGANIZER | M(ORGANIZER) | |
| `reset-ballot` | POST | ORGANIZER | M(ORGANIZER) | admin notice stays admin-only |
| `results` | GET | session | M(VIEWER) + `canSeeTally` | election viewers before close get status + turnout only |
| `results/stream` | GET | session | M(VIEWER) + `canSeeTally` | same; closes the stream (or sends status only) for election viewers before close |
| `results/email` | POST | ORGANIZER | M(ORGANIZER) | |
| `results/email/test` | POST | ORGANIZER | M(ORGANIZER) | |
| `results/export/{csv,xlsx,pdf,audit,blt,cvr}` | GET | VIEWER + COMPLETED | M(VIEWER) + COMPLETED | 6 routes |
| `resume-invitations` | POST | ORGANIZER | M(ORGANIZER) | |
| `stop-invitations` | POST | ORGANIZER | M(ORGANIZER) | |
| `voters` | GET, POST | ORGANIZER | M(ORGANIZER) | |
| `voters/bulk-delete` | POST | ORGANIZER | M(ORGANIZER) | already scopes `voterIds` by `electionId` |
| `voters/bulk-invite` | POST | ORGANIZER | M(ORGANIZER) | |
| `voters/[voterId]` | PATCH, DELETE | ORGANIZER | M(ORGANIZER) | already checks `voter.electionId === id` |
| `voters/[voterId]/invite` | POST | ORGANIZER | M(ORGANIZER) | already checks `voter.electionId` |
| `writein-merges` | GET, POST, DELETE | ADMIN | M(ADMIN) | |
| **new** `members` | GET | — | M(ORGANIZER) | member list: email, role, invite pending |
| **new** `members` | POST | — | M(ORGANIZER) + admin or global organizer | adds any ORGANIZER/VIEWER user, any allowed role (global organizers added after review) |
| **new** `members/lookup` | POST | — | M(ORGANIZER) + rate limit | §4.4. Admins and global organizers may pass `role` and look up any account; refusals then say why (admin account, or viewer account asked to organize) |
| **new** `members/by-email` | POST | — | M(ORGANIZER) + rate limit | invite or add by email (§4.4); was `members/viewers`. With `role: ORGANIZER`, admin or global organizer only |
| **new** `members/[userId]` | DELETE | — | M(ORGANIZER) | organizers may remove VIEWER members only; admins anyone |

### 3.2 API routes, lists and other

| Route | Method | Today | After | Notes |
|---|---|---|---|---|
| `elections` | GET | session, all elections | **F** | not used by the UI today, but it's exposed |
| `elections` | POST | **ORGANIZER** | **ADMIN** | accepts `members[]` and `invite[]` (§4.1). Global organizers lose this (§6 R1) |
| `scheduled-elections` | GET | session; VIEWER gets [] | **F** (via `getScheduledFutureElections(scope)`) | feeds `ScheduledStartBanner` |
| `activity` | GET | ADMIN | U | global log is admin-only |
| `users`, `users/[id]`, `users/[id]/invite` | all | ADMIN | U + PATCH accepts `global` and `memberships[]` (§4.2) | |
| `auth/me` | GET | session | U + returns `global`, `canCreateElections` | drives nav and buttons |
| `upload/image` | POST | ORGANIZER | U | not tied to an election |
| `upload/image` | DELETE | ORGANIZER, any file | **changed**: refuse a file referenced by an election the caller can't access, or by the system brand logo (non-admin) | §6 R5 |
| `upload/image/[filename]` | GET → DELETE | ORGANIZER, any file | **changed**: same check as `upload/image` DELETE; deletion moved from GET to DELETE (GET now 405) | the GET used to **delete** the file (it's what `deleteImage()` called); see UPSTREAM-PRS.md §7 |
| `files/[filename]` | GET | public | U | serves ballot images to voters by design |
| `admin/backup`, `admin/restore` | POST | ADMIN | U (format §1.3) | |
| `settings/*`, `onboarding/*` | all | ADMIN / session | U | not election-scoped |
| `auth/*`, `admin/2fa/*`, `setup/[token]`, `auth/reset/[token]` | all | own account / token | U | |
| `vote`, `voter/recover`, `verify/[electionId]/receipt` | all | voter token / public | U | voter-facing; no staff access involved. N: `vote` full-turnout notice |
| `email/webhook`, `health` | — | signature / secret | U | |
| `reminders/run` | POST | CRON_SECRET | S + N | |
| `test/seed-*` | — | CRON_SECRET | S | |

### 3.3 Pages

| Page | Today | After |
|---|---|---|
| `/dashboard` | ORGANIZER; all elections | **F** (elections, voter counts, scheduled section). "New election" only if `canCreateElections`. Empty state for an unassigned organizer (§4.5) |
| `/elections` (staff) | VIEWER; all non-archived + **status tab counts** | **F** on the list **and** the `groupBy` counts (counts would leak how many elections exist) |
| `/elections` (viewer branch) | ACTIVE/COMPLETED, non-archived | **F**; add PENDING_REVIEW (**D3**) |
| `/archive` | ORGANIZER; all archived | **F** |
| `/elections/new` | ORGANIZER | ADMIN; others redirect to `/elections` |
| `/elections/[id]` (Settings) | ORGANIZER, else redirect to results | M(ORGANIZER); viewer member → results; non-member → `notFound()` |
| `/elections/[id]/ballot` | same | same |
| `/elections/[id]/voters` | same | same |
| `/elections/[id]/activity` | same | same |
| **new** `/elections/[id]/people` | — | M(ORGANIZER) (§4.3) |
| `/elections/[id]/results` | VIEWER; live for all | M(VIEWER) + `canSeeTally` |
| `/elections/[id]/review` | ADMIN | M(ADMIN) |
| `/users`, `/settings` | ADMIN | U |
| `/account/*` | own account | U |
| `/verify/[electionId]`, `/vote/*` | public / token | U |
| `ElectionTabs` | 5 tabs | add People for effective ORGANIZER+ |
| `AuthedLayoutClient` nav | by role | sidebar "New election" only for ADMIN; otherwise unchanged (Archive stays for organizers, filtered) |

### 3.4 Server functions and jobs

| Function | Used by | After |
|---|---|---|
| `lib/scheduledElections.ts` `getScheduledFutureElections()` | dashboard, scheduled-elections API | takes a scope (`electionScopeWhere`) |
| `lib/autoActivateElections.ts` | cron, vote page | S; N |
| `lib/autoCompleteElections.ts` | cron, `/elections` render | S (completes every due election whoever's page triggers it; reveals nothing); N |
| `reminders/run` sub-jobs (closing soon, completed, draft reminder, full turnout, daily email re-verify) | cron | S; N |
| `lib/results.ts`, `lib/exportData.ts`, `lib/reminderStatus.ts`, `lib/manualReminder.ts` | `[id]` routes | U: called only after the route's check |
| `lib/backup/*` | admin | §1.3 |
| `lib/recordActivity.ts`, `lib/activityLabels.ts` | — | new actions: `election.member_add`, `election.member_remove`, `election.viewer_invite`, `user.access_change` |
| `lib/staffRecipients.ts` | notices | replaced by `getElectionStaffRecipients` (§3.5) |
| `lib/email.ts` | — | new sends: `sendElectionAccessGranted` (an existing account added to an election); `sendAdminInvite` gets an optional election title |

### 3.5 Staff notifications

Today `getStaffRecipients()` returns admins and organizers ("action": something to do), and `getViewerPlusRecipients()` returns admins, organizers and viewers ("info"). Both are global. After:

- **action** = ADMINs + global ORGANIZERs + members whose effective role is ORGANIZER
- **info** = ADMINs + global ORGANIZERs and VIEWERs + all members

| Notice | Sender (call site) | Today | After |
|---|---|---|---|
| Now live | `activate` route, `autoActivateElections` | info | info(E) |
| Closing soon | `reminders/run` | action | action(E) |
| Election extended ("postponed") | `[id]` PATCH | action | action(E) |
| Pending review | `[id]` PATCH | action | action(E) |
| Completed | `[id]` PATCH, `finalize`, `reminders/run`, `autoCompleteElections` | info | info(E) |
| Draft reminder (start approaching) | `reminders/run` | action | action(E) |
| Full turnout | `vote` route, `reminders/run` | action | action(E) |
| Auto-activate failed | `autoActivateElections` | action | action(E) |
| Ballot reset | `reset-ballot` | ADMINs only | **U** (oversight of an organizer's action; **D6**) |
| Activation cancelled | `cancel-activation` | ADMINs only | **U** (**D6**) |
| Password reset activity | `auth/reset` | ADMINs only | U (not election-scoped) |

---

## 4. UI changes

### 4.1 Creating an election (admin only)

`ElectionForm` gets a **People** section in create mode, below the schedule:
- **Add existing**: a combobox of ORGANIZER and VIEWER accounts (admins see the user list). The role per row is limited to the account's role.
- **Invite new**: email + role (Organizer/Viewer), with "Access: this election only" pre-set (`global = false`).
- Optional. An election with no members is fine (admins and global accounts still see it).

`POST /api/elections` creates the election, the new users and the memberships in one transaction. Invite emails go out after the response via `after()`, naming the election.

### 4.2 User editor (`/users`, admin only)

Per user (ORGANIZER/VIEWER):
- **Access**: ( ) All elections ( ) Only selected elections. This sets `global`.
- When "only selected": a multi-select of elections (title, status), each with a role picker limited to the account's role.
- The list shows an access summary: "All elections", "3 elections", or "No elections" (warning tone).
- Changing role to VIEWER caps memberships to VIEWER (with a confirm listing the affected elections).
- Each change records `user.access_change` with before/after.

### 4.3 People tab (`/elections/[id]/people`, effective ORGANIZER+)

| Element | Admin | Organizer (global or member) |
|---|---|---|
| Member list: email, role, invite pending, added by | ✓ | ✓ |
| Line: "Admins and N all-elections accounts also have access" (count only, no names) | ✓ | ✓ |
| Add existing account (any ORGANIZER/VIEWER, any allowed role) | ✓ | — |
| Add viewer by email (§4.4) | ✓ | ✓ |
| Remove a viewer | ✓ | ✓ |
| Remove an organizer / change a role | ✓ | — |

Activity entries `election.member_add/remove` appear on the election's Activity tab.

### 4.4 Organizer adds a viewer by email

1. The organizer types an email. `POST members/lookup {email}` returns one of:

| Response | When | UI |
|---|---|---|
| `new` | no account with that email | "No account yet. We'll invite them as a viewer of this election." [Invite] |
| `assignable` | VIEWER, not global, **zero** memberships | "Existing viewer account. Add them to this election?" [Add] |
| `already_here` | already a member of this election | "Already on this election." |
| `not_assignable` | any other case: ADMIN, ORGANIZER, global viewer, viewer assigned to another election | "This person can't be added from here. Ask an admin." (**D4**: no election name) |

2. `POST members/by-email {email}` repeats the same decision on the server, inside a transaction, so it doesn't trust the lookup:
   - `new`: create a VIEWER (`global = false`) with an invitation, add the membership, send the invite naming the election.
   - `assignable`: add the membership and send `sendElectionAccessGranted`.
   - Anything else: 409 with the matching message.
3. Both endpoints are rate-limited per user (`lib/rateLimit.ts`, e.g. 30/hour), and every outcome is logged.
4. Organizers never receive a user list or ids. Responses carry only the outcome; the member row comes back only after a successful add.

### 4.5 What each role sees

| | Dashboard | /elections | Archive | Users / Settings | New election |
|---|---|---|---|---|---|
| ADMIN | all | all | all | ✓ | ✓ |
| ORGANIZER, global | all | all | all | — | — (**change**) |
| ORGANIZER, member | assigned only; empty state "You haven't been added to any elections yet. Ask an admin." | assigned | assigned | — | — |
| VIEWER, global | — (redirect to /elections, as today) | as today | — | — | — |
| VIEWER, member | — | assigned ACTIVE/PENDING_REVIEW/COMPLETED; auto-opens if only one (as today) | — | — | — |
| VIEWER, unassigned | — | "No elections to view yet." | — | — | — |

---

## 5. Test plan

Fixtures on staging (temporary, named `claude_test_perm_*`, deleted after):
- Elections: A (ACTIVE, with votes), B (COMPLETED), C (DRAFT), D (archived COMPLETED).
- Users:
  - `admin`
  - `gorg`: ORGANIZER, global
  - `eorg`: ORGANIZER, member of A and C
  - `eview`: VIEWER, member of A and B
  - `uview`: VIEWER, no memberships
  - `gview`: VIEWER, global

### 5.1 Matrix (✓ allowed · ✗ refused · — not applicable)

| Action | admin | gorg | eorg | eview | uview |
|---|---|---|---|---|---|
| Dashboard lists A, B, C | ✓ | ✓ | A, C only | → /elections | → /elections |
| /elections lists | all | all | A, C | A, B | none |
| Status tab counts reflect only visible elections | ✓ | ✓ | ✓ | — | — |
| Archive lists D | ✓ | ✓ | ✗ (empty) | — | — |
| Scheduled banner / list shows C | ✓ | ✓ | ✓ | ✗ | ✗ |
| Create election (UI button / `POST /api/elections`) | ✓ | ✗ 403 | ✗ 403 | ✗ 403 | ✗ 403 |
| Edit A settings / ballot / voters | ✓ | ✓ | ✓ | ✗ (redirect to results; API 403) | 404 |
| Activate C, send reminder on A | ✓ | ✓ | ✓ | ✗ 403 | 404 |
| Live results A (page, `/results`, `/results/stream`) | tally | tally | tally | status + turnout only | 404 |
| Results B + all 6 exports | ✓ | ✓ | ✗ 404 | ✓ | 404 |
| Finalize / write-in review | ✓ | ✗ 403 | ✗ 403 | ✗ 403 | 404 |
| A Activity tab | ✓ | ✓ | ✓ | ✗ | 404 |
| A People tab: view | ✓ | ✓ | ✓ | ✗ | 404 |
| Add viewer to A by email: new address | ✓ | ✓ | ✓ | ✗ | 404 |
| Claim `uview` onto A | ✓ | ✓ | ✓ (then `uview` sees A) | ✗ | — |
| Claim `eview` onto C | ✓ (admin path) | not_assignable | not_assignable, message has no election name | — | — |
| Claim `gview` / an organizer / an admin | admin path only | not_assignable | not_assignable | — | — |
| Remove a viewer from A | ✓ | ✓ | ✓ | ✗ | — |
| Remove `eorg` from A | ✓ | ✗ | ✗ | ✗ | — |
| /users, /settings, `/api/users`, `/api/activity` | ✓ | ✗ | ✗ | ✗ | ✗ |
| Delete draft C | ✓ | ✓ | **D5** | ✗ | 404 |
| Delete image used by B (`DELETE /api/upload/image`) | ✓ | ✓ | ✗ | ✗ | ✗ |
| `gview` (separate row): sees A, B; live tally on A (**D1**); no edit | | | | | |

### 5.2 Direct URL and API attempts on an election the user isn't on

As `eorg` against B, and as `uview` against A:
- Every `/elections/{id}/…` page → 404 page.
- Every `/api/elections/{id}/…` route and method from §3.1 → 404 `{"error":"Not found"}`. Scripted by walking the route list, so the test fails if a route is missing.
- A made-up id → **the same** status and body as a real one they can't see.
- Nested ids: `eorg` calling `/api/elections/A/voters/{voterId of B}` → 404 (existing check).

### 5.3 Notifications

- Activate A → "now live" goes to the admin, `gorg`, `gview`, `eorg` and `eview`; **not** `uview`.
- Closing soon on A → the admin, `gorg` and `eorg` only.
- Checked in Mailpit by recipient. Only test messages are deleted afterwards.

### 5.4 Upgrade and backup

- Start the new image on a copy of the current staging DB. Every existing ORGANIZER/VIEWER has `global = true` and the same lists as before. A restart doesn't re-run the step. `db push` makes no further change.
- Full backup on v5, restore → memberships and `global` are preserved.
- Restore a v4 full backup made before the change → organizers and viewers are global.
- Restore a v4 elections-only backup → elections have no members, and the message is shown.
- Restore a v5 elections-only backup into a DB missing one member → that membership is skipped and counted.

### 5.5 Session freshness

- With `eorg` logged in, the admin removes them from A. The next request on A returns 404, with no re-login.
- With `gorg` logged in, the admin clears `global`. Lists shrink on the next load.

### 5.6 Automated

- The route-coverage unit test (§2.3).
- Unit tests for the effective-role resolver and `canSeeTally` (pure functions).
- tsc, lint (35 warnings, no new ones), `npm test`.

---

## 6. Risks and pushback

### Decisions needed

| # | Question | Recommendation |
|---|---|---|
| **D1** | The requirements say "viewers see results only after close" and also "global viewers behave as today". Today viewers see **live** results. | Global viewers keep live results (the upgrade promise wins). Only election viewers are limited. If you want the after-close rule for all viewers, the upgrade does change behaviour for existing viewers, and that should be announced. |
| **D2** | Before close, does an election viewer see turnout (X of Y voted)? | Yes: status, dates and turnout, no tallies. Turnout isn't a result, and boards ask for it. |
| **D3** | Today viewers don't see an election while it's PENDING_REVIEW (it disappears between close and finalize). | List it with "Results after write-in review". |
| **D4** | The requirement's refusal text names the other election ("already assigned to <election>"). That tells an organizer about an election they have no access to, which is the leak the 404 rule prevents. | Use "This person can't be added from here. Ask an admin." with no election name. The admin sees the detail. |
| **D5** | Election organizers can't create elections. Should they still be able to delete Drafts they're on (allowed for organizers today)? | No: deleting is admin-only for non-global organizers. Global organizers keep today's Draft delete. |
| **D6** | Ballot-reset and activation-cancelled notices go to admins only today, as oversight of an organizer's action. | Keep admin-only. They aren't the status notices the requirement lists. |
| **D7** | Membership role vs account role: the requirement has both. | Effective role = the lower of the two. Writes refuse membership role > account role. Demotion caps memberships. |
| **D8** | Can an organizer remove a viewer they didn't add? | Yes, any VIEWER on their election. Removal makes the viewer unassigned again, so another organizer can claim them. That's how the claim flow is meant to work. |

### Risks

| # | Risk | Mitigation |
|---|---|---|
| R1 | **Global organizers lose "create election"** ("only ADMIN creates" contradicts "global organizers behave as today"). The few accounts that create elections today need promoting to ADMIN, which also gives them user management. | Call it out in the release notes and list affected accounts before deploying (`role = ORGANIZER`). Alternative: a separate "can create" flag. Not recommended (scope creep). |
| R2 | A missed route leaks data. That's the main risk: there are 31 election-scoped API route files, 6 election pages, plus the lists. | The coverage unit test (§2.3), the scripted 404 sweep (§5.2), and one shared helper. |
| R3 | The 404 must not differ for "exists, no access" vs "doesn't exist". | The helper returns null for both and the wrapper sends one body. Pages call `notFound()` for both. No early `findUnique` before the check. |
| R4 | Email enumeration via the lookup: `new` vs `assignable` vs `not_assignable` reveals whether an address has an account. The requirement makes this inherent. | Organizers only (not viewers), rate-limited, every lookup logged. No role or election detail returned. |
| R5 | Image DELETE today lets any organizer delete any upload by filename. Filenames are UUIDs but visible on public ballots, so an organizer who is also a voter elsewhere could delete another election's photos, or the system logo. | Refuse files referenced by inaccessible elections or system settings (§3.2). This is a pre-existing upstream bug, so it gets a separate commit and an UPSTREAM-PRS entry. |
| R6 | `npm run dev` outside Docker skips the entrypoint backfill. | Documented. Affects dev databases only. A one-line SQL fix goes in DEPLOY.md. |
| R7 | Dashboard hero dismissal and hero colour are stored per election and shared by all users. Two organizers on an election override each other. Same as today. | Unchanged. Mentioned so it isn't mistaken for a permissions bug. |
| R8 | Archived elections stay hidden from viewers (no Archive nav), as today. A viewer loses access to results once an election is archived. | Unchanged. Could add an "Archived" section to the viewer list later. |
| R9 | Organizer-created viewer accounts accumulate. | Admins see them in /users with the "No elections" warning tone and can delete them. |
| R10 | Upstream divergence: this touches ~45 files, all of them auth paths. | Keep it on VEA. It's a large, opinionated change upstream may not want. R5 is the only upstream candidate. |

### Proposed commits (after approval)

1. Schema + entrypoint backfill + backup v5.
2. `lib/electionAccess.ts`, the `getSession` change, unit tests, the coverage test.
3. Apply the checks to every `[id]` API route and page.
4. Scope the lists (dashboard, elections, archive, scheduled) and make creation admin-only.
5. Per-election notification recipients.
6. Members API + People tab + organizer viewer flow.
7. Election-creation people step + user editor access.
8. `fix(upload)`: image DELETE scoped to accessible files (upstream candidate).
