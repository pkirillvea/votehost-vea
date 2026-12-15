import { NextResponse } from "next/server"
import { csrfCheck } from "@/lib/csrf"
import { db } from "@/lib/db"
import { requireElectionAccess } from "@/lib/electionAccess"
import { recordActivity } from "@/lib/recordActivity"
import { rewriteBallotRowsSafely } from "@/lib/rewriteBallotRows"

/**
 * POST /api/elections/[id]/ballot-rewrite
 *
 * Retries the close-time ballot-row rewrite (lib/rewriteBallotRows.ts) for a
 * closed election whose rewrite failed, i.e. ballotRewritePending is still set.
 * The rewrite doesn't change any ballot, so organizers may run it, like closing.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const csrf = csrfCheck(req)
  if (csrf) return csrf
  const { id } = await params
  const gate = await requireElectionAccess(id, "ORGANIZER")
  if (!gate.ok) return gate.response
  const session = gate.access.session

  const election = await db.election.findUnique({
    where: { id },
    select: { status: true, title: true, ballotRewritePending: true },
  })
  if (!election) return NextResponse.json({ error: "Not found" }, { status: 404 })
  if (election.status !== "COMPLETED" && election.status !== "PENDING_REVIEW") {
    return NextResponse.json({ error: "Voting hasn't closed yet; the rewrite runs when it does." }, { status: 409 })
  }
  if (!election.ballotRewritePending) {
    return NextResponse.json({ ok: true, alreadyDone: true })
  }

  const outcome = await rewriteBallotRowsSafely(id, { trigger: "manual" })
  if (!outcome.ok) {
    return NextResponse.json(
      // The error itself is in the server log and the activity log.
      { error: "The rewrite failed again. It will also be retried when the app restarts; see the activity log for the error." },
      { status: 500 },
    )
  }
  await recordActivity({
    session,
    action: "election.ballot_rewrite_retried",
    electionId: id,
    targetType: "election",
    targetId: id,
    targetLabel: election.title,
    metadata: { trigger: "manual", votes: outcome.votes, receipts: outcome.receipts },
  }).catch(() => {})
  return NextResponse.json({ ok: true })
}
