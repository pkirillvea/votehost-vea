"use client"

import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { toast } from "sonner"

type MemberRole = "ORGANIZER" | "VIEWER"
export type AccessElection = { id: string; title: string; status: string; archived: boolean }
export type AccessUser = {
  id: string
  email: string
  role: "ADMIN" | "ORGANIZER" | "VIEWER"
  global: boolean
  memberships: { electionId: string; role: MemberRole }[]
}

const STATUS_LABEL: Record<string, string> = {
  DRAFT: "Draft", ACTIVE: "Active", PENDING_REVIEW: "Pending review", COMPLETED: "Completed",
}

export function accessSummary(u: AccessUser): { text: string; warn: boolean } {
  if (u.role === "ADMIN") return { text: "All elections (admin)", warn: false }
  if (u.global) return { text: "All elections", warn: false }
  const n = u.memberships.length
  if (n === 0) return { text: "No elections", warn: true }
  return { text: `${n} election${n !== 1 ? "s" : ""}`, warn: false }
}

/** Admin: set an organizer/viewer account to all elections or to selected ones. */
export default function UserAccessDialog({
  user,
  elections,
  open,
  onOpenChange,
  onSaved,
}: {
  user: AccessUser
  elections: AccessElection[]
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved: () => void
}) {
  const [global, setGlobal] = useState(user.global)
  const [roles, setRoles] = useState<Record<string, MemberRole>>(
    () => Object.fromEntries(user.memberships.map((m) => [m.electionId, m.role])),
  )
  const [saving, setSaving] = useState(false)
  const canOrganize = user.role === "ORGANIZER"

  function toggle(id: string, on: boolean) {
    setRoles((r) => {
      const next = { ...r }
      if (on) next[id] = canOrganize ? "ORGANIZER" : "VIEWER"
      else delete next[id]
      return next
    })
  }

  async function save() {
    setSaving(true)
    const res = await fetch(`/api/users/${user.id}/access`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        global,
        memberships: Object.entries(roles).map(([electionId, role]) => ({ electionId, role })),
      }),
    })
    setSaving(false)
    if (res.ok) {
      toast.success("Access updated")
      onOpenChange(false)
      onSaved()
    } else {
      const d = await res.json().catch(() => ({}))
      toast.error(typeof d.error === "string" ? d.error : "Failed to update access")
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="sm:max-w-lg">
        <DialogHeader><DialogTitle>Election access · {user.email}</DialogTitle></DialogHeader>
        <div className="space-y-3 py-1 text-sm">
          <label className="flex items-start gap-2">
            <input type="radio" name="access" checked={global} onChange={() => setGlobal(true)} className="mt-1" />
            <span><strong>All elections</strong><br /><span className="text-zinc-500">Sees every election, including new ones.</span></span>
          </label>
          <label className="flex items-start gap-2">
            <input type="radio" name="access" checked={!global} onChange={() => setGlobal(false)} className="mt-1" />
            <span><strong>Only selected elections</strong></span>
          </label>
          {!global && (
            <div className="max-h-[320px] overflow-y-auto rounded-md border border-zinc-200 divide-y divide-zinc-100">
              {elections.length === 0 && <p className="px-3 py-2 text-zinc-500">No elections yet.</p>}
              {elections.map((e) => {
                const on = e.id in roles
                return (
                  <div key={e.id} className="flex items-center gap-2 px-3 py-2">
                    <input type="checkbox" checked={on} onChange={(ev) => toggle(e.id, ev.target.checked)} aria-label={e.title} />
                    <span className="flex-1 min-w-0 truncate">
                      {e.title}
                      <span className="text-zinc-400"> · {STATUS_LABEL[e.status] ?? e.status}{e.archived ? " · archived" : ""}</span>
                    </span>
                    {on && canOrganize && (
                      <Select value={roles[e.id]} onValueChange={(v) => setRoles((r) => ({ ...r, [e.id]: v as MemberRole }))}>
                        <SelectTrigger className="w-[120px] h-7 text-sm"><SelectValue>{(v) => (v === "ORGANIZER" ? "Organizer" : "Viewer")}</SelectValue></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="ORGANIZER">Organizer</SelectItem>
                          <SelectItem value="VIEWER">Viewer</SelectItem>
                        </SelectContent>
                      </Select>
                    )}
                    {on && !canOrganize && <span className="text-zinc-500 text-xs">Viewer</span>}
                  </div>
                )
              })}
            </div>
          )}
        </div>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
          <Button onClick={save} disabled={saving}>{saving ? "Saving…" : "Save access"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
