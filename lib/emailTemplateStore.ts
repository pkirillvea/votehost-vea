// Storage and resolution of the editable voter-email wording (lib/emailTemplates.ts).
//
//   System level:   Setting rows "email_template.<key>.<field>" (absent = built-in).
//   Election level: ElectionEmailTemplate rows (null field = inherit the system level).
//
// Saving stores only what differs from the level below, so "Customized" means a
// stored value exists and Reset means deleting it. Text is resolved at send time.

import { db } from "@/lib/db"
import {
  BUILTIN,
  TEMPLATE_FIELDS,
  TEMPLATE_KEYS,
  legacyEmailOverrides,
  normalizeTemplateText,
  type LegacyEmailFields,
  type TemplateField,
  type TemplateKey,
  type TemplateText,
} from "@/lib/emailTemplates"

export type TextSource = "election" | "system" | "builtin"
export type ResolvedField = { text: string; source: TextSource }
export type ResolvedTemplate = Record<TemplateField, ResolvedField>

export function systemSettingKey(key: TemplateKey, field: TemplateField): string {
  return `email_template.${key}.${field}`
}

/** Set once the old per-election subject/intro/footer have been copied into overrides. */
export const LEGACY_MIGRATION_MARKER = "migration.email_templates_v1"

async function systemFields(key: TemplateKey): Promise<Partial<TemplateText>> {
  const rows = await db.setting.findMany({
    where: { key: { in: TEMPLATE_FIELDS.map((f) => systemSettingKey(key, f)) } },
  })
  const out: Partial<TemplateText> = {}
  for (const f of TEMPLATE_FIELDS) {
    const row = rows.find((r) => r.key === systemSettingKey(key, f))
    if (row) out[f] = row.value
  }
  return out
}

async function electionFields(electionId: string, key: TemplateKey): Promise<Partial<TemplateText>> {
  const row = await db.electionEmailTemplate.findUnique({ where: { electionId_key: { electionId, key } } })
  const out: Partial<TemplateText> = {}
  if (!row) return out
  for (const f of TEMPLATE_FIELDS) if (row[f] != null) out[f] = row[f]
  return out
}

function combine(system: Partial<TemplateText>, election: Partial<TemplateText>, key: TemplateKey): ResolvedTemplate {
  const out = {} as ResolvedTemplate
  for (const f of TEMPLATE_FIELDS) {
    out[f] =
      election[f] !== undefined ? { text: election[f], source: "election" }
      : system[f] !== undefined ? { text: system[f], source: "system" }
      : { text: BUILTIN[key][f], source: "builtin" }
  }
  return out
}

/** Election override → system template → built-in, per field. `electionId` null = system level only. */
export async function resolveEmailTemplate(electionId: string | null, key: TemplateKey): Promise<ResolvedTemplate> {
  const [system, election] = await Promise.all([
    systemFields(key),
    electionId ? electionFields(electionId, key) : Promise.resolve({}),
  ])
  return combine(system, election, key)
}

export type TemplateLevels = {
  builtin: TemplateText
  system: Partial<TemplateText>
  /** null at system level. */
  election: Partial<TemplateText> | null
  effective: ResolvedTemplate
}

export async function getTemplateLevels(electionId: string | null, key: TemplateKey): Promise<TemplateLevels> {
  const [system, election] = await Promise.all([
    systemFields(key),
    electionId ? electionFields(electionId, key) : Promise.resolve(null),
  ])
  return { builtin: BUILTIN[key], system, election, effective: combine(system, election ?? {}, key) }
}

/** Which templates are customized at this level (system: differ from built-in; election: from system). */
export async function customizedTemplates(electionId: string | null): Promise<Record<TemplateKey, boolean>> {
  const out = Object.fromEntries(TEMPLATE_KEYS.map((k) => [k, false])) as Record<TemplateKey, boolean>
  if (electionId) {
    const rows = await db.electionEmailTemplate.findMany({ where: { electionId }, select: { key: true } })
    for (const r of rows) if (r.key in out) out[r.key as TemplateKey] = true
  } else {
    const rows = await db.setting.findMany({ where: { key: { startsWith: "email_template." } }, select: { key: true } })
    for (const r of rows) {
      const k = r.key.split(".")[1]
      if (k in out) out[k as TemplateKey] = true
    }
  }
  return out
}

function changedFields(before: Partial<TemplateText>, after: Partial<TemplateText>): TemplateField[] {
  return TEMPLATE_FIELDS.filter((f) => before[f] !== after[f])
}

/**
 * Save system wording. A field equal to the built-in wording is removed rather
 * than stored. Fields not in `input` are left as they are. Returns changed fields.
 */
