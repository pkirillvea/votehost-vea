"use client"

// "Cancel Activation" (postpone): returns an active election with no votes to
// Draft. The organizer chooses whether invited voters get the "voting
// postponed" email, after seeing that email and how many would receive it;
// nothing is sent unless they ask. Then a typed-title confirmation.

import { useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { toast } from "sonner"

interface Props {
  electionId: string
  electionTitle: string
  /** Voters who were sent an invitation: the recipients of the postponed email. */
  invitedCount: number
}

type Preview = { subject: string; html: string; from: { name: string; address: string; configured: boolean } }

export default function CancelActivationButton({ electionId, electionTitle, invitedCount }: Props) {
  const router = useRouter()
  const [stage, setStage] = useState<"closed" | "choose" | "confirm">("closed")
  const [notifyVoters, setNotifyVoters] = useState(false)
  const [titleConfirm, setTitleConfirm] = useState("")
  const [cancelling, setCancelling] = useState(false)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const noEmailRef = useRef<HTMLButtonElement>(null)

  const voters = `${invitedCount} invited voter${invitedCount !== 1 ? "s" : ""}`

  // The election's own "voting postponed" email (its saved wording), with a sample voter name.
  useEffect(() => {
    if (stage !== "choose" || invitedCount === 0 || preview) return
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch(`/api/elections/${electionId}/email-templates/voting_postponed/preview`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        })
        const d = await res.json().catch(() => ({}))
        if (cancelled) return
        if (!res.ok) { setPreviewError(typeof d.error === "string" ? d.error : "Preview unavailable"); return }
        setPreview(d as Preview)
      } catch {
        if (!cancelled) setPreviewError("Preview unavailable")
      }
    })()
    return () => { cancelled = true }
  }, [stage, invitedCount, preview, electionId])

  function choose(notify: boolean) { setNotifyVoters(notify); setTitleConfirm(""); setStage("confirm") }
  function closeAll() { setStage("closed"); setTitleConfirm(""); setNotifyVoters(false) }

  const titleMatch = titleConfirm === electionTitle
  const canSubmit = titleMatch && !cancelling

  async function handleCancel() {
    setCancelling(true)
    const res = await fetch(`/api/elections/${electionId}/cancel-activation`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmation: titleConfirm, notifyVoters }),
    })
    setCancelling(false)
    closeAll()
    const d = await res.json().catch(() => ({}))
    if (res.ok) {
      const notified = d.votersNotified as number | undefined
      toast.success(notified
        ? `Postponed: back to Draft, ${notified} voter${notified !== 1 ? "s" : ""} emailed`
        : "Postponed: back to Draft, no voters emailed")
      router.refresh()
    } else {
      toast.error(d.error ?? "Failed to cancel activation")
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setStage("choose")}
        className="px-3 py-1.5 rounded-[10px] text-[13px] font-medium transition-colors"
        style={{ color: "var(--vh-danger)", border: "1px solid var(--vh-danger)", background: "transparent" }}
        onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.background = "var(--vh-danger-soft, #fef2f2)" }}
        onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.background = "transparent" }}
      >
        Cancel Activation
      </button>

      {/* Stage 1 — what happens, and whether to email the invited voters */}
      <Dialog open={stage === "choose"} onOpenChange={(o) => { if (!o) closeAll() }}>
        <DialogContent showCloseButton={false} initialFocus={noEmailRef} className="sm:max-w-[620px]">
          <DialogHeader>
            <DialogTitle>Postpone &ldquo;{electionTitle}&rdquo;?</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <p className="text-sm text-zinc-600">
              The election goes back to <strong>Draft</strong> and auto-start is turned off; you activate it again when
              you&apos;re ready. Voters keep their links, which work again once it&apos;s active.
            </p>
            {invitedCount === 0 ? (
              <p className="text-sm text-zinc-600">No voters have been invited yet, so there&apos;s no one to email.</p>
            ) : (
              <>
                <p className="text-sm text-zinc-600" data-testid="postpone-recipients">
                  <strong>{voters}</strong> {invitedCount !== 1 ? "have" : "has"} already been sent a ballot. You can email them this notice, or postpone without emailing anyone:
                </p>
                <div className="rounded-[10px] px-3 py-2.5" style={{ border: "1px solid var(--vh-line)" }}>
                  <p className="text-[12px] mb-1 break-words" style={{ color: "var(--vh-muted)" }}>
                    Sent from: <span style={{ color: "var(--vh-ink-soft)" }}>{preview ? `${preview.from.name} <${preview.from.address}>` : "…"}</span>
                  </p>
                  <p className="text-[15px] font-semibold leading-snug break-words" data-testid="postpone-preview-subject">{preview?.subject ?? "…"}</p>
                </div>
                {previewError && <p className="text-[12.5px]" style={{ color: "var(--vh-danger)" }}>{previewError}</p>}
                <iframe
                  title="Voting postponed email preview"
                  sandbox=""
                  srcDoc={preview?.html ?? ""}
                  className="w-full rounded-[10px]"
                  style={{ height: "min(42vh, 380px)", border: "1px solid var(--vh-line)", background: "#f8f9fc" }}
                />
                <p className="text-[12px]" style={{ color: "var(--vh-muted)" }}>Preview with a sample voter name; each voter sees their own.</p>
              </>
            )}
          </div>
          <DialogFooter className="flex-wrap gap-2">
            <DialogClose render={<Button variant="ghost" />}>Keep active</DialogClose>
            {invitedCount > 0 && (
              <Button variant="outline" onClick={() => choose(true)}>Postpone and email voters</Button>
            )}
            <Button ref={noEmailRef} onClick={() => choose(false)}>
              {invitedCount > 0 ? "Postpone without emailing" : "Postpone"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Stage 2 — typed title confirmation */}
      <Dialog open={stage === "confirm"} onOpenChange={(o) => { if (!o) closeAll() }}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle style={{ color: "var(--vh-danger)", textTransform: "uppercase", letterSpacing: "0.02em" }}>
              Confirm postponement
            </DialogTitle>
          </DialogHeader>
          <div className="py-2 space-y-4">
            <ul className="text-sm text-zinc-600 space-y-1 list-disc list-inside">
              <li>The election returns to <strong>Draft</strong> status.</li>
              <li>Auto-start is disabled — you must activate manually when ready.</li>
              <li data-testid="postpone-confirm-email">
                {invitedCount === 0
                  ? "No voters are emailed (none had been invited)."
                  : notifyVoters
                    ? <>The {voters} will be emailed a <strong>voting postponed</strong> notice.</>
                    : <>Voters are <strong>not</strong> emailed.</>}
              </li>
            </ul>
            <div className="space-y-1">
              <Label htmlFor="cancelActivationTitleConfirm">
                Type the election title to confirm:{" "}
                <span className="font-mono text-xs bg-zinc-100 px-1 rounded">{electionTitle}</span>
              </Label>
              <Input
                id="cancelActivationTitleConfirm"
                value={titleConfirm}
                onChange={(e) => setTitleConfirm(e.target.value)}
                placeholder="Exact election title"
                autoFocus
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setStage("choose")}>Back</Button>
            <Button variant="destructive" onClick={handleCancel} disabled={!canSubmit}>
              {cancelling ? "Postponing…" : notifyVoters && invitedCount > 0 ? `Postpone and email ${voters}` : "Postpone without emailing"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
