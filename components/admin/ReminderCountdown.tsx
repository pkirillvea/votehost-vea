"use client"

import { useEffect, useState } from "react"
import { formatCountdown } from "@/lib/formatCountdown"

/** Current time, re-read on an interval so countdowns tick without server calls. */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(t)
  }, [intervalMs])
  return now
}

/** Countdown to an ISO timestamp, computed client-side. */
export default function ReminderCountdown({ target, elapsedLabel = "now" }: { target: string; elapsedLabel?: string }) {
  const now = useNow()
  const text = formatCountdown(new Date(target).getTime() - now)
  return <span suppressHydrationWarning>{text ? `in ${text}` : elapsedLabel}</span>
}
