export const dynamic = "force-dynamic"

import { NextResponse, after } from "next/server"
import { startManualReminder, runManualReminder } from "@/lib/manualReminder"
import { getReminderStatus } from "@/lib/reminderStatus"
import { describeManualBlock } from "@/lib/manualReminderRule"
import { formatClock, formatIn } from "@/lib/formatCountdown"
import { getDisplayTimeZone } from "@/lib/timezone"
import { requireElectionAccess } from "@/lib/electionAccess"

// POST: "Send reminder now". Sends the early-reminder template to invited voters
// who haven't voted, in the background; progress lives on the ManualReminder row.
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: electionId } = await params
  const gate = await requireElectionAccess(electionId, "ORGANIZER")
  if (!gate.ok) return gate.response
  const session = gate.access.session

  const started = await startManualReminder(electionId, session)

  if (!started.ok) {
    if (started.reason === "not_found") {
      return NextResponse.json({ error: "Election not found" }, { status: 404 })
    }
    const { block } = started
    const tz = await getDisplayTimeZone()
    const now = Date.now()
    const error = describeManualBlock(block, {
      time: (iso) => formatClock(iso, tz, now),
      inText: (iso) => formatIn(iso, now),
    })
    const timed = "allowedAt" in block
    return NextResponse.json(
      { error, reason: block.reason, ...(timed ? { nextAllowedAt: block.allowedAt } : {}) },
      { status: timed ? 429 : 409 },
    )
  }

  const { job } = started
  after(() => runManualReminder(job))

  return NextResponse.json(
    { reminderId: job.reminderId, recipientCount: job.recipients.length },
    { status: 202 }
  )
}

// GET: reminder status for the Reminders panel (polled only while a manual send runs).
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: electionId } = await params
  const gate = await requireElectionAccess(electionId, "ORGANIZER")
  if (!gate.ok) return gate.response

  const status = await getReminderStatus(electionId)
  if (!status) return NextResponse.json({ error: "Election not found" }, { status: 404 })

  return NextResponse.json(status, { headers: { "Cache-Control": "no-store" } })
}
