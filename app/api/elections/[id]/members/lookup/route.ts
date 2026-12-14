import { NextResponse } from "next/server"
import { z } from "zod"
import { csrfCheck } from "@/lib/csrf"
import { requireElectionAccess } from "@/lib/electionAccess"
import { lookupMemberForElection } from "@/lib/electionMembers"
import { canManageElectionStaff } from "@/lib/electionAccessRules"
import { rateLimit, rateLimitResponse } from "@/lib/rateLimit"

const BodySchema = z.object({
  email: z.string().trim().email(),
  role: z.enum(["ORGANIZER", "VIEWER"]).default("VIEWER"),
})

// POST { email, role? } → { outcome[, message] }: what adding this person would do.
// Election organizers (viewers only) get the outcome and, when refused, one fixed
// message: never the account's role or other elections.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const csrf = csrfCheck(req)
  if (csrf) return csrf
  const { id } = await params
  const gate = await requireElectionAccess(id, "ORGANIZER")
  if (!gate.ok) return gate.response
  const manage = canManageElectionStaff(gate.access)

  const rl = rateLimit(`members-lookup:${gate.access.session.sub}`, { limit: 30, windowMs: 3_600_000 })
  if (!rl.ok) return rateLimitResponse(rl.resetAt)

  const parsed = BodySchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 })
  if (parsed.data.role === "ORGANIZER" && !manage) {
    return NextResponse.json({ error: "Only an admin can add an organizer." }, { status: 403 })
  }

  const result = await lookupMemberForElection(id, parsed.data.email, parsed.data.role, manage)
  return NextResponse.json(result)
}
