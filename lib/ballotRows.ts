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
  createdAt?: unknown
  supersededAt?: Date | string | null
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

function startOfUtcDay(d: Date | string): Date {
  const x = new Date(d)
  return new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate()))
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

/** As scrubVote, for receipts; a superseded receipt keeps only the UTC day. */
export function scrubReceipt<T extends ReceiptRow>(
  r: T,
): Omit<T, "id" | "createdAt" | "supersededAt"> & { id: string; createdAt: null; supersededAt: Date | null } {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { id, createdAt, supersededAt, ...rest } = r
  return {
    ...rest,
    supersededAt: supersededAt ? startOfUtcDay(supersededAt) : null,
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
