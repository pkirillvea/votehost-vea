// Editable wording of the voter-facing emails: template keys, built-in wording,
// placeholders and plain-text rendering. Pure: imported by lib/email.ts (server)
// and by the template editor (client), so it must not import anything server-only.
// Storage and resolution live in lib/emailTemplateStore.ts.
//
// Each template has three editable fields: subject, intro (under the heading)
// and closing (at the bottom). Everything else in an email — heading, buttons,
// links, date boxes, receipt codes, results and security notices — is drawn by
// lib/email.ts in fixed positions. Text resolves election override → system
// template → built-in (BUILTIN below, today's wording).

import { escapeHtml } from "@/lib/plainTextToHtml"

export const TEMPLATE_KEYS = [
  "invite",
  "reminder_early",
  "reminder_final",
  "deadline_extended",
  "ballot_recovery",
  "results",
  "receipt",
  "ballot_replaced",
  "ballot_reset",
  "voting_postponed",
] as const
export type TemplateKey = (typeof TEMPLATE_KEYS)[number]

export const TEMPLATE_FIELDS = ["subject", "intro", "closing"] as const
export type TemplateField = (typeof TEMPLATE_FIELDS)[number]
export type TemplateText = Record<TemplateField, string>

export function isTemplateKey(v: unknown): v is TemplateKey {
  return typeof v === "string" && (TEMPLATE_KEYS as readonly string[]).includes(v)
}

export const PLACEHOLDERS = ["voter_name", "election_title", "closing_time", "days_left", "org_name"] as const
export type Placeholder = (typeof PLACEHOLDERS)[number]
export type PlaceholderValues = Partial<Record<Placeholder, string>>

export const PLACEHOLDER_LABELS: Record<Placeholder, string> = {
  voter_name: "Voter name",
  election_title: "Election title",
  closing_time: "Closing time",
  days_left: "Days left",
  org_name: "Organization name",
}

/** Rendered in bold in the body, as the built-in wording does. Never in the subject. */
const BOLD_PLACEHOLDERS: ReadonlySet<Placeholder> = new Set(["election_title", "closing_time"])

export type TemplateGroup = "Invitations and reminders" | "Results" | "Receipts" | "Notices"
export const TEMPLATE_GROUPS: TemplateGroup[] = ["Invitations and reminders", "Results", "Receipts", "Notices"]

export type TemplateMeta = {
  label: string
  group: TemplateGroup
  /** One line for the template list: when the email goes out. */
  sentWhen: string
  placeholders: readonly Placeholder[]
  /** What the email always contains besides the editable text (shown in the editor). */
  fixed: readonly string[]
}

const ALL_BUT_RESULTS = ["voter_name", "election_title", "org_name"] as const

export const TEMPLATE_META: Record<TemplateKey, TemplateMeta> = {
  invite: {
    label: "Invitation",
    group: "Invitations and reminders",
    sentWhen: "Voting opens, or a voter is added to an active election.",
    placeholders: ["voter_name", "election_title", "closing_time", "org_name"],
    fixed: ["Header image", "“You're invited to vote” heading and election title", "Voting closes box", "Cast your ballot button", "Link to paste", "Security note"],
  },
  reminder_early: {
    label: "Reminder",
    group: "Invitations and reminders",
    sentWhen: "Some days before voting closes, and from “Send reminder now”, to voters who haven't voted.",
    placeholders: ["voter_name", "election_title", "closing_time", "days_left", "org_name"],
    fixed: ["Header image", "Days-left label", "“You haven't voted yet” heading", "Turnout so far box", "Vote now button"],
  },
  reminder_final: {
    label: "Final reminder",
    group: "Invitations and reminders",
    sentWhen: "24 hours before voting closes, to voters who haven't voted.",
    placeholders: ["voter_name", "election_title", "closing_time", "org_name"],
    fixed: ["Header image", "Closing-in-24-hours label", "“Don't miss your chance to vote” heading", "Vote before it closes button", "Link to paste", "Security note"],
  },
  deadline_extended: {
    label: "Deadline extended",
    group: "Invitations and reminders",
    sentWhen: "The closing date of an active election is moved later; sent to voters who haven't voted.",
    placeholders: ["voter_name", "election_title", "closing_time", "org_name"],
    fixed: ["Header image", "“Voting deadline extended” heading", "New voting deadline box", "Cast your ballot button", "Link to paste", "Security note"],
  },
  ballot_recovery: {
    label: "Fresh ballot link",
    group: "Invitations and reminders",
    sentWhen: "A voter asks for a new link to their ballot.",
    placeholders: ["voter_name", "election_title", "closing_time", "org_name"],
    fixed: ["Header image", "“Your fresh ballot link” heading", "Voting deadline box", "Cast your ballot button", "Link to paste", "Note that older links stopped working", "Security note"],
  },
  results: {
    label: "Results",
    group: "Results",
    sentWhen: "The election closes with results emails on, or someone clicks Email results.",
    placeholders: ["election_title", "org_name"],
    fixed: ["Header image", "“The results are in” heading", "Final turnout box", "Results for each race", "Uncontested races"],
  },
  receipt: {
    label: "Ballot receipt",
    group: "Receipts",
    sentWhen: "Right after a voter casts their ballot.",
    placeholders: ALL_BUT_RESULTS,
    fixed: ["“Your ballot receipt” heading", "Receipt code box", "Verify my ballot button", "Privacy note about the receipt code"],
  },
  ballot_replaced: {
    label: "Ballot replaced",
    group: "Receipts",
    sentWhen: "A voter replaces their ballot using their receipt code.",
    placeholders: ALL_BUT_RESULTS,
    fixed: ["“Your ballot has been replaced” heading", "New receipt code box", "Verify my ballot button", "Security and privacy note"],
  },
  ballot_reset: {
    label: "Please recast your vote",
    group: "Notices",
    sentWhen: "An organizer discards all votes and reopens the ballot; sent to voters who had voted.",
    placeholders: ALL_BUT_RESULTS,
    fixed: ["Header image", "“Please recast your vote” heading", "Cast your vote button", "Security note"],
  },
  voting_postponed: {
    label: "Voting postponed",
    group: "Notices",
    sentWhen: "An organizer cancels an activation; sent to voters already invited.",
    placeholders: ALL_BUT_RESULTS,
    fixed: ["“Voting postponed” heading"],
  },
}

