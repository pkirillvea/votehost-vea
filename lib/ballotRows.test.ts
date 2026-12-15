// Run: npx tsx lib/ballotRows.test.ts
import assert from "node:assert/strict"
import {
  SUPERSEDED_BALLOT_HASH, SUPERSEDED_MARKER, compareVotes, scrubReceipt, scrubVote, storableReceipts, storableVotes,
} from "./ballotRows"

let passed = 0
function test(name: string, fn: () => void) {
  fn()
  passed++
  console.log(`  ok  ${name}`)
}

const vote = (n: number, ballotId: string, q = "q1") => ({
  id: `cmx${String(n).padStart(4, "0")}`, // time-ordered, like cuid()
  electionId: "e1", questionId: q, optionId: `o${n % 3}`, rank: null, writeInText: null,
  ballotId, weight: 1, createdAt: new Date(Date.UTC(2026, 4, 2, 9, n)),
})

test("scrubbed votes have no time and a fresh random id", () => {
  const v = scrubVote(vote(1, "b"))
  assert.equal(v.createdAt, null)
  assert.match(v.id, /^[0-9a-f-]{36}$/)
  assert.notEqual(v.id, "cmx0001")
  assert.equal(v.ballotId, "b")
  assert.equal(v.optionId, "o1")
})

test("stored order ignores the order votes were cast", () => {
  // Cast order 1..5 with ballot ids that are not in cast order.
  const cast = [vote(1, "d"), vote(2, "a"), vote(3, "e"), vote(4, "b"), vote(5, "c")]
  const out = storableVotes(cast).map((v) => v.ballotId)
  assert.deepEqual(out, ["a", "b", "c", "d", "e"])
  // Any input order gives the same output order.
  assert.deepEqual(storableVotes([...cast].reverse()).map((v) => v.ballotId), out)
})

test("a ballot's rows stay together, by question and rank", () => {
  const rows = [vote(1, "b", "q2"), vote(2, "a", "q2"), vote(3, "b", "q1"), vote(4, "a", "q1")]
  const out = [...rows].sort(compareVotes).map((v) => `${v.ballotId}/${v.questionId}`)
  assert.deepEqual(out, ["a/q1", "a/q2", "b/q1", "b/q2"])
})

test("legacy votes without a ballotId fall back to the fresh random id, not cast order", () => {
  const legacy = Array.from({ length: 50 }, (_, i) => ({ ...vote(i, ""), ballotId: null, optionId: "o1" }))
  const out = storableVotes(legacy)
  assert.ok(out.every((v) => v.createdAt === null))
  const ids = out.map((v) => v.id)
  assert.deepEqual(ids, [...ids].sort())
  assert.ok(ids.every((id) => !id.startsWith("cmx")))
})

test("receipts sort by receipt code; a superseded one keeps no date, hash or ballot id", () => {
  const r = [
    { id: "cmx2", electionId: "e1", receiptCode: "ZZZZ", ballotHash: "h2", ballotId: "b2", createdAt: new Date(), supersededAt: null },
    { id: "cmx1", electionId: "e1", receiptCode: "AAAA", ballotHash: "h1", ballotId: "b1", createdAt: new Date(), supersededAt: new Date(Date.UTC(2026, 4, 2, 14, 37, 12)) },
  ]
  const out = storableReceipts(r)
  assert.deepEqual(out.map((x) => x.receiptCode), ["AAAA", "ZZZZ"])
  assert.deepEqual(
    { at: out[0].supersededAt?.getTime(), hash: out[0].ballotHash, ballotId: out[0].ballotId },
    { at: SUPERSEDED_MARKER.getTime(), hash: SUPERSEDED_BALLOT_HASH, ballotId: null },
  )
  assert.deepEqual(
    { at: out[1].supersededAt, hash: out[1].ballotHash, ballotId: out[1].ballotId },
    { at: null, hash: "h2", ballotId: "b2" },
  )
  assert.ok(out.every((x) => x.createdAt === null && !x.id.startsWith("cmx")))
  // Archive JSON has dates as strings; any date at all becomes the marker.
  for (const at of ["2026-05-02T23:59:59.000Z", "2026-05-02T00:00:00.000Z"]) {
    assert.equal(scrubReceipt({ ...r[1], supersededAt: at }).supersededAt?.getTime(), 0)
  }
})

test("superseded receipts from different days can't be told apart", () => {
  const day = (d: number) => ({
    electionId: "e1", receiptCode: `C${d}`, ballotHash: `h${d}`, ballotId: `b${d}`,
    supersededAt: new Date(Date.UTC(2026, 4, d, 10)),
  })
  const [a, b] = [scrubReceipt(day(2)), scrubReceipt(day(9))]
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const strip = ({ id, receiptCode, ...rest }: typeof a) => rest
  assert.deepEqual(strip(a), strip(b))
})

console.log(`ballotRows: ${passed} passed`)
