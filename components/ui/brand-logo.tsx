import { BrandMark } from "@/components/ui/brand-mark"
import type { ResolvedBranding } from "@/lib/brandingResolver"
import { cn } from "@/lib/utils"

interface Props {
  /** Resolved via lib/brandingResolver — never computed inline. */
  branding: ResolvedBranding
  /** Size of the VoteHost mark fallback (same meaning as BrandMark's size). */
  size?: number
  /** Rendered height of a custom logo. Width scales, capped at 360px. */
  logoHeight?: number
  showWordmark?: boolean
  className?: string
}

/**
 * Voter-facing logo slot: the organization's brand logo when one is set
 * (election override or system logo), otherwise the VoteHost mark.
 */
export function BrandLogo({ branding, size = 28, logoHeight = 40, showWordmark = true, className }: Props) {
  if (!branding.logoUrl) {
    return <BrandMark size={size} showWordmark={showWordmark} className={className} />
  }
  return (
    // Uploaded or admin-supplied URL of unknown dimensions/origin; next/image would
    // need remotePatterns for external URLs, so a plain <img> is used deliberately.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={branding.logoUrl}
      alt={branding.orgName}
      className={cn("block object-contain", className)}
      style={{ height: logoHeight, width: "auto", maxWidth: "min(360px, 100%)" }}
    />
  )
}
