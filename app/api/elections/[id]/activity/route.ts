export const dynamic = "force-dynamic"

import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { requireElectionAccess } from "@/lib/electionAccess"

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: electionId } = await params
  const gate = await requireElectionAccess(electionId, "ORGANIZER")
  if (!gate.ok) return gate.response

  const url = new URL(req.url)
  const limit = Math.min(parseInt(url.searchParams.get("limit") ?? "200", 10), 500)
  const cursor = url.searchParams.get("cursor") ?? undefined

  const logs = await db.activityLog.findMany({
    where: { electionId },
    orderBy: { createdAt: "desc" },
    take: limit + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  })

  const nextCursor = logs.length > limit ? logs[limit - 1].id : null
  return NextResponse.json({ logs: logs.slice(0, limit), nextCursor })
}