export async function saveSystemTemplate(key: TemplateKey, input: Partial<TemplateText>): Promise<TemplateField[]> {
  const before = await systemFields(key)
  const after: Partial<TemplateText> = { ...before }
  for (const f of TEMPLATE_FIELDS) {
    if (input[f] === undefined) continue
    const v = normalizeTemplateText(f, input[f])
    if (v === BUILTIN[key][f]) delete after[f]
    else after[f] = v
  }
  const changed = changedFields(before, after)
  if (changed.length === 0) return []
  await db.$transaction(
    changed.map((f) =>
      after[f] === undefined
        ? db.setting.deleteMany({ where: { key: systemSettingKey(key, f) } })
        : db.setting.upsert({
            where: { key: systemSettingKey(key, f) },
            create: { key: systemSettingKey(key, f), value: after[f] },
            update: { value: after[f] },
          }),
    ),
  )
  return changed
}

/** Back to the built-in wording. Returns the fields that had been customized. */
export async function resetSystemTemplate(key: TemplateKey): Promise<TemplateField[]> {
  const before = await systemFields(key)
  await db.setting.deleteMany({ where: { key: { in: TEMPLATE_FIELDS.map((f) => systemSettingKey(key, f)) } } })
  return TEMPLATE_FIELDS.filter((f) => before[f] !== undefined)
}

/**
 * Save an election's wording. A field equal to what it would inherit (system
 * template, else built-in) is stored as null; a row left with no values is
 * deleted. Fields not in `input` keep their stored value. Returns changed fields.
 */
export async function saveElectionTemplate(
  electionId: string,
  key: TemplateKey,
  input: Partial<TemplateText>,
  updatedById: string | null,
): Promise<TemplateField[]> {
  const [system, before] = await Promise.all([systemFields(key), electionFields(electionId, key)])
  const after: Partial<TemplateText> = { ...before }
  for (const f of TEMPLATE_FIELDS) {
    if (input[f] === undefined) continue
    const v = normalizeTemplateText(f, input[f])
    const inherited = system[f] ?? BUILTIN[key][f]
    if (v === inherited) delete after[f]
    else after[f] = v
  }
  const changed = changedFields(before, after)
  if (changed.length === 0) return []
  const where = { electionId_key: { electionId, key } }
  if (TEMPLATE_FIELDS.every((f) => after[f] === undefined)) {
    await db.electionEmailTemplate.deleteMany({ where: { electionId, key } })
  } else {
    const data = { subject: after.subject ?? null, intro: after.intro ?? null, closing: after.closing ?? null, updatedById }
    await db.electionEmailTemplate.upsert({ where, create: { electionId, key, ...data }, update: data })
  }
  return changed
}

/** Back to the system wording for this election. Returns the fields that had been customized. */
export async function resetElectionTemplate(electionId: string, key: TemplateKey): Promise<TemplateField[]> {
  const before = await electionFields(electionId, key)
  await db.electionEmailTemplate.deleteMany({ where: { electionId, key } })
  return TEMPLATE_FIELDS.filter((f) => before[f] !== undefined)
}

// ─── Old per-election fields ──────────────────────────────────────────────────

type OverrideRow = { electionId: string; key: TemplateKey; subject: string | null; intro: string | null; closing: string | null }

/** Override rows equivalent to elections' old subject/intro/footer (pure; also used by restore). */
export function legacyOverrideRows(elections: Array<{ id: string } & LegacyEmailFields>): OverrideRow[] {
  return elections.flatMap((e) =>
    legacyEmailOverrides(e).map((o) => ({
      electionId: e.id,
      key: o.key,
      subject: o.subject ?? null,
      intro: o.intro ?? null,
      closing: o.closing ?? null,
    })),
  )
}

/**
 * One-time upgrade: copy each election's old Settings-form subject, intro and
 * footer into overrides of every email they used to reach. Guarded by a Setting
 * marker claimed in the same transaction, so it runs once even with several
 * processes, and a later Reset is never undone. Returns null if already done.
 */
export async function migrateLegacyEmailFields(): Promise<{ elections: number; rows: number } | null> {
  return db.$transaction(
    async (tx) => {
      const claim = await tx.setting.createMany({
        data: [{ key: LEGACY_MIGRATION_MARKER, value: new Date().toISOString() }],
        skipDuplicates: true,
      })
      if (claim.count === 0) return null
      const elections = await tx.election.findMany({
        where: { OR: [{ emailSubject: { not: null } }, { emailMessage: { not: null } }, { emailFooter: { not: null } }] },
        select: { id: true, emailSubject: true, emailMessage: true, emailFooter: true },
      })
      const rows = legacyOverrideRows(elections)
      if (rows.length > 0) await tx.electionEmailTemplate.createMany({ data: rows, skipDuplicates: true })
      return { elections: new Set(rows.map((r) => r.electionId)).size, rows: rows.length }
    },
    { timeout: 120_000 },
  )
}
