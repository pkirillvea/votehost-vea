// When may an organizer send a manual reminder? One pure function, used by the
// send endpoint (enforcement), the status endpoint and the Reminders panel
// (display, re-evaluated client-side as time passes). No DB or server imports,
// so client components can use it.

/** Manual sends are spaced at least this far from any other reminder send. */
export const MANUAL_REMINDER_INTERVAL_MS = 4 * 60 * 60 * 1000
/** Manual sends are also held back when a scheduled reminder goes out within this window. */
export const SCHEDULED_SOON_MS = 60 * 60 * 1000

export type ScheduledKind = "early" | "final"

export type ManualRuleInput = {
  electionStatus: string
  manualSending: boolean
  /** Invited voters who haven't voted. */
  manualRecipients: number
  /** Start of the latest manual send. */
  lastManualAt: string | null
  /** Latest scheduled reminder actually sent to one of this election's voters. */
  lastScheduled: { kind: ScheduledKind; at: string } | null
  /** Scheduled reminders that will still send to someone (due or in the future). */
  upcoming: { kind: ScheduledKind; at: string }[]
}

export type ManualBlock =
  | { reason: "not_active" }
  | { reason: "sending" }
  | { reason: "no_recipients" }
  | { reason: "after_manual"; at: string; allowedAt: string }
  | { reason: "after_scheduled"; kind: ScheduledKind; at: string; allowedAt: string }
  | { reason: "scheduled_soon"; kind: ScheduledKind; at: string; allowedAt: string }

type TimedBlock = Extract<ManualBlock, { allowedAt: string }>

const iso = (ms: number) => new Date(ms).toISOString()

/** Why a manual reminder can't be sent right now, or null if it can. */
export function manualReminderBlock(input: ManualRuleInput, now: number): ManualBlock | null {
  if (input.electionStatus !== "ACTIVE") return { reason: "not_active" }
  if (input.manualSending) return { reason: "sending" }
  // Nobody to remind says more than a timing rule would.
  if (input.manualRecipients === 0) return { reason: "no_recipients" }

  const timed: TimedBlock[] = []
  if (input.lastManualAt) {
    const t = new Date(input.lastManualAt).getTime()
    timed.push({ reason: "after_manual", at: input.lastManualAt, allowedAt: iso(t + MANUAL_REMINDER_INTERVAL_MS) })
  }
  if (input.lastScheduled) {
    const t = new Date(input.lastScheduled.at).getTime()
    timed.push({
      reason: "after_scheduled", kind: input.lastScheduled.kind, at: input.lastScheduled.at,
      allowedAt: iso(t + MANUAL_REMINDER_INTERVAL_MS),
    })
  }
  for (const u of input.upcoming) {
    const t = new Date(u.at).getTime()
    // A due reminder (time already passed) goes out on the next cron tick.
    if (t - now <= SCHEDULED_SOON_MS) {
      timed.push({ reason: "scheduled_soon", kind: u.kind, at: u.at, allowedAt: iso(Math.max(t, now) + MANUAL_REMINDER_INTERVAL_MS) })
    }
  }
  // Of the timing rules in effect, report the one that holds sends back longest.
  const binding = timed
    .filter((b) => new Date(b.allowedAt).getTime() > now)
    .sort((a, b) => b.allowedAt.localeCompare(a.allowedAt))[0]
  return binding ?? null
}

const KIND_LABEL: Record<ScheduledKind, string> = { early: "Early", final: "Final" }

/**
 * One-sentence reason for a block. `time` formats an ISO timestamp as a clock
 * time and `inText` as a relative countdown ("in 42 min"), or null once passed.
 */
export function describeManualBlock(
  block: ManualBlock,
  fmt: { time: (iso: string) => string; inText: (iso: string) => string | null },
): string {
  const resume = (allowedAt: string) => {
    const rel = fmt.inText(allowedAt)
    return `${fmt.time(allowedAt)}${rel ? ` (${rel})` : ""}`
  }
  switch (block.reason) {
    case "not_active":
      return "Manual reminders can be sent once the election is active."
    case "sending":
      return "A manual reminder is sending now."
    case "no_recipients":
      return "Every invited voter has already voted."
    case "after_manual":
      return `A manual reminder went out at ${fmt.time(block.at)}. Next one allowed at ${resume(block.allowedAt)}.`
    case "after_scheduled":
      return `The ${KIND_LABEL[block.kind].toLowerCase()} reminder went out at ${fmt.time(block.at)}. Manual sends resume at ${resume(block.allowedAt)}.`
    case "scheduled_soon": {
      const rel = fmt.inText(block.at)
      const when = rel ? `goes out at ${fmt.time(block.at)} (${rel})` : "is going out now"
      return `${KIND_LABEL[block.kind]} reminder ${when}. Manual sends resume 4 hours after that.`
    }
  }
}
