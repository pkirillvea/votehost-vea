/**
 * Tests for lib/emailTemplates.ts (pure) and lib/emailTemplateStore.ts (with an
 * in-memory stand-in for the two tables it uses).
 * Run with: npx tsx lib/emailTemplates.test.ts
 */
import assert from "node:assert/strict"

// ─── In-memory Setting + ElectionEmailTemplate ────────────────────────────────
type Row = Record<string, unknown>
const settings = new Map<string, string>()
const overrides = new Map<string, Row>() // `${electionId}|${key}`
let legacyElections: Row[] = []

type Where = { key?: string | { in?: string[]; startsWith?: string }; electionId?: string; electionId_key?: { electionId: string; key: string } }
const settingMatch = (k: string, w?: Where) => {
  if (!w?.key) return true
  if (typeof w.key === "string") return w.key === k
  if (w.key.in) return w.key.in.includes(k)
  if (w.key.startsWith) return k.startsWith(w.key.startsWith)
  return true
}
const fake = {
  setting: {
    findMany: async (a?: { where?: Where }) => [...settings].filter(([k]) => settingMatch(k, a?.where)).map(([key, value]) => ({ key, value })),
    findUnique: async (a: { where: { key: string } }) => (settings.has(a.where.key) ? { key: a.where.key, value: settings.get(a.where.key) } : null),
    upsert: async (a: { where: { key: string }; create: { value: string }; update: { value: string } }) => {
      settings.set(a.where.key, settings.has(a.where.key) ? a.update.value : a.create.value)
    },
    deleteMany: async (a?: { where?: Where }) => {
      for (const k of [...settings.keys()]) if (settingMatch(k, a?.where)) settings.delete(k)
    },
    createMany: async (a: { data: Array<{ key: string; value: string }> }) => {
      let count = 0
      for (const d of a.data) if (!settings.has(d.key)) { settings.set(d.key, d.value); count++ }
      return { count }
    },
  },
  electionEmailTemplate: {
    findUnique: async (a: { where: Where }) => overrides.get(`${a.where.electionId_key!.electionId}|${a.where.electionId_key!.key}`) ?? null,
    findMany: async (a?: { where?: Where }) => [...overrides.values()].filter((r) => !a?.where?.electionId || r.electionId === a.where.electionId),
    upsert: async (a: { where: Where; create: Row; update: Row }) => {
      const id = `${a.where.electionId_key!.electionId}|${a.where.electionId_key!.key}`
      overrides.set(id, overrides.has(id) ? { ...overrides.get(id), ...a.update } : { ...a.create })
    },
    deleteMany: async (a: { where: { electionId: string; key: string } }) => { overrides.delete(`${a.where.electionId}|${a.where.key}`) },
    createMany: async (a: { data: Row[] }) => {
      for (const d of a.data) {
        const id = `${d.electionId}|${d.key}`
        if (!overrides.has(id)) overrides.set(id, { ...d })
      }
    },
  },
  election: { findMany: async () => legacyElections },
  $transaction: async (x: unknown) => (typeof x === "function" ? (x as (tx: unknown) => unknown)(fake) : Promise.all(x as Promise<unknown>[])),
}
;(globalThis as unknown as { prisma: unknown }).prisma = fake

