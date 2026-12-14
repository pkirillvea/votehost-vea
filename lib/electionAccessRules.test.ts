/**
 * Tests for lib/electionAccessRules.ts — pure functions.
 * Run with: npx tsx lib/electionAccessRules.test.ts
 */
import assert from "node:assert/strict"
import {
  resolveElectionRole,
  canSeeTally,
  canDeleteElection,
  allowedMemberRoles,
  viewerLookupOutcome,
  atLeast,
} from "./electionAccessRules.js"

// ─── resolveElectionRole ──────────────────────────────────────────────────────
{
  assert.deepEqual(resolveElectionRole({ role: "ADMIN", global: false }, null), { role: "ADMIN", via: "admin" })
  assert.deepEqual(resolveElectionRole({ role: "ORGANIZER", global: true }, null), { role: "ORGANIZER", via: "global" })
  assert.deepEqual(resolveElectionRole({ role: "VIEWER", global: true }, null), { role: "VIEWER", via: "global" })
  assert.equal(resolveElectionRole({ role: "ORGANIZER", global: false }, null), null, "unassigned organizer → none")
  assert.equal(resolveElectionRole({ role: "VIEWER", global: false }, null), null, "unassigned viewer → none")
  assert.equal(resolveElectionRole({ role: "SYSTEM", global: true }, "ORGANIZER"), null, "SYSTEM never")
  assert.deepEqual(resolveElectionRole({ role: "ORGANIZER", global: false }, "ORGANIZER"), { role: "ORGANIZER", via: "member" })
  assert.deepEqual(resolveElectionRole({ role: "ORGANIZER", global: false }, "VIEWER"), { role: "VIEWER", via: "member" })
  // D7: the lower of account and membership role
  assert.deepEqual(resolveElectionRole({ role: "VIEWER", global: false }, "ORGANIZER"), { role: "VIEWER", via: "member" })
}

// ─── atLeast ──────────────────────────────────────────────────────────────────
{
  assert.ok(atLeast("ADMIN", "ORGANIZER"))
  assert.ok(atLeast("ORGANIZER", "ORGANIZER"))
  assert.ok(!atLeast("VIEWER", "ORGANIZER"))
  assert.ok(!atLeast("ORGANIZER", "ADMIN"))
}

// ─── canSeeTally ──────────────────────────────────────────────────────────────
{
  const statuses = ["DRAFT", "ACTIVE", "PENDING_REVIEW", "COMPLETED"] as const
  for (const s of statuses) {
    assert.ok(canSeeTally({ role: "ADMIN", via: "admin" }, s), `admin ${s}`)
    assert.ok(canSeeTally({ role: "ORGANIZER", via: "member" }, s), `member organizer ${s}`)
    assert.ok(canSeeTally({ role: "ORGANIZER", via: "global" }, s), `global organizer ${s}`)
    assert.ok(canSeeTally({ role: "VIEWER", via: "global" }, s), `global viewer ${s} (D1)`)
    assert.equal(canSeeTally({ role: "VIEWER", via: "member" }, s), s === "COMPLETED", `member viewer ${s}`)
  }
}

// ─── canDeleteElection (D5) ───────────────────────────────────────────────────
{
  const draft = { status: "DRAFT", archived: false } as const
  const archived = { status: "COMPLETED", archived: true } as const
  const active = { status: "ACTIVE", archived: false } as const
  assert.ok(canDeleteElection({ role: "ADMIN", via: "admin" }, draft))
  assert.ok(canDeleteElection({ role: "ADMIN", via: "admin" }, archived))
  assert.ok(!canDeleteElection({ role: "ADMIN", via: "admin" }, active))
  assert.ok(canDeleteElection({ role: "ORGANIZER", via: "global" }, draft))
  assert.ok(!canDeleteElection({ role: "ORGANIZER", via: "global" }, archived))
  assert.ok(!canDeleteElection({ role: "ORGANIZER", via: "member" }, draft), "election organizer can't delete drafts")
  assert.ok(!canDeleteElection({ role: "VIEWER", via: "global" }, draft))
}

// ─── allowedMemberRoles ───────────────────────────────────────────────────────
{
  assert.deepEqual(allowedMemberRoles("ORGANIZER"), ["ORGANIZER", "VIEWER"])
  assert.deepEqual(allowedMemberRoles("VIEWER"), ["VIEWER"])
  assert.deepEqual(allowedMemberRoles("ADMIN"), [])
}

// ─── viewerLookupOutcome ──────────────────────────────────────────────────────
{
  const v = (over: Partial<{ role: "ADMIN" | "ORGANIZER" | "VIEWER"; global: boolean; memberElectionIds: string[] }> = {}) =>
    ({ role: "VIEWER" as const, global: false, memberElectionIds: [] as string[], ...over })
  assert.equal(viewerLookupOutcome(null, "e1"), "new")
  assert.equal(viewerLookupOutcome(v(), "e1"), "assignable")
  assert.equal(viewerLookupOutcome(v({ memberElectionIds: ["e1"] }), "e1"), "already_here")
  assert.equal(viewerLookupOutcome(v({ memberElectionIds: ["e2"] }), "e1"), "not_assignable", "assigned elsewhere")
  assert.equal(viewerLookupOutcome(v({ global: true }), "e1"), "not_assignable", "global viewer")
  assert.equal(viewerLookupOutcome(v({ role: "ORGANIZER" }), "e1"), "not_assignable", "organizer")
  assert.equal(viewerLookupOutcome(v({ role: "ADMIN" }), "e1"), "not_assignable", "admin")
}

console.log("electionAccessRules: all tests passed")
