// Shared handlers for the email-template routes:
//   /api/settings/email-templates[/<key>[/preview|/test]]       (admins; system wording)
//   /api/elections/<id>/email-templates[/<key>[/preview|/test]] (organizers; one election)
// The routes do the access check, then call these with the level.

import { NextResponse } from "next/server"
import { z } from "zod"
import { db } from "@/lib/db"
import type { SessionPayload } from "@/lib/auth"
import { recordActivity } from "@/lib/recordActivity"
import { rateLimit, rateLimitResponse } from "@/lib/rateLimit"
import { getSenderDisplay, renderVoterEmail, sendTestVoterEmail, type VoterEmailSample } from "@/lib/email"
import {
  FIELD_LIMITS,
  TEMPLATE_FIELDS,
  TEMPLATE_KEYS,
  TEMPLATE_META,
  isTemplateKey,
  normalizeTemplateText,
  type TemplateKey,
  type TemplateText,
} from "@/lib/emailTemplates"
import {
  customizedTemplates,
  getTemplateLevels,
  resetElectionTemplate,
  resetSystemTemplate,
  saveElectionTemplate,
  saveSystemTemplate,
  type ResolvedTemplate,
} from "@/lib/emailTemplateStore"

/** null = system level. */
export type Level = { electionId: string | null; electionTitle?: string }

const field = (f: keyof typeof FIELD_LIMITS) =>
  z.string().max(FIELD_LIMITS[f] * 2).transform((v) => normalizeTemplateText(f, v)).pipe(
    f === "subject"
      ? z.string().min(1, "The subject can't be empty.").max(FIELD_LIMITS.subject, `The subject can be at most ${FIELD_LIMITS.subject} characters.`)
      : z.string().max(FIELD_LIMITS[f], `This text can be at most ${FIELD_LIMITS[f]} characters.`),
  )

const TextSchema = z.object({ subject: field("subject"), intro: field("intro"), closing: field("closing") })
const PartialTextSchema = TextSchema.partial()

function badKey(): NextResponse {
  return NextResponse.json({ error: "Unknown email template." }, { status: 404 })
}

function validationError(err: z.ZodError): NextResponse {
  return NextResponse.json({ error: err.issues[0]?.message ?? "Invalid input", issues: err.issues }, { status: 400 })
}

/** GET list: every template with its label, group, "sent when" and whether it's customized here. */
export async function listTemplates(level: Level): Promise<NextResponse> {
  const customized = await customizedTemplates(level.electionId)
  return NextResponse.json({
    templates: TEMPLATE_KEYS.map((key) => ({ key, ...TEMPLATE_META[key], customized: customized[key] })),
  })
}

/** GET one: the text at every level, for the editor. */
export async function getTemplate(level: Level, key: string): Promise<NextResponse> {
  if (!isTemplateKey(key)) return badKey()
  const levels = await getTemplateLevels(level.electionId, key)
  const here = level.electionId ? levels.election : levels.system
  return NextResponse.json({
    key,
    meta: TEMPLATE_META[key],
    builtin: levels.builtin,
    system: levels.system,
    election: levels.election,
    effective: levels.effective,
    customized: Object.keys(here ?? {}).length > 0,
  })
}

/** PUT: save the fields given. Stores only what differs from the level below. */
export async function putTemplate(level: Level, key: string, req: Request, session: SessionPayload): Promise<NextResponse> {
  if (!isTemplateKey(key)) return badKey()
  const parsed = PartialTextSchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return validationError(parsed.error)
  const input = parsed.data as Partial<TemplateText>

  const changed = level.electionId
    ? await saveElectionTemplate(level.electionId, key, input, session.sub)
    : await saveSystemTemplate(key, input)
  if (changed.length > 0) await logActivity(level, key, "update", changed, session)
  return getTemplate(level, key)
}

/** DELETE: Reset (system → built-in; election → system wording). */
export async function resetTemplate(level: Level, key: string, session: SessionPayload): Promise<NextResponse> {
  if (!isTemplateKey(key)) return badKey()
  const cleared = level.electionId
    ? await resetElectionTemplate(level.electionId, key)
    : await resetSystemTemplate(key)
  if (cleared.length > 0) await logActivity(level, key, "reset", cleared, session)
  return getTemplate(level, key)
}

async function logActivity(level: Level, key: TemplateKey, kind: "update" | "reset", fields: string[], session: SessionPayload) {
  const label = TEMPLATE_META[key].label
  if (level.electionId) {
    await recordActivity({
      session,
      action: kind === "update" ? "election.email_template_update" : "election.email_template_reset",
      electionId: level.electionId,
      targetType: "election",
      targetId: level.electionId,
      targetLabel: level.electionTitle ?? null,
      metadata: { template: key, templateLabel: label, fields },
    })
  } else {
    await recordActivity({
      session,
      action: kind === "update" ? "settings.email_template_update" : "settings.email_template_reset",
      targetType: "settings",
      targetLabel: `Email template: ${label}`,
      metadata: { template: key, templateLabel: label, fields },
    })
  }
}

// ─── Preview and test send ────────────────────────────────────────────────────

