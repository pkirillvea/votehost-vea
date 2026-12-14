import { requireElectionAccess } from "@/lib/electionAccess"
import { listTemplates } from "@/lib/emailTemplateApi"

// This election's wording of the voter emails (election → Emails tab). Organizers and admins.
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const gate = await requireElectionAccess(id, "ORGANIZER")
  if (!gate.ok) return gate.response
  return listTemplates({ electionId: id })
}
