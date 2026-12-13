import { db } from "@/lib/db"
import { NON_CONTESTED_QUESTION_TYPES, type CannotActivateReason } from "@/lib/canActivate"

export type ScheduledElectionWarning = {
  reason: CannotActivateReason
  label: string
  href: string
}

export type ScheduledElection = {
  id: string
  title: string
  startsAt: string
  warnings: ScheduledElectionWarning[]
}

export async function getScheduledFutureElections(): Promise<ScheduledElection[]> {
  const now = new Date()
  const candidates = await db.election.findMany({
    where: {
      archived: false,
      status: "DRAFT",
      autoActivate: true,
      startsAt: { gt: now },
    },
    select: {
      id: true,
      title: true,
      startsAt: true,
      endsAt: true,
      _count: { select: { questions: true, voters: true } },
    },
    orderBy: { startsAt: "asc" },
  })

  const contested = await db.question.groupBy({
    by: ["electionId"],
    where: { electionId: { in: candidates.map((e) => e.id) }, type: { notIn: [...NON_CONTESTED_QUESTION_TYPES] } },
    _count: { _all: true },
  })
  const contestedBy = new Map(contested.map((r) => [r.electionId, r._count._all]))

  return candidates.map((e) => {
    const warnings: ScheduledElectionWarning[] = []
    if (e._count.questions === 0) {
      warnings.push({ reason: "no_ballot", label: "Needs ballot questions", href: `/elections/${e.id}/ballot` })
    } else if ((contestedBy.get(e.id) ?? 0) === 0) {
      warnings.push({ reason: "no_contested", label: "Needs a contested race", href: `/elections/${e.id}/ballot` })
    }
    if (e._count.voters === 0) {
      warnings.push({ reason: "no_voters", label: "Needs voters", href: `/elections/${e.id}/voters` })
    }
    if (e.endsAt && e.endsAt <= now) {
      warnings.push({ reason: "past_endsAt", label: "End date already passed", href: `/elections/${e.id}` })
    }
    return {
      id: e.id,
      title: e.title,
      startsAt: e.startsAt!.toISOString(),
      warnings,
    }
  })
}
