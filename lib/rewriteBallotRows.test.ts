// Run: npx tsx lib/rewriteBallotRows.test.ts
// The rewrite's orchestration and failure paths (pending flag, activity log,
// VACUUM FULL), against an in-memory fake of the Prisma client: transactions
// roll back by restoring a snapshot, and the row rewrite itself, which is SQL
// in production (rewriteRowsInDatabase), is done in memory with the same
// storable* helpers backups use. No database needed.
import assert from "node:assert/strict"
import { storableReceipts, storableVotes } from "./ballotRows"
import {
  retryPendingBallotRewrites,
  rewriteBallotRowsSafely,
  type RewriteClient,
  type VacuumReport,
} from "./rewriteBallotRows"

type Row = { [k: string]: unknown }
type Election = { id: string; title: string; status: string; ballotRewritePending: boolean }
type Activity = { action: string; electionId?: string | null; metadata?: Record<string, unknown> }

function fake(opts: {
  failTransaction?: boolean
  failMarkPending?: boolean
  insertDuringRewrite?: boolean
  failVacuum?: boolean
  elections?: Election[]
} = {}) {
  const state = {
    votes: [
      { id: "cmx3", electionId: "e1", ballotId: "b-z", questionId: "q1", optionId: "o1", rank: null, writeInText: null, weight: 1, createdAt: new Date() },
      { id: "cmx1", electionId: "e1", ballotId: "b-a", questionId: "q1", optionId: "o2", rank: null, writeInText: null, weight: 1, createdAt: new Date() },
      { id: "cmx9", electionId: "other", ballotId: "b-m", questionId: "q9", optionId: "o9", rank: null, writeInText: null, weight: 1, createdAt: null },
    ] as Row[],
    receipts: [
      { id: "cmx4", electionId: "e1", receiptCode: "ZZZZ", ballotHash: "h1", ballotId: "b-z", createdAt: new Date(), supersededAt: null },
      { id: "cmx2", electionId: "e1", receiptCode: "AAAA", ballotHash: "h2", ballotId: "b-a", createdAt: new Date(), supersededAt: null },
    ] as Row[],
    elections: opts.elections ?? [{ id: "e1", title: "Board 2026", status: "COMPLETED", ballotRewritePending: true }],
  }
  const activity: Activity[] = []
  let vacuums = 0
  let transactions = 0

  const rewriteRows = async (_tx: unknown, electionId: string) => {
    const mine = (r: Row) => r.electionId === electionId
    const votes = state.votes.filter(mine).map((r) => ({ ...r }))
    const receipts = state.receipts.filter(mine).map((r) => ({ ...r }))
    if (votes.length === 0 && receipts.length === 0) return { votes: 0, receipts: 0 }
    if (opts.insertDuringRewrite) {
      // A ballot that committed after the rewrite copied the rows.
      state.votes.push({ id: "late", electionId, ballotId: "b-late", questionId: "q1", optionId: "o1", rank: null, writeInText: null, weight: 1, createdAt: null })
    }
    const before = { v: state.votes.length, r: state.receipts.length }
    state.votes = state.votes.filter((r) => !mine(r))
    state.receipts = state.receipts.filter((r) => !mine(r))
    if (before.v - state.votes.length !== votes.length || before.r - state.receipts.length !== receipts.length) {
      throw new Error("ballot rows changed during the rewrite; rolled back")
    }
    state.votes.push(...(storableVotes(votes as never) as Row[]))
    state.receipts.push(...(storableReceipts(receipts as never) as Row[]))
    return { votes: votes.length, receipts: receipts.length }
  }
  const election = {
    update: async ({ where, data }: { where: { id: string }; data: Partial<Election> }) => {
      if (opts.failMarkPending && data.ballotRewritePending === true) throw new Error("db down")
      const e = state.elections.find((x) => x.id === where.id)
      if (!e) throw new Error("not found")
      Object.assign(e, data)
      return { ...e }
    },
    findMany: async ({ where }: { where: { ballotRewritePending: boolean; status: { in: string[] } } }) =>
      state.elections.filter((e) => e.ballotRewritePending === where.ballotRewritePending && where.status.in.includes(e.status)),
  }
  const tx = { election }
  const vacuum = async (): Promise<VacuumReport> => {
    vacuums++
    if (opts.failVacuum) throw new Error("canceling statement due to lock timeout")
    return { fileIdsBefore: { Vote: 16475, BallotReceipt: 16484 }, ms: { Vote: 12, BallotReceipt: 3, pg_statistic: 5 }, statisticsVacuumed: true }
  }
  const client = {
    election,
    $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => {
      transactions++
      if (opts.failTransaction) throw new Error("Transaction API error: connection lost")
      const snapshot = structuredClone(state)
      try {
        return await fn(tx)
      } catch (err) {
        Object.assign(state, snapshot)
        throw err
      }
    },
  }
  const record = async (input: Activity) => {
    activity.push(input)
  }
  return {
    state,
    activity,
    vacuums: () => vacuums,
    transactions: () => transactions,
    deps: { client: client as unknown as RewriteClient, record: record as never, vacuum, rewriteRows },
  }
}

