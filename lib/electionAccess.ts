import { cache } from "react"
import { NextResponse } from "next/server"
import { notFound, redirect } from "next/navigation"
import { db } from "@/lib/db"
import { getSession, type SessionPayload } from "@/lib/auth"
import type { Prisma } from "@/lib/generated/prisma/client"
import {
  atLeast,
  resolveElectionRole,
  type AccessVia,
  type ElectionRole,
} from "@/lib/electionAccessRules"

export type ElectionAccess = {
  session: SessionPayload
  role: ElectionRole
  via: AccessVia
}

/**
 * The caller's access to one election, or null when there is no session, no such
 * election, or no access. Callers must treat all three the same (404), so a URL
 * guess can't tell an existing election from a missing one.
 */
export const getElectionAccess = cache(async (electionId: string): Promise<ElectionAccess | null> => {
  const session = await getSession()
  if (!session || !electionId) return null
  const election = await db.election.findUnique({
    where: { id: electionId },
    select: { members: { where: { userId: session.sub }, select: { role: true } } },
  })
  if (!election) return null
  const resolved = resolveElectionRole(session, election.members[0]?.role ?? null)
  return resolved ? { session, ...resolved } : null
})

const NOT_FOUND = () => NextResponse.json({ error: "Not found" }, { status: 404 })

/**
 * Route-handler guard. 401 without a session; 404 without access (same body whether
 * or not the election exists); 403 for a member whose role is below `min`.
 */
export async function requireElectionAccess(
  electionId: string,
  min: ElectionRole,
): Promise<{ ok: true; access: ElectionAccess } | { ok: false; response: NextResponse }> {
  const session = await getSession()
  if (!session) {
    return { ok: false, response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) }
  }
  const access = await getElectionAccess(electionId)
  if (!access) return { ok: false, response: NOT_FOUND() }
  if (!atLeast(access.role, min)) {
    return { ok: false, response: NextResponse.json({ error: "Forbidden" }, { status: 403 }) }
  }
  return { ok: true, access }
}

/**
 * Page guard for /elections/[id]/…: no session → /login; no access → 404 page;
 * a member below `min` → `belowMin` (the results tab by default, as before).
 */
export async function requireElectionPageAccess(
  electionId: string,
  min: ElectionRole,
  belowMin = `/elections/${electionId}/results`,
): Promise<ElectionAccess> {
  const session = await getSession()
  if (!session) redirect("/login")
  const access = await getElectionAccess(electionId)
  if (!access) notFound()
  if (!atLeast(access.role, min)) redirect(belowMin)
  return access
}

/** Prisma filter limiting an election list to what the session may see. */
export function electionScopeWhere(session: Pick<SessionPayload, "sub" | "role" | "global">): Prisma.ElectionWhereInput {
  if (session.role === "ADMIN") return {}
  if ((session.role === "ORGANIZER" || session.role === "VIEWER") && session.global) return {}
  if (session.role === "ORGANIZER" || session.role === "VIEWER") {
    return { members: { some: { userId: session.sub } } }
  }
  return { id: { in: [] } }
}

export function canCreateElections(session: Pick<SessionPayload, "role">): boolean {
  return session.role === "ADMIN"
}

export function canManageUsers(session: Pick<SessionPayload, "role">): boolean {
  return session.role === "ADMIN"
}

/**
 * Staff who get notices about one election.
 *  - "action" (something to do): admins, global organizers, and members whose
 *    effective role is ORGANIZER.
 *  - "info": admins, global organizers and viewers, and every member.
 */
export async function getElectionStaffRecipients(
  electionId: string,
  kind: "action" | "info",
): Promise<{ email: string }[]> {
  const where: Prisma.AdminUserWhereInput =
    kind === "action"
      ? {
          OR: [
            { role: "ADMIN" },
            { role: "ORGANIZER", global: true },
            { role: "ORGANIZER", memberships: { some: { electionId, role: "ORGANIZER" } } },
          ],
        }
      : {
          OR: [
            { role: "ADMIN" },
            { role: { in: ["ORGANIZER", "VIEWER"] }, global: true },
            { role: { in: ["ORGANIZER", "VIEWER"] }, memberships: { some: { electionId } } },
          ],
        }
  return db.adminUser.findMany({ where, select: { email: true } })
}
