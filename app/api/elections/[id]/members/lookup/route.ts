import { NextResponse } from "next/server"
import { z } from "zod"
import { csrfCheck } from "@/lib/csrf"
import { requireElectionAccess } from "@/lib/electionAccess"
import { lookupViewerForElection } from "@/lib/electionMembers"
import { VIEWER_NOT_ASSIGNABLE_MESSAGE } from "@/lib/electionAccessRules"
import { rateLimit, rateLimitResponse } from "@/lib/rateLimit"

const EmailSchema = z.object({ email: z.string().trim().email() })

// POST { email } → { outcome }: what adding this person as a viewer would do.
// Returns only the outcome, never the account's role or other elections.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const csrf = csrfCheck(req)
  if (csrf) return csrf
  const { id } = await params
  const gate = await requireElectionAccess(id, "ORGANIZER")
  if (!gate.ok) return gate.response

  const rl = rateLimit(`members-lookup:${gate.access.session.sub}`, { limit: 30, windowMs: 3_600_000 })
  if (!rl.ok) return rateLimitResponse(rl.resetAt)

  const parsed = EmailSchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 })

  const outcome = await lookupViewerForElection(id, parsed.data.email)
  return NextResponse.json(
    outcome === "not_assignable" ? { outcome, message: VIEWER_NOT_ASSIGNABLE_MESSAGE } : { outcome },
  )
}
