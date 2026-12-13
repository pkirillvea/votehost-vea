import { db } from "@/lib/db"
import type { SessionPayload } from "@/lib/auth"
import { recordActivity } from "@/lib/recordActivity"
import { sendReminderToVoter, type ReminderElection } from "@/lib/reminderSend"
import { getReminderStatus } from "@/lib/reminderStatus"
import { MANUAL_REMINDER_INTERVAL_MS, type ManualBlock } from "@/lib/manualReminderRule"

const ONE_DAY_MS = 24 * 60 * 60 * 1000

type Actor = Pick<SessionPayload, "sub" | "email" | "role">
type Recipient = { id: string; name: string; email: string }

/** Who a manual reminder goes to: invited voters who haven't voted. */
export const manualReminderRecipientWhere = (electionId: string) => ({
  electionId,
  invitedAt: { not: null },
  hasVoted: false,
})

export type ManualReminderJob = {
  reminderId: string
  election: ReminderElection
  recipients: Recipient[]
  actor: Actor
}

export type StartManualReminderResult =
  | { ok: true; job: ManualReminderJob }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "blocked"; block: ManualBlock }

/**
 * Validate and claim a manual reminder send. On success the rate-limit slot is
 * taken and a ManualReminder row exists; pass the job to runManualReminder
 * (normally inside after()). The scheduled-reminder fields on Voter are never
 * read or written here.
 */
export async function startManualReminder(electionId: string, actor: Actor): Promise<StartManualReminderResult> {
  // The send rule (lib/manualReminderRule.ts) is evaluated on the same status the
  // panel shows, so the server refuses exactly what the panel disables.
  const status = await getReminderStatus(electionId)
  if (!status) return { ok: false, reason: "not_found" }
  if (status.manualBlock) return { ok: false, reason: "blocked", block: status.manualBlock }

  const election = await db.election.findUnique({
    where: { id: electionId },
    select: {
      id: true, status: true, title: true, endsAt: true,
      emailSubject: true, emailMessage: true, emailLogoUrl: true, brandLogoUrl: true, emailFooter: true,
    },
  })
  if (!election) return { ok: false, reason: "not_found" }

  const recipients = await db.voter.findMany({
    where: manualReminderRecipientWhere(electionId),
    select: { id: true, name: true, email: true },
    orderBy: { name: "asc" },
  })
  // Nobody to remind: don't spend the slot.
  if (recipients.length === 0) return { ok: false, reason: "blocked", block: { reason: "no_recipients" } }

  // Atomic claim against a concurrent "Send reminder now": only one request can
  // move lastManualReminderAt forward per interval.
  const now = new Date()
  const claimed = await db.election.updateMany({
    where: {
      id: electionId,
      status: "ACTIVE",
      OR: [
        { lastManualReminderAt: null },
        { lastManualReminderAt: { lte: new Date(now.getTime() - MANUAL_REMINDER_INTERVAL_MS) } },
      ],
    },
    data: { lastManualReminderAt: now },
  })
  if (claimed.count === 0) {
    const current = await getReminderStatus(electionId)
    return {
      ok: false,
      reason: "blocked",
      block: current?.manualBlock ?? { reason: current?.electionStatus === "ACTIVE" ? "sending" : "not_active" },
    }
  }

  const reminder = await db.manualReminder.create({
    data: {
      electionId,
      sentById: actor.sub,
      sentByEmail: actor.email,
      startedAt: now,
      recipientCount: recipients.length,
    },
    select: { id: true },
  })

  const reminderElection: ReminderElection = {
    id: election.id,
    title: election.title,
    endsAt: election.endsAt,
    emailSubject: election.emailSubject,
    emailMessage: election.emailMessage,
    emailLogoUrl: election.emailLogoUrl,
    brandLogoUrl: election.brandLogoUrl,
    emailFooter: election.emailFooter,
  }
  return { ok: true, job: { reminderId: reminder.id, election: reminderElection, recipients, actor } }
}

/** Send the claimed reminder, writing progress to the ManualReminder row as it goes. */
export async function runManualReminder(job: ManualReminderJob): Promise<void> {
  const { reminderId, election, recipients, actor } = job
  const baseUrl = process.env.NEXTAUTH_URL ?? "http://localhost:3000"
  let sent = 0
  let failed = 0
  let stopReason: string | null = null

  try {
    const [totalVoters, votedCount] = await Promise.all([
      db.voter.count({ where: { electionId: election.id } }),
      db.voter.count({ where: { electionId: election.id, hasVoted: true } }),
    ])
    const daysLeft = election.endsAt
      ? Math.max(1, Math.ceil((election.endsAt.getTime() - Date.now()) / ONE_DAY_MS))
      : null

    for (const voter of recipients) {
      let ok = false
      let quota = false
      try {
        const result = await sendReminderToVoter(voter, election, "reminder-early", {
          baseUrl, daysLeft, totalVoters, votedCount,
        })
        ok = !result.error
        quota = result.classification === "quota"
        if (result.error) console.error("[manualReminder] send failed for", voter.email, result.error)
      } catch (err) {
        console.error("[manualReminder] send threw for", voter.email, err)
      }

      if (ok) sent++
      else failed++
      await db.manualReminder.update({
        where: { id: reminderId },
        data: ok ? { sentCount: { increment: 1 } } : { failedCount: { increment: 1 } },
      })

      // Provider quota exhausted: the rest would fail too.
      if (quota) {
        stopReason = "quota"
        break
      }
    }
  } catch (err) {
    console.error("[manualReminder] run failed", reminderId, err)
    stopReason = "error"
  } finally {
    await db.manualReminder
      .update({ where: { id: reminderId }, data: { finishedAt: new Date(), stopReason } })
      .catch((err) => console.error("[manualReminder] could not mark finished", reminderId, err))
    await recordActivity({
      session: actor,
      action: "election.manual_reminder",
      electionId: election.id,
      targetType: "election",
      targetId: election.id,
      targetLabel: election.title,
      metadata: { sent, failed, eligibleCount: recipients.length, ...(stopReason ? { stopReason } : {}) },
    })
  }
}
