import { BrandMark } from "@/components/ui/brand-mark"
import { BRAND_NAME } from "@/lib/branding"
import { cn } from "@/lib/utils"

/** Small "Powered by VoteHost Elections" line for the bottom of voter-facing pages. */
export function PoweredBy({ className }: { className?: string }) {
  return (
    <div className={cn("flex items-center justify-center gap-1.5 py-4 text-[11.5px] text-vh-muted", className)}>
      <BrandMark size={14} showWordmark={false} />
      <span>Powered by {BRAND_NAME}</span>
    </div>
  )
}
