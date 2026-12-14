import { NextResponse } from "next/server"
import { requireRole } from "@/lib/auth"
import { listTemplates } from "@/lib/emailTemplateApi"

// System wording of the voter emails (System Settings → Email templates). Admins only.
export async function GET() {
  const session = await requireRole("ADMIN")
  if (!session) return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  return listTemplates({ electionId: null })
}
