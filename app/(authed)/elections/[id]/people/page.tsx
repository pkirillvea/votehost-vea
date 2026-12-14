import { notFound } from "next/navigation"
import { db } from "@/lib/db"
import { requireElectionPageAccess } from "@/lib/electionAccess"
import { countGlobalAccounts, listElectionMembers } from "@/lib/electionMembers"
import { canManageElectionStaff } from "@/lib/electionAccessRules"
import ElectionTabs from "@/components/admin/ElectionTabs"
import PeopleManager from "@/components/admin/PeopleManager"
import { GuardLink } from "@/components/admin/UnsavedChangesGuard"

export default async function PeoplePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const access = await requireElectionPageAccess(id, "ORGANIZER")
  const isAdmin = access.role === "ADMIN"
  // Admins and global organizers add organizers and pick from every staff account.
  const canManage = canManageElectionStaff(access)

  const election = await db.election.findUnique({ where: { id }, select: { title: true } })
  if (!election) notFound()

  const [members, globalAccessCount, accounts] = await Promise.all([
    listElectionMembers(id),
    countGlobalAccounts(),
    // Only admins and global organizers see the account list.
    canManage
      ? db.adminUser.findMany({
          where: { role: { in: ["ORGANIZER", "VIEWER"] }, memberships: { none: { electionId: id } } },
          select: { id: true, email: true, role: true, global: true },
          orderBy: { email: "asc" },
        })
      : Promise.resolve([]),
  ])

  return (
    <div className="p-4 sm:p-8 max-w-[1040px]">
      <div className="text-[13px] mb-3.5" style={{ color: "var(--vh-muted)" }}>
        <GuardLink href="/dashboard">Elections</GuardLink>
        <span className="mx-1.5">›</span>
        <GuardLink href={`/elections/${id}`}>{election.title}</GuardLink>
      </div>
      <ElectionTabs electionId={id} />
      <div className="mb-5">
        <h1 className="text-[26px] font-semibold mb-1">People</h1>
        <p className="text-[14px]" style={{ color: "var(--vh-muted)" }}>
          Organizers and viewers who can open {election.title}
        </p>
      </div>
      <PeopleManager
        electionId={id}
        isAdmin={isAdmin}
        canManage={canManage}
        initialMembers={members}
        globalAccessCount={globalAccessCount}
        accounts={accounts.map((a) => ({ id: a.id, email: a.email, role: a.role as "ORGANIZER" | "VIEWER", global: a.global }))}
      />
    </div>
  )
}
