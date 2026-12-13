"use client"

import { useNow } from "@/components/admin/ReminderCountdown"
import { formatCountdown } from "@/lib/formatCountdown"
import type { ReminderStatus } from "@/lib/reminderStatus"

export type ReminderSummary = Pick<ReminderStatus, "next" | "scheduledTotal" | "scheduledSent">

/** One-line reminder state for dashboard tiles; the countdown ticks client-side. */
export default function ReminderSummaryLine({ summary, className }: { summary: ReminderSummary; className?: string }) {
  const now = useNow()
  const { next, scheduledTotal, scheduledSent } = summary
  const progress = `${scheduledSent} of ${scheduledTotal} sent`

  let text: string
  if (next) {
    const left = next.due ? null : formatCountdown(new Date(next.plannedAt).getTime() - now)
    text = `${left ? `Next reminder in ${left}` : "Reminder due now"} · ${progress}`
  } else if (scheduledTotal > 0 && scheduledSent === scheduledTotal) {
    text = "All reminders sent"
  } else if (scheduledTotal > 0) {
    text = progress
  } else {
    text = "No reminders scheduled"
  }

  return <div className={className} suppressHydrationWarning>{text}</div>
}
