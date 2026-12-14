import { db } from "@/lib/db"
import type { SessionPayload } from "@/lib/auth"
import { getElectionAccess } from "@/lib/electionAccess"
import { atLeast } from "@/lib/electionAccessRules"
import { BRAND_LOGO_DELETE_URL_KEY, BRAND_LOGO_URL_KEY } from "@/lib/systemBranding"

/**
 * Whether this caller may delete an uploaded image. Filenames are visible on public
 * ballots, so the filename alone proves nothing:
 *  - the system brand logo: admins only;
 *  - an image an election uses (logos, candidate photos): organizer access to every
 *    election that uses it;
 *  - an image nothing references yet (just uploaded, being replaced): any organizer.
 */
export async function canDeleteUpload(
  filename: string,
  session: Pick<SessionPayload, "role">,
): Promise<boolean> {
  const systemLogo = await db.setting.findFirst({
    where: { key: { in: [BRAND_LOGO_URL_KEY, BRAND_LOGO_DELETE_URL_KEY] }, value: { contains: filename } },
    select: { key: true },
  })
  if (systemLogo) return session.role === "ADMIN"

  const has = { contains: filename }
  const elections = await db.election.findMany({
    where: {
      OR: [
        { emailLogoUrl: has },
        { emailLogoDeleteUrl: has },
        { brandLogoUrl: has },
        { brandLogoDeleteUrl: has },
        { questions: { some: { options: { some: { OR: [{ photoUrl: has }, { photoDeleteUrl: has }] } } } } },
      ],
    },
    select: { id: true },
  })
  for (const e of elections) {
    const access = await getElectionAccess(e.id)
    if (!access || !atLeast(access.role, "ORGANIZER")) return false
  }
  return true
}
