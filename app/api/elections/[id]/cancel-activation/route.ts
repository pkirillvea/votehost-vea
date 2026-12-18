import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { csrfCheck } from "@/lib/csrf"
import { rateLimit, rateLimitResponse } from "@/lib/rateLimit"
import { sendActivationCancelledVoterNotices, sendActivationCancelledAdminNotice } from "@/lib/email"
import { recordActivity } from "@/lib/recordActivity"
import { requireElectionAccess } from "@/lib/electionAccess"

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const csrf = csrfCheck(req)
  if (csrf) return csrf

  const { id } = await params
  const gate = await requireElectionAccess(id, "ORGANIZER")
  if (!gate.ok) return gate.response
  const session = gate.access.session

  const rl = rateLimit(`cancel-activation:${id}`, { limit: 1, windowMs: 5 * 60 * 1000 })
  if (!rl.ok) return rateLimitResponse(rl.resetAt)

  const election = await db.election.findUnique({
    where: { id },
    select: { id: true, title: true, status: true, firstVoteAt: true, brandLogoUrl: true },
  })
  if (!election) return NextResponse.json({ error: "Not found" }, { status: 404 })
  if (election.status !== "ACTIVE") {
    return NextResponse.json({ error: "Election is not active." }, { status: 409 })
  }
  if (election.firstVoteAt) {
    return NextResponse.json(
      { error: "Votes have already been cast. To edit the ballot, use Discard & Reopen instead." },
      { status: 409 }
    )
  }

  const body = await req.json().catch(() => null)
  if (!body) return NextResponse.json({ error: "Invalid JSON" }, { status: 400 })

  const { confirmation, notifyVoters } = body as { confirmation?: string; notifyVoters?: unknown }
  // The organizer chooses whether invited voters get the "voting postponed"
  // email; there's no default, so an old or hand-made request can't email
  // everyone by leaving the field out.
  if (typeof notifyVoters !== "boolean") {
    return NextResponse.json({ error: "Choose whether to email the invited voters." }, { status: 400 })
  }
  if (confirmation !== election.title) {
    return NextResponse.json(
      { error: `Type the election title exactly to confirm: "${election.title}"` },
      { status: 400 }
    )
  }

  // Load invited voters before reverting so we can notify them
  const invitedVoters = await db.voter.findMany({
    where: { electionId: id, invitedAt: { not: null } },
    select: { name: true, email: true },
  })

  // Guarded update — closes the race window between our read and write:
  // only proceeds if the election is still ACTIVE with no votes. Bundled
  // with a voter reset so that re-activation re-fires invitations via the
  // existing `sendBallotInvitationsToUninvited` path (which keys on
  // `invitedAt: null`). Tokens are intentionally NOT rotated — voters keep
  // the same magic link, matching ElectionBuddy/OpaVote behavior.
  const [updated] = await db.$transaction([
    db.election.updateMany({
      where: { id, status: "ACTIVE", firstVoteAt: null },
      data: {
        status: "DRAFT",
        activatedAt: null,
        activatedById: null,
        startsAt: null,
        autoActivate: false,
        startReminderSentAt: null,
        autoActivateFailedNoticeSentAt: null,
      },
    }),
    db.voter.updateMany({
      where: { electionId: id },
      data: {
        invitedAt: null,
        firstReminderSentAt: null,
        secondReminderSentAt: null,
      },
    }),
  ])

  if (updated.count === 0) {
    return NextResponse.json(
      { error: "Votes have already been cast. To edit the ballot, use Discard & Reopen instead." },
      { status: 409 }
    )
  }

  if (notifyVoters) {
    sendActivationCancelledVoterNotices(invitedVoters, election.title, election.brandLogoUrl, election.id).catch((err) =>
      console.error("[cancel-activation] voter notifications threw:", err)
    )
  }
  sendActivationCancelledAdminNotice(election.title, session.email, invitedVoters.length, notifyVoters).catch((err) =>
    console.error("[cancel-activation] admin notification threw:", err)
  )

  await recordActivity({
    session,
    action: "election.cancel_activation",
    electionId: id,
    targetType: "election",
    targetId: id,
    targetLabel: election.title,
    metadata: { votersEmailed: notifyVoters, votersInvited: invitedVoters.length, votersNotified: notifyVoters ? invitedVoters.length : 0 },
  })

  return NextResponse.json({ ok: true, votersEmailed: notifyVoters, votersNotified: notifyVoters ? invitedVoters.length : 0 })
}
