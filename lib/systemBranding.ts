import { db } from "@/lib/db"
import { resolveBranding, type ResolvedBranding, type SystemBranding } from "@/lib/brandingResolver"

// Setting keys for System Settings → Branding.
export const ORG_NAME_KEY = "org_name"
export const BRAND_LOGO_URL_KEY = "brand_logo_url"
export const BRAND_LOGO_DELETE_URL_KEY = "brand_logo_delete_url"

let cached: SystemBranding | null = null

// Server-only. Cached in memory so bulk email sends don't hit the DB per message;
// invalidated by the settings route on save. Single-instance cache, same as the
// display time zone.
export async function getSystemBranding(): Promise<SystemBranding> {
  if (cached) return cached
  const rows = await db.setting.findMany({ where: { key: { in: [ORG_NAME_KEY, BRAND_LOGO_URL_KEY] } } })
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]))
  cached = { orgName: map[ORG_NAME_KEY] || null, logoUrl: map[BRAND_LOGO_URL_KEY] || null }
  return cached
}

export function invalidateSystemBrandingCache(): void {
  cached = null
}

/** Load system branding and resolve it against an optional election override. */
export async function getResolvedBranding(electionLogoUrl?: string | null): Promise<ResolvedBranding> {
  return resolveBranding(await getSystemBranding(), electionLogoUrl)
}

/** Delete URL of the system brand logo, read fresh (used to protect it from election cleanup). */
export async function getSystemBrandLogoDeleteUrl(): Promise<string | null> {
  const row = await db.setting.findUnique({ where: { key: BRAND_LOGO_DELETE_URL_KEY } })
  return row?.value || null
}
