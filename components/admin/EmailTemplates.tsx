"use client"

// Editable wording of the voter emails, at system level (System Settings → Email
// templates) or for one election (election → Emails). A list of the ten
// templates, and an editor for one: subject, intro and closing, placeholder chips,
// live preview of the real email, test send to yourself, Save and Reset.

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Toaster } from "@/components/ui/sonner"
import { Tooltip } from "@/components/ui/tooltip"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useUnsavedChangesGuard } from "@/components/admin/UnsavedChangesGuard"
import {
  PLACEHOLDER_LABELS,
  TEMPLATE_FIELDS,
  TEMPLATE_GROUPS,
  normalizeTemplateText,
  unknownPlaceholders,
  type Placeholder,
  type TemplateField,
  type TemplateGroup,
  type TemplateKey,
  type TemplateMeta,
  type TemplateText,
} from "@/lib/emailTemplates"

type Level = "system" | "election"

type ListItem = TemplateMeta & { key: TemplateKey; customized: boolean }

type Detail = {
  key: TemplateKey
  meta: TemplateMeta
  builtin: TemplateText
  system: Partial<TemplateText>
  election: Partial<TemplateText> | null
  effective: Record<TemplateField, { text: string; source: "election" | "system" | "builtin" }>
  customized: boolean
}

type Props = {
  /** "/api/settings/email-templates" or "/api/elections/<id>/email-templates" */
  apiBase: string
  level: Level
  /** Election level: archived elections are read-only. */
  readOnly?: boolean
  /** Election level: voting has started (adds the "already sent" note). */
  electionStarted?: boolean
}

type Preview = { subject: string; html: string; from: { name: string; address: string; configured: boolean } }

const FIELD_LABEL: Record<TemplateField, string> = { subject: "Subject", intro: "Intro", closing: "Closing" }
const FIELD_HELP: Record<TemplateField, string> = {
  subject: "",
  intro: "Under the heading.",
  closing: "At the bottom of the email.",
}

const inputCls = "w-full text-sm rounded-[10px] px-3 py-2.5 transition-colors"
const inputStyle: React.CSSProperties = {
  border: "1px solid var(--vh-line-strong)",
  background: "var(--vh-surface)",
  color: "var(--vh-ink)",
  outline: "none",
}

async function jsonOrError(res: Response): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const data = await res.json().catch(() => ({}))
  return { ok: res.ok, data }
}

export default function EmailTemplates(props: Props) {
  return (
    <>
      <Toaster />
      <TemplatesView {...props} />
    </>
  )
}

