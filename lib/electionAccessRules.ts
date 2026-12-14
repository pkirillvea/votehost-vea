// Pure rules for per-election access. No DB or Next imports, so they can be unit
// tested with tsx. The DB-backed helpers live in lib/electionAccess.ts.
// Design: .github/PERMISSIONS-DESIGN.md §2.

export type AccountRole = "ADMIN" | "ORGANIZER" | "VIEWER" | "SYSTEM"
export type MemberRole = "ORGANIZER" | "VIEWER"
export type ElectionRole = "ADMIN" | "ORGANIZER" | "VIEWER"
export type AccessVia = "admin" | "global" | "member"
export type ElectionStatusValue = "DRAFT" | "ACTIVE" | "PENDING_REVIEW" | "COMPLETED"

const RANK: Record<ElectionRole, number> = { VIEWER: 0, ORGANIZER: 1, ADMIN: 2 }

export function atLeast(role: ElectionRole, min: ElectionRole): boolean {
  return RANK[role] >= RANK[min]
}

/**
 * Effective role of an account on one election, or null for no access.
 * ADMIN: always. Global ORGANIZER/VIEWER: their account role. Otherwise the lower
 * of the account role and the membership role.
 */
export function resolveElectionRole(
  account: { role: AccountRole; global: boolean },
  memberRole: MemberRole | null,
): { role: ElectionRole; via: AccessVia } | null {
  if (account.role === "ADMIN") return { role: "ADMIN", via: "admin" }
  if (account.role !== "ORGANIZER" && account.role !== "VIEWER") return null
  if (account.global) return { role: account.role, via: "global" }
  if (!memberRole) return null
  const role = RANK[memberRole] < RANK[account.role] ? memberRole : account.role
  return { role, via: "member" }
}

/**
 * Vote counts and winners. Election-assigned viewers see them only once the
 * election is COMPLETED; global viewers keep live results (decision D1).
 */
export function canSeeTally(
  access: { role: ElectionRole; via: AccessVia },
  status: ElectionStatusValue,
): boolean {
  if (access.role !== "VIEWER") return true
  if (access.via === "global") return true
  return status === "COMPLETED"
}

/**
 * Admins delete Drafts and archived elections; global organizers delete Drafts;
 * election-assigned organizers can't delete (decision D5).
 */
export function canDeleteElection(
  access: { role: ElectionRole; via: AccessVia },
  election: { status: ElectionStatusValue; archived: boolean },
): boolean {
  if (access.role === "ADMIN") return election.status === "DRAFT" || election.archived
  if (access.role === "ORGANIZER" && access.via === "global") return election.status === "DRAFT"
  return false
}

/** Membership roles an account of this role may hold (membership role ≤ account role). */
export function allowedMemberRoles(accountRole: AccountRole): MemberRole[] {
  if (accountRole === "ORGANIZER") return ["ORGANIZER", "VIEWER"]
  if (accountRole === "VIEWER") return ["VIEWER"]
  return []
}

export type ViewerLookupOutcome = "new" | "assignable" | "already_here" | "not_assignable"

/**
 * What an organizer adding a viewer by email may do with this account.
 * Only a non-global VIEWER with no assignments anywhere can be claimed; any other
 * account is "not_assignable" without saying why (no role or election names leak).
 */
export function viewerLookupOutcome(
  account: { role: AccountRole; global: boolean; memberElectionIds: string[] } | null,
  electionId: string,
): ViewerLookupOutcome {
  if (!account) return "new"
  if (account.memberElectionIds.includes(electionId)) return "already_here"
  if (account.role !== "VIEWER" || account.global) return "not_assignable"
  return account.memberElectionIds.length === 0 ? "assignable" : "not_assignable"
}

export const VIEWER_NOT_ASSIGNABLE_MESSAGE = "This person can't be added from here. Ask an admin."

/**
 * Who may add organizers to an election and pick from every staff account:
 * admins and global organizers. Election-assigned organizers add viewers only.
 */
export function canManageElectionStaff(access: { role: ElectionRole; via: AccessVia }): boolean {
  return access.role === "ADMIN" || (access.role === "ORGANIZER" && access.via === "global")
}

export type StaffLookup = { outcome: ViewerLookupOutcome; message?: string }

export const ADMIN_ACCOUNT_MESSAGE = "Admins already have access to every election."
export const VIEWER_ACCOUNT_MESSAGE =
  "This is a viewer account, so it can only be added as a viewer. An admin can change the account's role on the Users page."

/**
 * Lookup for an admin or global organizer adding someone by email with a chosen role.
 * Any organizer or viewer account may be added, with a role it can hold.
 */
export function staffLookupOutcome(
  account: { role: AccountRole; memberElectionIds: string[] } | null,
  electionId: string,
  role: MemberRole,
): StaffLookup {
  if (!account) return { outcome: "new" }
  if (account.memberElectionIds.includes(electionId)) return { outcome: "already_here" }
  if (account.role === "ADMIN" || account.role === "SYSTEM") return { outcome: "not_assignable", message: ADMIN_ACCOUNT_MESSAGE }
  if (!allowedMemberRoles(account.role).includes(role)) return { outcome: "not_assignable", message: VIEWER_ACCOUNT_MESSAGE }
  return { outcome: "assignable" }
}
