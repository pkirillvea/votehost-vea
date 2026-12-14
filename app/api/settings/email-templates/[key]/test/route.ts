import { NextResponse } from "next/server"
import { requireRole } from "@/lib/auth"
import { csrfCheck } from "@/lib/csrf"
import { testSendTemplate } from "@/lib/emailTemplateApi"

export async function POST(req: Request, { params }: { params: Promise<{ key: string }> }) {
  const csrf = csrfCheck(req)
  if (csrf) return csrf
  const session = await requireRole("ADMIN")
  if (!session) return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  return testSendTemplate({ electionId: null }, (await params).key, req, session)
}
