import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { requireElectionAccess } from "@/lib/electionAccess"

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: electionId } = await params
  const gate = await requireElectionAccess(electionId, "ORGANIZER")
  if (!gate.ok) return gate.response

  const election = await db.election.findUnique({ where: { id: electionId } })
  if (!election) return NextResponse.json({ error: "Not found" }, { status: 404 })
  if (election.status !== "COMPLETED") {
    return NextResponse.json({ error: "Election is not completed." }, { status: 409 })
  }

  await db.election.update({
    where: { id: electionId },
    data: { dashboardDismissedAt: new Date() },
  })

  return NextResponse.json({ dismissed: true })
}
