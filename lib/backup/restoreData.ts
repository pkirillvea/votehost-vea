import { db } from "@/lib/db"
import { storableReceipts, storableVotes } from "@/lib/ballotRows"
import { BRAND_NAME } from "@/lib/branding"
import { CURRENT_SCHEMA_VERSION, SUPPORTED_SCHEMA_VERSIONS, type BackupCounts, type BackupType } from "./format"
import type { BackupData } from "./dumpData"
import { LEGACY_MIGRATION_MARKER, legacyOverrideRows } from "@/lib/emailTemplateStore"
import { rewriteBallotRowsSafely } from "@/lib/rewriteBallotRows"
import { electionsToRewriteAfterRestore } from "./restoreRewrite"

export async function restoreDatabase(
  type: BackupType,
  data: BackupData,
  schemaVersion: string,
): Promise<BackupCounts> {
  if (!(SUPPORTED_SCHEMA_VERSIONS as readonly string[]).includes(schemaVersion)) {
    throw new Error(
      `Archive schema version "${schemaVersion}" is not supported (supported: ${SUPPORTED_SCHEMA_VERSIONS.join(", ")}). ` +
        `This archive was created by a newer version of ${BRAND_NAME} — upgrade your installation before restoring.`,
    )
  }

  const activeCount = await db.election.count({ where: { status: "ACTIVE" } })
  if (activeCount > 0) {
    const err = new Error(
      "Restore refused: there are active elections on this server. Close or cancel them before restoring.",
    )
    ;(err as Error & { code: string }).code = "ACTIVE_ELECTIONS"
    throw err
  }

  // Schema v1/v2 archives (v1.0.0–v1.0.3) used QuestionType.WRITE_IN, which was
  // renamed to COMMENT in v1.1.0. Map before insert so the current enum accepts them.
  const questions = data.questions.map((q) =>
    (q as { type?: string }).type === "WRITE_IN" ? { ...q, type: "COMMENT" as const } : q
  )

  // Ballot secrecy: closed elections with ballots get the close-time rewrite
  // after the restore commits (see restoreRewrite.ts).
  const rewriteAfter = electionsToRewriteAfterRestore(data)

  // Schema v1–v3 archives predate the per-election brand logo override.
  // Default the fields explicitly so the election falls back to the system logo.
  const elections = data.elections.map((e) => ({
    ...e,
    brandLogoUrl: e.brandLogoUrl ?? null,
    brandLogoDeleteUrl: e.brandLogoDeleteUrl ?? null,
    ...(rewriteAfter.includes(e.id) ? { ballotRewritePending: true } : {}),
  }))

  // Schema v1–v4 archives predate per-election access: mark ORGANIZER/VIEWER accounts
  // global so a full restore keeps today's access, exactly as the upgrade backfill does.
  const preMembership = Number(schemaVersion) < 5
  const adminUsers = data.adminUsers?.map((u) =>
    preMembership ? { ...u, global: u.role === "ORGANIZER" || u.role === "VIEWER" } : u,
  )

  // Schema v1–v5 archives predate editable email wording: build each election's
  // overrides from its old subject/intro/footer, exactly as the upgrade does.
  // Read from the archive rows, so this keeps working once those columns are gone.
  const emailTemplates =
    Number(schemaVersion) < 6 ? legacyOverrideRows(elections) : (data.electionEmailTemplates ?? [])

  let membersSkipped = 0

  await db.$transaction(async (tx) => {
    // Delete children before parents to respect FK constraints.
    // WriteInMerge FKs both Election and Question; BallotReceipt FKs Election.
    await tx.writeInMerge.deleteMany()
    await tx.ballotReceipt.deleteMany()
    await tx.vote.deleteMany()
    await tx.voter.deleteMany()
    await tx.option.deleteMany()
    await tx.question.deleteMany()
    await tx.election.deleteMany()

    if (type === "full") {
      await tx.setting.deleteMany()
      await tx.adminUser.deleteMany()
    }

    // Insert parents before children.
    if (elections.length > 0) {
      await tx.election.createMany({ data: elections })
    }
    if (questions.length > 0) {
      await tx.question.createMany({ data: questions })
    }
    if (data.options.length > 0) {
      await tx.option.createMany({ data: data.options })
    }
    if (data.voters.length > 0) {
      await tx.voter.createMany({ data: data.voters })
    }
    // Archives made before the ballot-secrecy fix carry cast times, time-ordered
    // ids and insertion order; store them without (lib/ballotRows.ts).
    if (data.votes.length > 0) {
      await tx.vote.createMany({ data: storableVotes(data.votes) })
    }
    // BallotReceipt FKs Election only — insert after elections.
    if (data.ballotReceipts && data.ballotReceipts.length > 0) {
      await tx.ballotReceipt.createMany({ data: storableReceipts(data.ballotReceipts) })
    }
    // WriteInMerge FKs both Election and Question — insert after both.
    if (data.writeInMerges && data.writeInMerges.length > 0) {
      await tx.writeInMerge.createMany({ data: data.writeInMerges })
    }

    if (type === "full") {
      if (data.settings && data.settings.length > 0) {
        await tx.setting.createMany({ data: data.settings })
      }
      if (adminUsers && adminUsers.length > 0) {
        await tx.adminUser.createMany({ data: adminUsers })
        await tx.adminUser.updateMany({
          data: { tokenVersion: { increment: 1 } },
        })
      }
    }

    // ElectionMember FKs Election and AdminUser — insert last. An elections-only
    // restore keeps this server's accounts, so drop members whose account isn't here.
    if (data.electionMembers && data.electionMembers.length > 0) {
      let members = data.electionMembers
      if (type !== "full") {
        const existing = new Set(
          (await tx.adminUser.findMany({ select: { id: true } })).map((u) => u.id),
        )
        members = members.filter((m) => existing.has(m.userId))
        membersSkipped = data.electionMembers.length - members.length
      }
      if (members.length > 0) {
        await tx.electionMember.createMany({ data: members })
      }
    }

    // ElectionEmailTemplate FKs Election only. (Old rows went with election.deleteMany.)
    if (emailTemplates.length > 0) {
      await tx.electionEmailTemplate.createMany({ data: emailTemplates })
    }
    // A full restore replaced the Setting table. The archive's elections are already
    // migrated (above, or before the backup), so mark the upgrade done: otherwise the
    // next start would copy the old fields again and undo any later Reset.
    if (type === "full") {
      await tx.setting.createMany({
        data: [{ key: LEGACY_MIGRATION_MARKER, value: new Date().toISOString() }],
        skipDuplicates: true,
      })
    }
  })

  let ballotRewritesFailed = 0
  for (const id of rewriteAfter) {
    const outcome = await rewriteBallotRowsSafely(id, { trigger: "restore" })
    if (!outcome.ok) ballotRewritesFailed++
  }

  const counts: BackupCounts = {
    elections: data.elections.length,
    questions: data.questions.length,
    options: data.options.length,
    voters: data.voters.length,
    votes: data.votes.length,
    ballotReceipts: data.ballotReceipts?.length ?? 0,
    writeInMerges: data.writeInMerges?.length ?? 0,
    electionMembers: (data.electionMembers?.length ?? 0) - membersSkipped,
    electionMembersSkipped: membersSkipped,
    electionEmailTemplates: emailTemplates.length,
    ballotRewrites: rewriteAfter.length,
    ballotRewritesFailed,
  }

  if (type === "full") {
    counts.adminUsers = data.adminUsers?.length ?? 0
    counts.settings = data.settings?.length ?? 0
  }

  return counts
}
