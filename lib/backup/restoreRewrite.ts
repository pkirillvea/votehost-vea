import type { BackupData } from "./dumpData"

/**
 * Ballot secrecy after a restore. A restore inserts the whole archive in one
 * transaction, so every restored voter and ballot row would share one Postgres
 * transaction id (xmin), which the deploy checks (ballot-secrecy-checks.sql,
 * section 5) rightly flag. The elections returned here, closed ones with
 * ballot rows (votes, or receipts alone for blank ballots), are marked
 * ballotRewritePending in the restored data and get the close-time rewrite
 * right after the restore commits, giving their ballot rows a transaction of
 * their own. If a rewrite fails, the admin warning, the retry button and the
 * startup retry take over, as after a close. Draft and active elections are
 * left alone: they are rewritten when they close.
 */
export function electionsToRewriteAfterRestore(
  data: Pick<BackupData, "elections" | "votes" | "ballotReceipts">,
): string[] {
  const withBallots = new Set<string>([
    ...data.votes.map((v) => v.electionId),
    ...(data.ballotReceipts ?? []).map((r) => r.electionId),
  ])
  return data.elections
    .filter((e) => (e.status === "COMPLETED" || e.status === "PENDING_REVIEW") && withBallots.has(e.id))
    .map((e) => e.id)
}
