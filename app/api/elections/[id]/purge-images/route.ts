import { NextResponse } from "next/server"
import { purgeElectionImages } from "@/lib/imageRetention"
import { db } from "@/lib/db"
import { requireElectionAccess } from "@/lib/electionAccess"

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const gate = await requireElectionAccess(id, "ORGANIZER")
  if (!gate.ok) return gate.response

  const election = await db.election.findUnique({ where: { id }, select: { id: true, status: true } })
  if (!election) return NextResponse.json({ error: "Not found" }, { status: 404 })

  if (election.status === "ACTIVE") {
    return NextResponse.json({ error: "Cannot purge images for an active election" }, { status: 400 })
  }

  await purgeElectionImages(id)
  const updated = await db.election.findUnique({ where: { id }, select: { imagesPurgedAt: true } })
  return NextResponse.json({ purgedAt: updated?.imagesPurgedAt })
}