/**
 * Today's wording as plain text. This is what the editor shows for an untouched
 * template and what Reset restores. While a field is untouched, lib/email.ts
 * renders its original markup instead (bold, "soon" phrasing), so an
 * uncustomized email is byte-identical to the pre-template output.
 */
export const BUILTIN: Record<TemplateKey, TemplateText> = {
  invite: {
    subject: "You're invited to vote: {{election_title}}",
    intro: "Hi {{voter_name}},",
    closing: "",
  },
  reminder_early: {
    subject: "Reminder — you haven't voted yet: {{election_title}}",
    intro: "Hi {{voter_name}},\n\nJust a friendly reminder — the {{election_title}} is closing on {{closing_time}}. It only takes a few minutes.",
    closing: "Already voted? Ignore this — reminders stop automatically once your ballot is in.",
  },
  reminder_final: {
    subject: "Closing in 24 hours: {{election_title}}",
    intro: "Hi {{voter_name}},\n\nThis is your last chance — the {{election_title}} closes on {{closing_time}}.",
    closing: "",
  },
  deadline_extended: {
    subject: "Voting deadline extended — {{election_title}}",
    intro: "Hi {{voter_name}},\n\nGood news — the deadline for {{election_title}} has been extended. You still have time to cast your ballot.",
    closing: "",
  },
  ballot_recovery: {
    subject: "Your ballot link for {{election_title}}",
    intro: "Hi {{voter_name}},\n\nYou requested a fresh ballot link for {{election_title}}. Here it is.",
    closing: "",
  },
  results: {
    subject: "Results: {{election_title}}",
    intro: "{{election_title}} has closed. Here's a summary of how everyone voted.",
    closing: "Thank you to everyone who participated.",
  },
  receipt: {
    subject: "Your ballot receipt — {{election_title}}",
    intro: "Hi {{voter_name}},\n\nYour vote in {{election_title}} has been recorded. Save the receipt code below to verify your ballot was counted.",
    closing: "",
  },
  ballot_replaced: {
    subject: "Your ballot has been replaced — {{election_title}}",
    intro: "Hi {{voter_name}},\n\nYour previous ballot for {{election_title}} has been replaced. Your new receipt code is below. Your old receipt code is no longer valid.",
    closing: "",
  },
  ballot_reset: {
    subject: "Important — please recast your vote for {{election_title}}",
    intro: "Hi {{voter_name}},\n\nThe ballot for {{election_title}} was updated after you voted. Your previous vote was not counted. Please use the button below to open your ballot and vote again.",
    closing: "",
  },
  voting_postponed: {
    subject: "Voting postponed — {{election_title}}",
    intro: "Hi {{voter_name}},\n\nVoting on {{election_title}} has been postponed. You will receive a new invitation when voting reopens — please disregard your prior invitation until then.",
    closing: "No action is needed on your part. We apologize for the inconvenience.",
  },
}

export const FIELD_LIMITS: Record<TemplateField, number> = { subject: 200, intro: 5000, closing: 5000 }

// ─── Normalization ────────────────────────────────────────────────────────────

/** Line endings to LF, trailing spaces off each line, outer blank lines off. Subjects become one line. */
export function normalizeTemplateText(field: TemplateField, text: string): string {
  const lf = text.replace(/\r\n?/g, "\n")
  if (field === "subject") return lf.replace(/\s*\n\s*/g, " ").trim()
  return lf.split("\n").map((l) => l.replace(/\s+$/, "")).join("\n").replace(/^\n+|\n+$/g, "")
}

