// Run: npx tsx lib/verifyScript.test.ts
// The public verify.mjs (repo root, also printed in the README) against small
// audit exports: blank ballots count, and no blank ballot can hide a ballot
// whose vote rows are missing. Also checks the README copy of the receipt
// section matches the file.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { computeBallotHash, computeTallyHash } from "./verification"

const ROOT = join(__dirname, "..")
const SCRIPT = join(ROOT, "verify.mjs")

type V = { ballotId: string; questionId: string; optionId: string | null; rank: number | null; writeInText: string | null; weight: number }
const vote = (ballotId: string, optionId: string | null, writeInText: string | null = null, questionId = "q1"): V =>
  ({ ballotId, questionId, optionId, rank: null, writeInText, weight: 1 })
const receiptFor = (votes: V[], code: string) => ({ receiptCode: code, ballotHash: computeBallotHash(votes) })

function audit(votes: V[], receipts: { receiptCode: string; ballotHash: string }[]) {
  return {
    tallyHash: `sha256:${computeTallyHash(votes)}`,
    normalizationManifest: [],
    normalizationManifestHash: null,
    questions: [
      { id: "q1", text: "Chair", type: "SINGLE_CHOICE", seats: 1, options: [{ id: "o1", text: "Ann", order: 0 }, { id: "o2", text: "Bo", order: 1 }] },
      { id: "q2", text: "Comments", type: "COMMENT", seats: 1, options: [] },
    ],
    votes,
    ballotReceipts: receipts,
  }
}

function run(a: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "verify-"))
  try {
    writeFileSync(join(dir, "audit.json"), JSON.stringify(a))
    return execFileSync(process.execPath, [SCRIPT], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
const line = (out: string, label: string) => out.split("\n").find((l) => l.trim().startsWith(label))?.trim() ?? ""
const yes = (out: string, label: string) => assert.match(line(out, label), /YES ✓/, `${label}\n${out}`)
const no = (out: string, label: string) => assert.match(line(out, label), /NO ✗/, `${label} should fail\n${out}`)

let passed = 0
function test(name: string, fn: () => void) {
  fn()
  passed++
  console.log(`  ok  ${name}`)
}

const b1 = [vote("b1", "o1")]
const b2 = [vote("b2", "o2"), vote("b2", null, "Thanks", "q2")]
const b3 = [vote("b3", "o1")] // same choices as b1: same ballot hash

test("ordinary election: everything matches", () => {
  const votes = [...b1, ...b2, ...b3]
  const out = run(audit(votes, [receiptFor(b1, "A"), receiptFor(b2, "B"), receiptFor(b3, "C")]))
  yes(out, "Hash match:")
  yes(out, "Counts match:")
  yes(out, "All ballots have a receipt:")
  yes(out, "All receipts have a ballot:")
  assert.match(line(out, "Blank ballots:"), /^Blank ballots:\s+0\b/)
})

test("a blank ballot (receipt, no vote rows) counts, and nothing fails", () => {
  const votes = [...b1, ...b2]
  const out = run(audit(votes, [receiptFor(b1, "A"), receiptFor(b2, "B"), receiptFor([], "Z")]))
  assert.match(line(out, "Ballots in votes:"), /\b2$/)
  assert.match(line(out, "Blank ballots:"), /^Blank ballots:\s+1\b/)
  yes(out, "Counts match:")
  yes(out, "All ballots have a receipt:")
  yes(out, "All receipts have a ballot:")
})

test("only blank ballots (the production case: one optional comment question)", () => {
  const out = run(audit([], [receiptFor([], "Z")]))
  yes(out, "Hash match:")
  yes(out, "Counts match:")
  yes(out, "All receipts have a ballot:")
})

test("a ballot whose vote rows are missing is caught, even next to a blank ballot", () => {
  // b2's rows are gone; its receipt remains. The tally hash is recomputed over
  // what's left, as a tamperer would, so only the receipt check can notice.
  const votes = [...b1]
  const out = run(audit(votes, [receiptFor(b1, "A"), receiptFor(b2, "B"), receiptFor([], "Z")]))
  yes(out, "Hash match:")
  no(out, "Counts match:")
  no(out, "All receipts have a ballot:")
})

test("one of two identical ballots missing is caught (one-to-one matching)", () => {
  // b1 and b3 have the same hash; b3's rows are gone.
  const out = run(audit([...b1, ...b2], [receiptFor(b1, "A"), receiptFor(b2, "B"), receiptFor(b3, "C")]))
  no(out, "Counts match:")
  no(out, "All receipts have a ballot:")
})

test("a ballot without a receipt is caught", () => {
  const out = run(audit([...b1, ...b2], [receiptFor(b1, "A")]))
  no(out, "Counts match:")
  no(out, "All ballots have a receipt:")
})

test("an extra ballot identical to another, with one receipt for both, is caught", () => {
  const out = run(audit([...b1, ...b3], [receiptFor(b1, "A")]))
  no(out, "All ballots have a receipt:")
})

test("a ballot whose rows were altered is caught", () => {
  const altered = [vote("b2", "o1"), vote("b2", null, "Thanks", "q2")]
  const out = run(audit([...b1, ...altered], [receiptFor(b1, "A"), receiptFor(b2, "B")]))
  no(out, "All ballots have a receipt:")
  no(out, "All receipts have a ballot:")
})

test("the README prints the same receipt check as verify.mjs", () => {
  const file = readFileSync(SCRIPT, "utf8")
  const readme = readFileSync(join(ROOT, "README.md"), "utf8")
  const section = file.slice(file.indexOf("// ── 3. Verify ballot receipts"))
  assert.ok(section.length > 100)
  assert.ok(readme.includes(section.trimEnd()), "README copy of section 3 differs from verify.mjs")
})

console.log(`\nverifyScript: ${passed} passed`)
