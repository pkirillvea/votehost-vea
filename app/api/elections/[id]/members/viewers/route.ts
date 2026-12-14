import { NextResponse } from "next/server"
import { z } from "zod"
import { db } from "@/lib/db"
import { csrfCheck } from "@/lib/csrf"
import { requireElectionAccess } from "@/lib/electionAccess"
import { addViewerByEmail } from "@/lib/electionMembers"
import { VIEWER_NOT_ASSIGNABLE_MESSAGE } from "@/lib/electionAccessRules"
import { rateLimit, rateLimitResponse } from "@/lib/rateLimit"

const EmailSchema = z.object({ email: z.string().trim().email() })

// POST { email }: invite a new viewer for this election, or claim an existing viewer
// who has no assignments. Anything else is refused without saying why.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const csrf = csrfCheck(req)
  if (csrf) return csrf
  const { id } = await params
  const gate = await requireElectionAccess(id, "ORGANIZER")
  if (!gate.ok) return gate.response
  const session = gate.access.session

  const rl = rateLimit(`members-add-viewer:${session.sub}`, { limit: 30, windowMs: 3_600_000 })
  if (!rl.ok) return rateLimitResponse(rl.resetAt)

  const parsed = EmailSchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 })

  const election = await db.election.findUniqueOrThrow({ where: { id }, select: { id: true, title: true } })
  const outcome = await addViewerByEmail(election, parsed.data.email, session)

  if (outcome === "new") return NextResponse.json({ outcome, message: "Invitation sent." }, { status: 201 })
  if (outcome === "assignable") return NextResponse.json({ outcome, message: "Added." }, { status: 201 })
  if (outcome === "already_here") {
    return NextResponse.json({ outcome, error: "Already on this election." }, { status: 409 })
  }
  return NextResponse.json({ outcome, error: VIEWER_NOT_ASSIGNABLE_MESSAGE }, { status: 409 })
}