const tests: Array<[string, () => Promise<void>]> = []
const test = (name: string, fn: () => Promise<void>) => tests.push([name, fn])
const quiet = async <T>(fn: () => Promise<T>): Promise<T> => {
  const orig = console.error
  console.error = () => {}
  try {
    return await fn()
  } finally {
    console.error = orig
  }
}

test("a successful rewrite stores rows sorted and clears the pending flag", async () => {
  const f = fake()
  const out = await rewriteBallotRowsSafely("e1", f.deps)
  assert.deepEqual(out, { ok: true, votes: 2, receipts: 2 })
  assert.equal(f.state.elections[0].ballotRewritePending, false)
  const e1 = f.state.votes.filter((v) => v.electionId === "e1")
  assert.deepEqual(e1.map((v) => v.ballotId), ["b-a", "b-z"])
  assert.ok(e1.every((v) => v.createdAt === null && !String(v.id).startsWith("cmx")))
  assert.deepEqual(f.state.receipts.map((r) => r.receiptCode), ["AAAA", "ZZZZ"])
  assert.equal(f.state.votes.find((v) => v.electionId === "other")?.id, "cmx9", "other elections untouched")
  assert.equal(f.vacuums(), 1, "the tables are rewritten into new files")
  assert.equal(f.activity.length, 1)
  const done = f.activity[0]
  assert.equal(done.action, "election.ballot_rewrite_completed")
  assert.equal(done.electionId, "e1")
  assert.equal(done.metadata?.trigger, "close")
  assert.equal(typeof done.metadata?.rewriteMs, "number")
  assert.deepEqual(done.metadata?.vacuumMs, { Vote: 12, BallotReceipt: 3, pg_statistic: 5 }, "how long it took")
  assert.deepEqual(done.metadata?.fileIdsBefore, { Vote: 16475, BallotReceipt: 16484 })
})

test("an election with no ballots skips VACUUM FULL", async () => {
  const f = fake({ elections: [{ id: "empty", title: "No votes", status: "COMPLETED", ballotRewritePending: true }] })
  const out = await rewriteBallotRowsSafely("empty", f.deps)
  assert.deepEqual(out, { ok: true, votes: 0, receipts: 0 })
  assert.equal(f.vacuums(), 0)
  assert.equal(f.state.elections[0].ballotRewritePending, false)
  assert.equal(f.activity[0].metadata?.vacuumMs, null)
})

test("a failed VACUUM FULL counts as a failed rewrite: pending, recorded, retried", async () => {
  const f = fake({ failVacuum: true })
  const out = await quiet(() => rewriteBallotRowsSafely("e1", f.deps))
  assert.equal(out.ok, false)
  assert.match(!out.ok ? out.error : "", /VACUUM FULL of the ballot tables failed: canceling statement due to lock timeout/)
  assert.equal(f.state.elections[0].ballotRewritePending, true, "set again after the rewrite had cleared it")
  assert.deepEqual(f.activity.map((a) => a.action), ["election.ballot_rewrite_failed"])
  assert.match(String(f.activity[0].metadata?.error), /lock timeout/)
  assert.deepEqual(f.state.votes.filter((v) => v.electionId === "e1").map((v) => v.ballotId), ["b-a", "b-z"], "the rewrite itself stays")

  const g = fake() // the same election, retried once the lock is free
  g.state.votes = f.state.votes
  g.state.receipts = f.state.receipts
  g.state.elections = f.state.elections
  const retried = await retryPendingBallotRewrites(g.deps)
  assert.deepEqual(retried.map((x) => [x.electionId, x.ok]), [["e1", true]])
  assert.equal(g.state.elections[0].ballotRewritePending, false)
})

