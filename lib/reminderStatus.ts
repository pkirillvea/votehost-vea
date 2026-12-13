import { db } from "@/lib/db"
import {
  MANUAL_REMINDER_INTERVAL_MS,
  manualReminderBlock,
  type ManualBlock,
  type ManualRuleInput,
} from "@/lib/manualReminderRule"

// Single source of truth for "which reminders does this election have, and where
// do they stand". Planned times mirror the scheduling rules in
// app/api/reminders/run/route.ts (which this module does not change):
//   - final: 24h before endsAt
//   - early: firstReminderDays before endsAt, only while the final window has not
//     opened, so firstReminderDays <= 1 means no early reminder ever sends
// "Sent" comes from the per-voter fields the sweep sets. All dates are ISO
// strings so the result can be handed straight to client components.

const ONE_DAY_MS = 24 * 60 * 60 * 1000
// A manual send whose row was never finished (process restarted mid-send) stops
// counting as "sending" after this long.
const STALE_SENDING_MS = MANUAL_REMINDER_INTERVAL_MS

export type ScheduledReminderKind = "early" | "final"

export type ScheduledReminderState =
  | "not_scheduled"  // no end date, or no early reminder configured
  | "scheduled"      // planned time is in the future
  | "due"            // planned time passed; the next cron tick (≤1 min) sends it
  | "no_recipients"  // due, but every invited voter has voted or already got it
  | "sent"
  | "skipped"        // window closed without a send

export type ScheduledReminder = {
  kind: ScheduledReminderKind
  plannedAt: string | null
  state: ScheduledReminderState
  sentAt: string | null      // first send of this reminder
  recipients: number         // voters who have received it
}

export type ManualReminderEntry = {
  id: string
  sentAt: string             // when the send started
  finishedAt: string | null
  sentByEmail: string
  recipientCount: number
  sentCount: number
  failedCount: number
  stopReason: string | null
  sending: boolean
  interrupted: boolean       // never finished and no longer running
}

export type ReminderStatus = {
  electionId: string
  electionStatus: string
  scheduled: ScheduledReminder[]   // always [early, final]
  manual: ManualReminderEntry[]    // newest first
  /** Next scheduled reminder still to send (due or scheduled), if any. */
  next: { kind: ScheduledReminderKind; plannedAt: string; due: boolean } | null
  /** Scheduled reminders that have sent or can still send (excludes not_scheduled and skipped). */
  scheduledTotal: number
  scheduledSent: number
  /** Invited voters who haven't voted — who a manual reminder would go to now. */
  manualRecipients: number
  manualSending: boolean
  /** Inputs to the manual-send rule, so the panel can re-evaluate it as time passes. */
  manualRule: ManualRuleInput
  /** Why a manual send isn't allowed right now (as of the server's clock), or null. */
  manualBlock: ManualBlock | null
  /** When the current timing block lifts, if one is in effect. */
  nextManualAllowedAt: string | null
  canSendManual: boolean
}

type ElectionRow = {
  id: string
  status: string
  endsAt: Date | null
  firstReminderDays: number | null
  lastManualReminderAt: Date | null
}

type SentAgg = { count: number; firstAt: Date | null; lastAt: Date | null }

function scheduledEntry(
  kind: ScheduledReminderKind,
  plannedAt: Date | null,
  windowClosesAt: Date | null,
  sent: SentAgg | undefined,
  pending: number,
  electionStatus: string,
  now: Date,
): ScheduledReminder {
  const base = { kind, plannedAt: plannedAt?.toISOString() ?? null, sentAt: null, recipients: 0 }
  if (sent && sent.count > 0) {
    return { ...base, state: "sent", sentAt: sent.firstAt?.toISOString() ?? null, recipients: sent.count }
  }
  if (!plannedAt || !windowClosesAt) return { ...base, state: "not_scheduled" }
  if (electionStatus === "COMPLETED" || electionStatus === "PENDING_REVIEW") return { ...base, state: "skipped" }
  if (now < plannedAt) return { ...base, state: "scheduled" }
  if (now >= windowClosesAt) return { ...base, state: "skipped" }
  // In its window. On a DRAFT election it sends once the election is activated.
  if (electionStatus === "ACTIVE" && pending === 0) return { ...base, state: "no_recipients" }
  return { ...base, state: "due" }
}

