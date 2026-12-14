// One-off data migrations that run when the server starts (instrumentation.ts),
// in production and under `npm run dev`. Each one is idempotent and guarded by
// its own marker, and restore (lib/backup/restoreData.ts) applies the same logic
// to older archives. docker-entrypoint.sh stays for schema and environment work.

import { migrateLegacyEmailFields } from "@/lib/emailTemplateStore"

export async function runStartupMigrations(): Promise<void> {
  try {
    const r = await migrateLegacyEmailFields()
    if (r) console.log(`[startup-migration] email wording: ${r.rows} override(s) from the old email fields of ${r.elections} election(s)`)
  } catch (err) {
    // Not fatal: the marker is only set when the copy commits, so the next start retries.
    console.error("[startup-migration] email wording: FAILED — elections' old email subject/intro/footer are not in use until this succeeds:", err)
  }
}
