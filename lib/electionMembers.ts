import { db } from "@/lib/db"
import type { SessionPayload } from "@/lib/auth"
import { generateInvitationToken } from "@/lib/invitations"
import { absolutizeUrl } from "@/lib/absolutize-url"
import { sendAdminInvite, sendElectionAccessGranted } from "@/lib/email"
import { recordActivity } from "@/lib/recordActivity"
import {
  viewerLookupOutcome,
  type AccountRole,
  type MemberRole,
  type ViewerLookupOutcome,
} from "@/lib/electionAccessRules"

export type ElectionMemberRow = {
  userId: string
  email: string
  role: MemberRole
  accountRole: AccountRole
  invitePending: boolean
  addedByEmail: string | null
  createdAt: string
}

export async function listElectionMembers(electionId: string): Promise<ElectionMemberRow[]> {
  const rows = await db.electionMember.findMany({
    where: { electionId },
    orderBy: { createdAt: "asc" },
    select: {
      role: true,
      addedById: true,
      createdAt: true,
      user: { select: { id: true, email: true, role: true, passwordHash: true } },
    },
  })
  const adderIds = [...new Set(rows.map((r) => r.addedById).filter((x): x is string => !!x))]
  const adders = adderIds.length
    ? await db.adminUser.findMany({ where: { id: { in: adderIds } }, select: { id: true, email: true } })
    : []
  const adderEmail = new Map(adders.map((a) => [a.id, a.email]))
  return rows.map((r) => ({
    userId: r.user.id,
    email: r.user.email,
    role: r.role,
    accountRole: r.user.role,
    invitePending: !r.user.passwordHash,
    addedByEmail: r.addedById ? adderEmail.get(r.addedById) ?? null : null,
    createdAt: r.createdAt.toISOString(),
  }))
}

/** Number of ORGANIZER/VIEWER accounts with access to every election (shown as a count only). */
export function countGlobalAccounts(): Promise<number> {
  return db.adminUser.count({ where: { global: true, role: { in: ["ORGANIZER", "VIEWER"] } } })
}

function normalizeEmail(email: string): string {
  return email.trim()
}

async function findAccountByEmail(email: string) {
  return db.adminUser.findFirst({
    where: { email: { equals: normalizeEmail(email), mode: "insensitive" } },
    select: {
      id: true,
      email: true,
      role: true,
      global: true,
      memberships: { select: { electionId: true } },
    },
  })
}

/** Outcome of adding this email as a viewer of the election; reveals nothing else. */
export async function lookupViewerForElection(electionId: string, email: string): Promise<ViewerLookupOutcome> {
  const account = await findAccountByEmail(email)
  return viewerLookupOutcome(
    account
      ? { role: account.role, global: account.global, memberElectionIds: account.memberships.map((m) => m.electionId) }
      : null,
    electionId,
  )
}

/**
 * Organizer "add a viewer by email": invite a new viewer account, or claim an existing
 * viewer with no assignments. The decision is made again inside the transaction, with
 * the account row locked, so two organizers can't claim the same viewer at once.
 */
export async function addViewerByEmail(
  election: { id: string; title: string },
  email: string,
  session: SessionPayload,
): Promise<ViewerLookupOutcome> {
  const invitedBy: "administrator" | "organizer" = session.role === "ADMIN" ? "administrator" : "organizer"
  const cleanEmail = normalizeEmail(email)

  type TxResult =
    | { outcome: "new"; user: { id: string; email: string }; setupToken: string }
    | { outcome: "assignable"; user: { id: string; email: string } }
    | { outcome: "already_here" | "not_assignable" }

  const result = await db.$transaction(async (tx): Promise<TxResult> => {
    const existing = await tx.adminUser.findFirst({
      where: { email: { equals: cleanEmail, mode: "insensitive" } },
      select: { id: true },
    })

    if (!existing) {
      const { raw, hash, expiresAt } = generateInvitationToken()
      const user = await tx.adminUser.create({
        data: {
          email: cleanEmail,
          role: "VIEWER",
          global: false,
          invitationTokenHash: hash,
          invitationExpiresAt: expiresAt,
          invitedAt: new Date(),
          invitedById: session.sub,
        },
        select: { id: true, email: true },
      })
      await tx.electionMember.create({
        data: { electionId: election.id, userId: user.id, role: "VIEWER", addedById: session.sub },
      })
      return { outcome: "new", user, setupToken: raw }
    }

    await tx.$executeRaw`SELECT 1 FROM "AdminUser" WHERE id = ${existing.id} FOR UPDATE`
    const account = await tx.adminUser.findUniqueOrThrow({
      where: { id: existing.id },
      select: { id: true, email: true, role: true, global: true, memberships: { select: { electionId: true } } },
    })
    const outcome = viewerLookupOutcome(
      { role: account.role, global: account.global, memberElectionIds: account.memberships.map((m) => m.electionId) },
      election.id,
    )
    if (outcome === "already_here" || outcome === "not_assignable") return { outcome }
    if (outcome !== "assignable") return { outcome: "not_assignable" } // "new" can't happen here
    await tx.electionMember.create({
      data: { electionId: election.id, userId: account.id, role: "VIEWER", addedById: session.sub },
    })
    return { outcome: "assignable", user: { id: account.id, email: account.email } }
  })

  if (result.outcome === "new") {
    await sendAdminInvite({
      recipientEmail: result.user.email,
      setupLink: absolutizeUrl(`/setup-account/${result.setupToken}`),
      electionTitle: election.title,
      invitedBy,
    })
    await recordActivity({
      session,
      action: "election.viewer_invite",
      electionId: election.id,
      targetType: "user",
      targetId: result.user.id,
      targetLabel: result.user.email,
      metadata: { role: "VIEWER" },
    })
  } else if (result.outcome === "assignable") {
    await sendElectionAccessGranted({
      recipientEmail: result.user.email,
      electionTitle: election.title,
      electionLink: absolutizeUrl(`/elections/${election.id}/results`),
      role: "VIEWER",
    })
    await recordActivity({
      session,
      action: "election.member_add",
      electionId: election.id,
      targetType: "user",
      targetId: result.user.id,
      targetLabel: result.user.email,
      metadata: { role: "VIEWER", via: "claim" },
    })
  }
  return result.outcome
}
