import { redirect } from "next/navigation"
import { requireRole } from "@/lib/auth"
import { db } from "@/lib/db"
import ElectionForm from "@/components/admin/ElectionForm"
import Link from "next/link"
import { getSystemBranding } from "@/lib/systemBranding"

export default async function NewElectionPage() {
  const session = await requireRole("ADMIN")
  if (!session) redirect("/elections")
  const [systemBranding, accounts] = await Promise.all([
    getSystemBranding(),
    db.adminUser.findMany({
      where: { role: { in: ["ORGANIZER", "VIEWER"] } },
      select: { id: true, email: true, role: true, global: true },
      orderBy: { email: "asc" },
    }),
  ])

  return (
    <div className="p-4 sm:p-8 max-w-[800px]">
      <div className="text-[13px] mb-3.5" style={{ color: "var(--vh-muted)" }}>
        <Link href="/dashboard">Elections</Link>
        <span className="mx-1.5">›</span>
        <span>New election</span>
      </div>
      <h1 className="text-[26px] font-semibold mb-5">New election</h1>
      <ElectionForm
        systemBranding={systemBranding}
        peopleAccounts={accounts.map((a) => ({ id: a.id, email: a.email, role: a.role as "ORGANIZER" | "VIEWER", global: a.global }))}
      />
    </div>
  )
}
