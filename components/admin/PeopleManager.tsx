"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Toaster } from "@/components/ui/sonner"
import { toast } from "sonner"
import type { ElectionMemberRow } from "@/lib/electionMembers"

type MemberRole = "ORGANIZER" | "VIEWER"
type Account = { id: string; email: string; role: MemberRole; global: boolean }
type Outcome = "new" | "assignable" | "already_here" | "not_assignable"

const ROLE_LABEL: Record<MemberRole, string> = { ORGANIZER: "Organizer", VIEWER: "Viewer" }

interface Props {
  electionId: string
  isAdmin: boolean
  canManage: boolean // admin or global organizer: may add organizers and pick existing accounts
  initialMembers: ElectionMemberRow[]
  globalAccessCount: number
  accounts: Account[] // canManage only: ORGANIZER/VIEWER accounts not yet on this election
}

export default function PeopleManager({ electionId, isAdmin, canManage, initialMembers, globalAccessCount, accounts }: Props) {
  const router = useRouter()
  const members = initialMembers
  const base = `/api/elections/${electionId}/members`

  // Role for whoever is added next. Election organizers add viewers only.
  const [addRole, setAddRole] = useState<MemberRole>("VIEWER")
  const role: MemberRole = canManage ? addRole : "VIEWER"
  const roleWord = role === "ORGANIZER" ? "an organizer" : "a viewer"

  // Add by email (everyone on this tab)
  const [email, setEmail] = useState("")
  const [lookup, setLookup] = useState<{ outcome: Outcome; message?: string } | null>(null)
  const [busy, setBusy] = useState(false)

  // Add an existing account (admins and global organizers). Viewer accounts can only be viewers.
  const [accountId, setAccountId] = useState("")
  const pickable = accounts.filter((a) => role === "VIEWER" || a.role === "ORGANIZER")
  const selectedAccount = pickable.find((a) => a.id === accountId)
  const hiddenViewerAccounts = accounts.length - pickable.length

  function changeRole(r: MemberRole) {
    setAddRole(r)
    setLookup(null)
    if (r === "ORGANIZER" && accounts.find((a) => a.id === accountId)?.role === "VIEWER") setAccountId("")
  }

  async function post(url: string, body: unknown) {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    return { res, data: await res.json().catch(() => ({})) }
  }

  async function handleLookup() {
    setBusy(true)
    const { res, data } = await post(`${base}/lookup`, { email, role })
    setBusy(false)
    if (!res.ok) { toast.error(data.error ?? "Lookup failed"); return }
    setLookup(data)
  }

  async function handleAddByEmail() {
    setBusy(true)
    const { res, data } = await post(`${base}/by-email`, { email, role })
    setBusy(false)
    if (res.ok) {
      toast.success(data.outcome === "new" ? `Invitation sent to ${email}` : `${email} added as ${ROLE_LABEL[role].toLowerCase()}`)
      setEmail("")
      setLookup(null)
      router.refresh()
    } else {
      toast.error(data.error ?? "Couldn't add this person")
      if (data.outcome) setLookup({ outcome: data.outcome, message: data.error })
    }
  }

  async function handleAddAccount() {
    if (!selectedAccount) return
    setBusy(true)
    const { res, data } = await post(base, { userId: selectedAccount.id, role })
    setBusy(false)
    if (res.ok) {
      toast.success(`${selectedAccount.email} added as ${ROLE_LABEL[role].toLowerCase()}`)
      setAccountId("")
      router.refresh()
    } else {
      toast.error(typeof data.error === "string" ? data.error : "Couldn't add this account")
    }
  }

  async function handleRoleChange(userId: string, role: MemberRole) {
    const res = await fetch(`${base}/${userId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ role }) })
    if (res.ok) { toast.success("Role updated"); router.refresh() }
    else toast.error((await res.json().catch(() => ({}))).error ?? "Couldn't change the role")
  }

  async function handleRemove(m: ElectionMemberRow) {
    if (!confirm(`Remove ${m.email} from this election?`)) return
    const res = await fetch(`${base}/${m.userId}`, { method: "DELETE" })
    if (res.ok) { toast.success(`${m.email} removed`); router.refresh() }
    else toast.error((await res.json().catch(() => ({}))).error ?? "Couldn't remove this person")
  }

  const lookupText: Record<Outcome, string> = {
    new: `No account yet. We'll invite them as ${roleWord} of this election.`,
    assignable: canManage ? `Existing account. Add them as ${roleWord}?` : "Existing viewer account. Add them to this election?",
    already_here: "Already on this election.",
    not_assignable: lookup?.message ?? "This person can't be added from here. Ask an admin.",
  }

  return (
    <div className="space-y-5">
      <Toaster />

      <div className="bg-vh-surface rounded-[14px] overflow-x-auto" style={{ border: "1px solid var(--vh-line)" }}>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Email</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Added by</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {members.length === 0 && (
              <TableRow>
                <TableCell colSpan={5} className="text-center text-[13.5px]" style={{ color: "var(--vh-muted)" }}>
                  No one is assigned to this election yet.
                </TableCell>
              </TableRow>
            )}
            {members.map((m) => (
              <TableRow key={m.userId}>
                <TableCell className="font-medium">{m.email}</TableCell>
                <TableCell>
                  {isAdmin && m.accountRole === "ORGANIZER" ? (
                    <Select value={m.role} onValueChange={(v) => handleRoleChange(m.userId, v as MemberRole)}>
                      <SelectTrigger className="w-[130px]"><SelectValue>{(v) => ROLE_LABEL[v as MemberRole]}</SelectValue></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="ORGANIZER">Organizer</SelectItem>
                        <SelectItem value="VIEWER">Viewer</SelectItem>
                      </SelectContent>
                    </Select>
                  ) : (
                    <>
                      {ROLE_LABEL[m.role]}
                      {isAdmin && m.accountRole === "VIEWER" && (
                        <span className="block text-[12px]" style={{ color: "var(--vh-muted)" }} title="A viewer account can only be a viewer. Change the account's role on the Users page.">
                          Viewer account
                        </span>
                      )}
                    </>
                  )}
                </TableCell>
                <TableCell style={{ color: "var(--vh-muted)" }}>{m.invitePending ? "Invited" : "Active"}</TableCell>
                <TableCell style={{ color: "var(--vh-muted)" }}>{m.addedByEmail ?? "—"}</TableCell>
                <TableCell className="text-right">
                  {(isAdmin || m.role === "VIEWER") && (
                    <Button variant="outline" size="sm" onClick={() => handleRemove(m)}>Remove</Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <p className="px-4 py-3 text-[12.5px]" style={{ color: "var(--vh-muted)", borderTop: "1px solid var(--vh-line)" }}>
          Admins{globalAccessCount > 0 ? ` and ${globalAccessCount} all-elections account${globalAccessCount !== 1 ? "s" : ""}` : ""} also have access.
        </p>
      </div>

      <div className="bg-vh-surface rounded-[14px] p-5 space-y-3" style={{ border: "1px solid var(--vh-line)" }}>
        <div>
          <h2 className="text-[15px] font-semibold">{canManage ? "Add a viewer or organizer" : "Add a viewer"}</h2>
          <p className="text-[13px]" style={{ color: "var(--vh-muted)" }}>
            {canManage
              ? "Organizers run this election. Viewers see it read-only, and its results once voting closes."
              : "Viewers see this election read-only, and its results once voting closes."}
          </p>
        </div>
        {canManage && (
          <div className="space-y-1">
            <Label>Role on this election</Label>
            <Select value={addRole} onValueChange={(v) => changeRole(v as MemberRole)}>
              <SelectTrigger className="w-[160px]"><SelectValue>{(v) => ROLE_LABEL[v as MemberRole]}</SelectValue></SelectTrigger>
              <SelectContent>
                <SelectItem value="VIEWER">Viewer</SelectItem>
                <SelectItem value="ORGANIZER">Organizer</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}
        <div className="flex flex-col sm:flex-row gap-2">
          <div className="flex-1 space-y-1">
            <Label htmlFor="member-email">Email</Label>
            <Input
              id="member-email"
              type="email"
              value={email}
              onChange={(e) => { setEmail(e.target.value); setLookup(null) }}
              placeholder="name@example.com"
              autoComplete="off"
            />
          </div>
          <div className="flex items-end">
            <Button variant="outline" onClick={handleLookup} disabled={busy || !email}>Check</Button>
          </div>
        </div>
        {lookup && (
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 text-[13.5px]">
            <span style={{ color: lookup.outcome === "not_assignable" ? "var(--vh-danger)" : "var(--vh-ink-soft)" }}>
              {lookupText[lookup.outcome]}
            </span>
            {(lookup.outcome === "new" || lookup.outcome === "assignable") && (
              <Button onClick={handleAddByEmail} disabled={busy}>
                {lookup.outcome === "new" ? "Invite" : "Add"}
              </Button>
            )}
          </div>
        )}
        {canManage && (
          <div className="space-y-1 pt-1">
            <Label>Or choose an existing account</Label>
            <div className="flex flex-col sm:flex-row gap-2">
              <div className="flex-1">
                <Select value={accountId} onValueChange={(v) => setAccountId(String(v ?? ""))}>
                  <SelectTrigger><SelectValue>{(v) => pickable.find((a) => a.id === v)?.email ?? "Choose an account"}</SelectValue></SelectTrigger>
                  <SelectContent>
                    {pickable.map((a) => (
                      <SelectItem key={a.id} value={a.id}>
                        {a.email} · {ROLE_LABEL[a.role]}{a.global ? " · all elections" : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <Button onClick={handleAddAccount} disabled={busy || !selectedAccount}>Add</Button>
            </div>
            {role === "ORGANIZER" && hiddenViewerAccounts > 0 && (
              <p className="text-[12.5px]" style={{ color: "var(--vh-muted)" }}>
                Viewer accounts can only be added as viewers, so they aren&apos;t listed.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
