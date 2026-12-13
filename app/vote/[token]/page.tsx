import { db } from "@/lib/db"
import ErrorScreen from "@/components/ballot/ErrorScreen"
import BallotForm from "@/components/ballot/BallotForm"
import { canActivate, contestedQuestionWhere } from "@/lib/canActivate"
import { findVoterIdByToken } from "@/lib/voterToken"
import { getDisplayTimeZone } from "@/lib/timezone"
import { getOrganizerContactEmail } from "@/lib/email"
import { getSystemBranding } from "@/lib/systemBranding"
import { resolveBranding } from "@/lib/brandingResolver"
import type { Metadata } from "next"

export async function generateMetadata(): Promise<Metadata> {
  const { orgName } = resolveBranding(await getSystemBranding())
  return { title: `${orgName} — Ballot` }
}

export default async function VotePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params

  // Phase 1: lightweight check — skips the questions/options join for invalid or
  // closed-election tokens (the common case for stale magic links in old emails).
  const [voterId, tz, contactEmail, systemBranding] = await Promise.all([
    findVoterIdByToken(token),
    getDisplayTimeZone(),
    getOrganizerContactEmail(),
    getSystemBranding(),
  ])
  // Unknown link → system branding; once the election is known, its override applies.
  const fallbackBranding = resolveBranding(systemBranding)

  if (!voterId) return <ErrorScreen type="invalid" contactEmail={contactEmail} branding={fallbackBranding} />

  const quick = await db.voter.findUnique({
    where: { id: voterId },
    select: {
      id: true,
      hasVoted: true,
      election: {
        select: {
          id: true,
          status: true,
          startsAt: true,
          endsAt: true,
          autoActivate: true,
          allowBallotReplacement: true,
          brandLogoUrl: true,
          _count: { select: { questions: true, voters: true } },
        },
      },
    },
  })

  if (!quick) return <ErrorScreen type="invalid" contactEmail={contactEmail} branding={fallbackBranding} />

  const branding = resolveBranding(systemBranding, quick.election.brandLogoUrl)
  const now = new Date()

  // Lazy auto-activation safety net: if cron hasn't ticked yet but startsAt has passed.
  if (
    quick.election.status === "DRAFT" &&
    quick.election.autoActivate &&
    quick.election.startsAt &&
    quick.election.startsAt <= now
  ) {
    const check = canActivate({
      questionCount: quick.election._count.questions,
      contestedCount: await db.question.count({ where: contestedQuestionWhere(quick.election.id) }),
      voterCount: quick.election._count.voters,
      endsAt: quick.election.endsAt,
    })
    if (check.ok) {
      await db.election.update({
        where: { id: quick.election.id },
        data: { status: "ACTIVE", activatedAt: quick.election.startsAt, activatedById: null },
      })
      // Re-read with updated status by falling through — treat as ACTIVE below.
      quick.election.status = "ACTIVE"
    }
  }

  // Future startsAt (DRAFT or ACTIVE) → save-the-date with concrete open date.
  if (quick.election.startsAt && now < quick.election.startsAt) {
    return <ErrorScreen branding={branding} type="not-open" startsAt={quick.election.startsAt.toISOString()} timeZone={tz} />
  }
  // DRAFT with no startsAt, or past startsAt the organizer hasn't activated yet.
  if (quick.election.status === "DRAFT") return <ErrorScreen branding={branding} type="draft-pending" contactEmail={contactEmail} />
  // Genuinely finished (COMPLETED), or ACTIVE but past endsAt.
  if (quick.election.status !== "ACTIVE") return <ErrorScreen branding={branding} type="closed" />
  if (quick.election.endsAt && now > quick.election.endsAt) return <ErrorScreen branding={branding} type="closed" />

  // Already voted: allow replacement if enabled, otherwise show error screen.
  if (quick.hasVoted) {
    if (!quick.election.allowBallotReplacement) {
      return <ErrorScreen branding={branding} type="already-voted" />
    }
    // Fall through to Phase 2 with replaceMode=true — election is open and replacement is enabled.
  }

  // Phase 2: active election — load the full ballot.
  const voter = await db.voter.findUnique({
    where: { id: quick.id },
    include: {
      election: {
        include: {
          questions: {
            include: { options: { orderBy: { order: "asc" } } },
            orderBy: { order: "asc" },
          },
        },
      },
    },
  })

  if (!voter) return <ErrorScreen type="invalid" contactEmail={contactEmail} branding={branding} />

  return (
    <BallotForm
      token={token}
      electionId={voter.election.id}
      electionTitle={voter.election.title}
      branding={branding}
      electionDescription={voter.election.description ?? undefined}
      replaceMode={quick.hasVoted}
      questions={voter.election.questions.map((q) => ({
        id: q.id,
        text: q.text,
        description: q.description ?? undefined,
        type: q.type,
        required: q.required,
        allowWriteIn: q.allowWriteIn,
        writeInSlots: q.writeInSlots ?? undefined,
        maxSelections: q.maxSelections ?? undefined,
        randomizeOptions: q.randomizeOptions,
        showOptionAvatars: q.showOptionAvatars,
        options: q.options.map((o) => ({
          id: o.id,
          text: o.text,
          bio: o.bio ?? undefined,
          photoUrl: o.photoUrl ?? undefined,
          website: o.website ?? undefined,
        })),
      }))}
    />
  )
}
