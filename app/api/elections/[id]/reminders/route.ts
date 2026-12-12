export const dynamic = "force-dynamic"

import { NextResponse, after } from "next/server"
import { requireRole } from "@/lib/auth"
import { startManualReminder, runManualReminder } from "@/lib/manualReminder"
import { getReminderStatus } from "@/lib/reminderStatus"

// POST: "Send reminder now". Sends the early-reminder template to invited voters
// who haven't voted, in the background; progress lives on the ManualReminder row.
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireRole("ORGANIZER")
  if (!session) return NextResponse.json({ error: "Forbidden" }, { status: 403 })

  const { id: electionId } = await params
  const started = await startManualReminder(electionId, session)

  if (!started.ok) {
    switch (started.reason) {
      case "not_found":
        return NextResponse.json({ error: "Election not found" }, { status: 404 })
      case "not_active":
        return NextResponse.json({ error: "Reminders can only be sent while the election is active." }, { status: 409 })
      case "no_recipients":
        return NextResponse.json({ error: "Every invited voter has already voted." }, { status: 409 })
      case "rate_limited":
        return NextResponse.json(
          { error: "A reminder was sent recently.", nextAllowedAt: started.nextAllowedAt.toISOString() },
          { status: 429 }
        )
    }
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
  const session = await requireRole("ORGANIZER")
  if (!session) return NextResponse.json({ error: "Forbidden" }, { status: 403 })

  const { id: electionId } = await params
  const status = await getReminderStatus(electionId)
  if (!status) return NextResponse.json({ error: "Election not found" }, { status: 404 })

  return NextResponse.json(status, { headers: { "Cache-Control": "no-store" } })
}
