/**
 * Byte-for-byte check of the voter-facing emails (subject + HTML).
 *
 * Runs the real exported send functions from lib/email.ts with a fake database
 * and a captured nodemailer transport, then compares each message with the
 * recorded copy in lib/__golden__/email/. An email whose wording has not been
 * customized must render exactly as it did before editable templates existed.
 *
 * Run:     npx tsx lib/emailGolden.test.ts
 * Record:  UPDATE_GOLDEN=1 npx tsx lib/emailGolden.test.ts   (only for an intended change)
 */
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import nodemailer from "nodemailer"

process.env.NEXTAUTH_URL = "https://vote.example.org"
delete process.env.EMAIL_DRY_RUN

const GOLDEN_DIR = path.join(__dirname, "__golden__", "email")
const UPDATE = process.env.UPDATE_GOLDEN === "1"

// ─── Fake database ─────────────────────────────────────────────────────────────
// Only what the voter-email paths read. Anything else returns an empty result.

type Row = Record<string, unknown>
const state: {
  settings: Record<string, string>
  election: Row | null
  voters: Row[]
  electionEmailTemplates: Row[]
} = { settings: {}, election: null, voters: [], electionEmailTemplates: [] }

function settingWhere(where: { key?: string | { in?: string[] } } | undefined): string[] {
  const k = where?.key
  if (typeof k === "string") return [k]
  if (k && Array.isArray(k.in)) return k.in
  return Object.keys(state.settings)
}

// Loose query args: the fake only reads the few fields the email paths pass.
type Args = { where?: { key?: string | { in?: string[] }; electionId?: string; electionId_key?: { electionId: string; key: string } } }

function model(name: string): Record<string, (args?: Args) => Promise<unknown>> {
  if (name === "setting") {
    return {
      findMany: async (a) => settingWhere(a?.where)
        .filter((k) => k in state.settings)
        .map((k) => ({ key: k, value: state.settings[k], updatedAt: new Date(0) })),
      findUnique: async (a) => {
        const k = a?.where?.key
        if (typeof k !== "string") return null
        return k in state.settings ? { key: k, value: state.settings[k], updatedAt: new Date(0) } : null
      },
    }
  }
  if (name === "election") return { findUnique: async () => state.election }
  if (name === "voter") return { findMany: async () => state.voters }
  if (name === "electionEmailTemplate") {
    return {
      findUnique: async (a) => {
        const id = a?.where?.electionId_key
        return state.electionEmailTemplates.find((r) => r.electionId === id?.electionId && r.key === id?.key) ?? null
      },
      findMany: async (a) => state.electionEmailTemplates.filter((r) => !a?.where?.electionId || r.electionId === a.where.electionId),
    }
  }
  return new Proxy({}, {
    get: (_t, method: string) => async () => (method === "findMany" ? [] : method === "count" ? 0 : null),
  }) as Record<string, () => Promise<unknown>>
}

const fakeDb: Record<string, unknown> = new Proxy({}, {
  get: (_t, prop: string) => {
    if (prop === "$transaction") return async (fn: (tx: unknown) => unknown) => fn(fakeDb)
    if (prop === "then") return undefined
    return model(prop)
  },
})
;(globalThis as unknown as { prisma: unknown }).prisma = fakeDb

// ─── Captured transport ───────────────────────────────────────────────────────

type Sent = { to: string; subject: string; html: string }
const sent: Sent[] = []
;(nodemailer as unknown as { createTransport: unknown }).createTransport = () => ({
  sendMail: async (m: Sent) => { sent.push({ to: m.to, subject: m.subject, html: m.html }) },
})

// Fresh links minted at send time (deadline extended) are random; mask the token.
const normalize = (s: string) =>
  s.replace(/\/vote\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "/vote/<token>")

// ─── Fixtures ─────────────────────────────────────────────────────────────────

