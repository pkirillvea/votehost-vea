import { getResultsForAccess } from "@/lib/results"
import { requireElectionAccess } from "@/lib/electionAccess"

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const gate = await requireElectionAccess(id, "VIEWER")
  if (!gate.ok) return gate.response

  const encoder = new TextEncoder()

  const stream = new ReadableStream({
    async start(controller) {
      const send = async () => {
        try {
          // Re-checked each tick, so a viewer sees results once the election completes.
          const data = await getResultsForAccess(id, gate.access)
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`))
        } catch {
          // ignore transient DB errors
        }
      }

      await send()
      const interval = setInterval(send, 5000)

      req.signal.addEventListener("abort", () => {
        clearInterval(interval)
        controller.close()
      })
    },
  })

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  })
}
