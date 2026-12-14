import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { csrfCheck } from "@/lib/csrf"
import { requireElectionAccess } from "@/lib/electionAccess"
import { getTemplate, putTemplate, resetTemplate } from "@/lib/emailTemplateApi"

type Ctx = { params: Promise<{ id: string; key: string }> }

// Wording stays editable in every status but archived; it applies to emails sent from then on.
async function editableElection(id: string) {
  const e = await db.election.findUnique({ where: { id }, select: { title: true, archived: true } })
  if (!e) return { error: NextResponse.json({ error: "Not found" }, { status: 404 }) }
  if (e.archived) return { error: NextResponse.json({ error: "This election is archived. Unarchive it to change its email text." }, { status: 409 }) }
  return { title: e.title }
}

export async function GET(_req: Request, { params }: Ctx) {
  const { id, key } = await params
  const gate = await requireElectionAccess(id, "ORGANIZER")
  if (!gate.ok) return gate.response
  return getTemplate({ electionId: id }, key)
}

export async function PUT(req: Request, { params }: Ctx) {
  const csrf = csrfCheck(req)
  if (csrf) return csrf
  const { id, key } = await params
  const gate = await requireElectionAccess(id, "ORGANIZER")
  if (!gate.ok) return gate.response
  const e = await editableElection(id)
  if (e.error) return e.error
  return putTemplate({ electionId: id, electionTitle: e.title }, key, req, gate.access.session)
}

// Reset: back to the system-wide wording for this election.
export async function DELETE(req: Request, { params }: Ctx) {
  const csrf = csrfCheck(req)
  if (csrf) return csrf
  const { id, key } = await params
  const gate = await requireElectionAccess(id, "ORGANIZER")
  if (!gate.ok) return gate.response
  const e = await editableElection(id)
  if (e.error) return e.error
  return resetTemplate({ electionId: id, electionTitle: e.title }, key, gate.access.session)
}