const BASE_SETTINGS: Record<string, string> = {
  email_provider: "smtp",
  smtp_host: "mail.invalid",
  smtp_port: "25",
  email_from_address: "elections@example.org",
  email_from_name: "Elections",
  display_time_zone: "America/New_York",
  org_name: "Riverside Tenants' Association",
}
const LOGO_SETTINGS = { ...BASE_SETTINGS, brand_logo_url: "/api/files/system-logo.png" }

const PLAIN_TITLE = "Annual General Meeting 2027"
const TRICKY_TITLE = `Board & "Officers" <2027>`
const TRICKY_NAME = "Seán O'Brien"
const ENDS = "2027-03-14T21:30:00.000Z"

type Legacy = { emailSubject?: string | null; emailMessage?: string | null; emailFooter?: string | null }
type Case = {
  name: string
  settings?: Record<string, string>
  /**
   * An election using the old Settings-form fields. They're passed in the payload
   * (read by the code before editable templates) and also seeded as the overrides
   * the upgrade makes from them (read by the code after), so one recording shows
   * how a migrated election's email changed.
   */
  legacy?: Legacy
  /** Election e1's overrides (customized wording). */
  overrides?: Array<{ key: string; subject?: string; intro?: string; closing?: string }>
  /** System templates, as Setting rows email_template.<key>.<field>. */
  system?: Record<string, string>
  setup?: () => void
  run: (m: typeof import("./email")) => Promise<unknown>
}

const results = {
  totalVoters: 120,
  votedCount: 87,
  turnoutPct: 73,
  questions: [
    {
      questionText: "Chair",
      type: "SINGLE_CHOICE" as const,
      options: [
        { optionText: "Ana Ruiz", count: 50, pct: 57, winner: true },
        { optionText: "Ben <Lee>", count: 37, pct: 43, winner: false },
      ],
    },
    { questionText: "Comments", type: "COMMENT" as const },
    {
      questionText: "Treasurer & Secretary",
      type: "MULTIPLE_CHOICE" as const,
      options: [
        { optionText: "Kim", count: 60, pct: 69, winner: true },
        { optionText: "Lou", count: 55, pct: 63, winner: true },
        { optionText: "Max", count: 20, pct: 23, winner: false },
      ],
    },
    { questionText: "Auditor", type: "UNCONTESTED" as const, candidate: "Pat O'Neil" },
  ],
}

const invitePayload = {
  voterName: TRICKY_NAME,
  voterEmail: "voter@example.org",
  electionTitle: TRICKY_TITLE,
  magicLink: "https://vote.example.org/vote/fixed-token",
  emailLogoUrl: "/api/files/header.png",
  brandLogoUrl: "/api/files/election-logo.png",
  endsAt: ENDS,
  voterId: "v1",
  electionId: "e1",
}

const LEGACY: Legacy = {
  emailSubject: "AGM & elections 2027",
  emailMessage: "Please vote before the meeting.\nThe agenda is on our website.\n\nThank you!",
  emailFooter: "Questions? Write to secretary@example.org\nRiverside Tenants' Association",
}

// Customized wording: placeholders (valid, invalid for the template, unknown),
// bold title and closing time, escaping, several paragraphs.
const CUSTOM = {
  subject: "{{org_name}}: vote in {{election_title}} by {{closing_time}} {{nope}}",
  intro: "Dear {{voter_name}},\n\nThe {{election_title}} is open until {{closing_time}}.\nIt takes <5 minutes & is private.\n\nSee you there.",
  closing: "Sent by {{org_name}}. Ask {{unknown}} for help.",
}

