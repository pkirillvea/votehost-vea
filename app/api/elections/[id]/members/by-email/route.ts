import { NextResponse } from "next/server"
import { z } from "zod"
import { db } from "@/lib/db"
import { csrfCheck } from "@/lib/csrf"
import { requireElectionAccess } from "@/lib/electionAccess"
import { addMemberByEmail } from "@/lib/electionMembers"
import { canManageElectionStaff } from "@/lib/electionAccessRules"
import { rateLimit, rateLimitResponse } from "@/lib/rateLimit"

const BodySchema = z.object({
  email: z.string().trim().email(),
  role: z.enum(["ORGANIZER", "VIEWER"]).default("VIEWER"),
})

// POST { email, role? }: invite a new account for this election, or add an existing one.
// Election organizers add viewers only (a new viewer, or an unassigned viewer account);
// anything else is refused without saying why. Admins and global organizers may add any
// organizer or viewer account, as organizer or viewer.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const csrf = csrfCheck(req)
  if (csrf) return csrf
  const { id } = await params
  const gate = await requireElectionAccess(id, "ORGANIZER")
  if (!gate.ok) return gate.response
  const session = gate.access.session
  const manage = canManageElectionStaff(gate.access)

  const rl = rateLimit(`members-add-viewer:${session.sub}`, { limit: 30, windowMs: 3_600_000 })
  if (!rl.ok) return rateLimitResponse(rl.resetAt)

  const parsed = BodySchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 })
  const { email, role } = parsed.data
  if (role === "ORGANIZER" && !manage) {
    return NextResponse.json({ error: "Only an admin can add an organizer." }, { status: 403 })
  }

  const election = await db.election.findUniqueOrThrow({ where: { id }, select: { id: true, title: true } })
  const result = await addMemberByEmail(election, email, role, manage, session)

  if (result.outcome === "new") return NextResponse.json({ outcome: "new", message: "Invitation sent." }, { status: 201 })
  if (result.outcome === "assignable") return NextResponse.json({ outcome: "assignable", message: "Added." }, { status: 201 })
  if (result.outcome === "already_here") {
    return NextResponse.json({ outcome: "already_here", error: "Already on this election." }, { status: 409 })
  }
  return NextResponse.json({ outcome: "not_assignable", error: result.message }, { status: 409 })
}
