"use client"

import { useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { useDisplayTimeZone } from "@/components/TimezoneProvider"
import ReminderCountdown, { useNow } from "@/components/admin/ReminderCountdown"
import type { ManualReminderEntry, ReminderStatus, ScheduledReminder } from "@/lib/reminderStatus"

const POLL_MS = 2000

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? "" : "s"}`
}

function useFormat() {
  const tz = useDisplayTimeZone()
  return (iso: string) =>
    new Date(iso).toLocaleString("en-US", {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZone: tz,
      timeZoneName: "short",
    })
}

const muted = { color: "var(--vh-muted)" }

function ScheduledRow({ r, electionStatus, endsAtMissing }: { r: ScheduledReminder; electionStatus: string; endsAtMissing: boolean }) {
  const fmt = useFormat()
  const label = r.kind === "early" ? "Early reminder" : "Final reminder"
  let detail: React.ReactNode
  switch (r.state) {
    case "not_scheduled":
      detail = <span style={muted}>{endsAtMissing ? "No end date set" : "Not configured"}</span>
      break
    case "scheduled":
      detail = <>{fmt(r.plannedAt!)} · <ReminderCountdown target={r.plannedAt!} elapsedLabel="due now" /></>
      break
    case "due":
      detail = (
        <>
          {fmt(r.plannedAt!)} ·{" "}
          {electionStatus === "ACTIVE" ? "sending within a minute" : "sends once the election is active"}
        </>
      )
      break
    case "no_recipients":
      detail = <>{fmt(r.plannedAt!)} · <span style={muted}>nobody left to remind</span></>
      break
    case "sent":
      detail = <>Sent {r.sentAt ? fmt(r.sentAt) : ""} · {plural(r.recipients, "voter")}</>
      break
    case "skipped":
      detail = <>{r.plannedAt ? `${fmt(r.plannedAt)} · ` : ""}<span style={muted}>not sent</span></>
      break
  }
  return (
    <li className="flex flex-col sm:flex-row sm:justify-between gap-0.5 sm:gap-4 py-2">
      <span className="text-[13.5px] font-medium" style={{ color: "var(--vh-ink)" }}>{label}</span>
      <span className="text-[13px]" style={{ color: "var(--vh-ink-soft)" }}>{detail}</span>
    </li>
  )
}

function ManualRow({ m }: { m: ManualReminderEntry }) {
  const fmt = useFormat()
  const done = m.sentCount + m.failedCount
  const failed = m.failedCount > 0 ? ` · ${m.failedCount} failed` : ""
  let detail: string
  if (m.sending) detail = `Sending… ${done} of ${m.recipientCount}`
  else if (m.interrupted) detail = `Interrupted after ${done} of ${m.recipientCount}`
  else if (m.stopReason === "quota") detail = `Stopped (email quota) · sent to ${m.sentCount} of ${m.recipientCount}`
  else detail = `Sent to ${m.sentCount} of ${plural(m.recipientCount, "voter")}${failed}`
  return (
    <li className="flex flex-col sm:flex-row sm:justify-between gap-0.5 sm:gap-4 py-2">
      <span className="text-[13.5px] font-medium min-w-0 break-words" style={{ color: "var(--vh-ink)" }}>
        Manual reminder <span className="font-normal" style={muted}>by {m.sentByEmail}</span>
      </span>
      <span className="text-[13px]" style={{ color: "var(--vh-ink-soft)" }}>
        {fmt(m.sentAt)} · {detail}
      </span>
    </li>
  )
}

export default function RemindersPanel({
  electionId,
  initialStatus,
  hasEndDate,
}: {
  electionId: string
  initialStatus: ReminderStatus
  hasEndDate: boolean
}) {
  const [status, setStatus] = useState(initialStatus)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [starting, setStarting] = useState(false)
  const wasSendingRef = useRef(initialStatus.manualSending)
  const now = useNow()
  const fmt = useFormat()

  // Poll only while a manual send is running.
  useEffect(() => {
    if (!status.manualSending) return
    const t = setInterval(async () => {
      const res = await fetch(`/api/elections/${electionId}/reminders`, { cache: "no-store" }).catch(() => null)
      if (res?.ok) setStatus(await res.json())
    }, POLL_MS)
    return () => clearInterval(t)
  }, [electionId, status.manualSending])

  // Announce completion once.
  useEffect(() => {
    if (wasSendingRef.current && !status.manualSending) {
      const latest = status.manual[0]
      if (latest) {
        const failed = latest.failedCount > 0 ? ` (${latest.failedCount} failed)` : ""
        if (latest.sentCount > 0) toast.success(`Reminder sent to ${plural(latest.sentCount, "voter")}${failed}`)
        else toast.error(`No reminders sent${failed}`)
      }
    }
    wasSendingRef.current = status.manualSending
  }, [status])

  const isActive = status.electionStatus === "ACTIVE"
  const limitedUntil = status.nextManualAllowedAt && new Date(status.nextManualAllowedAt).getTime() > now
    ? status.nextManualAllowedAt
    : null
  const canSend = isActive && status.manualRecipients > 0 && !status.manualSending && !limitedUntil && !starting

  async function refresh() {
    const res = await fetch(`/api/elections/${electionId}/reminders`, { cache: "no-store" }).catch(() => null)
    if (res?.ok) setStatus(await res.json())
  }

  // Re-read the count so the confirmation shows the real number right now.
  async function openConfirm() {
    await refresh()
    setConfirmOpen(true)
  }

  async function send() {
    setStarting(true)
    const res = await fetch(`/api/elections/${electionId}/reminders`, { method: "POST" }).catch(() => null)
    setStarting(false)
    setConfirmOpen(false)
    if (!res) {
      toast.error("Could not reach the server")
      return
    }
    const body = await res.json().catch(() => ({}))
    if (res.status === 202) {
      wasSendingRef.current = true
      toast.success(`Sending a reminder to ${plural(body.recipientCount, "voter")}…`)
    } else if (res.status === 429 && body.nextAllowedAt) {
      toast.error(`A reminder was sent recently. Next one allowed ${fmt(body.nextAllowedAt)}.`)
    } else {
      toast.error(body.error ?? "Failed to send reminder")
    }
    await refresh()
  }

  let hint: React.ReactNode
  if (!isActive) hint = "Manual reminders are available while the election is active."
  else if (status.manualSending) hint = "Sending a manual reminder…"
  else if (limitedUntil) hint = <>Next manual reminder allowed {fmt(limitedUntil)} (<ReminderCountdown target={limitedUntil} />).</>
  else if (status.manualRecipients === 0) hint = "Every invited voter has voted."
  else hint = <>Sends the early-reminder email now to {plural(status.manualRecipients, "invited voter")} who haven&apos;t voted. Scheduled reminders are not affected.</>

  return (
    <section
      className="mb-6 rounded-[14px] p-5"
      style={{ border: "1px solid var(--vh-line)", background: "var(--vh-surface)" }}
      aria-labelledby="reminders-heading"
    >
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 mb-2">
        <div className="min-w-0">
          <h2 id="reminders-heading" className="text-[15px] font-semibold" style={{ color: "var(--vh-ink)" }}>
            Reminders
          </h2>
          <p className="text-[12.5px] mt-0.5" style={muted}>{hint}</p>
        </div>
        {isActive && (
          <Button
            onClick={openConfirm}
            disabled={!canSend}
            className="flex-shrink-0"
          >
            {status.manualSending ? "Sending…" : "Send reminder now"}
          </Button>
        )}
      </div>

      <ul className="divide-y" style={{ borderColor: "var(--vh-line)" }}>
        {status.scheduled.map((r) => (
          <ScheduledRow key={r.kind} r={r} electionStatus={status.electionStatus} endsAtMissing={!hasEndDate} />
        ))}
        {status.manual.map((m) => (
          <ManualRow key={m.id} m={m} />
        ))}
      </ul>

      <Dialog open={confirmOpen} onOpenChange={(o) => { if (!o && !starting) setConfirmOpen(false) }}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>
              Send a reminder to {plural(status.manualRecipients, "voter")} who haven&apos;t voted?
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm py-2" style={{ color: "var(--vh-ink-soft)" }}>
            They&apos;ll get the early-reminder email with a fresh ballot link. Scheduled reminders still go out
            as planned. You can send another manual reminder in 4 hours.
          </p>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />} disabled={starting}>Cancel</DialogClose>
            <Button onClick={send} disabled={starting}>
              {starting ? "Starting…" : "Send reminder"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}
