import { performance } from "node:perf_hooks"
import { Client } from "pg"
import { db } from "@/lib/db"
import { SUPERSEDED_BALLOT_HASH, SUPERSEDED_MARKER } from "@/lib/ballotRows"
import { recordActivity } from "@/lib/recordActivity"

/** The part of the Prisma client the rewrite uses; tests pass a fake. */
export type RewriteClient = Pick<typeof db, "$transaction" | "election">
type Record = typeof recordActivity
type Tx = Parameters<Parameters<typeof db.$transaction>[0]>[0]

/** Rewrites one election's ballot rows inside the caller's transaction. */
export type RowRewriter = (tx: Tx, electionId: string) => Promise<{ votes: number; receipts: number }>

/**
 * The row rewrite, done entirely in Postgres. Reading the rows into Node and
 * writing them back through Prisma took 33 seconds for 50,000 Vote rows and
 * blocked the app's event loop meanwhile, so ballot submissions to other
 * elections timed out. In SQL it takes well under a second.
 *
 * Copies the election's rows into temporary tables, deletes them, gives the
 * copies fresh random ids and no time (and reduces superseded receipts to the
 * marker, see lib/ballotRows.ts), and inserts them back ordered by random keys
 * only. The same as storableVotes/storableReceipts, which backups use.
 */
export const rewriteRowsInDatabase: RowRewriter = async (tx, electionId) => {
  await tx.$executeRawUnsafe(`CREATE TEMP TABLE "_rewrite_vote" (LIKE "Vote") ON COMMIT DROP`)
  await tx.$executeRawUnsafe(`CREATE TEMP TABLE "_rewrite_receipt" (LIKE "BallotReceipt") ON COMMIT DROP`)
  const votes = await tx.$executeRawUnsafe(`INSERT INTO "_rewrite_vote" SELECT * FROM "Vote" WHERE "electionId" = $1`, electionId)
  const receipts = await tx.$executeRawUnsafe(
    `INSERT INTO "_rewrite_receipt" SELECT * FROM "BallotReceipt" WHERE "electionId" = $1`,
    electionId,
  )
  if (votes === 0 && receipts === 0) return { votes, receipts }
  // Each statement sees the latest committed data, so a ballot committed or
  // replaced since the copy changes these counts.
  const deletedVotes = await tx.$executeRawUnsafe(`DELETE FROM "Vote" WHERE "electionId" = $1`, electionId)
  const deletedReceipts = await tx.$executeRawUnsafe(`DELETE FROM "BallotReceipt" WHERE "electionId" = $1`, electionId)
  if (deletedVotes !== votes || deletedReceipts !== receipts) {
    throw new Error(
      `ballot rows changed during the rewrite (read ${votes} votes and ${receipts} receipts, ` +
        `found ${deletedVotes} and ${deletedReceipts}); rolled back`,
    )
  }
  await tx.$executeRawUnsafe(`UPDATE "_rewrite_vote" SET "id" = gen_random_uuid()::text, "createdAt" = NULL`)
  await tx.$executeRawUnsafe(
    `UPDATE "_rewrite_receipt" SET "id" = gen_random_uuid()::text, "createdAt" = NULL,
       "ballotHash" = CASE WHEN "supersededAt" IS NULL THEN "ballotHash" ELSE $1 END,
       "ballotId" = CASE WHEN "supersededAt" IS NULL THEN "ballotId" ELSE NULL END,
       "supersededAt" = CASE WHEN "supersededAt" IS NULL THEN NULL ELSE $2::timestamp(3) END`,
    SUPERSEDED_BALLOT_HASH,
    SUPERSEDED_MARKER.toISOString(),
  )
  await tx.$executeRawUnsafe(
    `INSERT INTO "Vote" SELECT * FROM "_rewrite_vote"
      ORDER BY "ballotId" COLLATE "C", "questionId" COLLATE "C", "rank", "optionId" COLLATE "C", "writeInText" COLLATE "C", "id" COLLATE "C"`,
  )
  await tx.$executeRawUnsafe(`INSERT INTO "BallotReceipt" SELECT * FROM "_rewrite_receipt" ORDER BY "receiptCode" COLLATE "C"`)
  return { votes, receipts }
}