function compute(
  e: ElectionRow,
  agg: {
    earlySent?: SentAgg
    finalSent?: SentAgg
    earlyPending: number
    finalPending: number
    manualRecipients: number
  },
  manualRows: {
    id: string; startedAt: Date; finishedAt: Date | null; sentByEmail: string
    recipientCount: number; sentCount: number; failedCount: number; stopReason: string | null
  }[],
  now: Date,
): ReminderStatus {
  const endsAt = e.endsAt
  const finalAt = endsAt ? new Date(endsAt.getTime() - ONE_DAY_MS) : null
  const earlyAt =
    endsAt && e.firstReminderDays != null && e.firstReminderDays > 1
      ? new Date(endsAt.getTime() - e.firstReminderDays * ONE_DAY_MS)
      : null

  const early = scheduledEntry("early", earlyAt, finalAt, agg.earlySent, agg.earlyPending, e.status, now)
  const final = scheduledEntry("final", finalAt, endsAt, agg.finalSent, agg.finalPending, e.status, now)
  const scheduled = [early, final]

  const live = scheduled.filter((r) => r.state !== "not_scheduled" && r.state !== "skipped")
  const upcoming = scheduled.find((r) => (r.state === "scheduled" || r.state === "due") && r.plannedAt)
  const next = upcoming
    ? { kind: upcoming.kind, plannedAt: upcoming.plannedAt!, due: upcoming.state === "due" }
    : null

  const manual: ManualReminderEntry[] = manualRows.map((m) => {
    const unfinished = m.finishedAt == null
    const fresh = now.getTime() - m.startedAt.getTime() < STALE_SENDING_MS
    return {
      id: m.id,
      sentAt: m.startedAt.toISOString(),
      finishedAt: m.finishedAt?.toISOString() ?? null,
      sentByEmail: m.sentByEmail,
      recipientCount: m.recipientCount,
      sentCount: m.sentCount,
      failedCount: m.failedCount,
      stopReason: m.stopReason,
      sending: unfinished && fresh,
      interrupted: unfinished && !fresh,
    }
  })
  const manualSending = manual.some((m) => m.sending)

  // Latest scheduled send to any of this election's voters (early or final).
  const lastEarly = agg.earlySent?.lastAt ?? null
  const lastFinal = agg.finalSent?.lastAt ?? null
  const lastScheduled =
    lastEarly && (!lastFinal || lastEarly > lastFinal)
      ? { kind: "early" as const, at: lastEarly.toISOString() }
      : lastFinal
      ? { kind: "final" as const, at: lastFinal.toISOString() }
      : null
  // Scheduled reminders that will still send to someone.
  const pendingFor = { early: agg.earlyPending, final: agg.finalPending }
  const upcomingSends = scheduled
    .filter((r) => (r.state === "scheduled" || r.state === "due") && r.plannedAt && pendingFor[r.kind] > 0)
    .map((r) => ({ kind: r.kind, at: r.plannedAt! }))

  const manualRule: ManualRuleInput = {
    electionStatus: e.status,
    manualSending,
    manualRecipients: agg.manualRecipients,
    lastManualAt: e.lastManualReminderAt?.toISOString() ?? null,
    lastScheduled,
    upcoming: upcomingSends,
  }
  const manualBlock = manualReminderBlock(manualRule, now.getTime())
  const nextManualAllowedAt = manualBlock && "allowedAt" in manualBlock ? manualBlock.allowedAt : null

  return {
    electionId: e.id,
    electionStatus: e.status,
    scheduled,
    manual,
    next,
    scheduledTotal: live.length,
    scheduledSent: live.filter((r) => r.state === "sent").length,
    manualRecipients: agg.manualRecipients,
    manualSending,
    manualRule,
    manualBlock,
    nextManualAllowedAt,
    canSendManual: manualBlock == null,
  }
}

