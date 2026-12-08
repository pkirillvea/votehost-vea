import { NextResponse } from "next/server"
import { requireRole } from "@/lib/auth"
import { db } from "@/lib/db"
import type { Prisma } from "@/lib/generated/prisma/client"
import { csrfCheck } from "@/lib/csrf"
import { getDisplayTimeZone, invalidateTimezoneCache, isValidTimeZone, SETTING_KEY as TZ_SETTING_KEY } from "@/lib/timezone"
import { recordActivity } from "@/lib/recordActivity"
import { BrandingSettingsSchema } from "@/lib/validations"
import {
  ORG_NAME_KEY,
  BRAND_LOGO_URL_KEY,
  BRAND_LOGO_DELETE_URL_KEY,
  invalidateSystemBrandingCache,
} from "@/lib/systemBranding"

const BRANDING_KEYS = [ORG_NAME_KEY, BRAND_LOGO_URL_KEY, BRAND_LOGO_DELETE_URL_KEY] as const

export async function GET() {
  const session = await requireRole("ADMIN")
  if (!session) return NextResponse.json({ error: "Forbidden" }, { status: 403 })

  const [rows, effectiveTz] = await Promise.all([
    db.setting.findMany({ where: { key: { in: ["image_retention_days", ...BRANDING_KEYS] } } }),
    getDisplayTimeZone(),
  ])
  const s: Record<string, string> = {}
  for (const row of rows) s[row.key] = row.value

  return NextResponse.json({
    image_retention_days: s.image_retention_days ?? "30",
    display_time_zone: effectiveTz,
    org_name: s[ORG_NAME_KEY] ?? "",
    brand_logo_url: s[BRAND_LOGO_URL_KEY] ?? "",
    brand_logo_delete_url: s[BRAND_LOGO_DELETE_URL_KEY] ?? "",
  })
}

export async function PUT(req: Request) {
  const csrf = csrfCheck(req)
  if (csrf) return csrf

  const session = await requireRole("ADMIN")
  if (!session) return NextResponse.json({ error: "Forbidden" }, { status: 403 })

  const body = await req.json().catch(() => ({}))
  const updates: Prisma.PrismaPromise<unknown>[] = []

  if ("image_retention_days" in body) {
    const days = String(body.image_retention_days ?? "30").trim()
    if (days !== "" && (!/^\d+$/.test(days) || parseInt(days, 10) < 1)) {
      return NextResponse.json({ error: "Retention must be a positive number of days, or empty to disable" }, { status: 400 })
    }
    updates.push(db.setting.upsert({
      where: { key: "image_retention_days" },
      update: { value: days },
      create: { key: "image_retention_days", value: days },
    }))
  }

  if ("display_time_zone" in body) {
    const tz = String(body.display_time_zone ?? "").trim()
    if (!tz || !isValidTimeZone(tz)) {
      return NextResponse.json({ error: "Invalid timezone" }, { status: 400 })
    }
    updates.push(db.setting.upsert({
      where: { key: TZ_SETTING_KEY },
      update: { value: tz },
      create: { key: TZ_SETTING_KEY, value: tz },
    }))
  }

  const brandingInBody = BRANDING_KEYS.filter((k) => k in body)
  const brandingValues: Record<string, string> = {}
  if (brandingInBody.length > 0) {
    // An empty logo URL means "remove the logo": pass null so the URL validator accepts it.
    const input = Object.fromEntries(brandingInBody.map((k) => [
      k,
      k === ORG_NAME_KEY ? (body[k] ?? "") : (body[k] ? body[k] : null),
    ]))
    const parsed = BrandingSettingsSchema.safeParse(input)
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid branding settings" }, { status: 400 })
    }
    for (const k of brandingInBody) {
      const value = String(parsed.data[k] ?? "")
      brandingValues[k] = value
      updates.push(db.setting.upsert({ where: { key: k }, update: { value }, create: { key: k, value } }))
    }
  }

  if (updates.length === 0) {
    return NextResponse.json({ error: "No valid fields provided" }, { status: 400 })
  }

  // Read before-values directly from DB (not via getDisplayTimeZone cache) so we
  // don't accidentally re-populate the cache before the write commits.
  const [beforeRetention, beforeTzRow] = await Promise.all([
    "image_retention_days" in body
      ? db.setting.findUnique({ where: { key: "image_retention_days" } }).then((r) => r?.value ?? "30")
      : Promise.resolve(null),
    "display_time_zone" in body
      ? db.setting.findUnique({ where: { key: TZ_SETTING_KEY } }).then((r) => r?.value ?? "UTC")
      : Promise.resolve(null),
  ])
  const beforeBranding = brandingInBody.length > 0
    ? Object.fromEntries((await db.setting.findMany({ where: { key: { in: brandingInBody } } })).map((r) => [r.key, r.value]))
    : {}

  await db.$transaction(updates)
  if (brandingInBody.length > 0) invalidateSystemBrandingCache()

  // Invalidate AFTER the DB write so the next getDisplayTimeZone() reads the new value.
  if ("display_time_zone" in body) invalidateTimezoneCache()

  const changes: Record<string, { from: unknown; to: unknown }> = {}
  if ("image_retention_days" in body && beforeRetention !== null)
    changes.image_retention_days = { from: beforeRetention, to: String(body.image_retention_days ?? "30") }
  if ("display_time_zone" in body && beforeTzRow !== null)
    changes.display_time_zone = { from: beforeTzRow, to: body.display_time_zone }
  for (const k of brandingInBody) {
    const from = beforeBranding[k] ?? ""
    if (from !== brandingValues[k]) changes[k] = { from, to: brandingValues[k] }
  }

  await recordActivity({
    session,
    action: "settings.general_update",
    targetType: "settings",
    metadata: { changes },
  })
  return NextResponse.json({ ok: true })
}
