import { NextResponse } from "next/server"
import { getResultsForAccess } from "@/lib/results"
import { requireElectionAccess } from "@/lib/electionAccess"

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const gate = await requireElectionAccess(id, "VIEWER")
  if (!gate.ok) return gate.response

  const results = await getResultsForAccess(id, gate.access)
  return NextResponse.json(results)
}
