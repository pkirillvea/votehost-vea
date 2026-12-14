import { NextResponse } from "next/server"
import { requireRole } from "@/lib/auth"
import { csrfCheck } from "@/lib/csrf"
import { getTemplate, putTemplate, resetTemplate } from "@/lib/emailTemplateApi"

type Ctx = { params: Promise<{ key: string }> }
const SYSTEM = { electionId: null }

export async function GET(_req: Request, { params }: Ctx) {
  const session = await requireRole("ADMIN")
  if (!session) return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  return getTemplate(SYSTEM, (await params).key)
}

export async function PUT(req: Request, { params }: Ctx) {
  const csrf = csrfCheck(req)
  if (csrf) return csrf
  const session = await requireRole("ADMIN")
  if (!session) return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  return putTemplate(SYSTEM, (await params).key, req, session)
}

// Reset: back to the built-in wording.
export async function DELETE(req: Request, { params }: Ctx) {
  const csrf = csrfCheck(req)
  if (csrf) return csrf
  const session = await requireRole("ADMIN")
  if (!session) return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  return resetTemplate(SYSTEM, (await params).key, session)
}
