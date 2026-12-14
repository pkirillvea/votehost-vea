"use client"

import { useState } from "react"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"

type MemberRole = "ORGANIZER" | "VIEWER"
export type PeopleAccount = { id: string; email: string; role: MemberRole; global: boolean }
export type InitialPeopleValue = {
  members: { userId: string; role: MemberRole }[]
  invite: { email: string; role: MemberRole }[]
}

const ROLE_LABEL: Record<MemberRole, string> = { ORGANIZER: "Organizer", VIEWER: "Viewer" }
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const inputStyle: React.CSSProperties = {
  border: "1px solid var(--vh-line-strong)",
  background: "var(--vh-surface)",
}
const buttonStyle: React.CSSProperties = {
  border: "1px solid var(--vh-line-strong)",
  background: "var(--vh-surface)",
  color: "var(--vh-ink-soft)",
}

/**
 * Election creation (admins): assign existing organizer/viewer accounts or invite new
 * ones, with access to this election only. Optional — admins and all-elections
 * accounts see every election anyway.
 */
export default function ElectionPeopleSection({
  accounts,
  value,
  onChange,
}: {
  accounts: PeopleAccount[]
  value: InitialPeopleValue
  onChange: (v: InitialPeopleValue) => void
}) {
  const [accountId, setAccountId] = useState("")
  const [accountRole, setAccountRole] = useState<MemberRole>("VIEWER")
  const [email, setEmail] = useState("")
  const [emailRole, setEmailRole] = useState<MemberRole>("VIEWER")

  const chosen = new Set(value.members.map((m) => m.userId))
  const available = accounts.filter((a) => !chosen.has(a.id))
  const selected = accounts.find((a) => a.id === accountId)
  const emailOk = EMAIL_RE.test(email.trim()) &&
    !value.invite.some((i) => i.email.toLowerCase() === email.trim().toLowerCase()) &&
    !accounts.some((a) => a.email.toLowerCase() === email.trim().toLowerCase())

  function addAccount() {
    if (!selected) return
    onChange({ ...value, members: [...value.members, { userId: selected.id, role: accountRole }] })
    setAccountId("")
    setAccountRole("VIEWER")
  }

  function addInvite() {
    if (!emailOk) return
    onChange({ ...value, invite: [...value.invite, { email: email.trim(), role: emailRole }] })
    setEmail("")
    setEmailRole("VIEWER")
  }

  const rows = [
    ...value.members.map((m) => ({
      key: `m:${m.userId}`,
      email: accounts.find((a) => a.id === m.userId)?.email ?? m.userId,
      role: m.role,
      note: "existing account",
      remove: () => onChange({ ...value, members: value.members.filter((x) => x.userId !== m.userId) }),
    })),
    ...value.invite.map((i) => ({
      key: `i:${i.email}`,
      email: i.email,
      role: i.role,
      note: "will be invited",
      remove: () => onChange({ ...value, invite: value.invite.filter((x) => x.email !== i.email) }),
    })),
  ]

  return (
    <div className="flex flex-col gap-3.5">
      <p className="text-[13px]" style={{ color: "var(--vh-muted)" }}>
        Optional. Organizers and viewers added here can open only the elections they&rsquo;re on.
        Admins and all-elections accounts see every election.
      </p>

      {rows.length > 0 && (
        <ul className="flex flex-col gap-1.5">
          {rows.map((r) => (
            <li key={r.key} className="flex items-center justify-between gap-3 text-[13.5px] rounded-[10px] px-3 py-2" style={{ background: "var(--vh-surface-2)" }}>
              <span>
                <span className="font-medium">{r.email}</span>
                <span style={{ color: "var(--vh-muted)" }}> · {ROLE_LABEL[r.role]} · {r.note}</span>
              </span>
              <button type="button" onClick={r.remove} className="text-[12.5px] underline" style={{ color: "var(--vh-muted)" }}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}

      {available.length > 0 && (
        <div className="flex flex-col sm:flex-row gap-2 sm:items-end">
          <div className="flex-1">
            <div className="text-[12.5px] mb-1" style={{ color: "var(--vh-ink-soft)" }}>Existing account</div>
            <Select
              value={accountId}
              onValueChange={(v) => {
                const id = String(v ?? "")
                setAccountId(id)
                if (accounts.find((a) => a.id === id)?.role === "VIEWER") setAccountRole("VIEWER")
              }}
            >
              <SelectTrigger><SelectValue>{(v) => accounts.find((a) => a.id === v)?.email ?? "Choose an account"}</SelectValue></SelectTrigger>
              <SelectContent>
                {available.map((a) => (
                  <SelectItem key={a.id} value={a.id}>
                    {a.email} · {ROLE_LABEL[a.role]}{a.global ? " · all elections" : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Select value={accountRole} onValueChange={(v) => setAccountRole(v as MemberRole)}>
            <SelectTrigger className="w-[140px]"><SelectValue>{(v) => ROLE_LABEL[v as MemberRole]}</SelectValue></SelectTrigger>
            <SelectContent>
              {selected?.role !== "VIEWER" && <SelectItem value="ORGANIZER">Organizer</SelectItem>}
              <SelectItem value="VIEWER">Viewer</SelectItem>
            </SelectContent>
          </Select>
          <button type="button" onClick={addAccount} disabled={!selected} className="px-3.5 py-2 rounded-[10px] text-[13px] disabled:opacity-50" style={buttonStyle}>
            Add
          </button>
        </div>
      )}

      <div className="flex flex-col sm:flex-row gap-2 sm:items-end">
        <div className="flex-1">
          <div className="text-[12.5px] mb-1" style={{ color: "var(--vh-ink-soft)" }}>Invite a new person</div>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addInvite() } }}
            placeholder="name@example.com"
            autoComplete="off"
            className="w-full px-3 py-2 rounded-[10px] text-[14px]"
            style={inputStyle}
          />
        </div>
        <Select value={emailRole} onValueChange={(v) => setEmailRole(v as MemberRole)}>
          <SelectTrigger className="w-[140px]"><SelectValue>{(v) => ROLE_LABEL[v as MemberRole]}</SelectValue></SelectTrigger>
          <SelectContent>
            <SelectItem value="ORGANIZER">Organizer</SelectItem>
            <SelectItem value="VIEWER">Viewer</SelectItem>
          </SelectContent>
        </Select>
        <button type="button" onClick={addInvite} disabled={!emailOk} className="px-3.5 py-2 rounded-[10px] text-[13px] disabled:opacity-50" style={buttonStyle}>
          Add
        </button>
      </div>
    </div>
  )
}
