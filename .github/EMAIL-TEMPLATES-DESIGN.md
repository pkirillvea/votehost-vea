# Editable email templates: design

Status: draft for review. No application code has been changed.

## The model

- **System Settings → Email templates** sets the wording of every voter-facing email, for all elections.
- Each election has an **Emails** tab, next to Ballot and Voters, where that election's wording can be changed.
- **Reset** puts a template back to the level below it.

For each template, the text is resolved in this order:

1. the election's override;
2. the system template;
3. the built-in default (today's wording in `lib/email.ts`).

Only the wording can be edited. Buttons, links, date boxes, receipt codes, results and security notices are drawn by code in fixed positions. Staff and account emails are out of scope and stay as they are.

---

## 1. Email inventory

`lib/email.ts` sends **25** distinct emails:

- 24 `build…Html` functions, not counting the shared `buildBallotReceiptEmailHtml` helper;
- `sendElectionAccessGranted`, which builds its HTML inline.

This is probably the "24" in the brief.

**10 of the 25 are voter-facing.** The brief mentions "the 7 templates". Seven is the number of voter emails that carry the election's header image: invitation, both reminders, results, recast request, deadline extended and link recovery. The other three are voter-facing too: receipt, ballot replaced and voting postponed. This design covers all 10 (see §7).

These elements appear in every email and are always locked:

- the brand logo row (election override, then system logo, then nothing);
- the "Powered by VoteHost" row;
- the outer layout.

### Voter-facing (10): these become templates

| # | Template key | Function | When it's sent | Locked structural elements |
|---|---|---|---|---|
| V1 | `invite` | `sendBallotInvitation(…, "invite")` | On activation (manual or auto-start), when voters are added or bulk-invited while active, and from the invite test buttons | Header image; "You're invited to vote" heading and title line; **Voting closes** box (if a close date is set); **Cast your ballot →** button; paste-link fallback; 🔒 "This link is unique to you and works once…" security line |
| V2 | `reminder_early` | `sendBallotInvitation(…, "reminder-early")` | Cron, `firstReminderDays` before close, to voters who haven't voted. Also used by the VEA "Send reminder now" button (`lib/manualReminder.ts`) | Header image; ⏰ "N days left" pill; "You haven't voted yet" heading; **Turnout so far** box; **Vote now →** button |
| V3 | `reminder_final` | `sendBallotInvitation(…, "reminder-final")` | Cron, 24 hours before close, to voters who haven't voted | Header image; ⏰ "Closing in 24 hours" pill; "Don't miss your chance to vote" heading; **Vote before it closes →** button; paste-link fallback; 🔒 "This link is unique to you…" line |
| V4 | `results` | `sendBallotInvitation(…, "results")` via `lib/sendElectionResultsEmail.ts` | When an election completes with "send results" on, from the **Email results** button, and from the results test send | Header image; "The results are in" heading; **Final turnout** box; one bar chart per contested race; **Uncontested** list. Comment questions are never included. |
| V5 | `ballot_reset` | `sendBallotResetNotices` | Organizer discards all votes and reopens the ballot (`reset-ballot`): sent to voters who had already voted | Header image; "Please recast your vote" heading; **Cast your vote →** button; 🔒 security line |
| V6 | `receipt` | `sendBallotReceipt` | Right after a ballot is cast (`/api/vote`) | "Your ballot receipt" heading; **Receipt code** box; **Verify my ballot →** button; privacy note (two variants, depending on whether ballot replacement is allowed) |
| V7 | `ballot_replaced` | `sendBallotReplacedNotice` | A voter replaces their ballot using a receipt code (`/api/vote`) | "Your ballot has been replaced" heading; **New receipt code** box; **Verify my ballot →** button; "If you did not do this…" and privacy note |
| V8 | `voting_postponed` | `sendActivationCancelledVoterNotices` | Organizer cancels an activation (`cancel-activation`) and chooses "Postpone and email voters": sent to voters already invited. Since Paul's review (2026-12-18) nothing is sent unless the organizer picks that button; the default is "Postpone without emailing" | "Voting postponed" heading. Nothing else is structural; this email has no header image. |
| V9 | `deadline_extended` | `sendElectionExtendedNoticeToUnvoted` | Close date moved later on an active election: sent to invited voters who haven't voted, each with a fresh link | Header image; "Voting deadline extended" heading; **New voting deadline** box; **Cast your ballot →** button; paste-link fallback; 🔒 security line |
| V10 | `ballot_recovery` | `sendBallotRecoveryLink` | A voter asks for a fresh link (`/api/voter/recover`) | Header image; "Your fresh ballot link" heading; **Voting deadline** box (if set); **Cast your ballot →** button; paste-link fallback; "Any previous ballot links … are now invalid … If you didn't request this, contact your election organizer" note; 🔒 security line |

### Staff and account (15): unchanged

| # | Function | Recipient | When it's sent | Structural elements |
|---|---|---|---|---|
| S1 | `sendAdminInvite` | New staff account | Account created (Users page, People tab, new election) | **Set up my account →** button, paste link, 7-day expiry note |
| S2 | `sendElectionAccessGranted` | Existing staff account | Added to an election on the People tab | **Open the election →** button |
| S3 | `sendPasswordResetLink` | Account owner | "Forgot password" request | **Reset my password →** button, paste link, expiry time |
| S4 | `sendPasswordChangedNotice` | Account owner | Password changed or reset | Change timestamp |
| S5 | `sendPasswordResetActivityToAdmins` | All admins | A reset is requested or completed (if enabled) | **View Users →** button |
| S6 | `sendBallotResetAdminNotice` | All admins | Ballot reset | Organizer, voter count, reason, **View Elections →** |
| S7 | `sendElectionClosingSoonStaffNotice` | Election staff | Cron, 24 hours before close | Close time, turnout line, **Open Dashboard →** |
| S8 | `sendElectionCompletedStaffNotice` | Election staff | Election completes (manual close, finalize, auto-complete) | Turnout line, **View Results →** |
| S9 | `sendElectionPendingReviewStaffNotice` | Election staff | Closes into write-in review | Turnout line, **Review write-ins →** |
| S10 | `sendElectionStartedStaffNotice` | Election staff | Activated (manual or auto) | **View Live Results →** |
| S11 | `sendDraftReminderStaffNotice` | Election staff | Cron, about 24 hours before a scheduled start while still a draft. Two wordings: auto-start on or off. | Start time, **Open Election →** |
| S12 | `sendFullTurnoutStaffNotice` | Election staff | Every invited voter has voted | Voter count, close time, **Open Election →** |
| S13 | `sendAutoActivateFailedStaffNotice` | Election staff | Auto-start refused (no races, no contested race, no voters, close date passed) | Reason with fix-it link, **Open Election →** |
| S14 | `sendActivationCancelledAdminNotice` | All admins | Activation cancelled | Organizer, notified count, **View Elections →** |
| S15 | `sendElectionExtendedStaffNotice` | Election staff | Close date extended | Old date struck through, new date, **Open Dashboard →** |

---

## 2. What is editable, and placeholders

### Editable fields

Each template has three editable fields at both levels:

- **Subject**: one line. Newlines are stripped and it can't be empty.
- **Intro**: plain text placed directly under the heading. It includes the greeting, so an organizer can drop "Hi …,".
- **Closing**: plain text placed after the structural elements, under the divider at the bottom.

Intro and closing are rendered with `plainTextToHtml`: a blank line starts a paragraph and a single newline becomes `<br>`. HTML is escaped and never accepted.

Headings and security or privacy notices stay locked; see §7 for why.

### Built-in defaults: today's wording, as plain text

| Template | Subject | Intro | Closing |
|---|---|---|---|
| `invite` | `You're invited to vote: {{election_title}}` | `Hi {{voter_name}},` | *(empty)* |
| `reminder_early` | `Reminder — you haven't voted yet: {{election_title}}` | `Hi {{voter_name}},` ⏎⏎ `Just a friendly reminder — the {{election_title}} is closing on {{closing_time}}. It only takes a few minutes.` | `Already voted? Ignore this — reminders stop automatically once your ballot is in.` |
| `reminder_final` | `Closing in 24 hours: {{election_title}}` | `Hi {{voter_name}},` ⏎⏎ `This is your last chance — the {{election_title}} closes on {{closing_time}}.` | *(empty)* |
| `results` | `Results: {{election_title}}` | `{{election_title}} has closed. Here's a summary of how everyone voted.` | `Thank you to everyone who participated.` |
| `ballot_reset` | `Important — please recast your vote for {{election_title}}` | `Hi {{voter_name}},` ⏎⏎ `The ballot for {{election_title}} was updated after you voted. Your previous vote was not counted. Please use the button below to open your ballot and vote again.` | *(empty)* |
| `receipt` | `Your ballot receipt — {{election_title}}` | `Hi {{voter_name}},` ⏎⏎ `Your vote in {{election_title}} has been recorded. Save the receipt code below to verify your ballot was counted.` | *(empty)* |
| `ballot_replaced` | `Your ballot has been replaced — {{election_title}}` | `Hi {{voter_name}},` ⏎⏎ `Your previous ballot for {{election_title}} has been replaced. Your new receipt code is below. Your old receipt code is no longer valid.` | *(empty)* |
| `voting_postponed` | `Voting postponed — {{election_title}}` | `Hi {{voter_name}},` ⏎⏎ `Voting on {{election_title}} has been postponed. You will receive a new invitation when voting reopens — please disregard your prior invitation until then.` | `No action is needed on your part. We apologize for the inconvenience.` |
| `deadline_extended` | `Voting deadline extended — {{election_title}}` | `Hi {{voter_name}},` ⏎⏎ `Good news — the deadline for {{election_title}} has been extended. You still have time to cast your ballot.` | *(empty)* |
| `ballot_recovery` | `Your ballot link for {{election_title}}` | `Hi {{voter_name}},` ⏎⏎ `You requested a fresh ballot link for {{election_title}}. Here it is.` | *(empty)* |

Where the closing is empty, today's emails show the 🔒 line alone, plus the election's footer text if one is set (see §3, migration). In receipt, replaced and postponed, an empty closing adds no row.

### Placeholders

The placeholder list is fixed and shown next to the editor. Clicking one inserts it at the cursor in whichever field last had focus. Syntax: `{{name}}`, lower-case and exact.

| Placeholder | Value | Templates |
|---|---|---|
| `{{voter_name}}` | Recipient's name | All except `results` |
| `{{election_title}}` | Election title | All |
| `{{closing_time}}` | Close date and time in the display time zone, formatted as today (`formatDateInTz`). For `deadline_extended` it's the new deadline. | `invite`, `reminder_early`, `reminder_final`, `deadline_extended`, `ballot_recovery` |
| `{{days_left}}` | "3 days" or "1 day" | `reminder_early` |
| `{{org_name}}` | Organization name from System Settings → Branding (falls back to "VoteHost") | All |

Notes on the list:

- `{{org_name}}` isn't used by any current voter-facing wording. It's included because the brief names it and it costs nothing.
- `{{days_left}}` is used today only in the locked pill. It's offered as a placeholder because the value is already computed.
- A placeholder that isn't valid for the template, or any other `{{…}}`, is left as literal text. It never causes an error, and the editor doesn't block saving.
- The editor shows a soft hint under the field: "`{{foo}}` isn't a placeholder; it will appear as written."
- If there's no close date, `{{closing_time}}` becomes "soon". Today's code switches whole phrases instead ("is closing soon", "closes in less than 24 hours"). The built-in text keeps those exact phrases (see §3). Only custom text gets "soon".
- Placeholder values are plain text. They're inserted before `plainTextToHtml`, so they're escaped once with everything else.
- In custom text, `{{election_title}}` and `{{closing_time}}` are bold in the body, with the same inline style the built-in wording uses (decided at review; see §8). Subjects are plain.

---

## 3. Data model and rendering

### Storage

**System templates** go in the existing `Setting` key/value table, one row per field that differs from the built-in:

```
email_template.<key>.subject
email_template.<key>.intro
email_template.<key>.closing
```

- A missing key means the built-in default applies.
- These rows are system configuration, so the existing full backup and full restore cover them with no change (see §5).
- At most 30 rows.

**Election overrides** go in a new table:

```prisma
model ElectionEmailTemplate {
  electionId  String
  key         String    // one of the 10 template keys
  subject     String?   // null = inherit from the system level
  intro       String?
  closing     String?
  updatedAt   DateTime  @updatedAt
  updatedById String?

  election Election @relation(fields: [electionId], references: [id], onDelete: Cascade)

  @@id([electionId, key])
}
```

Inheritance is per field. An election that changes only the subject still picks up later system edits to the intro and closing.

`""` means "deliberately empty", which is allowed for intro and closing. `null` means "inherit".

### Normalization when saving

This keeps "Customized" honest. Before storing, each field is compared with the value it would inherit from the level below, after converting line endings to LF and trimming trailing whitespace:

- If it's equal, the field is stored as `null` (election) or the key is deleted (system).
- A row whose three fields are all `null` is deleted.

So:

- **Customized** means a stored value exists at that level.
- **Reset** means deleting the row, or the template's three system keys.

### Resolution

New module: `lib/emailTemplates.ts`.

```ts
export type TemplateKey =
  | "invite" | "reminder_early" | "reminder_final" | "results" | "ballot_reset"
  | "receipt" | "ballot_replaced" | "voting_postponed" | "deadline_extended" | "ballot_recovery"

type Field = { text: string; source: "election" | "system" | "builtin" }

export async function resolveEmailTemplate(
  electionId: string | null,
  key: TemplateKey,
): Promise<{ subject: Field; intro: Field; closing: Field }>
```

- It makes two small queries: `setting.findMany` on the three keys, and `electionEmailTemplate.findUnique`.
- It is called **at send time**, once per email, so an edit applies to the next email sent, with no snapshot.
- A bulk invite of 1,000 voters therefore makes about 2,000 indexed lookups, each well under a millisecond. The SMTP or Resend round trip dominates.
- An edit made during a running blast applies to the recipients not yet sent. That follows from "no snapshotting" and seems right.

`BUILTIN` in the same module holds the default table above. The module also provides `fillPlaceholders(text, values)`: it replaces only the placeholders valid for that template and leaves everything else literal.

### How the builders change (minimal diffs)

Each of the 10 builders gets one extra argument, `t: RenderedText`:

```ts
type RenderedText = {
  introHtml: string | null    // null → builtin; render today's literal markup unchanged
  closingHtml: string | null  // null → builtin
}
```

In each builder, the intro literal becomes `${t.introHtml ?? `…today's literal…`}`, and the same for closing.

- When a field comes from the built-in default, the existing literal runs exactly as now, including the bold title and date and the "soon" phrases.
- **An untouched install therefore sends byte-identical HTML.** The built-in plain-text table above is what the editor shows and what Reset restores to. It is never rendered when nothing is customized.

Subjects work the same way:

- If the subject comes from the built-in, the existing subject expression runs (`buildSubject` and the per-function template strings).
- Otherwise the custom subject runs through `fillPlaceholders`.

What changes in the existing code:

- **V1–V4** (`sendBallotInvitation`): resolves the template using `payload.electionId`, or `null` for the System Settings test send. `buildSubject` and `buildHtml` receive the result.
  - `Payload.emailSubject`, `emailMessage` and `emailFooter` stop being read. The invite's custom-message row and the `footerRow(emailFooter)` argument are removed.
  - Their values now live in the election override (see Migration).
  - Callers keep passing them for one release, unused, so the diff is limited to `lib/email.ts`. They're removed together with the columns.
- **V5** (`sendBallotResetNotices`): `BallotResetElection` gains `id`, because one caller has to pass it.
- **V6 and V7**: already have `electionId`. Their `intro` string in `BallotReceiptEmailParams` becomes the resolved intro HTML. A non-empty closing is appended after `<br><br>` in the privacy-note cell, not as a new row (see §8).
- **V8** (`sendActivationCancelledVoterNotices`): gains an `electionId` parameter (one caller).
- **V9 and V10**: already load the election. Each one stops reading `emailFooter`.
- The 15 staff and account emails are untouched.

`footerRow()` keeps the locked 🔒 line. The closing goes where `emailFooter` goes today, after `<br><br>`. For the reminder and results emails the closing replaces the existing literal sentence.

### Migration of the existing Settings fields

Today's per-election fields affect more than the invitation:

| Field | Used in today |
|---|---|
| `emailSubject` | Invite subject, and prefixed in both reminder subjects ("Reminder: …", "Closing in 24 hours: …") |
| `emailMessage` | Invite only |
| `emailFooter` | Invite, both reminders, recast request, deadline extended, link recovery (6 emails) |

Copying them into the invitation override alone would drop a set footer from five other emails and change the reminder subjects. The migration therefore writes overrides for every template the old values reached. It only writes a field when the old column is non-empty:

| Template | subject | intro | closing |
|---|---|---|---|
| `invite` | `S` | `Hi {{voter_name}},` ⏎⏎ `M` | `F` |
| `reminder_early` | `Reminder: S` | — | `Already voted? Ignore this — reminders stop automatically once your ballot is in.` ⏎⏎ `F` |
| `reminder_final` | `Closing in 24 hours: S` | — | `F` |
| `ballot_reset`, `deadline_extended`, `ballot_recovery` | — | — | `F` |

`S`, `M` and `F` are the old subject, message and footer.

How and when it runs:

- **When:** once, at server start. It's a function in `lib/emailTemplates/legacy.ts`, called from `instrumentation.ts` `register()`.
  - This departs from the entrypoint convention on purpose: the new table must exist (after `db push`), and it also runs under `npm run dev`.
  - It is guarded by a `Setting` marker, `migration.email_templates_v1`. The marker matters because otherwise an organizer's later Reset would be undone by a rerun.
  - The writes and the marker are committed in one transaction.
- **The same mapping function** is used by restore for older archives (§5). There is one implementation.
- **The old columns stay for one release.** Nothing writes them after the change: the Settings form drops the fields and `lib/validations.ts` drops the keys, which zod strips. Nothing reads them either.
  - Rolling back to the previous release therefore still finds the original values.
  - In the release after that, the columns are dropped, along with the unused `Payload` fields.
- **Migrated elections look the same, but their HTML isn't byte-identical.** For example, the invite's custom message used to sit in its own table row and now sits in the intro row; the spacing differs by a few pixels. Elections with none of the three fields set are byte-identical.

---

## 4. UI

### System Settings → Email templates (admins only)

It's a new tab after **Email**: General · Branding · Email · **Email templates** · Security · Activity.

The tab lists the 10 templates in four groups:

- Invitations and reminders: invite, early reminder, final reminder, deadline extended, link recovery
- Results
- Receipts: receipt, ballot replaced
- Notices: recast request, voting postponed

Each row shows:

- the name;
- a one-line "Sent when…" (from §1);
- a **Customized** badge, if any field is stored at system level.

Clicking a row opens the editor (below), in place, with a back link.

### Election → Emails tab

The new tab order is: Settings · Ballot · Voters · **Emails** · People · Results · Activity.

- **Who sees it:** the page uses `requireElectionPageAccess(id, "ORGANIZER")`. Viewers never see `ElectionTabs` (they only get the results page), so the tab needs no role prop. The coverage test then checks the new page and routes.
- **The list:** the same 10 rows as the system tab. The badge means "differs from the system wording".
- **A note above the list:** "Changes apply to emails sent from now on." If the election is active, it adds: "Emails already sent aren't changed."

### Editor (the same component at both levels)

```
┌───────────────────────────────────────────────┬──────────────────────────────┐
│ ← All templates     Invitation   [Customized] │  Preview          [Desktop ▾]│
│ Sent when voting opens, or when a voter is    │ ┌──────────────────────────┐ │
│ added to an active election.                  │ │  (iframe: real HTML,     │ │
│                                               │ │   sample data)           │ │
│ Subject  [You're invited to vote: {{elec…  ]  │ │                          │ │
│ Intro    ┌──────────────────────────────┐     │ └──────────────────────────┘ │
│          │Hi {{voter_name}},            │     │ Subject: You're invited to … │
│          └──────────────────────────────┘     │                              │
│ Closing  ┌──────────────────────────────┐     │ [Send test to me]            │
│          └──────────────────────────────┘     │                              │
│ Plain text. Blank line starts a paragraph.    │                              │
│                                               │                              │
│ Insert:  (Voter name) (Election title)        │                              │
│          (Closing time) (Organization name)   │                              │
│                                               │                              │
│ Fixed in this email: Voting closes box ·      │                              │
│ Cast your ballot button · link · security note│                              │
│                                               │                              │
│ [Save]   [Reset]                              │                              │
└───────────────────────────────────────────────┴──────────────────────────────┘
```

On a phone the two columns stack, with the preview below the editor.

- **Fields:**
  - They show the effective text, so an inherited value is prefilled.
  - Under an inherited field, a muted line says "From the system template" (election level) or "Built-in wording" (system level).
  - Editing a field and saving stores an override for that field only.
- **Placeholder chips:**
  - Only the placeholders valid for the template are shown.
  - Clicking one inserts it at the cursor of the field that last had focus, defaulting to Intro.
  - Hovering a chip shows the sample value.
- **Preview:**
  - `POST /api/email-templates/preview` takes `{ electionId?, key, subject, intro, closing }` with the unsaved text and returns `{ subject, html }`.
  - It's rendered server-side by the real builders, with sample data. Requests are debounced by 400 ms.
  - At election level it uses the election's real title, header image, brand logo and close date.
  - The client-side approximation `buildPreviewHtml` in `ElectionForm.tsx` and its oklch styles go away.
  - **Sample data:**
    - voter "Alex Example";
    - close date 7 days ahead;
    - receipt code `ABCD-EFGH-JKLM`;
    - for results, two contested races and one uncontested race with made-up counts;
    - at election level, the election's real races, so long names can be checked.
- **Send test to me:**
  - It sends the **unsaved** text, as preview data, to the signed-in user's own address (`session.email`). There's no free-form recipient.
  - The subject is prefixed `[Test] `.
  - It's rate-limited to 10 an hour per user, the same pattern as `invite/test`.
  - Nothing has to be previewed or tested before saving.
- **Save:** disabled until something changes. A guard warns about unsaved changes when leaving the page.
- **Reset:**
  - On a system template it has the tooltip "Restore the built-in wording". It's shown only when the template is customized.
  - On an election template it has the tooltip "Use the system-wide wording for this election".
  - It always asks for confirmation ("Reset the Invitation wording?").
- **Customized badge:** shown when any field is stored at this level (see §3, normalization).

### Election Settings form

In the **Email customization** card:

- **Removed:** Subject line, Intro message, Footer text, **Preview email** and the test-email button. The preview and test move to the Emails tab.
- **Kept:** Header image and Brand logo. These are images, not wording, and the brand logo also appears on ballot pages.
- **Added** under the card title: a line linking to the **Emails tab →** (`/elections/<id>/emails`). Before the election exists, it says the wording can be changed on the Emails tab after creating it.
- The card is renamed **Email images**.

### APIs (all CSRF-checked)

| Route | Gate |
|---|---|
| `GET/PUT/DELETE /api/settings/email-templates/[key]` | `requireRole("ADMIN")`. DELETE is Reset. |
| `GET/PUT/DELETE /api/elections/[id]/email-templates/[key]` | `requireElectionAccess(id, "ORGANIZER")`, which covers admins, global organizers and member organizers. Viewers get 403; anyone without access to the election gets 404, as on every election route. PUT and DELETE return 409 once the election is archived. |
| `POST …/email-templates/[key]/preview` and `…/[key]/test`, under both prefixes above | Same gate as their prefix. (Built per level rather than as one shared route with an `electionId` field, so the election routes fall under the coverage test.) |
| `GET /api/settings/email-templates`, `GET /api/elections/[id]/email-templates` | The list with a `customized` flag per template. |

Validation (zod):

- `key` must be in the list;
- subject: 1–200 characters, newlines stripped;
- intro and closing: up to 5,000 characters each.

### Activity log

There are four new actions, each added to `ActivityAction` and `activityLabels`:

| Action | Label | Category | Metadata |
|---|---|---|---|
| `settings.email_template_update` | "Email template updated" | settings | `{ template, templateLabel, fields: ["subject", …] }` |
| `settings.email_template_reset` | "Email template reset" | settings | `{ template, templateLabel, fields }` |
| `election.email_template_update` | "Election email text updated" | settings | `{ template, templateLabel, fields }`, with `electionId` set, so it shows on the election's Activity tab |
| `election.email_template_reset` | "Election email text reset" | settings | `{ template, templateLabel, fields }` |

(The category column is the Activity filter group: lifecycle, email or settings. Election member changes are in settings too.) Nothing is logged when a save or reset changes nothing.

The actor is recorded as usual. The text itself isn't logged: it can be long, and the current values are one click away.

---

## 5. Backup and restore

- **System templates** live in `Setting`. They are already in full backups and replaced on full restore, so there's no change. Elections-only backups don't include them, which matches how they treat every other system setting.
- **Election overrides** go into `dumpData` for **both** backup types, because they belong to elections.
  - They're added to `BackupData` and `BackupCounts`.
  - On restore they're inserted after elections.
  - They're deleted implicitly by `election.deleteMany()` (cascade).
- **The schema version goes from 5 to 6.** `SUPPORTED_SCHEMA_VERSIONS` gains `"6"`, with a comment line in `format.ts`.
- **Restoring an older archive (versions 1–5):**
  - The archive's election rows still carry `emailSubject`, `emailMessage` and `emailFooter`.
  - The restore runs the §3 mapping over those **archive rows**, not over the database columns. It inserts the overrides in the same transaction.
  - Because it reads the archive, this keeps working after the columns are dropped.
  - The restore result reports the count as `emailTemplatesMigrated`.
- **Archives created after the columns are dropped (version 7):** old keys in older archives' election rows must be stripped before `createMany`, in the same way `format.ts` already maps `WRITE_IN` to `COMMENT`. This is noted for the follow-up release.

---

## 6. Test plan

### Unit tests (`npm test`, tsx)

1. **Golden HTML.** Before any rendering change, commit fixtures produced by today's `lib/email.ts` for all 10 voter emails, with fixed inputs (time zone, close date, branding, `NEXTAUTH_URL`). Include the conditional variants:
   - no close date;
   - the reminder without turnout;
   - the receipt with and without replacement allowed.

   After the change, rendering with no customization must match **byte for byte**, subjects included. This is the "untouched install" guarantee.
2. **Resolution order:**
   - election field over system field over built-in, per field;
   - `""` versus `null`;
   - an override row with only a subject still inherits the system intro.
3. **Normalization:**
   - saving text equal to the level below stores nothing;
   - CRLF and trailing spaces are ignored.
4. **Placeholders:**
   - each placeholder is filled;
   - invalid and unknown placeholders stay literal;
   - values containing `<&">` are escaped exactly once;
   - `{{closing_time}}` without a close date becomes "soon".
5. **Legacy mapping:** the six cases are subject only, message only, footer only, all three, none, and whitespace-only. Check the resulting overrides against the §3 table.
6. **Rules:** an `electionEmailTemplateAccess` rule table for ADMIN, global organizer, member organizer, non-member organizer, and viewer (global and member). This follows the pattern of `lib/electionAccessRules.ts`.
7. **Route coverage:** the existing coverage test passes with the new election routes and page.

### On staging (temporary test admin and elections, Mailpit, deleted afterwards)

8. **Untouched install:**
   - Before the change, trigger each of the 10 emails from a build of vea/main and save the raw HTML from Mailpit.
   - Repeat on the branch build.
   - Diff after removing per-send values (magic-link tokens, receipt codes, Message-ID). The diff must be empty.
9. **System edit reaches every election:**
   - Change the system `reminder_early` intro.
   - Send a manual reminder on two elections without overrides. Both get the new text.
   - An election with a reminder override keeps its own text.
10. **The election override wins:**
    - Override the invite subject on one election.
    - Invite a voter there and on another election. Only the first gets the custom subject.
11. **Reset at each level:**
    - Election Reset makes the election follow the current system wording, and the badge goes.
    - System Reset restores the built-in wording. The HTML is byte-identical to test 8 again.
    - Both appear in the Activity log with actor, template and election.
12. **Migration:**
    - On a vea/main database, create elections with subject only, footer only, and all three fields.
    - Start the branch build.
    - The overrides match the §3 table, the marker is set, and the old columns are unchanged.
    - Restart. Nothing is written again.
    - Reset one migrated template, then restart. It stays reset.
    - Restore a version 5 archive, which runs the same mapping.
13. **Permissions:**
    - As admin: both levels.
    - As a global organizer: election level only; System Settings is not reachable.
    - As a member organizer: own elections only. Another election's routes return 403.
    - As a viewer: no Emails tab, and the page and APIs return 403 or redirect.
14. **Preview and test send:**
    - The preview shows unsaved text.
    - Test send arrives at the signed-in user's own address with `[Test]` in the subject, and is rate-limited.
15. **Browser checks:**
    - The editor at desktop and at 390 px.
    - Chip insertion at the cursor.
    - The unsaved-changes guard.
    - The Settings form links to the **Emails tab →** and no longer shows the old fields.

Checks before each commit, as usual: `prisma generate`, `tsc`, `lint` (34 warnings, none new), `npm test`.

---

## 7. Simplifications and push-back

### Things I'd push back on or ask you to decide

1. **"Each of the 7 templates": I'd do all 10 voter emails.**
   - Receipt, ballot replaced and voting postponed are voter-facing.
   - Leaving them out would mean an organizer who changes the invitation's tone still sends three emails in the default voice.
   - Each costs one `RenderedText` argument.
   - If you'd rather start with 7, the three extras can be added later without changing the model.
2. **Headings stay locked**, as the brief says.
   - The heading is the most visible line, and it's the first thing people will ask to change ("You're invited to vote" → "Annual meeting: cast your vote").
   - Adding it later is one more field and leaves the model the same.
   - I'd leave it out now and see whether anyone asks.
3. **Security and privacy notices are locked, and I'd keep them that way.** These are:
   - the 🔒 lines;
   - the receipt privacy note, whose wording was deliberately fixed in 56a56dc;
   - "If you didn't request this, contact your election organizer".

   They protect voters, and an intro that seems to contradict them is still better than one that silently drops them. Everything else that is plain wording ("Already voted? Ignore this…", "Thank you to everyone who participated.") is editable closing text.
4. **Emails become editable after voting starts. This reverses today's lock, so please confirm.**
   - Today, the subject, message and footer are locked once the first vote is cast (`VOTING_STARTED_ALLOWED_KEYS`) and after completion.
   - "Render at send time, no snapshotting" only matters if editing stays open. The results email and receipts are sent late in an election, so a lock would block the edits people actually need, such as fixing a typo before results go out.
   - **Proposal:** election templates are editable in every status except archived. The Emails tab warns that changes apply to emails sent from now on, and every save is logged.
   - The alternative is to keep the old lock, with results and receipt as exceptions, which is harder to explain.
5. **"Replaced by the invitation template" isn't enough for the migration.**
   - The footer reaches six emails today, and the subject reaches both reminders.
   - §3 migrates them into each affected template, so existing elections keep sending what they send now.
6. **"Byte-identical" holds for untouched templates only.**
   - Byte-identical: elections with no custom subject, message or footer. Also any template saved back to the built-in wording.
   - Visually identical but not byte-identical: migrated elections (a few pixels of spacing) and anything customized.
   - (Bold was then requested at review and is implemented; see §8.)
7. **`{{org_name}}` isn't in today's voter wording.** I've included it because the brief lists it. Drop it if you meant only what the defaults use.
8. **Where the migration runs.**
   - Running it from `instrumentation.ts` instead of `docker-entrypoint.sh` breaks the documented convention. If you prefer the entrypoint, it becomes a post-`db push` SQL step, and restore needs its own TypeScript copy of the mapping.
   - I'd keep a single implementation, and add a line to CLAUDE.md about the new place.

### Possible simplifications

- **Two fields instead of three:** drop the subject and edit intro and closing only. I wouldn't: the subject is what the current Settings form exposes most, and the migration needs it.
- **No "Send test to me":** the preview renders the same HTML. The test send is only worth having for checking how a mail client renders it. It's small, so I'd keep it.
- **Whole-template overrides instead of per field:** simpler storage, but a system intro edit would then stop reaching an election that changed only its subject. Per field costs three nullable columns. I'd keep per field.

### Found while reading (not part of this change)

- **The results email escapes the election title twice.** `buildResultsHtml` does `const title = escapeHtml(p.electionTitle)` and later `${escapeHtml(title)}`, so "A & B" arrives as "A &amp;amp; B" and shows as "A &amp; B". Upstream has the same code. It should be an upstream-fix commit with an `UPSTREAM-PRS.md` entry. The template change fixes it for customized text anyway, because the title then goes through `fillPlaceholders`.
- **The receipt code box uses `oklch(0.85 0.05 255)` for its border** (`buildBallotReceiptEmailHtml`), against the hex-only rule for emails. Clients that don't support oklch drop the border. It's a one-line fix with a hex value; it's also an upstream candidate.

---

## 8. As built: decisions at review and differences from the above

Decisions from the review of this document:

1. Election wording is editable in every status except archived, the invitation included. The Emails tab says that changes apply to emails sent from now on, plus "Emails already sent aren't changed." once voting has started. Each save that changes something is logged.
2. Headings and security notices stay locked.
3. `{{org_name}}` stays.
4. The migration runs from `instrumentation.ts`; CLAUDE.md says where one-off data migrations go.
5. All 10 voter emails are templates.
6. **Bold placeholders.** In customized intro and closing text, `{{election_title}}` and `{{closing_time}}` render as `<strong style="color:#1d2338;">`, as the built-in wording does. The review wrote `{{closes_at}}`; the placeholder is `{{closing_time}}`, as in §2. Renaming it is a one-line change in `lib/emailTemplates.ts` (plus the built-in texts) if wanted.
7. The two bugs from "Found while reading" are fixed in their own commits and listed in `UPSTREAM-PRS.md` (items 10 and 11).

Where the build differs from §3–§4:

- **Rendering.** Builders get a `Wording` (subject, intro HTML, closing HTML; `null` = built-in) from `voterWording()`. Text that equals the built-in wording renders as the built-in wherever it is stored, so saving the default back is byte-identical.
- **Invitation intro.** The built-in intro is "Hi {{voter_name}}," then the body. The first paragraph goes in the greeting slot and the rest in the old custom-message row, so a migrated invitation is byte-identical to today's.
- **Receipt and ballot replaced:** the closing is appended after `<br><br>` in the privacy-note cell, like the footer elsewhere, not in a new row.
- **Emptied closings** drop their row in the first reminder, results and voting postponed emails.
- **First reminder, migrated:** the footer now sits in its own paragraph after "Already voted?…" instead of after `<br><br>`. It looks the same; it is the only migrated email that is not byte-identical.
- **Payload.** `sendBallotInvitation` resolves wording from `payload.templateElectionId` (the election id, also set on test sends). The old `emailSubject`/`emailMessage`/`emailFooter` payload fields are unused and marked deprecated; the columns stay until a later cleanup.
- **Removed components.** `EmailPreviewDialog` and `ElectionTestEmailButton` had no other users. The old `POST /api/elections/[id]/invite/test` route still exists and now sends the template wording; nothing in the UI calls it.
- **Commit order:** design doc; golden recordings of today's emails; the two bug fixes; keys, built-in wording, storage and resolution; startup migration and backup; recordings of migrated elections; one commit per template (invitation, reminders, results, receipt and replaced, recast, postponed, extended, fresh link); API; UI.

## Changes after Paul's staging review (2026-12-18)

- **Sender in the preview:** the editor's preview header reads "Sent from: <name> <address>", from the global email settings, fetched with every preview and again when the window regains focus.
- **Subject:** set larger, under a "Subject" label, so it reads as the preview of the Subject box.
- **Postponing:** Cancel Activation no longer emails invited voters automatically. The first dialog shows the election's "voting postponed" email and the number of invited voters, with "Postpone and email voters" and "Postpone without emailing" (focused by default). The route requires `notifyVoters` with no default; the activity entry records the choice and the admin notice says whether voters were emailed.
