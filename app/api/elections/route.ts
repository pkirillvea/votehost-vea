import { NextResponse } from "next/server"
import { getSession, requireRole } from "@/lib/auth"
import { db } from "@/lib/db"
import { ElectionSchema } from "@/lib/validations"
import { electionScopeWhere } from "@/lib/electionAccess"
import { checkInitialPeople, createElectionWithPeople, InitialPeopleSchema } from "@/lib/electionMembers"

export async function GET() {
  const session = await getSession()
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  const elections = await db.election.findMany({
    where: electionScopeWhere(session),
    orderBy: { createdAt: "desc" },
    include: { _count: { select: { voters: true } } },
  })

  const electionIds = elections.map((e) => e.id)
  const votedCountRows = electionIds.length > 0
    ? await db.voter.groupBy({
        by: ["electionId"],
        where: { electionId: { in: electionIds }, hasVoted: true },
        _count: { _all: true },
      })
    : []
  const votedByElection = new Map(votedCountRows.map((r) => [r.electionId, r._count._all]))

  const withVotedCount = elections.map((e) => ({
    ...e,
    votedCount: votedByElection.get(e.id) ?? 0,
  }))

  return NextResponse.json(withVotedCount)
}

export async function POST(req: Request) {
  // Only admins create elections (canCreateElections)
  const session = await requireRole("ADMIN")
  if (!session) return NextResponse.json({ error: "Forbidden" }, { status: 403 })

  const body = await req.json()
  const parsed = ElectionSchema.safeParse(body)
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues }, { status: 400 })

  // Optional people chosen in the creation form: existing accounts and new invites.
  const people = InitialPeopleSchema.safeParse(body?.people ?? {})
  if (!people.success) return NextResponse.json({ error: "Invalid people list." }, { status: 400 })
  const peopleProblem = await checkInitialPeople(people.data)
  if (peopleProblem) return NextResponse.json({ error: peopleProblem }, { status: 409 })

  // Records election.create, then each person added or invited.
  const election = await createElectionWithPeople(parsed.data, people.data, session)
  return NextResponse.json(election, { status: 201 })
}
