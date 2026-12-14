import { NextResponse } from "next/server"
import { z } from "zod"
import { db } from "@/lib/db"
import { csrfCheck } from "@/lib/csrf"
import { requireElectionAccess } from "@/lib/electionAccess"
import { allowedMemberRoles } from "@/lib/electionAccessRules"
import { recordActivity } from "@/lib/recordActivity"

type Params = { params: Promise<{ id: string; userId: string }> }

const RoleSchema = z.object({ role: z.enum(["ORGANIZER", "VIEWER"]) })

// PATCH: admin changes a member's role on this election.
export async function PATCH(req: Request, { params }: Params) {
  const csrf = csrfCheck(req)
  if (csrf) return csrf
  const { id, userId } = await params
  const gate = await requireElectionAccess(id, "ADMIN")
  if (!gate.ok) return gate.response

  const parsed = RoleSchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues }, { status: 400 })

  const member = await db.electionMember.findUnique({
    where: { electionId_userId: { electionId: id, userId } },
    select: { role: true, user: { select: { email: true, role: true } } },
  })
  if (!member) return NextResponse.json({ error: "Not found" }, { status: 404 })
  if (!allowedMemberRoles(member.user.role).includes(parsed.data.role)) {
    return NextResponse.json({ error: `A ${member.user.role.toLowerCase()} account can't be ${parsed.data.role.toLowerCase()} here.` }, { status: 400 })
  }

  await db.electionMember.update({
    where: { electionId_userId: { electionId: id, userId } },
    data: { role: parsed.data.role },
  })
  await recordActivity({
    session: gate.access.session,
    action: "election.member_role_change",
    electionId: id,
    targetType: "user",
    targetId: userId,
    targetLabel: member.user.email,
    metadata: { from: member.role, to: parsed.data.role },
  })
  return NextResponse.json({ ok: true })
}

// DELETE: organizers may remove viewers; admins may remove anyone.
export async function DELETE(req: Request, { params }: Params) {
  const csrf = csrfCheck(req)
  if (csrf) return csrf
  const { id, userId } = await params
  const gate = await requireElectionAccess(id, "ORGANIZER")
  if (!gate.ok) return gate.response

  const member = await db.electionMember.findUnique({
    where: { electionId_userId: { electionId: id, userId } },
    select: { role: true, user: { select: { email: true } } },
  })
  if (!member) return NextResponse.json({ error: "Not found" }, { status: 404 })
  if (gate.access.role !== "ADMIN" && member.role !== "VIEWER") {
    return NextResponse.json({ error: "Only an admin can remove an organizer." }, { status: 403 })
  }

  await db.electionMember.delete({ where: { electionId_userId: { electionId: id, userId } } })
  await recordActivity({
    session: gate.access.session,
    action: "election.member_remove",
    electionId: id,
    targetType: "user",
    targetId: userId,
    targetLabel: member.user.email,
    metadata: { role: member.role },
  })
  return NextResponse.json({ ok: true })
}