async function main() {
  const T = await import("./emailTemplates")
  const S = await import("./emailTemplateStore")

  // ─── Built-ins and metadata ───────────────────────────────────────────────
  for (const k of T.TEMPLATE_KEYS) {
    assert.ok(T.TEMPLATE_META[k], `meta for ${k}`)
    for (const f of T.TEMPLATE_FIELDS) {
      assert.deepEqual(T.unknownPlaceholders(k, T.BUILTIN[k][f]), [], `${k}.${f}: built-in uses only its own placeholders`)
      assert.equal(T.normalizeTemplateText(f, T.BUILTIN[k][f]), T.BUILTIN[k][f], `${k}.${f}: built-in is already normalized`)
    }
  }
  assert.equal(T.TEMPLATE_KEYS.length, 10)

  // ─── Normalization ───────────────────────────────────────────────────────
  assert.equal(T.normalizeTemplateText("intro", "Hi  \r\nthere\t\r\n\r\n\r\nBye  \n\n"), "Hi\nthere\n\n\nBye")
  assert.equal(T.normalizeTemplateText("subject", "  Vote\r\nnow  "), "Vote now")

  // ─── Placeholders ─────────────────────────────────────────────────────────
  const values = { voter_name: `O'Brien <b>`, election_title: "A & B", closing_time: "March 1", days_left: "3 days", org_name: "Org" }
  assert.equal(T.renderSubject("invite", "Vote {{election_title}} {{days_left}} {{nope}} {{ voter_name }}", values), "Vote A & B {{days_left}} {{nope}} {{ voter_name }}")
  assert.deepEqual(T.unknownPlaceholders("results", "{{voter_name}} {{election_title}} {{x-y}} {{org_name}}"), ["{{voter_name}}", "{{x-y}}"])

  const style = { paragraphStyle: "color:red;", gap: "0 0 14px", strong: (v: string) => `<strong>${v}</strong>` }
  assert.equal(
    T.renderBlocks("invite", "Hi {{voter_name}},\n\n{{election_title}} closes {{closing_time}}.\nBy {{org_name}} <3 {{unknown}}", values, style),
    `<p style="margin:0 0 14px;color:red;">Hi O&#39;Brien &lt;b&gt;,</p>` +
      `<p style="margin:0;color:red;"><strong>A &amp; B</strong> closes <strong>March 1</strong>.<br>By Org &lt;3 {{unknown}}</p>`,
    "escaped once, title/closing bold, unknown literal",
  )
  assert.equal(T.renderBlocks("invite", "  \n\n ", values, style), "", "blank → nothing")
  assert.equal(T.renderBlocks("results", "{{voter_name}}", values, style), `<p style="margin:0;color:red;">{{voter_name}}</p>`, "not valid in results → literal")
  assert.equal(T.renderBlocks("invite", "{{voter_name}}", {}, style), `<p style="margin:0;color:red;">{{voter_name}}</p>`, "no value → literal")
  assert.equal(T.daysLeftText(1), "1 day")
  assert.equal(T.daysLeftText(4), "4 days")
  assert.equal(T.daysLeftText(null), "a few days")

  // ─── Legacy mapping ───────────────────────────────────────────────────────
  assert.deepEqual(T.legacyEmailOverrides({}), [], "none")
  assert.deepEqual(T.legacyEmailOverrides({ emailSubject: " ", emailMessage: "\n", emailFooter: "" }), [], "whitespace only")
  assert.deepEqual(T.legacyEmailOverrides({ emailSubject: "AGM vote" }), [
    { key: "invite", subject: "AGM vote" },
    { key: "reminder_early", subject: "Reminder: AGM vote" },
    { key: "reminder_final", subject: "Closing in 24 hours: AGM vote" },
  ])
  assert.deepEqual(T.legacyEmailOverrides({ emailMessage: "Please vote." }), [{ key: "invite", intro: "Hi {{voter_name}},\n\nPlease vote." }])
  const footerOnly = T.legacyEmailOverrides({ emailFooter: "Questions? Ask us." })
  assert.deepEqual(footerOnly.map((o) => o.key), ["invite", "reminder_early", "reminder_final", "ballot_reset", "deadline_extended", "ballot_recovery"])
  assert.equal(footerOnly[1].closing, "Already voted? Ignore this — reminders stop automatically once your ballot is in.\n\nQuestions? Ask us.")
  assert.ok(footerOnly.every((o) => o.subject === undefined && o.intro === undefined))
  const all = T.legacyEmailOverrides({ emailSubject: "S", emailMessage: "M", emailFooter: "F" })
  assert.deepEqual(all[0], { key: "invite", subject: "S", intro: "Hi {{voter_name}},\n\nM", closing: "F" })
  assert.equal(all.length, 6)

  // ─── Store: resolution order, per field ──────────────────────────────────
  let r = await S.resolveEmailTemplate("e1", "invite")
  assert.deepEqual(r.subject, { text: T.BUILTIN.invite.subject, source: "builtin" })

  assert.deepEqual(await S.saveSystemTemplate("invite", { subject: "Sys {{election_title}}", intro: "Sys intro" }), ["subject", "intro"])
  r = await S.resolveEmailTemplate("e1", "invite")
  assert.equal(r.subject.source, "system")
  assert.equal(r.intro.text, "Sys intro")
  assert.equal(r.closing.source, "builtin")

  assert.deepEqual(await S.saveElectionTemplate("e1", "invite", { subject: "Mine" }, "u1"), ["subject"])
  r = await S.resolveEmailTemplate("e1", "invite")
  assert.deepEqual(r.subject, { text: "Mine", source: "election" })
  assert.deepEqual(r.intro, { text: "Sys intro", source: "system" }, "subject-only override still inherits the system intro")
  assert.equal((await S.resolveEmailTemplate("e2", "invite")).subject.source, "system", "other elections unaffected")
  assert.equal((await S.resolveEmailTemplate(null, "invite")).subject.source, "system")

  // A later system edit reaches the election's inherited fields.
  await S.saveSystemTemplate("invite", { intro: "Sys intro v2" })
  assert.equal((await S.resolveEmailTemplate("e1", "invite")).intro.text, "Sys intro v2")

  // "" is a deliberate empty value, not inherit.
  await S.saveElectionTemplate("e1", "invite", { closing: "" }, "u1")
  assert.equal((await S.resolveEmailTemplate("e1", "invite")).closing.source, "builtin", "builtin closing is already empty → nothing stored")
  await S.saveElectionTemplate("e1", "results", { closing: "" }, "u1")
  assert.deepEqual((await S.resolveEmailTemplate("e1", "results")).closing, { text: "", source: "election" })

  // ─── Store: normalization against the level below ────────────────────────
  assert.deepEqual(await S.saveElectionTemplate("e1", "invite", { intro: "Sys intro v2  \r\n" }, "u1"), [], "equal to system → not stored")
  assert.deepEqual(await S.saveSystemTemplate("reminder_final", { subject: T.BUILTIN.reminder_final.subject + "  " }), [], "equal to built-in → not stored")
  assert.equal((await S.customizedTemplates(null)).reminder_final, false)
  assert.deepEqual(await S.saveElectionTemplate("e1", "invite", { subject: "Sys {{election_title}}" }, "u1"), ["subject"], "back to inherited → removed")
  assert.equal(overrides.has("e1|invite"), false, "row with no values is deleted")

  // ─── Customized flags and reset ──────────────────────────────────────────
  assert.equal((await S.customizedTemplates(null)).invite, true)
  assert.equal((await S.customizedTemplates("e1")).results, true)
  assert.equal((await S.customizedTemplates("e1")).invite, false)
  assert.deepEqual(await S.resetElectionTemplate("e1", "results"), ["closing"])
  assert.equal((await S.customizedTemplates("e1")).results, false)
  assert.deepEqual(await S.resetSystemTemplate("invite"), ["subject", "intro"])
  assert.equal((await S.resolveEmailTemplate("e1", "invite")).subject.source, "builtin")
  const levels = await S.getTemplateLevels("e1", "invite")
  assert.deepEqual(levels.system, {})
  assert.deepEqual(levels.election, {})

  // ─── One-time migration ──────────────────────────────────────────────────
  legacyElections = [
    { id: "m1", emailSubject: "S", emailMessage: null, emailFooter: "F" },
    { id: "m2", emailSubject: null, emailMessage: "M", emailFooter: null },
  ]
  const first = await S.migrateLegacyEmailFields()
  assert.deepEqual(first, { elections: 2, rows: 7 })
  assert.equal((await S.resolveEmailTemplate("m1", "reminder_early")).subject.text, "Reminder: S")
  assert.equal((await S.resolveEmailTemplate("m1", "ballot_recovery")).closing.text, "F")
  assert.equal((await S.resolveEmailTemplate("m2", "invite")).intro.text, "Hi {{voter_name}},\n\nM")
  await S.resetElectionTemplate("m1", "ballot_recovery")
  assert.equal(await S.migrateLegacyEmailFields(), null, "second run does nothing")
  assert.equal((await S.resolveEmailTemplate("m1", "ballot_recovery")).closing.source, "builtin", "a reset stays reset")

  console.log("emailTemplates: all tests passed")
}

main().catch((err) => { console.error(err); process.exit(1) })
