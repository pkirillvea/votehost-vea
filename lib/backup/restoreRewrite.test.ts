// Run: npx tsx lib/backup/restoreRewrite.test.ts
// Which restored elections get the close-time ballot rewrite, and that the
// restore marks them pending and rewrites them only after its transaction
// commits (a rewrite inside it would share the restore's transaction id).
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { BackupData } from "./dumpData"
import { electionsToRewriteAfterRestore } from "./restoreRewrite"

type D = Pick<BackupData, "elections" | "votes" | "ballotReceipts">
const e = (id: string, status: string) => ({ id, status }) as unknown as BackupData["elections"][number]
const v = (electionId: string) => ({ electionId }) as unknown as BackupData["votes"][number]
const r = (electionId: string) => ({ electionId }) as unknown as BackupData["ballotReceipts"][number]

let passed = 0
function test(name: string, fn: () => void) {
  fn()
  passed++
  console.log(`  ok  ${name}`)
}

test("closed elections with ballots are rewritten; open, draft and empty ones are not", () => {
  const data: D = {
    elections: [
      e("done", "COMPLETED"),
      e("review", "PENDING_REVIEW"),
      e("open", "ACTIVE"),
      e("draft", "DRAFT"),
      e("empty", "COMPLETED"),
    ],
    votes: [v("done"), v("done"), v("review"), v("open")],
    ballotReceipts: [r("done"), r("review"), r("open")],
  }
  assert.deepEqual(electionsToRewriteAfterRestore(data), ["done", "review"])
})

test("an election whose only ballots are blank (receipts, no vote rows) is rewritten", () => {
  const data: D = { elections: [e("blank", "COMPLETED")], votes: [], ballotReceipts: [r("blank")] }
  assert.deepEqual(electionsToRewriteAfterRestore(data), ["blank"])
})

test("archives without receipts (old formats) still work", () => {
  const data = { elections: [e("old", "COMPLETED")], votes: [v("old")] } as unknown as D
  assert.deepEqual(electionsToRewriteAfterRestore(data), ["old"])
})

test("restoreDatabase marks them pending and rewrites them after the transaction", () => {
  const src = readFileSync(join(__dirname, "restoreData.ts"), "utf8")
  const tx = src.indexOf("await db.$transaction(")
  const txEnd = src.indexOf("\n  })\n", tx)
  const loop = src.indexOf("rewriteBallotRowsSafely(id, { trigger: \"restore\" })")
  assert.ok(tx > 0 && txEnd > tx, "restore transaction found")
  assert.ok(loop > txEnd, "rewrite runs after the restore transaction closes")
  assert.match(src.slice(0, tx), /rewriteAfter\.includes\(e\.id\) \? \{ ballotRewritePending: true \}/, "restored rows are marked pending")
  assert.match(src.slice(txEnd), /ballotRewrites: rewriteAfter\.length/, "counts report the rewrites")
})

console.log(`\nrestoreRewrite: ${passed} passed`)