const CASES: Case[] = [
  { name: "invite", settings: LOGO_SETTINGS, run: (m) => m.sendBallotInvitation(invitePayload, "invite") },
  {
    name: "invite-no-close",
    run: (m) => m.sendBallotInvitation({ voterName: "Alex", voterEmail: "a@example.org", electionTitle: PLAIN_TITLE, magicLink: "https://vote.example.org/vote/t", electionId: "e1" }, "invite"),
  },
  { name: "reminder-early", run: (m) => m.sendBallotInvitation({ ...invitePayload, daysLeft: 3, votedCount: 41, totalVoters: 120 }, "reminder-early") },
  { name: "reminder-early-1-day", run: (m) => m.sendBallotInvitation({ ...invitePayload, electionTitle: PLAIN_TITLE, daysLeft: 1, votedCount: 0, totalVoters: 5 }, "reminder-early") },
  {
    name: "reminder-early-no-close",
    run: (m) => m.sendBallotInvitation({ ...invitePayload, endsAt: null, daysLeft: null, votedCount: null, totalVoters: null, emailLogoUrl: null }, "reminder-early"),
  },
  { name: "reminder-final", run: (m) => m.sendBallotInvitation(invitePayload, "reminder-final") },
  { name: "reminder-final-no-close", run: (m) => m.sendBallotInvitation({ ...invitePayload, endsAt: null }, "reminder-final") },
  { name: "results", settings: LOGO_SETTINGS, run: (m) => m.sendBallotInvitation({ ...invitePayload, results }, "results") },
  { name: "results-plain-title", run: (m) => m.sendBallotInvitation({ ...invitePayload, electionTitle: PLAIN_TITLE, emailLogoUrl: null, results: { ...results, questions: results.questions.slice(0, 1) } }, "results") },
  {
    name: "ballot-reset",
    run: (m) => m.sendBallotResetNotices(
      [{ name: TRICKY_NAME, email: "voter@example.org", magicLink: "https://vote.example.org/vote/fixed-token" }],
      { id: "e1", title: TRICKY_TITLE, emailLogoUrl: "/api/files/header.png", brandLogoUrl: null },
    ),
  },
  {
    name: "receipt-replaceable",
    setup: () => { state.election = { brandLogoUrl: "/api/files/election-logo.png" } },
    run: (m) => m.sendBallotReceipt({ voterName: TRICKY_NAME, voterEmail: "voter@example.org", electionTitle: TRICKY_TITLE, receiptCode: "ABCD-EFGH-JKLM", electionId: "e1", allowBallotReplacement: true }),
  },
  {
    name: "receipt-final",
    setup: () => { state.election = { brandLogoUrl: null } },
    run: (m) => m.sendBallotReceipt({ voterName: "Alex", voterEmail: "a@example.org", electionTitle: PLAIN_TITLE, receiptCode: "ABCD-EFGH-JKLM", electionId: "e1" }),
  },
  {
    name: "ballot-replaced",
    setup: () => { state.election = { brandLogoUrl: null } },
    run: (m) => m.sendBallotReplacedNotice({ voterName: TRICKY_NAME, voterEmail: "voter@example.org", electionTitle: TRICKY_TITLE, receiptCode: "NEW1-CODE-XYZ9", electionId: "e1" }),
  },
  {
    name: "voting-postponed",
    run: (m) => m.sendActivationCancelledVoterNotices(
      [{ name: TRICKY_NAME, email: "voter@example.org" }], TRICKY_TITLE, "/api/files/election-logo.png", "e1",
    ),
  },
  {
    name: "deadline-extended",
    setup: () => {
      state.election = { id: "e1", title: TRICKY_TITLE, emailLogoUrl: "/api/files/header.png", emailFooter: null, brandLogoUrl: null }
      state.voters = [{ id: "v1", name: TRICKY_NAME, email: "voter@example.org" }]
    },
    run: (m) => m.sendElectionExtendedNoticeToUnvoted("e1", new Date("2027-03-21T21:30:00.000Z")),
  },
  {
    name: "ballot-recovery",
    run: (m) => m.sendBallotRecoveryLink({
      voter: { name: TRICKY_NAME, email: "voter@example.org" },
      election: { id: "e1", title: TRICKY_TITLE, endsAt: new Date(ENDS), emailLogoUrl: "/api/files/header.png", brandLogoUrl: null },
      magicLink: "https://vote.example.org/vote/fixed-token",
    }),
  },
  { name: "legacy-invite", legacy: LEGACY, run: (m) => m.sendBallotInvitation({ ...invitePayload, ...LEGACY }, "invite") },
  { name: "legacy-reminder-early", legacy: LEGACY, run: (m) => m.sendBallotInvitation({ ...invitePayload, ...LEGACY, daysLeft: 3, votedCount: 41, totalVoters: 120 }, "reminder-early") },
  { name: "legacy-reminder-final", legacy: LEGACY, run: (m) => m.sendBallotInvitation({ ...invitePayload, ...LEGACY }, "reminder-final") },
  { name: "legacy-results", legacy: LEGACY, run: (m) => m.sendBallotInvitation({ ...invitePayload, ...LEGACY, results }, "results") },
  {
    name: "legacy-ballot-reset",
    legacy: LEGACY,
    run: (m) => m.sendBallotResetNotices(
      [{ name: TRICKY_NAME, email: "voter@example.org", magicLink: "https://vote.example.org/vote/fixed-token" }],
      { id: "e1", title: TRICKY_TITLE, emailLogoUrl: "/api/files/header.png", brandLogoUrl: null },
    ),
  },
  {
    name: "legacy-deadline-extended",
    legacy: LEGACY,
    setup: () => {
      state.election = { id: "e1", title: TRICKY_TITLE, emailLogoUrl: "/api/files/header.png", emailFooter: LEGACY.emailFooter, brandLogoUrl: null }
      state.voters = [{ id: "v1", name: TRICKY_NAME, email: "voter@example.org" }]
    },
    run: (m) => m.sendElectionExtendedNoticeToUnvoted("e1", new Date("2027-03-21T21:30:00.000Z")),
  },
  {
    name: "legacy-ballot-recovery",
    legacy: LEGACY,
    run: (m) => m.sendBallotRecoveryLink({
      voter: { name: TRICKY_NAME, email: "voter@example.org" },
      election: { id: "e1", title: TRICKY_TITLE, endsAt: new Date(ENDS), emailLogoUrl: "/api/files/header.png", brandLogoUrl: null },
      magicLink: "https://vote.example.org/vote/fixed-token",
    }),
  },
  { name: "custom-invite", overrides: [{ key: "invite", ...CUSTOM }], run: (m) => m.sendBallotInvitation(invitePayload, "invite") },
  {
    name: "custom-invite-system",
    system: { "email_template.invite.subject": "System: {{election_title}}", "email_template.invite.closing": "System closing." },
    overrides: [{ key: "invite", intro: "Election-only intro for {{voter_name}}." }],
    run: (m) => m.sendBallotInvitation({ ...invitePayload, endsAt: null }, "invite"),
  },
  { name: "custom-invite-empty", overrides: [{ key: "invite", intro: "", closing: "" }], run: (m) => m.sendBallotInvitation(invitePayload, "invite") },
  {
    name: "custom-invite-test-send",
    overrides: [{ key: "invite", subject: "Test-send wording for {{election_title}}" }],
    run: (m) => m.sendBallotInvitation({ ...invitePayload, electionId: null, voterId: null, templateElectionId: "e1" }, "invite"),
  },
  {
    name: "custom-reminder-early",
    overrides: [{ key: "reminder_early", subject: "{{days_left}} left: {{election_title}}", intro: "{{voter_name}}, only {{days_left}} until {{closing_time}}.", closing: "" }],
    run: (m) => m.sendBallotInvitation({ ...invitePayload, daysLeft: 1, votedCount: 41, totalVoters: 120 }, "reminder-early"),
  },
  {
    name: "custom-reminder-final",
    system: { "email_template.reminder_final.closing": "From {{org_name}}." },
    overrides: [{ key: "reminder_final", intro: "Last call for {{election_title}} — closes {{closing_time}}." }],
    run: (m) => m.sendBallotInvitation({ ...invitePayload, endsAt: null }, "reminder-final"),
  },
  {
    name: "custom-results",
    overrides: [{ key: "results", subject: "{{org_name}} results — {{election_title}}", intro: "Voting in {{election_title}} has ended.\n\nFull details are on the website. {{voter_name}}", closing: "With thanks,\n{{org_name}}" }],
    run: (m) => m.sendBallotInvitation({ ...invitePayload, results }, "results"),
  },
  { name: "custom-results-no-closing", overrides: [{ key: "results", closing: "" }], run: (m) => m.sendBallotInvitation({ ...invitePayload, results }, "results") },
  {
    name: "custom-receipt",
    setup: () => { state.election = { brandLogoUrl: null } },
    overrides: [{ key: "receipt", subject: "Receipt: {{election_title}}", intro: "Thanks, {{voter_name}}. Your {{election_title}} ballot is in.", closing: "{{org_name}} election team" }],
    run: (m) => m.sendBallotReceipt({ voterName: TRICKY_NAME, voterEmail: "voter@example.org", electionTitle: TRICKY_TITLE, receiptCode: "ABCD-EFGH-JKLM", electionId: "e1", allowBallotReplacement: true }),
  },
  {
    name: "custom-ballot-replaced",
    setup: () => { state.election = { brandLogoUrl: null } },
    system: { "email_template.ballot_replaced.intro": "{{voter_name}}, your ballot was replaced. {{closing_time}}" },
    run: (m) => m.sendBallotReplacedNotice({ voterName: TRICKY_NAME, voterEmail: "voter@example.org", electionTitle: TRICKY_TITLE, receiptCode: "NEW1-CODE-XYZ9", electionId: "e1" }),
  },
  {
    name: "custom-ballot-reset",
    overrides: [{ key: "ballot_reset", subject: "Action needed: {{election_title}}", intro: "{{voter_name}}, we had to reopen {{election_title}}.", closing: "Sorry for the trouble.\n{{org_name}}" }],
    run: (m) => m.sendBallotResetNotices(
      [{ name: TRICKY_NAME, email: "voter@example.org", magicLink: "https://vote.example.org/vote/fixed-token" }],
      { id: "e1", title: TRICKY_TITLE, emailLogoUrl: null, brandLogoUrl: null },
    ),
  },
  {
    name: "custom-voting-postponed",
    overrides: [{ key: "voting_postponed", intro: "{{voter_name}}: {{election_title}} is on hold.", closing: "" }],
    run: (m) => m.sendActivationCancelledVoterNotices([{ name: TRICKY_NAME, email: "voter@example.org" }], TRICKY_TITLE, null, "e1"),
  },
  {
    name: "custom-deadline-extended",
    setup: () => {
      state.election = { id: "e1", title: TRICKY_TITLE, emailLogoUrl: null, brandLogoUrl: null }
      state.voters = [{ id: "v1", name: TRICKY_NAME, email: "voter@example.org" }]
    },
    overrides: [{ key: "deadline_extended", subject: "More time: {{election_title}} now closes {{closing_time}}", intro: "{{voter_name}}, you now have until {{closing_time}}." }],
    run: (m) => m.sendElectionExtendedNoticeToUnvoted("e1", new Date("2027-03-21T21:30:00.000Z")),
  },
  {
    name: "custom-ballot-recovery",
    system: {
      "email_template.ballot_recovery.intro": "Here's your new link, {{voter_name}}. Voting closes {{closing_time}}.",
      "email_template.ballot_recovery.closing": "{{org_name}}",
    },
    run: (m) => m.sendBallotRecoveryLink({
      voter: { name: TRICKY_NAME, email: "voter@example.org" },
      election: { id: "e1", title: TRICKY_TITLE, endsAt: null, emailLogoUrl: null, brandLogoUrl: null },
      magicLink: "https://vote.example.org/vote/fixed-token",
    }),
  },
  {
    name: "ballot-recovery-no-close",
    run: (m) => m.sendBallotRecoveryLink({
      voter: { name: "Alex", email: "a@example.org" },
      election: { id: "e1", title: PLAIN_TITLE, endsAt: null, emailLogoUrl: null, brandLogoUrl: null },
      magicLink: "https://vote.example.org/vote/fixed-token",
    }),
  },
]

