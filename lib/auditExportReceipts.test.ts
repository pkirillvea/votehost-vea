// Run: npx tsx lib/auditExportReceipts.test.ts
// The audit export lists each current receipt's ballot hash, never its receipt
// code: a code next to its hash would let anyone holding a voter's code read that
// voter's ballot from the export (SECURITY.md, "Receipt codes and the audit export").
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const src = readFileSync(join(__dirname, "..", "app/api/elections/[id]/results/export/audit/route.ts"), "utf8")

const query = src.match(/ballotReceipt\.findMany\(\{([\s\S]*?)\}\),/)
assert.ok(query, "receipt query not found in the audit export route")
assert.doesNotMatch(query[1], /receiptCode/, "the audit export must not select or order by receipt codes")
assert.match(query[1], /select:\s*\{\s*ballotHash:\s*true\s*\}/, "the audit export selects the ballot hash only")
assert.doesNotMatch(src, /receiptCode/, "no receipt code anywhere in the audit export route")

console.log("auditExportReceipts: ok")
