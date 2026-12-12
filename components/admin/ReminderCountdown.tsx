"use client"

import { useEffect, useState } from "react"

/** "2d 4h", "5h 12m", "7m"; null once the target has passed. */
export function formatCountdown(ms: number): string | null {
  if (ms <= 0) return null
  const totalMin = Math.ceil(ms / 60_000)
  const d = Math.floor(totalMin / 1440)
  const h = Math.floor((totalMin % 1440) / 60)
  const m = totalMin % 60
  if (d > 0) return `${d}d ${h}h`
  if (h > 0) return `${h}h ${m}m`
  return `${m}m`
}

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
