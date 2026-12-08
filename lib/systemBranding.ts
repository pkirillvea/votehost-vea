import { db } from "@/lib/db"
import { resolveBranding, type ResolvedBranding, type SystemBranding } from "@/lib/brandingResolver"

// Setting keys for System Settings → Branding.
export const ORG_NAME_KEY = "org_name"
export const BRAND_LOGO_URL_KEY = "brand_logo_url"
export const BRAND_LOGO_DELETE_URL_KEY = "brand_logo_delete_url"

// Server-only in-memory cache so bulk email sends don't hit the DB per message.
// Kept on globalThis: Next.js bundles each route separately, so a module-level
// variable would give every route its own copy and the settings route could only
// invalidate its own. The TTL bounds staleness if several app processes run.
const CACHE_TTL_MS = 60_000
const store = globalThis as unknown as { __vhSystemBranding?: { value: SystemBranding; at: number } }

export async function getSystemBranding(): Promise<SystemBranding> {
  const hit = store.__vhSystemBranding
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value
  const rows = await db.setting.findMany({ where: { key: { in: [ORG_NAME_KEY, BRAND_LOGO_URL_KEY] } } })
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]))
  const value = { orgName: map[ORG_NAME_KEY] || null, logoUrl: map[BRAND_LOGO_URL_KEY] || null }
  store.__vhSystemBranding = { value, at: Date.now() }
  return value
}

export function invalidateSystemBrandingCache(): void {
  delete store.__vhSystemBranding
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
