// Shared by lib/email.ts (server) and the email preview in ElectionForm (client),
// so it must not import anything server-only.

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

/**
 * Render organizer-entered plain text (election email intro / footer) as HTML.
 * Everything is escaped — HTML is never accepted. Blank-line-separated blocks
 * become <p> elements and single newlines become <br>. The <p> elements carry
 * no font or colour so they inherit from the surrounding styled element.
 */
export function plainTextToHtml(text: string): string {
  const blocks = text.replace(/\r\n?/g, "\n").trim().split(/\n\s*\n/)
  return blocks
    .map((block, i) => {
      const margin = i === blocks.length - 1 ? "0" : "0 0 1em"
      return `<p style="margin:${margin};">${escapeHtml(block.trim()).replace(/\n/g, "<br>")}</p>`
    })
    .join("")
}
