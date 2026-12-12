import { sendBallotInvitation, type SendResult } from "@/lib/email"
import { recordVoterSendResult } from "@/lib/recordVoterSendResult"
import { generateVoterToken, appendVoterToken } from "@/lib/voterToken"

export type ReminderMode = "reminder-early" | "reminder-final"

export type ReminderElection = {
  id: string
  title: string
  emailSubject: string | null
  emailMessage: string | null
  emailLogoUrl: string | null
  brandLogoUrl: string | null
  emailFooter: string | null
  endsAt: Date | null
}

export type ReminderContext = {
  baseUrl: string
  daysLeft: number | null
  totalVoters: number
  votedCount: number
}

/**
 * Send one reminder email to one voter: mint a fresh ballot link, send the
 * reminder template, and record the per-voter send status. Shared by the
 * scheduled reminder sweep and the manual "Send reminder now" action.
 * Callers decide what (if anything) to mark on the voter afterwards.
 */
export async function sendReminderToVoter(
  voter: { id: string; name: string; email: string },
  election: ReminderElection,
  mode: ReminderMode,
  ctx: ReminderContext,
): Promise<SendResult> {
  const { token, tokenHash } = generateVoterToken()
  await appendVoterToken(voter.id, tokenHash)

  const result = await sendBallotInvitation(
    {
      voterName: voter.name,
      voterEmail: voter.email,
      electionTitle: election.title,
      magicLink: `${ctx.baseUrl}/vote/${token}`,
      emailSubject: election.emailSubject,
      emailMessage: election.emailMessage,
      emailLogoUrl: election.emailLogoUrl,
      brandLogoUrl: election.brandLogoUrl,
      emailFooter: election.emailFooter,
      endsAt: election.endsAt?.toISOString() ?? null,
      daysLeft: ctx.daysLeft,
      totalVoters: ctx.totalVoters,
      votedCount: ctx.votedCount,
      voterId: voter.id,
      electionId: election.id,
    },
    mode
  )

  await recordVoterSendResult(voter.id, result).catch(() => {})
  return result
}
