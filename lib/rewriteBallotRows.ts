import { db } from "@/lib/db"
import { storableReceipts, storableVotes } from "@/lib/ballotRows"
import { recordActivity } from "@/lib/recordActivity"

/** The part of the Prisma client the rewrite uses; tests pass a fake. */
export type RewriteClient = Pick<typeof db, "$transaction" | "$executeRawUnsafe" | "election">
type Record = typeof recordActivity

/**
 * Rewrites an election's Vote and BallotReceipt rows in random-key order, with
 * fresh random ids and no cast times, and clears Election.ballotRewritePending.
 * Call it when voting closes, after setting ballotRewritePending in the same
 * update that closes the election.
 *
 * While voting is open, the rows sit in the table in the order ballots were cast,
 * and each ballot's rows carry the same Postgres transaction id (xmin) as the
 * voter's "voted" update. Either one links a voter to their ballot for anyone
 * with database access or a plain pg_dump. After the rewrite, the rows are in
 * ballotId/receiptCode order and all share this transaction's id.
 *
 * The deleted row versions keep their original transaction ids in the table
 * files until they are vacuumed, and autovacuum skips a table until about 50
 * rows plus 20% of it are dead, which a small election never reaches. So the
 * rewrite is followed by a VACUUM of both tables (best effort: it can't run in
 * a transaction, and a failure only leaves those versions until the next one).
 *
 * Contents are unchanged, so the tally and its hash are unchanged. If a ballot
 * is written or replaced while the rewrite runs (a request that got past the
 * status check just before the close), the delete counts no longer match what
 * was read, and the whole rewrite rolls back rather than lose that ballot.
 * See lib/ballotRows.ts.
 */
export async function rewriteBallotRows(
  electionId: string,
  client: RewriteClient = db,
): Promise<{ votes: number; receipts: number }> {
  const counts = await client.$transaction(
    async (tx) => {
      const votes = await tx.vote.findMany({ where: { electionId } })
      const receipts = await tx.ballotReceipt.findMany({ where: { electionId } })
      if (votes.length > 0 || receipts.length > 0) {
        const deletedVotes = await tx.vote.deleteMany({ where: { electionId } })
        const deletedReceipts = await tx.ballotReceipt.deleteMany({ where: { electionId } })
        if (deletedVotes.count !== votes.length || deletedReceipts.count !== receipts.length) {
          throw new Error(
            `ballot rows changed during the rewrite (read ${votes.length} votes and ${receipts.length} receipts, ` +
              `found ${deletedVotes.count} and ${deletedReceipts.count}); rolled back`,
          )
        }
        if (votes.length > 0) await tx.vote.createMany({ data: storableVotes(votes) })
        if (receipts.length > 0) await tx.ballotReceipt.createMany({ data: storableReceipts(receipts) })
      }
      await tx.election.update({ where: { id: electionId }, data: { ballotRewritePending: false } })
      return { votes: votes.length, receipts: receipts.length }
    },
    { timeout: 120_000 },
  )
  if (counts.votes > 0 || counts.receipts > 0) {
    await client.$executeRawUnsafe(`VACUUM "Vote", "BallotReceipt"`).catch((err: unknown) =>
      console.error(`[rewriteBallotRows] election=${electionId} VACUUM failed; old row versions stay until the next one:`, err),
    )
  }
  return counts
}

export type RewriteOutcome =
  | { ok: true; votes: number; receipts: number }
  | { ok: false; error: string }

/**
 * As rewriteBallotRows, but never throws: closing must not depend on it. A
 * failure leaves Election.ballotRewritePending set (setting it again in case
 * the caller didn't), is logged, and is recorded in the activity log. The
 * election's admin page then shows a warning with a retry button, and
 * retryPendingBallotRewrites runs it again when the app starts.
 */
export async function rewriteBallotRowsSafely(
  electionId: string,
  deps: { client?: RewriteClient; record?: Record } = {},
): Promise<RewriteOutcome> {
  const client = deps.client ?? db
  const record = deps.record ?? recordActivity
  try {
    return { ok: true, ...(await rewriteBallotRows(electionId, client)) }
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    console.error(`[rewriteBallotRows] election=${electionId} failed; ballot rows keep their cast order:`, err)
    const election = await client.election
      .update({ where: { id: electionId }, data: { ballotRewritePending: true }, select: { title: true } })
      .catch((e: unknown) => {
        console.error(`[rewriteBallotRows] election=${electionId} could not be marked as pending:`, e)
        return null
      })
    await record({
      system: true,
      action: "election.ballot_rewrite_failed",
      electionId,
      targetType: "election",
      targetId: electionId,
      targetLabel: election?.title ?? null,
      metadata: { error },
    }).catch(() => {})
    return { ok: false, error }
  }
}

/**
 * Retries the rewrite for every closed election still marked as pending. Run
 * on app start (instrumentation.ts). Elections still open are skipped: their
 * rewrite runs when they close.
 */
export async function retryPendingBallotRewrites(
  deps: { client?: RewriteClient; record?: Record } = {},
): Promise<Array<{ electionId: string } & RewriteOutcome>> {
  const client = deps.client ?? db
  const record = deps.record ?? recordActivity
  const pending = await client.election.findMany({
    where: { ballotRewritePending: true, status: { in: ["COMPLETED", "PENDING_REVIEW"] } },
    select: { id: true, title: true },
  })
  const results: Array<{ electionId: string } & RewriteOutcome> = []
  for (const { id, title } of pending) {
    const outcome = await rewriteBallotRowsSafely(id, { client, record })
    if (outcome.ok) {
      await record({
        system: true,
        action: "election.ballot_rewrite_retried",
        electionId: id,
        targetType: "election",
        targetId: id,
        targetLabel: title,
        metadata: { trigger: "startup" },
      }).catch(() => {})
    }
    results.push({ electionId: id, ...outcome })
  }
  return results
}
