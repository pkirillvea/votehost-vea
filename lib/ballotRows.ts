// Ballot secrecy for stored and exported ballot rows.
//
// Voter.votedAt is written in the same transaction as a ballot's Vote and
// BallotReceipt rows. Anything on the ballot side that records when, or in what
// order, a ballot was cast lines ballots up with voters: a timestamp, a
// time-ordered id (cuid), or simply the order rows were inserted in, which is
// the order a plain SELECT, a backup or an export returns them.
//
// So ballot rows carry no time (createdAt is null, ids are random UUIDs), are
// listed in an order derived from random values (ballotId, receiptCode, id),
// and are rewritten in that order when voting closes (rewriteBallotRows), which
// also gives them all the same Postgres transaction id (xmin).
//
// A superseded receipt (its ballot was replaced) keeps nothing but its code:
// supersededAt holds a fixed marker rather than a date, and the hash and id of
// the deleted ballot are cleared. A replacement is visible elsewhere (the
// activity log records when one happened), so a replacement date, or the old
// ballot's hash, would tell anyone who knows who replaced which receipt was
// theirs and what their first ballot said.

import { randomUUID } from "node:crypto"

type VoteRow = {
  id?: string
  electionId: string
  questionId: string
  optionId?: string | null
  rank?: number | null
  writeInText?: string | null
  ballotId?: string | null
  createdAt?: unknown
}

type ReceiptRow = {
  id?: string
  electionId: string
  receiptCode: string
  ballotHash: string
  ballotId?: string | null
  createdAt?: unknown
  supersededAt?: Date | string | null
}

/**
 * The only value supersededAt ever holds: "superseded", with no date. A
 * timestamp column keeps the schema unchanged, so older code still reads any
 * non-null value as superseded.
 */
export const SUPERSEDED_MARKER = new Date(0)

/** Stands in for the deleted ballot's hash on a superseded receipt. */
export const SUPERSEDED_BALLOT_HASH = "superseded"

/** The fields a receipt gets when its ballot is replaced. */
export function supersededReceiptFields() {
  return { supersededAt: SUPERSEDED_MARKER, ballotHash: SUPERSEDED_BALLOT_HASH, ballotId: null }
}

const cmp = (a: string | number | null | undefined, b: string | number | null | undefined): number => {
  const x = a ?? "", y = b ?? ""
  if (typeof x === "number" && typeof y === "number") return x - y
  return String(x) < String(y) ? -1 : String(x) > String(y) ? 1 : 0
}

/** Storage and export order for votes: by random keys only, never by insertion. */
export function compareVotes(a: VoteRow, b: VoteRow): number {
  return (
    cmp(a.electionId, b.electionId) ||
    cmp(a.ballotId, b.ballotId) ||
    cmp(a.questionId, b.questionId) ||
    cmp(a.rank, b.rank) ||
    cmp(a.optionId, b.optionId) ||
    cmp(a.writeInText, b.writeInText) ||
    cmp(a.id, b.id)
  )
}

/** Storage and export order for receipts: by receipt code (random). */
export function compareReceipts(a: ReceiptRow, b: ReceiptRow): number {
  return cmp(a.electionId, b.electionId) || cmp(a.receiptCode, b.receiptCode)
}

/**
 * A vote row without anything that records when it was cast: a fresh random id
 * and no createdAt. Used for backups, restores of older archives and the
 * close-time rewrite.
 */
export function scrubVote<T extends VoteRow>(v: T): Omit<T, "id" | "createdAt"> & { id: string; createdAt: null } {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { id, createdAt, ...rest } = v
  return { ...rest, id: randomUUID(), createdAt: null }
}

/**
 * As scrubVote, for receipts. A superseded receipt also loses its date and the
 * deleted ballot's hash and id (see supersededReceiptFields).
 */
export function scrubReceipt<T extends ReceiptRow>(
  r: T,
): Omit<T, "id" | "createdAt" | "supersededAt" | "ballotHash" | "ballotId"> & {
  id: string
  createdAt: null
  supersededAt: Date | null
  ballotHash: string
  ballotId: string | null
} {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { id, createdAt, supersededAt, ballotHash, ballotId, ...rest } = r
  return {
    ...rest,
    ...(supersededAt
      ? supersededReceiptFields()
      : { supersededAt: null, ballotHash, ballotId: ballotId ?? null }),
    id: randomUUID(),
    createdAt: null,
  }
}

/** Scrubbed and sorted copies, ready to store or export. */
export function storableVotes<T extends VoteRow>(votes: T[]) {
  return votes.map(scrubVote).sort(compareVotes)
}
export function storableReceipts<T extends ReceiptRow>(receipts: T[]) {
  return receipts.map(scrubReceipt).sort(compareReceipts)
}
