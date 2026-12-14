import { csrfCheck } from "@/lib/csrf"
import { requireElectionAccess } from "@/lib/electionAccess"
import { testSendTemplate } from "@/lib/emailTemplateApi"

export async function POST(req: Request, { params }: { params: Promise<{ id: string; key: string }> }) {
  const csrf = csrfCheck(req)
  if (csrf) return csrf
  const { id, key } = await params
  const gate = await requireElectionAccess(id, "ORGANIZER")
  if (!gate.ok) return gate.response
  return testSendTemplate({ electionId: id }, key, req, gate.access.session)
}
