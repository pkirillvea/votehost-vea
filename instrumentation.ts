export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return

  const { runStartupMigrations } = await import("@/lib/startupMigrations")
  await runStartupMigrations()

  // Closed elections whose close-time ballot-row rewrite failed: retry once
  // per start, in the background so a slow or failing rewrite never delays
  // the server (lib/rewriteBallotRows.ts).
  const { retryPendingBallotRewrites } = await import("@/lib/rewriteBallotRows")
  retryPendingBallotRewrites()
    .then((results) => {
      for (const r of results) {
        console.log(`[startup] ballot secrecy rewrite for election ${r.electionId}: ${r.ok ? "done" : `failed again (${r.error})`}`)
      }
    })
    .catch((err) => console.error("[startup] ballot secrecy rewrite retry failed:", err))

  if (process.env.NODE_ENV === "production") return

  const { startDevCronTick } = await import("@/lib/devCronTick")
  startDevCronTick()
}
