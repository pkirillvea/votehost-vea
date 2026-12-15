import { db } from "@/lib/db"
import { storableReceipts, storableVotes } from "@/lib/ballotRows"

/**
 * Rewrites an election's Vote and BallotReceipt rows in random-key order, with
 * fresh random ids and no cast times. Call it when voting closes.
 *
 * While voting is open, the rows sit in the table in the order ballots were cast,
 * and each ballot's rows carry the same Postgres transaction id (xmin) as the
 * voter's "voted" update. Either one links a voter to their ballot for anyone
 * with database access or a plain pg_dump. After the rewrite, the rows are in
 * ballotId/receiptCode order and all share this transaction's id. The deleted
 * tuples are removed by autovacuum.
 *
 * Contents are unchanged, so the tally and its hash are unchanged.
 * See lib/ballotRows.ts.
 */
export async function rewriteBallotRows(electionId: string): Promise<{ votes: number; receipts: number }> {
  return db.$transaction(
    async (tx) => {
      const votes = await tx.vote.findMany({ where: { electionId } })
      const receipts = await tx.ballotReceipt.findMany({ where: { electionId } })
      if (votes.length === 0 && receipts.length === 0) return { votes: 0, receipts: 0 }
      await tx.vote.deleteMany({ where: { electionId } })
      await tx.ballotReceipt.deleteMany({ where: { electionId } })
      if (votes.length > 0) await tx.vote.createMany({ data: storableVotes(votes) })
      if (receipts.length > 0) await tx.ballotReceipt.createMany({ data: storableReceipts(receipts) })
      return { votes: votes.length, receipts: receipts.length }
    },
    { timeout: 120_000 },
  )
}

/** As rewriteBallotRows, but never fails the caller: closing must not depend on it. */
export async function rewriteBallotRowsSafely(electionId: string): Promise<void> {
  try {
    await rewriteBallotRows(electionId)
  } catch (err) {
    console.error(`[rewriteBallotRows] election=${electionId} failed; ballot rows keep their cast order:`, err)
  }
}
