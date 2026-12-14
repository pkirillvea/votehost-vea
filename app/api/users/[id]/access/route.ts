import { NextResponse } from "next/server"
import { requireRole } from "@/lib/auth"
import { db } from "@/lib/db"
import { csrfCheck } from "@/lib/csrf"
import { UserAccessSchema } from "@/lib/validations"
import { allowedMemberRoles } from "@/lib/electionAccessRules"
import { recordActivity } from "@/lib/recordActivity"

// PUT { global, memberships: [{ electionId, role }] }: admin sets an organizer/viewer
// account's election access. Replaces all of its memberships.
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const csrf = csrfCheck(req)
  if (csrf) return csrf
  const session = await requireRole("ADMIN")
  if (!session) return NextResponse.json({ error: "Forbidden" }, { status: 403 })

  const { id } = await params
  const parsed = UserAccessSchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
  const { global, memberships } = parsed.data

  const user = await db.adminUser.findUnique({
    where: { id },
    select: { email: true, role: true, global: true, memberships: { select: { electionId: true, role: true } } },
  })
  if (!user) return NextResponse.json({ error: "Not found" }, { status: 404 })
  if (user.role !== "ORGANIZER" && user.role !== "VIEWER") {
    return NextResponse.json({ error: "Only organizer and viewer accounts have per-election access." }, { status: 400 })
  }
  const allowed = allowedMemberRoles(user.role)
  if (memberships.some((m) => !allowed.includes(m.role))) {
    return NextResponse.json({ error: "A viewer account can only be a viewer on an election." }, { status: 400 })
  }
  const ids = memberships.map((m) => m.electionId)
  if (new Set(ids).size !== ids.length) {
    return NextResponse.json({ error: "An election is listed twice." }, { status: 400 })
  }
  if (ids.length > 0 && (await db.election.count({ where: { id: { in: ids } } })) !== ids.length) {
    return NextResponse.json({ error: "One of the elections no longer exists." }, { status: 400 })
  }

  const beforeById = new Map(user.memberships.map((m) => [m.electionId, m.role]))
  await db.$transaction(async (tx) => {
    await tx.adminUser.update({ where: { id }, data: { global } })
    await tx.electionMember.deleteMany({ where: { userId: id, electionId: { notIn: ids } } })
    for (const m of memberships) {
      const prev = beforeById.get(m.electionId)
      if (prev === m.role) continue
      await tx.electionMember.upsert({
        where: { electionId_userId: { electionId: m.electionId, userId: id } },
        update: { role: m.role },
        create: { electionId: m.electionId, userId: id, role: m.role, addedById: session.sub },
      })
    }
  })

  await recordActivity({
    session,
    action: "user.access_change",
    targetType: "user",
    targetId: id,
    targetLabel: user.email,
    metadata: {
      global: { from: user.global, to: global },
      added: memberships.filter((m) => !beforeById.has(m.electionId)).map((m) => m.electionId),
      removed: user.memberships.filter((m) => !ids.includes(m.electionId)).map((m) => m.electionId),
    },
  })
  return NextResponse.json({ ok: true })
}
