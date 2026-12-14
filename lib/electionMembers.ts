import { z } from "zod"
import { db } from "@/lib/db"
import type { SessionPayload } from "@/lib/auth"
import { generateInvitationToken } from "@/lib/invitations"
import { absolutizeUrl } from "@/lib/absolutize-url"
import { sendAdminInvite, sendElectionAccessGranted } from "@/lib/email"
import { recordActivity } from "@/lib/recordActivity"
import type { Prisma } from "@/lib/generated/prisma/client"
import {
  allowedMemberRoles,
  staffLookupOutcome,
  viewerLookupOutcome,
  VIEWER_NOT_ASSIGNABLE_MESSAGE,
  type AccountRole,
  type MemberRole,
  type StaffLookup,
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

/**
 * Outcome of adding this email to the election with `role`. Election organizers
 * (`manage` false) add viewers only, and learn nothing about the account beyond the
 * outcome. Admins and global organizers (`manage` true) may add any organizer or
 * viewer account with a role it can hold.
 */
export async function lookupMemberForElection(
  electionId: string,
  email: string,
  role: MemberRole,
  manage: boolean,
): Promise<StaffLookup> {
  const account = await findAccountByEmail(email)
  return decideAdd(account, electionId, role, manage)
}

type AccountForAdd = { role: AccountRole; global: boolean; memberships: { electionId: string }[] } | null

function decideAdd(account: AccountForAdd, electionId: string, role: MemberRole, manage: boolean): StaffLookup {
  const facts = account
    ? { role: account.role, global: account.global, memberElectionIds: account.memberships.map((m) => m.electionId) }
    : null
  if (manage) return staffLookupOutcome(facts, electionId, role)
  if (role !== "VIEWER") return { outcome: "not_assignable", message: VIEWER_NOT_ASSIGNABLE_MESSAGE }
  const outcome = viewerLookupOutcome(facts, electionId)
  return outcome === "not_assignable" ? { outcome, message: VIEWER_NOT_ASSIGNABLE_MESSAGE } : { outcome }
}

/**
 * People tab "add by email": invite a new account (its account role is `role`), or
 * add an existing one. The decision is made again inside the transaction, with the
 * account row locked, so two organizers can't claim the same viewer at once.
 */
export async function addMemberByEmail(
  election: { id: string; title: string },
  email: string,
  role: MemberRole,
  manage: boolean,
  session: SessionPayload,
): Promise<StaffLookup> {
  const invitedBy: "administrator" | "organizer" = session.role === "ADMIN" ? "administrator" : "organizer"
  const cleanEmail = normalizeEmail(email)

  type TxResult =
    | { outcome: "new"; user: { id: string; email: string }; setupToken: string }
    | { outcome: "assignable"; user: { id: string; email: string } }
    | { outcome: "already_here" | "not_assignable"; message?: string }

  const result = await db.$transaction(async (tx): Promise<TxResult> => {
    const existing = await tx.adminUser.findFirst({
      where: { email: { equals: cleanEmail, mode: "insensitive" } },
      select: { id: true },
    })

    if (!existing) {
      const decision = decideAdd(null, election.id, role, manage)
      if (decision.outcome !== "new") return { outcome: "not_assignable", message: decision.message }
      const { raw, hash, expiresAt } = generateInvitationToken()
      const user = await tx.adminUser.create({
        data: {
          email: cleanEmail,
          role,
          global: false,
          invitationTokenHash: hash,
          invitationExpiresAt: expiresAt,
          invitedAt: new Date(),
          invitedById: session.sub,
        },
        select: { id: true, email: true },
      })
      await tx.electionMember.create({
        data: { electionId: election.id, userId: user.id, role, addedById: session.sub },
      })
      return { outcome: "new", user, setupToken: raw }
    }

    await tx.$executeRaw`SELECT 1 FROM "AdminUser" WHERE id = ${existing.id} FOR UPDATE`
    const account = await tx.adminUser.findUniqueOrThrow({
      where: { id: existing.id },
      select: { id: true, email: true, role: true, global: true, memberships: { select: { electionId: true } } },
    })
    const decision = decideAdd(account, election.id, role, manage)
    if (decision.outcome === "already_here" || decision.outcome === "not_assignable") {
      return { outcome: decision.outcome, message: decision.message }
    }
    if (decision.outcome !== "assignable") return { outcome: "not_assignable" } // "new" can't happen here
    await tx.electionMember.create({
      data: { electionId: election.id, userId: account.id, role, addedById: session.sub },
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
      action: role === "ORGANIZER" ? "election.organizer_invite" : "election.viewer_invite",
      electionId: election.id,
      targetType: "user",
      targetId: result.user.id,
      targetLabel: result.user.email,
      metadata: { role },
    })
  } else if (result.outcome === "assignable") {
    await sendElectionAccessGranted({
      recipientEmail: result.user.email,
      electionTitle: election.title,
      electionLink: absolutizeUrl(role === "ORGANIZER" ? `/elections/${election.id}` : `/elections/${election.id}/results`),
      role,
    })
    await recordActivity({
      session,
      action: "election.member_add",
      electionId: election.id,
      targetType: "user",
      targetId: result.user.id,
      targetLabel: result.user.email,
      metadata: { role, via: "email" },
    })
  }
  return result.outcome === "new" || result.outcome === "assignable"
    ? { outcome: result.outcome }
    : { outcome: result.outcome, ...(result.message ? { message: result.message } : {}) }
}

// ─── People chosen while creating an election (admin only) ───────────────────

export const InitialPeopleSchema = z.object({
  members: z.array(z.object({ userId: z.string().min(1), role: z.enum(["ORGANIZER", "VIEWER"]) })).max(200).default([]),
  invite: z.array(z.object({ email: z.string().trim().email(), role: z.enum(["ORGANIZER", "VIEWER"]) })).max(200).default([]),
})
export type InitialPeople = z.infer<typeof InitialPeopleSchema>

/** A readable problem with the chosen people, or null when they can all be added. */
export async function checkInitialPeople(people: InitialPeople): Promise<string | null> {
  const ids = people.members.map((m) => m.userId)
  if (new Set(ids).size !== ids.length) return "The same account is listed twice."
  const emails = people.invite.map((i) => i.email.toLowerCase())
  if (new Set(emails).size !== emails.length) return "The same email is listed twice."

  if (ids.length > 0) {
    const users = await db.adminUser.findMany({ where: { id: { in: ids } }, select: { id: true, email: true, role: true } })
    const byId = new Map(users.map((u) => [u.id, u]))
    for (const m of people.members) {
      const u = byId.get(m.userId)
      if (!u) return "One of the chosen accounts no longer exists."
      if (!allowedMemberRoles(u.role).includes(m.role)) {
        return `${u.email} is a ${u.role.toLowerCase()} account and can't be added as ${m.role.toLowerCase()}.`
      }
    }
  }
  for (const i of people.invite) {
    const taken = await db.adminUser.findFirst({
      where: { email: { equals: i.email, mode: "insensitive" } },
      select: { id: true },
    })
    if (taken) return `${i.email} already has an account. Choose it from the existing accounts instead.`
  }
  return null
}

/**
 * Create the election, its memberships and any new accounts in one transaction, then
 * send the invite / access emails. Call checkInitialPeople first.
 */
export async function createElectionWithPeople(
  data: Prisma.ElectionCreateInput,
  people: InitialPeople,
  session: SessionPayload,
) {
  const invites: { userId: string; email: string; role: MemberRole; token: string }[] = []
  const election = await db.$transaction(async (tx) => {
    const created = await tx.election.create({ data })
    for (const m of people.members) {
      await tx.electionMember.create({
        data: { electionId: created.id, userId: m.userId, role: m.role, addedById: session.sub },
      })
    }
    for (const i of people.invite) {
      const { raw, hash, expiresAt } = generateInvitationToken()
      const user = await tx.adminUser.create({
        data: {
          email: i.email,
          role: i.role,
          global: false,
          invitationTokenHash: hash,
          invitationExpiresAt: expiresAt,
          invitedAt: new Date(),
          invitedById: session.sub,
        },
        select: { id: true },
      })
      await tx.electionMember.create({
        data: { electionId: created.id, userId: user.id, role: i.role, addedById: session.sub },
      })
      invites.push({ userId: user.id, email: i.email, role: i.role, token: raw })
    }
    return created
  })

  await recordActivity({
    session, action: "election.create", electionId: election.id,
    targetType: "election", targetId: election.id, targetLabel: election.title,
  })

  if (people.members.length > 0) {
    const users = await db.adminUser.findMany({
      where: { id: { in: people.members.map((m) => m.userId) } },
      select: { id: true, email: true },
    })
    const emailOf = new Map(users.map((u) => [u.id, u.email]))
    for (const m of people.members) {
      const email = emailOf.get(m.userId)
      if (!email) continue
      await sendElectionAccessGranted({
        recipientEmail: email,
        electionTitle: election.title,
        electionLink: absolutizeUrl(m.role === "ORGANIZER" ? `/elections/${election.id}` : `/elections/${election.id}/results`),
        role: m.role,
      })
      await recordActivity({
        session, action: "election.member_add", electionId: election.id,
        targetType: "user", targetId: m.userId, targetLabel: email, metadata: { role: m.role },
      })
    }
  }
  for (const i of invites) {
    await sendAdminInvite({
      recipientEmail: i.email,
      setupLink: absolutizeUrl(`/setup-account/${i.token}`),
      electionTitle: election.title,
    })
    await recordActivity({
      session, action: "user.invite", electionId: election.id,
      targetType: "user", targetId: i.userId, targetLabel: i.email, metadata: { role: i.role },
    })
  }
  return election
}
