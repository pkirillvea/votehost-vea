export type CannotActivateReason = "no_ballot" | "no_contested" | "no_voters" | "past_endsAt"

export type CanActivateResult =
  | { ok: true }
  | { ok: false; reason: CannotActivateReason }

/**
 * Question types that don't make a contest on their own: an election needs at
 * least one question of another type before it can be activated.
 */
export const NON_CONTESTED_QUESTION_TYPES = ["UNCONTESTED", "COMMENT"] as const

/** Prisma where-clause for an election's contested questions. */
export const contestedQuestionWhere = (electionId: string) => ({
  electionId,
  type: { notIn: [...NON_CONTESTED_QUESTION_TYPES] },
})

export function canActivate(opts: {
  questionCount: number
  /** Questions that are neither UNCONTESTED nor COMMENT. */
  contestedCount: number
  voterCount: number
  endsAt?: Date | null
}): CanActivateResult {
  if (opts.questionCount === 0) return { ok: false, reason: "no_ballot" }
  if (opts.contestedCount === 0) return { ok: false, reason: "no_contested" }
  if (opts.voterCount === 0) return { ok: false, reason: "no_voters" }
  if (opts.endsAt && opts.endsAt <= new Date()) return { ok: false, reason: "past_endsAt" }
  return { ok: true }
}

export const CANNOT_ACTIVATE_MESSAGES: Record<CannotActivateReason, string> = {
  no_ballot: "Add at least one race to the ballot before activating.",
  no_contested: "Add at least one contested race before activating.",
  no_voters: "Add at least one voter before activating.",
  past_endsAt: "The election close date has already passed. Update it before activating.",
}