async function main() {
  const m = await import("./email")
  const { invalidateSystemBrandingCache } = await import("./systemBranding")
  const { invalidateTimezoneCache } = await import("./timezone")
  const { legacyOverrideRows } = await import("./emailTemplateStore")
  fs.mkdirSync(GOLDEN_DIR, { recursive: true })

  const failures: string[] = []
  for (const c of CASES) {
    state.settings = { ...(c.settings ?? BASE_SETTINGS) }
    state.election = null
    state.voters = []
    state.electionEmailTemplates = c.legacy ? legacyOverrideRows([{ id: "e1", ...c.legacy }]) : []
    for (const o of c.overrides ?? []) {
      state.electionEmailTemplates.push({ electionId: "e1", subject: null, intro: null, closing: null, ...o })
    }
    Object.assign(state.settings, c.system ?? {})
    invalidateSystemBrandingCache()
    invalidateTimezoneCache()
    c.setup?.()
    sent.length = 0
    await c.run(m)
    assert.equal(sent.length, 1, `${c.name}: expected exactly one email, got ${sent.length}`)
    const actual = normalize(`Subject: ${sent[0].subject}\n\n${sent[0].html}\n`)
    const file = path.join(GOLDEN_DIR, `${c.name}.eml.html`)
    if (UPDATE || !fs.existsSync(file)) {
      fs.writeFileSync(file, actual)
      console.log(`recorded ${c.name}`)
      continue
    }
    const expected = fs.readFileSync(file, "utf8")
    if (actual !== expected) {
      failures.push(c.name)
      fs.writeFileSync(`${file}.actual`, actual)
    }
  }
  // Every template: the built-in subject the editor shows is the one sent, and
  // built-in wording stored as an override renders byte-identically to untouched.
  const T = await import("./emailTemplates")
  state.settings = { ...BASE_SETTINGS }
  state.electionEmailTemplates = []
  invalidateSystemBrandingCache()
  invalidateTimezoneCache()
  const sample: Parameters<typeof m.renderVoterEmail>[1] = {
    electionId: "e1", voterName: TRICKY_NAME, electionTitle: TRICKY_TITLE, endsAt: new Date(ENDS),
    emailLogoUrl: "/api/files/header.png", brandLogoUrl: null, magicLink: "https://vote.example.org/vote/fixed-token",
    daysLeft: 3, votedCount: 41, totalVoters: 120, results, receiptCode: "ABCD-EFGH-JKLM", allowBallotReplacement: true,
  }
  for (const key of T.TEMPLATE_KEYS) {
    const asSource = (source: "builtin" | "system") =>
      Object.fromEntries(T.TEMPLATE_FIELDS.map((f) => [f, { text: T.BUILTIN[key][f], source }])) as Parameters<typeof m.renderVoterEmail>[2]
    const untouched = await m.renderVoterEmail(key, sample, asSource("builtin"))
    const stored = await m.renderVoterEmail(key, sample, asSource("system"))
    const values = { voter_name: TRICKY_NAME, election_title: TRICKY_TITLE, closing_time: "x", days_left: "3 days", org_name: "x" }
    assert.equal(untouched.subject, T.renderSubject(key, T.BUILTIN[key].subject, values), `${key}: built-in subject`)
    assert.equal(stored.subject, untouched.subject, `${key}: stored built-in subject`)
    assert.equal(stored.html, untouched.html, `${key}: stored built-in wording renders like untouched`)
  }

  if (failures.length > 0) {
    console.error(`Email output changed for: ${failures.join(", ")}`)
    console.error(`Compare with: diff lib/__golden__/email/<name>.eml.html{,.actual}`)
    process.exit(1)
  }
  console.log(`emailGolden: ${CASES.length} voter emails match byte for byte; ${T.TEMPLATE_KEYS.length} built-in subjects and stored-built-in renders check out`)
}

main().catch((err) => { console.error(err); process.exit(1) })