/** What vacuumBallotTables did, for the activity log. */
export type VacuumReport = {
  /**
   * The tables' file ids (relfilenode) before VACUUM FULL gave them new files.
   * The write-ahead log refers to rows by file id, so a later WAL check
   * (scripts/post-election-wal-scrub.sh) needs these to recognise the
   * election's voting transactions.
   */
  fileIdsBefore: { Vote: number; BallotReceipt: number }
  /** Milliseconds each statement took, including any wait for its lock. */
  ms: { Vote: number; BallotReceipt: number; pg_statistic: number | null }
  /** False if the database user may not vacuum pg_statistic (not a superuser). */
  statisticsVacuumed: boolean
}
export type Vacuum = () => Promise<VacuumReport>

/**
 * How long VACUUM FULL waits for its lock before giving up. While it waits,
 * new ballot submissions queue behind it, so a long-running reader (a big
 * export, say) must not hold voting up; giving up counts as a failed rewrite,
 * and the retry button or the next app start runs it again.
 */
export const VACUUM_LOCK_TIMEOUT = "2s"

/**
 * Rewrites the ballot tables and the column statistics into new files, on its
 * own connection (VACUUM can't run in a transaction).
 *
 * A plain VACUUM frees the slots of the deleted row versions but leaves their
 * bytes in the table files, including each row's original transaction id, and
 * the next full-page image copies them into the write-ahead log again. VACUUM
 * FULL writes new files that hold only the live rows. ANALYZE refreshes the
 * column statistics, and VACUUM FULL pg_statistic then drops the bytes of the
 * statistics it replaced, which sampled the old values.
 *
 * Each table is a separate statement, so each holds its ACCESS EXCLUSIVE lock
 * only while its own file is rewritten. Ballot submissions to other elections
 * wait for it and then go through.
 */
export async function vacuumBallotTables(): Promise<VacuumReport> {
  const c = new Client({ connectionString: process.env.DATABASE_URL })
  await c.connect()
  try {
    await c.query(`SET lock_timeout = '${VACUUM_LOCK_TIMEOUT}'`)
    const ids = await c.query<{ vote: string; receipt: string; superuser: boolean }>(
      `SELECT pg_relation_filenode('"Vote"')::text AS vote, pg_relation_filenode('"BallotReceipt"')::text AS receipt,
              (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser`,
    )
    const { vote, receipt, superuser } = ids.rows[0]
    const timed = async (sql: string) => {
      const t = performance.now()
      await c.query(sql)
      return Math.round(performance.now() - t)
    }
    const voteMs = await timed(`VACUUM (FULL, ANALYZE) "Vote"`)
    const receiptMs = await timed(`VACUUM (FULL, ANALYZE) "BallotReceipt"`)
    // Without superuser rights Postgres skips pg_statistic with only a warning,
    // so check rather than report it as done.
    const statsMs = superuser ? await timed(`VACUUM FULL pg_statistic`) : null
    return {
      fileIdsBefore: { Vote: Number(vote), BallotReceipt: Number(receipt) },
      ms: { Vote: voteMs, BallotReceipt: receiptMs, pg_statistic: statsMs },
      statisticsVacuumed: superuser,
    }
  } finally {
    await c.end().catch(() => {})
  }
}

export type RewriteResult = { title: string; votes: number; receipts: number; rewriteMs: number; vacuum: VacuumReport | null }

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
 * The rewrite is followed by vacuumBallotTables, which removes the deleted row
 * versions' bytes from the table files. If that fails, this throws even though
 * the rewrite itself committed, so the election goes back to pending and the
 * whole thing runs again on retry.
 *
 * Contents are unchanged, so the tally and its hash are unchanged. If a ballot
 * is written or replaced while the rewrite runs (a request that got past the
 * status check just before the close), the delete counts no longer match what
 * was read, and the whole rewrite rolls back rather than lose that ballot.
 * See lib/ballotRows.ts.
 */
