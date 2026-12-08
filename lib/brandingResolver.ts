// Single source of truth for voter-facing branding fallbacks.
// Client-safe (no server imports): used by server pages, email builders, the
// PDF export, and the ElectionForm email preview.
//
// Logo:     election brand logo → system brand logo → VoteHost mark (logoUrl = null)
// Org name: system org name → BRAND_NAME
import { BRAND_NAME } from "@/lib/branding"

export type SystemBranding = {
  orgName: string | null
  logoUrl: string | null
}

export type ResolvedBranding = {
  /** Display name for alt text and voter page titles. */
  orgName: string
  /** Resolved custom logo, or null when the VoteHost mark should be used. */
  logoUrl: string | null
}

export function resolveBranding(
  system: SystemBranding | null | undefined,
  electionLogoUrl?: string | null,
): ResolvedBranding {
  const orgName = system?.orgName?.trim() || BRAND_NAME
  const logoUrl = electionLogoUrl?.trim() || system?.logoUrl?.trim() || null
  return { orgName, logoUrl }
}
