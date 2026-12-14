/**
 * Every election-scoped route and page must check access, and every election list
 * must be scoped. Fails listing the files that don't, so a new route can't ship
 * without a check. Design: .github/PERMISSIONS-DESIGN.md §2.3.
 * Run with: npx tsx lib/electionAccessCoverage.test.ts
 */
import assert from "node:assert/strict"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"

const ROOT = join(import.meta.dirname, "..")

function walk(dir: string, name: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry)
    if (statSync(p).isDirectory()) out.push(...walk(p, name))
    else if (entry === name) out.push(p)
  }
  return out
}

const ACCESS_CALL = /\b(requireElectionAccess|getElectionAccess|requireElectionPageAccess)\(/

const scoped = [
  ...walk(join(ROOT, "app/api/elections/[id]"), "route.ts"),
  ...walk(join(ROOT, "app/(authed)/elections/[id]"), "page.tsx"),
]
assert.ok(scoped.length > 30, `found only ${scoped.length} election-scoped files; is the walk broken?`)

const missingAccess = scoped
  .filter((f) => !ACCESS_CALL.test(readFileSync(f, "utf8")))
  .map((f) => relative(ROOT, f))

// Files that list elections must filter with electionScopeWhere.
const LISTS = [
  "app/api/elections/route.ts",
  "app/(authed)/dashboard/page.tsx",
  "app/(authed)/elections/page.tsx",
  "app/(authed)/archive/page.tsx",
  "app/api/scheduled-elections/route.ts",
]
const missingScope = LISTS.filter((f) => !/\belectionScopeWhere\(/.test(readFileSync(join(ROOT, f), "utf8")))

const problems = [
  ...missingAccess.map((f) => `no requireElectionAccess/getElectionAccess: ${f}`),
  ...missingScope.map((f) => `no electionScopeWhere: ${f}`),
]
assert.equal(problems.length, 0, `\n${problems.join("\n")}\n(${problems.length} file(s))`)

console.log(`electionAccessCoverage: all ${scoped.length} election-scoped files and ${LISTS.length} lists checked`)