export type RewriteImpl = { client?: RewriteClient; vacuum?: Vacuum; rewriteRows?: RowRewriter }

export async function rewriteBallotRows(electionId: string, impl: RewriteImpl = {}): Promise<RewriteResult> {
  const client = impl.client ?? db
  const vacuum = impl.vacuum ?? vacuumBallotTables
  const rewriteRows = impl.rewriteRows ?? rewriteRowsInDatabase
  const t = performance.now()
  const counts = await client.$transaction(
    async (tx) => {
      const { votes, receipts } = await rewriteRows(tx, electionId)
      const { title } = await tx.election.update({
        where: { id: electionId },
        data: { ballotRewritePending: false },
        select: { title: true },
      })
      return { title, votes, receipts }
    },
    { timeout: 120_000 },
  )
  const rewriteMs = Math.round(performance.now() - t)
  if (counts.votes === 0 && counts.receipts === 0) return { ...counts, rewriteMs, vacuum: null }
  let report: VacuumReport
  try {
    report = await vacuum()
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw new Error(`rows rewritten, but VACUUM FULL of the ballot tables failed: ${message}`)
  }
  return { ...counts, rewriteMs, vacuum: report }
}

export type RewriteOutcome =
  | { ok: true; votes: number; receipts: number }
  | { ok: false; error: string }

/**
 * As rewriteBallotRows, but never throws: closing must not depend on it.
 *
 * A success is recorded in the activity log (election.ballot_rewrite_completed)
 * with how long the rewrite and each VACUUM FULL took. A failure of either
 * leaves Election.ballotRewritePending set (setting it again in case the
 * caller didn't, or the rewrite had already cleared it), is logged, and is
 * recorded (election.ballot_rewrite_failed). The election's admin page then
 * shows a warning with a retry button, and retryPendingBallotRewrites runs it
 * again when the app starts.
 */
export async function rewriteBallotRowsSafely(
  electionId: string,
  deps: RewriteImpl & { record?: Record; trigger?: "close" | "manual" | "startup" | "restore" } = {},
): Promise<RewriteOutcome> {
  const client = deps.client ?? db
  const record = deps.record ?? recordActivity
  let result: RewriteResult
  try {
    result = await rewriteBallotRows(electionId, { client, vacuum: deps.vacuum, rewriteRows: deps.rewriteRows })
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    console.error(`[rewriteBallotRows] election=${electionId} failed; ballot rows may keep their cast order or old bytes:`, err)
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
  const { title, votes, receipts, rewriteMs, vacuum } = result
  await record({
    system: true,
    action: "election.ballot_rewrite_completed",
    electionId,
    targetType: "election",
    targetId: electionId,
    targetLabel: title,
    metadata: {
      trigger: deps.trigger ?? "close",
      votes,
      receipts,
      rewriteMs,
      ...(vacuum
        ? {
            vacuumMs: vacuum.ms,
            fileIdsBefore: vacuum.fileIdsBefore,
            statisticsVacuumed: vacuum.statisticsVacuumed,
          }
        : { vacuumMs: null }),
    },
  }).catch(() => {})
  return { ok: true, votes, receipts }
}

/**
 * Retries the rewrite for every closed election still marked as pending. Run
 * on app start (instrumentation.ts). Elections still open are skipped: their
 * rewrite runs when they close.
 */
export async function retryPendingBallotRewrites(
  deps: RewriteImpl & { record?: Record } = {},
): Promise<Array<{ electionId: string } & RewriteOutcome>> {
  const client = deps.client ?? db
  const record = deps.record ?? recordActivity
  const pending = await client.election.findMany({
    where: { ballotRewritePending: true, status: { in: ["COMPLETED", "PENDING_REVIEW"] } },
    select: { id: true, title: true },
  })
  const results: Array<{ electionId: string } & RewriteOutcome> = []
  for (const { id, title } of pending) {
    const outcome = await rewriteBallotRowsSafely(id, { ...deps, client, record, trigger: "startup" })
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