/** Unsaved editor text as wording; any field left out uses what this level would send now. */
async function textFromBody(level: Level, key: TemplateKey, body: unknown): Promise<ResolvedTemplate | NextResponse> {
  const parsed = PartialTextSchema.safeParse(body ?? {})
  if (!parsed.success) return validationError(parsed.error)
  const { effective } = await getTemplateLevels(level.electionId, key)
  const source = level.electionId ? "election" : "system"
  const out = { ...effective }
  for (const f of TEMPLATE_FIELDS) {
    const v = parsed.data[f]
    if (v !== undefined) out[f] = { text: v, source }
  }
  return out
}

const SAMPLE_RESULTS: VoterEmailSample["results"] = {
  totalVoters: 120,
  votedCount: 87,
  turnoutPct: 73,
  questions: [
    {
      questionText: "Chair",
      type: "SINGLE_CHOICE",
      options: [
        { optionText: "Jordan Lee", count: 52, pct: 60, winner: true },
        { optionText: "Sam Rivera", count: 35, pct: 40, winner: false },
      ],
    },
    {
      questionText: "Board members (choose two)",
      type: "MULTIPLE_CHOICE",
      options: [
        { optionText: "Alex Kim", count: 61, pct: 70, winner: true },
        { optionText: "Priya Shah", count: 55, pct: 63, winner: true },
        { optionText: "Chris Novak", count: 30, pct: 34, winner: false },
      ],
    },
    { questionText: "Treasurer", type: "UNCONTESTED", candidate: "Morgan Diaz" },
  ],
}

/** Sample data: the election's real title, dates, images and races (with made-up counts), or a generic election. */
async function previewSample(level: Level): Promise<VoterEmailSample> {
  const base: VoterEmailSample = {
    electionId: level.electionId,
    voterName: "Alex Example",
    electionTitle: "Annual General Meeting",
    endsAt: new Date(Date.now() + 7 * 24 * 3600_000),
    emailLogoUrl: null,
    brandLogoUrl: null,
    magicLink: `${(process.env.NEXTAUTH_URL ?? "http://localhost:3000").replace(/\/$/, "")}/vote/preview-link`,
    daysLeft: 3,
    votedCount: 41,
    totalVoters: 120,
    results: SAMPLE_RESULTS,
    receiptCode: "ABCD-EFGH-JKLM-NPQR",
    allowBallotReplacement: true,
  }
  if (!level.electionId) return base
  const e = await db.election.findUnique({
    where: { id: level.electionId },
    select: {
      title: true, endsAt: true, emailLogoUrl: true, brandLogoUrl: true, allowBallotReplacement: true,
      questions: { orderBy: { order: "asc" }, select: { text: true, type: true, options: { orderBy: { order: "asc" }, select: { text: true } } } },
    },
  })
  if (!e) return base
  const races = e.questions.filter((q) => q.type !== "COMMENT")
  const questions: VoterEmailSample["results"]["questions"] = races.map((q) => {
    if (q.type === "UNCONTESTED") return { questionText: q.text, type: q.type, candidate: q.options[0]?.text ?? "" }
    const n = Math.max(q.options.length, 1)
    return {
      questionText: q.text,
      type: q.type,
      options: q.options.map((o, i) => {
        const pct = Math.round(((n - i) / ((n * (n + 1)) / 2)) * 100)
        return { optionText: o.text, count: Math.round((pct / 100) * 87), pct, winner: i === 0 }
      }),
    }
  })
  return {
    ...base,
    electionTitle: e.title,
    endsAt: e.endsAt,
    emailLogoUrl: e.emailLogoUrl,
    brandLogoUrl: e.brandLogoUrl,
    allowBallotReplacement: e.allowBallotReplacement,
    results: questions.length > 0 ? { ...SAMPLE_RESULTS, questions } : SAMPLE_RESULTS,
  }
}

/** POST preview: the email as it would be sent with this (unsaved) text, with sample data. */
export async function previewTemplate(level: Level, key: string, req: Request, session: SessionPayload): Promise<NextResponse> {
  if (!isTemplateKey(key)) return badKey()
  const rl = rateLimit(`email-template-preview:${session.sub}`, { limit: 240, windowMs: 60_000 })
  if (!rl.ok) return rateLimitResponse(rl.resetAt) as NextResponse
  const text = await textFromBody(level, key, await req.json().catch(() => ({})))
  if (text instanceof NextResponse) return text
  // The sender is read on every preview, so a change in the email settings shows up at once.
  const [rendered, from] = await Promise.all([renderVoterEmail(key, await previewSample(level), text), getSenderDisplay()])
  return NextResponse.json({ ...rendered, from })
}

/** POST test: send the (unsaved) text with sample data to the signed-in user's own address. */
export async function testSendTemplate(level: Level, key: string, req: Request, session: SessionPayload): Promise<NextResponse> {
  if (!isTemplateKey(key)) return badKey()
  const rl = rateLimit(`email-template-test:${session.sub}`, { limit: 10, windowMs: 3_600_000 })
  if (!rl.ok) return rateLimitResponse(rl.resetAt) as NextResponse
  const text = await textFromBody(level, key, await req.json().catch(() => ({})))
  if (text instanceof NextResponse) return text
  const { error } = await sendTestVoterEmail(session.email, key, await previewSample(level), text)
  if (error) {
    console.error("[email-template test]", error)
    return NextResponse.json({ error: "Couldn't send the test email. Check the email settings." }, { status: 502 })
  }
  return NextResponse.json({ sent: true, to: session.email })
}
