"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"

interface Props {
  electionId: string
}

/**
 * Shown on a closed election whose close-time ballot-row rewrite failed
 * (Election.ballotRewritePending), or whose VACUUM FULL afterwards failed. Results
 * are unaffected; the risk is that the stored ballot rows, or the old copies of
 * them in the table files, still show the order they were cast in.
 */
export default function BallotRewriteBanner({ electionId }: Props) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")

  async function retry() {
    setBusy(true)
    setError("")
    try {
      const res = await fetch(`/api/elections/${electionId}/ballot-rewrite`, { method: "POST" })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(data.error ?? "The rewrite failed.")
        return
      }
      router.refresh()
    } catch {
      setError("The rewrite failed.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      role="alert"
      className="flex items-start gap-3 rounded-[14px] px-[18px] py-3.5 mb-4"
      style={{ background: "var(--vh-danger-soft)", border: "1px solid var(--vh-danger)" }}
    >
      <span className="text-base mt-0.5 flex-shrink-0">⚠</span>
      <div className="flex-1 min-w-0">
        <p className="text-[13.5px]" style={{ color: "var(--vh-ink)" }}>
          <strong>Ballot secrecy rewrite didn&apos;t finish.</strong> When voting closed, the stored ballots should
          have been rewritten, and the old copies cleared from the database files, so they no longer show the
          order they were cast in. That didn&apos;t complete, so someone with database access or a backup could
          match ballots to voters by order. Results and receipts are unaffected. Retry now; it is also retried
          automatically when the app restarts.
        </p>
        {error && <p className="text-[12.5px] mt-1.5" style={{ color: "var(--vh-danger)" }}>{error}</p>}
      </div>
      <button
        type="button"
        onClick={retry}
        disabled={busy}
        className="flex-shrink-0 ml-2 text-[13px] font-medium px-3 py-1.5 rounded-[8px]"
        style={{
          border: "1px solid var(--vh-line-strong)",
          background: "var(--vh-surface)",
          color: busy ? "var(--vh-muted)" : "var(--vh-ink)",
          cursor: busy ? "not-allowed" : "pointer",
        }}
      >
        {busy ? "Retrying…" : "Retry secrecy rewrite"}
      </button>
    </div>
  )
}
