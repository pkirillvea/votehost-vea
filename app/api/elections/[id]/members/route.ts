import { NextResponse } from "next/server"
import { z } from "zod"
import { db } from "@/lib/db"
import { csrfCheck } from "@/lib/csrf"
import { requireElectionAccess } from "@/lib/electionAccess"
import { allowedMemberRoles, canManageElectionStaff } from "@/lib/electionAccessRules"
import { countGlobalAccounts, listElectionMembers } from "@/lib/electionMembers"
import { sendElectionAccessGranted } from "@/lib/email"
import { absolutizeUrl } from "@/lib/absolutize-url"
import { recordActivity } from "@/lib/recordActivity"

// GET: the election's people (organizers and above). Global accounts appear as a count only.
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const gate = await requireElectionAccess(id, "ORGANIZER")
  if (!gate.ok) return gate.response

  const [members, globalAccessCount] = await Promise.all([listElectionMembers(id), countGlobalAccounts()])
  return NextResponse.json({ members, globalAccessCount })
}

const AddMemberSchema = z.object({
  userId: z.string().min(1),
  role: z.enum(["ORGANIZER", "VIEWER"]),
})

// POST: an admin or global organizer adds an existing ORGANIZER/VIEWER account with a
// role it may hold.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const csrf = csrfCheck(req)
  if (csrf) return csrf
  const { id } = await params
  const gate = await requireElectionAccess(id, "ORGANIZER")
  if (!gate.ok) return gate.response
  if (!canManageElectionStaff(gate.access)) return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  const session = gate.access.session

  const parsed = AddMemberSchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues }, { status: 400 })
  const { userId, role } = parsed.data

  const [user, election] = await Promise.all([
    db.adminUser.findUnique({ where: { id: userId }, select: { id: true, email: true, role: true } }),
    db.election.findUniqueOrThrow({ where: { id }, select: { title: true } }),
  ])
  if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 })
  if (!allowedMemberRoles(user.role).includes(role)) {
    return NextResponse.json({ error: `A ${user.role.toLowerCase()} account can't be added as ${role.toLowerCase()}.` }, { status: 400 })
  }
  const existing = await db.electionMember.findUnique({ where: { electionId_userId: { electionId: id, userId } } })
  if (existing) return NextResponse.json({ error: "Already on this election." }, { status: 409 })

  await db.electionMember.create({ data: { electionId: id, userId, role, addedById: session.sub } })
  await sendElectionAccessGranted({
    recipientEmail: user.email,
    electionTitle: election.title,
    electionLink: absolutizeUrl(role === "ORGANIZER" ? `/elections/${id}` : `/elections/${id}/results`),
    role,
  })
  await recordActivity({
    session,
    action: "election.member_add",
    electionId: id,
    targetType: "user",
    targetId: user.id,
    targetLabel: user.email,
    metadata: { role },
  })
  return NextResponse.json({ ok: true }, { status: 201 })
}
