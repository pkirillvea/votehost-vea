import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { rateLimit, rateLimitResponse } from "@/lib/rateLimit"
import { getClientIp } from "@/lib/clientIp"
import { normalizeReceiptCode } from "@/lib/verification"

export async function GET(
  req: Request,
  { params }: { params: Promise<{ electionId: string }> }
) {
  const ip = getClientIp(req)
  const rl = rateLimit(`verify:ip:${ip}`, { limit: 20, windowMs: 60_000 })
  if (!rl.ok) return rateLimitResponse(rl.resetAt)

  const { electionId } = await params
  const url = new URL(req.url)
  const rawCode = url.searchParams.get("code") ?? ""
  const code = normalizeReceiptCode(rawCode)

  if (!code) {
    return NextResponse.json({ found: false })
  }

  // Deliberately matches superseded receipts too (no supersededAt filter) and never
  // reveals replacement status: this endpoint attests "a ballot with this receipt was
  // recorded", not "is currently counted". A coercer who collected a voter's receipt
  // must not be able to detect that the voter later replaced their ballot — see
  // SECURITY.md "deniable replacement".
  const receipt = await db.ballotReceipt.findUnique({
    where: { receiptCode: code },
    select: { electionId: true },
  })

  if (!receipt || receipt.electionId !== electionId) {
    return NextResponse.json({ found: false })
  }

  // No timestamp: when a receipt was recorded, compared with Voter.votedAt, would
  // tell anyone holding the code whose ballot it is.
  return NextResponse.json({ found: true })
}