test("a failed rewrite doesn't throw, keeps the flag set and records the failure", async () => {
  const f = fake({ failTransaction: true })
  f.state.elections[0].ballotRewritePending = false // even if the caller didn't set it
  const out = await quiet(() => rewriteBallotRowsSafely("e1", f.deps))
  assert.equal(out.ok, false)
  assert.match(!out.ok ? out.error : "", /connection lost/)
  assert.equal(f.state.elections[0].ballotRewritePending, true)
  assert.equal(f.activity.length, 1)
  assert.equal(f.activity[0].action, "election.ballot_rewrite_failed")
  assert.equal(f.activity[0].electionId, "e1")
  assert.match(String(f.activity[0].metadata?.error), /connection lost/)
  assert.deepEqual(f.state.votes.map((v) => v.id), ["cmx3", "cmx1", "cmx9"], "rows untouched")
  assert.equal(f.vacuums(), 0, "no VACUUM after a failed rewrite")
})

test("a ballot written during the rewrite rolls it back instead of being lost", async () => {
  const f = fake({ insertDuringRewrite: true })
  const out = await quiet(() => rewriteBallotRowsSafely("e1", f.deps))
  assert.equal(out.ok, false)
  assert.match(!out.ok ? out.error : "", /changed during the rewrite/)
  assert.equal(f.state.elections[0].ballotRewritePending, true)
  assert.equal(f.state.votes.filter((v) => v.electionId === "e1").length, 2, "rolled back to what was there")
})

test("a failure that can't even mark the election still doesn't throw", async () => {
  const f = fake({ failTransaction: true, failMarkPending: true })
  const out = await quiet(() => rewriteBallotRowsSafely("e1", f.deps))
  assert.equal(out.ok, false)
  assert.equal(f.activity[0].action, "election.ballot_rewrite_failed")
})

test("startup retry rewrites closed pending elections only, and records success", async () => {
  const f = fake({
    elections: [
      { id: "e1", title: "Board 2026", status: "COMPLETED", ballotRewritePending: true },
      { id: "e2", title: "Open vote", status: "ACTIVE", ballotRewritePending: true },
      { id: "e3", title: "Done", status: "COMPLETED", ballotRewritePending: false },
    ],
  })
  const results = await retryPendingBallotRewrites(f.deps)
  assert.deepEqual(results.map((r) => [r.electionId, r.ok]), [["e1", true]])
  assert.equal(f.state.elections[0].ballotRewritePending, false)
  assert.equal(f.state.elections[1].ballotRewritePending, true, "open elections wait for their close")
  assert.deepEqual(f.activity.map((a) => [a.action, a.metadata?.trigger]), [
    ["election.ballot_rewrite_completed", "startup"],
    ["election.ballot_rewrite_retried", "startup"],
  ])
})

test("startup retry that fails again leaves the election pending", async () => {
  const f = fake({ failTransaction: true })
  const results = await quiet(() => retryPendingBallotRewrites(f.deps))
  assert.equal(results[0].ok, false)
  assert.equal(f.state.elections[0].ballotRewritePending, true)
  assert.deepEqual(f.activity.map((a) => a.action), ["election.ballot_rewrite_failed"])
})

;(async () => {
  let passed = 0
  for (const [name, fn] of tests) {
    await fn()
    passed++
    console.log(`  ok  ${name}`)
  }
  console.log(`rewriteBallotRows: ${passed} passed`)
})().catch((err) => {
  console.error(err)
  process.exit(1)
})