// ─── Placeholders ─────────────────────────────────────────────────────────────

const PLACEHOLDER_RE = /\{\{([a-z_]+)\}\}/g

/** `{{…}}` tokens in `text` that this template doesn't fill (they're sent as written). */
export function unknownPlaceholders(key: TemplateKey, text: string): string[] {
  const allowed = new Set<string>(TEMPLATE_META[key].placeholders)
  const out = new Set<string>()
  for (const m of text.matchAll(/\{\{[^{}]*\}\}/g)) {
    const name = /^\{\{([a-z_]+)\}\}$/.exec(m[0])?.[1]
    if (!name || !allowed.has(name)) out.add(m[0])
  }
  return [...out]
}

function fill(key: TemplateKey, text: string, values: PlaceholderValues, wrap: (name: Placeholder, value: string) => string): string {
  const allowed = new Set<string>(TEMPLATE_META[key].placeholders)
  return text.replace(PLACEHOLDER_RE, (whole, name: string) => {
    if (!allowed.has(name)) return whole
    const value = values[name as Placeholder]
    return value === undefined ? whole : wrap(name as Placeholder, value)
  })
}

/** Subject line: placeholders filled with plain text, one line. */
export function renderSubject(key: TemplateKey, text: string, values: PlaceholderValues): string {
  return fill(key, normalizeTemplateText("subject", text), values, (_n, v) => v).replace(/\s*\n\s*/g, " ")
}

export type BlockStyle = {
  /** Extra declarations for each <p> after the margin (e.g. font and colour); "" to inherit. */
  paragraphStyle: string
  /** Margin below every paragraph but the last. */
  gap: string
  /** Wraps an already-escaped bold placeholder value. */
  strong: (escapedValue: string) => string
}

/**
 * Intro or closing text as HTML, by the plainTextToHtml rules: everything is
 * escaped, a blank line starts a paragraph, a single newline is <br>.
 * Placeholders valid for the template are filled (escaped); election title and
 * closing time are bold. Anything else in braces stays literal. "" → "".
 */
export function renderBlocks(key: TemplateKey, text: string, values: PlaceholderValues, style: BlockStyle): string {
  const trimmed = text.replace(/\r\n?/g, "\n").trim()
  if (!trimmed) return ""
  const blocks = trimmed.split(/\n\s*\n/)
  return blocks
    .map((block, i) => {
      const margin = i === blocks.length - 1 ? "0" : style.gap
      const body = fill(key, escapeHtml(block.trim()).replace(/\n/g, "<br>"), values, (name, value) => {
        const v = escapeHtml(value)
        return BOLD_PLACEHOLDERS.has(name) ? style.strong(v) : v
      })
      return `<p style="margin:${margin};${style.paragraphStyle}">${body}</p>`
    })
    .join("")
}

/** "3 days", "1 day"; "a few days" when unknown. */
export function daysLeftText(days: number | null | undefined): string {
  if (days == null) return "a few days"
  return `${days} day${days !== 1 ? "s" : ""}`
}

/** Value of {{closing_time}} when the election has no close date. */
export const NO_CLOSING_TIME = "soon"

// ─── Legacy per-election fields ───────────────────────────────────────────────

export type LegacyEmailFields = {
  emailSubject?: string | null
  emailMessage?: string | null
  emailFooter?: string | null
}

export type TemplateOverride = { key: TemplateKey } & Partial<TemplateText>

/**
 * Overrides equivalent to an election's old Settings-form subject, intro message
 * and footer. The subject reached the invitation and (prefixed) both reminders;
 * the footer reached six emails. Used by the one-time upgrade and by restore of
 * archives made before templates existed.
 */
export function legacyEmailOverrides(e: LegacyEmailFields): TemplateOverride[] {
  const S = e.emailSubject?.trim() || ""
  const M = e.emailMessage?.trim() || ""
  const F = e.emailFooter?.trim() || ""
  const out: TemplateOverride[] = []
  const add = (o: TemplateOverride) => {
    if (o.subject !== undefined || o.intro !== undefined || o.closing !== undefined) out.push(o)
  }
  add({
    key: "invite",
    ...(S ? { subject: S } : {}),
    ...(M ? { intro: `${BUILTIN.invite.intro}\n\n${M}` } : {}),
    ...(F ? { closing: F } : {}),
  })
  add({
    key: "reminder_early",
    ...(S ? { subject: `Reminder: ${S}` } : {}),
    ...(F ? { closing: `${BUILTIN.reminder_early.closing}\n\n${F}` } : {}),
  })
  add({
    key: "reminder_final",
    ...(S ? { subject: `Closing in 24 hours: ${S}` } : {}),
    ...(F ? { closing: F } : {}),
  })
  for (const key of ["ballot_reset", "deadline_extended", "ballot_recovery"] as const) {
    add({ key, ...(F ? { closing: F } : {}) })
  }
  return out
}
