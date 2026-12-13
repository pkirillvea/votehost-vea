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

/** "in 42 min", "in 3h 12m", "in 1d 2h"; null once the target has passed. */
export function formatIn(targetIso: string, now: number): string | null {
  const ms = new Date(targetIso).getTime() - now
  if (ms <= 0) return null
  if (ms <= 60 * 60_000) return `in ${Math.ceil(ms / 60_000)} min`
  return `in ${formatCountdown(ms)}`
}

/** "5:59 PM" for today in the display zone, otherwise "Dec 14, 5:59 PM". */
export function formatClock(iso: string, timeZone: string, now: number): string {
  const d = new Date(iso)
  const day = (x: Date) => x.toLocaleDateString("en-US", { timeZone, year: "numeric", month: "numeric", day: "numeric" })
  const time = d.toLocaleTimeString("en-US", { timeZone, hour: "numeric", minute: "2-digit" })
  if (day(d) === day(new Date(now))) return time
  return `${d.toLocaleDateString("en-US", { timeZone, month: "short", day: "numeric" })}, ${time}`
}