/** Reminder status for several elections in a fixed number of queries. */
export async function getReminderStatuses(electionIds: string[]): Promise<Map<string, ReminderStatus>> {
  const result = new Map<string, ReminderStatus>()
  if (electionIds.length === 0) return result
  const inIds = { in: electionIds }

  const [elections, earlySent, finalSent, earlyPending, finalPending, manualRecipients, manualRows] =
    await Promise.all([
      db.election.findMany({
        where: { id: inIds },
        select: { id: true, status: true, endsAt: true, firstReminderDays: true, lastManualReminderAt: true },
      }),
      db.voter.groupBy({
        by: ["electionId"],
        where: { electionId: inIds, firstReminderSentAt: { not: null } },
        _count: { _all: true },
        _min: { firstReminderSentAt: true },
        _max: { firstReminderSentAt: true },
      }),
      db.voter.groupBy({
        by: ["electionId"],
        where: { electionId: inIds, secondReminderSentAt: { not: null } },
        _count: { _all: true },
        _min: { secondReminderSentAt: true },
        _max: { secondReminderSentAt: true },
      }),
      // Same eligibility as the sweep: invited, not voted, not yet sent this reminder.
      db.voter.groupBy({
        by: ["electionId"],
        where: { electionId: inIds, invitedAt: { not: null }, hasVoted: false, firstReminderSentAt: null },
        _count: { _all: true },
      }),
      db.voter.groupBy({
        by: ["electionId"],
        where: { electionId: inIds, invitedAt: { not: null }, hasVoted: false, secondReminderSentAt: null },
        _count: { _all: true },
      }),
      db.voter.groupBy({
        by: ["electionId"],
        where: { electionId: inIds, invitedAt: { not: null }, hasVoted: false },
        _count: { _all: true },
      }),
      db.manualReminder.findMany({
        where: { electionId: inIds },
        orderBy: { startedAt: "desc" },
        select: {
          id: true, electionId: true, startedAt: true, finishedAt: true, sentByEmail: true,
          recipientCount: true, sentCount: true, failedCount: true, stopReason: true,
        },
      }),
    ])

  const sentMap = (
    rows: { electionId: string; _count: { _all: number }; _min: Record<string, Date | null>; _max: Record<string, Date | null> }[],
    field: string,
  ) =>
    new Map(rows.map((r) => [r.electionId, { count: r._count._all, firstAt: r._min[field] ?? null, lastAt: r._max[field] ?? null }]))
  const countMap = (rows: { electionId: string; _count: { _all: number } }[]) =>
    new Map(rows.map((r) => [r.electionId, r._count._all]))

  const earlySentBy = sentMap(earlySent, "firstReminderSentAt")
  const finalSentBy = sentMap(finalSent, "secondReminderSentAt")
  const earlyPendingBy = countMap(earlyPending)
  const finalPendingBy = countMap(finalPending)
  const manualRecipientsBy = countMap(manualRecipients)

  const now = new Date()
  for (const e of elections) {
    result.set(
      e.id,
      compute(
        e,
        {
          earlySent: earlySentBy.get(e.id),
          finalSent: finalSentBy.get(e.id),
          earlyPending: earlyPendingBy.get(e.id) ?? 0,
          finalPending: finalPendingBy.get(e.id) ?? 0,
          manualRecipients: manualRecipientsBy.get(e.id) ?? 0,
        },
        manualRows.filter((m) => m.electionId === e.id),
        now,
      ),
    )
  }
  return result
}

export async function getReminderStatus(electionId: string): Promise<ReminderStatus | null> {
  return (await getReminderStatuses([electionId])).get(electionId) ?? null
}