function TemplatesView({ apiBase, level, readOnly = false, electionStarted = false }: Props) {
  const [items, setItems] = useState<ListItem[] | null>(null)
  const [openKey, setOpenKey] = useState<TemplateKey | null>(null)
  const [listVersion, setListVersion] = useState(0)
  const loadList = useCallback(() => setListVersion((v) => v + 1), [])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const { ok, data } = await jsonOrError(await fetch(apiBase, { cache: "no-store" }))
      if (cancelled) return
      if (!ok) { toast.error((data.error as string) ?? "Couldn't load the email templates"); return }
      setItems(data.templates as ListItem[])
    })()
    return () => { cancelled = true }
  }, [apiBase, listVersion])

  if (openKey) {
    return (
      <TemplateEditor
        apiBase={apiBase}
        level={level}
        templateKey={openKey}
        readOnly={readOnly}
        onBack={() => { setOpenKey(null); loadList() }}
        onSaved={loadList}
      />
    )
  }

  return (
    <div className="flex flex-col gap-5">
      <p className="text-[13.5px]" style={{ color: "var(--vh-muted)" }}>
        {level === "system"
          ? "The wording of every email voters receive, for all elections. Each election can change its own wording on its Emails tab."
          : "This election's wording of the emails voters receive. Anything you don't change follows System Settings → Email templates."}
        {" "}Changes apply to emails sent from now on.
        {level === "election" && electionStarted && " Emails already sent aren't changed."}
      </p>
      {readOnly && (
        <p className="text-[13px] rounded-[10px] px-3 py-2" style={{ background: "var(--vh-surface-2)", color: "var(--vh-ink-soft)" }}>
          This election is archived. Unarchive it to change its email text.
        </p>
      )}
      {!items ? (
        <p className="text-[13px]" style={{ color: "var(--vh-muted)" }}>Loading…</p>
      ) : (
        TEMPLATE_GROUPS.map((group: TemplateGroup) => (
          <section key={group}>
            <h2 className="text-[12px] font-semibold uppercase tracking-wide mb-2" style={{ color: "var(--vh-muted)" }}>{group}</h2>
            <div className="rounded-[12px] overflow-hidden" style={{ border: "1px solid var(--vh-line)" }}>
              {items.filter((i) => i.group === group).map((i, idx) => (
                <button
                  key={i.key}
                  type="button"
                  onClick={() => setOpenKey(i.key)}
                  className="w-full text-left px-4 py-3 flex items-start gap-3 transition-colors hover:bg-[var(--vh-surface-2)]"
                  style={{ background: "var(--vh-surface)", borderTop: idx === 0 ? "none" : "1px solid var(--vh-line)" }}
                >
                  <span className="flex-1 min-w-0">
                    <span className="block text-[14px] font-medium" style={{ color: "var(--vh-ink)" }}>{i.label}</span>
                    <span className="block text-[12.5px] mt-0.5" style={{ color: "var(--vh-muted)" }}>{i.sentWhen}</span>
                  </span>
                  {i.customized && <CustomizedBadge level={level} />}
                  <span aria-hidden className="text-[13px] mt-0.5" style={{ color: "var(--vh-muted)" }}>›</span>
                </button>
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  )
}

function CustomizedBadge({ level }: { level: Level }) {
  return (
    <Tooltip content={level === "system" ? "Differs from the built-in wording" : "Differs from the system-wide wording"}>
      <span
        className="shrink-0 text-[11.5px] font-medium px-2 py-0.5 rounded-full"
        style={{ background: "var(--vh-accent-soft)", color: "var(--vh-accent-strong)" }}
      >
        Customized
      </span>
    </Tooltip>
  )
}

function TemplateEditor({
  apiBase, level, templateKey, readOnly, onBack, onSaved,
}: {
  apiBase: string
  level: Level
  templateKey: TemplateKey
  readOnly: boolean
  onBack: () => void
  onSaved: () => void
}) {
  const url = `${apiBase}/${templateKey}`
  const [detail, setDetail] = useState<Detail | null>(null)
  const [fields, setFields] = useState<TemplateText>({ subject: "", intro: "", closing: "" })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [resetOpen, setResetOpen] = useState(false)
  const [leaveOpen, setLeaveOpen] = useState(false)
  const [preview, setPreview] = useState<Preview | null>(null)
  // Bumped when the window regains focus: a sender changed in the email
  // settings (another tab) then shows up in the preview without a reload.
  const [focusTick, setFocusTick] = useState(0)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [testing, setTesting] = useState(false)
  const refs = {
    subject: useRef<HTMLInputElement>(null),
    intro: useRef<HTMLTextAreaElement>(null),
    closing: useRef<HTMLTextAreaElement>(null),
  }
  const lastFocused = useRef<TemplateField>("intro")

  const applyDetail = useCallback((d: Detail) => {
    setDetail(d)
    setFields({ subject: d.effective.subject.text, intro: d.effective.intro.text, closing: d.effective.closing.text })
  }, [])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const { ok, data } = await jsonOrError(await fetch(url, { cache: "no-store" }))
      if (cancelled) return
      if (!ok) { toast.error((data.error as string) ?? "Couldn't load this template"); return }
      applyDetail(data as unknown as Detail)
    })()
    return () => { cancelled = true }
  }, [url, applyDetail])

  const dirty = useMemo(() => {
    if (!detail) return false
    return TEMPLATE_FIELDS.some((f) => normalizeTemplateText(f, fields[f]) !== normalizeTemplateText(f, detail.effective[f].text))
  }, [detail, fields])

  useEffect(() => {
    const onFocus = () => setFocusTick((n) => n + 1)
    window.addEventListener("focus", onFocus)
    return () => window.removeEventListener("focus", onFocus)
  }, [])

  // Preview of the unsaved text, rendered by the server's real email builders.
  useEffect(() => {
    if (!detail) return
    const ctrl = new AbortController()
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`${url}/preview`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(fields),
          signal: ctrl.signal,
        })
        const { ok, data } = await jsonOrError(res)
        if (!ok) { setPreviewError((data.error as string) ?? "Preview unavailable"); return }
        setPreviewError(null)
        setPreview(data as unknown as Preview)
      } catch {
        // aborted by a newer keystroke
      }
    }, 400)
    return () => { clearTimeout(t); ctrl.abort() }
  }, [detail, fields, url, focusTick])

  async function save(): Promise<boolean> {
    setSaving(true)
    setError(null)
    try {
      const res = await fetch(url, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(fields) })
      const { ok, data } = await jsonOrError(res)
      if (!ok) { setError((data.error as string) ?? "Couldn't save"); return false }
      applyDetail(data as unknown as Detail)
      onSaved()
      toast.success("Saved")
      return true
    } finally {
      setSaving(false)
    }
  }

  async function reset() {
    setSaving(true)
    setError(null)
    try {
      const { ok, data } = await jsonOrError(await fetch(url, { method: "DELETE" }))
      if (!ok) { setError((data.error as string) ?? "Couldn't reset"); return }
      applyDetail(data as unknown as Detail)
      onSaved()
      setResetOpen(false)
      toast.success(level === "system" ? "Built-in wording restored" : "Now using the system-wide wording")
    } finally {
      setSaving(false)
    }
  }

  async function sendTest() {
    setTesting(true)
    try {
      const res = await fetch(`${url}/test`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(fields) })
      const { ok, data } = await jsonOrError(res)
      if (!ok) { toast.error((data.error as string) ?? "Couldn't send the test email"); return }
      toast.success(`Test sent to ${data.to as string}`)
    } finally {
      setTesting(false)
    }
  }

  useUnsavedChangesGuard({ isDirty: () => dirty, save })

  function insert(p: Placeholder) {
    const f = lastFocused.current
    const el = refs[f].current
    const token = `{{${p}}}`
    const value = fields[f]
    const start = el?.selectionStart ?? value.length
    const end = el?.selectionEnd ?? value.length
    const next = value.slice(0, start) + token + value.slice(end)
    setFields((prev) => ({ ...prev, [f]: next }))
    requestAnimationFrame(() => {
      el?.focus()
      el?.setSelectionRange(start + token.length, start + token.length)
    })
  }

  function inheritedNote(f: TemplateField): string | null {
    if (!detail) return null
    if (normalizeTemplateText(f, fields[f]) !== normalizeTemplateText(f, detail.effective[f].text)) return "Changed, not saved yet"
    const here = level === "system" ? detail.system : detail.election ?? {}
    if (here[f] !== undefined) return null
    if (level === "election" && detail.system[f] !== undefined) return "From the system template"
    return "Built-in wording"
  }

  if (!detail) return <p className="text-[13px]" style={{ color: "var(--vh-muted)" }}>Loading…</p>
  const meta = detail.meta

  return (
    <div>
      <button
        type="button"
        onClick={() => (dirty ? setLeaveOpen(true) : onBack())}
        className="text-[13px] mb-3"
        style={{ color: "var(--vh-accent)" }}
      >
        ← All templates
      </button>

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] gap-6 items-start">
        {/* Editor */}
        <div className="flex flex-col gap-4 min-w-0">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-[18px] font-semibold">{meta.label}</h2>
              {detail.customized && <CustomizedBadge level={level} />}
            </div>
            <p className="text-[13px] mt-0.5" style={{ color: "var(--vh-muted)" }}>Sent when: {meta.sentWhen}</p>
          </div>

          {TEMPLATE_FIELDS.map((f) => {
            const note = inheritedNote(f)
            const unknown = unknownPlaceholders(templateKey, fields[f])
            const common = {
              id: `tpl-${f}`,
              value: fields[f],
              disabled: readOnly,
              onFocus: () => { lastFocused.current = f },
              className: inputCls,
              style: { ...inputStyle, ...(readOnly ? { opacity: 0.6 } : {}) },
            }
            return (
              <div key={f}>
                <label htmlFor={`tpl-${f}`} className="block text-[13px] font-medium mb-1.5">
                  {FIELD_LABEL[f]}
                  {FIELD_HELP[f] && <span className="font-normal" style={{ color: "var(--vh-muted)" }}> · {FIELD_HELP[f]}</span>}
                </label>
                {f === "subject" ? (
                  <input
                    {...common}
                    ref={refs.subject}
                    autoComplete="off"
                    onChange={(e) => setFields((prev) => ({ ...prev, subject: e.target.value }))}
                  />
                ) : (
                  <textarea
                    {...common}
                    ref={f === "intro" ? refs.intro : refs.closing}
                    rows={f === "intro" ? 6 : 3}
                    onChange={(e) => setFields((prev) => ({ ...prev, [f]: e.target.value }))}
                    style={{ ...common.style, resize: "vertical" }}
                  />
                )}
                {note && <p className="mt-1 text-[12px]" style={{ color: "var(--vh-muted)" }}>{note}</p>}
                {unknown.length > 0 && (
                  <p className="mt-1 text-[12px]" style={{ color: "var(--vh-warn)" }}>
                    {unknown.join(", ")} {unknown.length === 1 ? "isn't a placeholder for this email; it" : "aren't placeholders for this email; they"} will appear as written.
                  </p>
                )}
              </div>
            )
          })}
          <p className="text-[12px] -mt-2" style={{ color: "var(--vh-muted)" }}>
            Plain text. A blank line starts a new paragraph. Leave Intro or Closing empty to leave it out.
          </p>

          {!readOnly && (
            <div>
              <p className="text-[13px] font-medium mb-1.5">Insert</p>
              <div className="flex flex-wrap gap-1.5">
                {meta.placeholders.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onMouseDown={(e) => e.preventDefault() /* keep the cursor where it is */}
                    onClick={() => insert(p)}
                    className="text-[12.5px] px-2.5 py-1 rounded-full transition-colors"
                    style={{ border: "1px solid var(--vh-line-strong)", background: "var(--vh-surface)", color: "var(--vh-ink-soft)" }}
                    title={`Inserts {{${p}}}`}
                  >
                    {PLACEHOLDER_LABELS[p]}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="text-[12.5px] rounded-[10px] px-3 py-2.5" style={{ background: "var(--vh-surface-2)", color: "var(--vh-ink-soft)" }}>
            <span className="font-medium">Always in this email:</span> {meta.fixed.join(" · ")}
          </div>

          {error && <p className="text-[13px]" style={{ color: "var(--vh-danger)" }}>{error}</p>}

          {!readOnly && (
            <div className="flex flex-wrap gap-2">
              <Button onClick={save} disabled={!dirty || saving}>{saving ? "Saving…" : "Save"}</Button>
              {detail.customized && (
                <Tooltip content={level === "system" ? "Restore the built-in wording" : "Use the system-wide wording for this election"}>
                  <Button variant="outline" onClick={() => setResetOpen(true)} disabled={saving}>Reset</Button>
                </Tooltip>
              )}
            </div>
          )}
        </div>

        {/* Preview */}
        <div className="min-w-0 lg:sticky lg:top-4">
          <div className="flex items-center justify-between gap-2 mb-2">
            <p className="text-[13px] font-medium">Preview <span className="font-normal" style={{ color: "var(--vh-muted)" }}>· sample data</span></p>
            <Button variant="outline" size="sm" onClick={sendTest} disabled={testing}>
              {testing ? "Sending…" : "Send test to me"}
            </Button>
          </div>
          <div className="mb-2 rounded-[10px] px-3.5 py-3" style={{ border: "1px solid var(--vh-line)", background: "var(--vh-surface)" }}>
            <p className="text-[12.5px] mb-1.5 break-words" style={{ color: "var(--vh-muted)" }} data-testid="preview-from">
              Sent from:{" "}
              <span style={{ color: "var(--vh-ink-soft)" }}>
                {preview?.from ? `${preview.from.name} <${preview.from.address}>` : "…"}
              </span>
              {preview?.from && !preview.from.configured && <span> · email isn&apos;t set up yet</span>}
            </p>
            <p className="text-[11.5px] uppercase tracking-[0.04em] font-medium" style={{ color: "var(--vh-muted)" }}>Subject</p>
            <p className="text-[18px] font-semibold leading-snug break-words" style={{ color: "var(--vh-ink)" }} data-testid="preview-subject">
              {preview?.subject ?? "…"}
            </p>
          </div>
          {previewError && <p className="text-[12.5px] mb-2" style={{ color: "var(--vh-danger)" }}>{previewError}</p>}
          <iframe
            title="Email preview"
            sandbox=""
            srcDoc={preview?.html ?? ""}
            className="w-full rounded-[10px]"
            style={{ height: "min(78vh, 760px)", border: "1px solid var(--vh-line)", background: "#f8f9fc" }}
          />
        </div>
      </div>

      <Dialog open={resetOpen} onOpenChange={setResetOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reset the {meta.label} wording?</DialogTitle>
            <DialogDescription>
              {level === "system"
                ? "The subject, intro and closing go back to the built-in wording, for every election that doesn't have its own."
                : "This election will use the system-wide subject, intro and closing again."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
            <Button onClick={reset} disabled={saving}>{saving ? "Resetting…" : "Reset"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={leaveOpen} onOpenChange={setLeaveOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Leave without saving?</DialogTitle>
            <DialogDescription>Your changes to the {meta.label} wording haven&apos;t been saved.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>Keep editing</DialogClose>
            <Button variant="outline" onClick={() => { setLeaveOpen(false); onBack() }}>Discard</Button>
            <Button onClick={async () => { if (await save()) { setLeaveOpen(false); onBack() } }} disabled={saving}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
