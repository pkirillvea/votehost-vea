import { notFound } from "next/navigation"
import { db } from "@/lib/db"
import { requireElectionPageAccess } from "@/lib/electionAccess"
import ElectionTabs from "@/components/admin/ElectionTabs"
import EmailTemplates from "@/components/admin/EmailTemplates"
import { GuardLink } from "@/components/admin/UnsavedChangesGuard"

export default async function EmailsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  await requireElectionPageAccess(id, "ORGANIZER")

  const election = await db.election.findUnique({ where: { id }, select: { title: true, status: true, archived: true } })
  if (!election) notFound()

  return (
    <div className="p-4 sm:p-8 max-w-[1180px]">
      <div className="text-[13px] mb-3.5" style={{ color: "var(--vh-muted)" }}>
        <GuardLink href="/dashboard">Elections</GuardLink>
        <span className="mx-1.5">›</span>
        <GuardLink href={`/elections/${id}`}>{election.title}</GuardLink>
      </div>
      <ElectionTabs electionId={id} />
      <div className="mb-5">
        <h1 className="text-[26px] font-semibold mb-1">Emails</h1>
        <p className="text-[14px]" style={{ color: "var(--vh-muted)" }}>
          The wording of the emails voters receive for {election.title}
        </p>
      </div>
      <EmailTemplates
        apiBase={`/api/elections/${id}/email-templates`}
        level="election"
        readOnly={election.archived}
        electionStarted={election.status !== "DRAFT"}
      />
    </div>
  )
}
