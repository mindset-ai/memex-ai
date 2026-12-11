// spec-591 t-7 — the MCP surface for sign-off and Done, driven through createMcpServer's
// registered handlers so the production resolver, the tool seam and the MCP error
// rendering (handleError) are the ones in play:
//   - `milestone ac` gains `covers` (replaces the AC's covering Specs; the reply echoes
//     the set and the diff, and names a Spec that has left) and `evidence` (appends one
//     note, attributed, channel mcp) — ac-16, ac-30;
//   - no verb or argument does a people-only act; `update` with a stage is refused with
//     the widened message; a coded refusal (a Done milestone) reads clearly, naming the
//     page, by every tool — ac-32;
//   - list({ of: 'milestones' }) leaves Done out and points at it; `stage` filters, Done
//     newest first with the Done tab's words — ac-25;
//   - get ms-N in Sign off (what is left, bounded; paused and out-of-scope detail) and in
//     Done (the record in t-6's words, Since Done), each AC's acceptance, exception,
//     covering Specs and evidence count; the history names every sign-off event kind.
// Every response is checked for the absence of any UUID (std-10). Each test seeds its own
// milestone (std-37), so none depends on another's order.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  MILESTONES_DISABLED_MESSAGE,
  MILESTONE_AC_COVERS_MAX,
  MILESTONE_AC_EVIDENCE_MAX,
  MILESTONE_PEOPLE_ONLY_TEXT,
  toolManifest,
} from "@memex/shared";
import { db, runWithMemexId } from "../db/connection.js";
import { documentTags, documents, milestoneAcEvidence, milestoneAcSpecs, milestoneEvents } from "../db/schema.js";
import { createMcpServer, handleError } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import { RESPONSE_BUDGET_CHARS } from "./response-budget.js";
import { splitToolResult } from "./footer-delimiter.js";
import { toolSpecs } from "../agent/tool-specs.js";
import { updateDocStatus } from "../services/documents.js";
import { createIssue } from "../services/issues.js";
import { pauseSpec } from "../services/spec-pause.js";
import type { RequestCtx } from "../services/mutate.js";
import { ConflictError } from "../types/errors.js";
import {
  addMilestoneAc,
  changeMilestoneStage,
  createMilestone,
  getMilestone,
  setMilestoneAcAcceptance,
  settleIssue,
  settleLeftoverSpec,
  startMilestone,
} from "../services/milestones/index.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  type FixtureSpec,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-591/acs/ac-${n}`;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const TARGET = "2031-03-01";
const PEOPLE = MILESTONE_PEOPLE_ONLY_TEXT;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DONE_POINTER = (n: number) =>
  `${n} Done milestone${n === 1 ? "" : "s"}: list({ of: 'milestones', stage: 'done' })`;

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

const call = (userId: string, tool: string, args: Record<string, unknown>): Promise<ToolResult> =>
  (createMcpServer(userId) as unknown as { _registeredTools: Registry })._registeredTools[tool].handler(args, {});

const text = (r: ToolResult) => r.content.map((c) => c.text).join("\n");

function expectOk(r: ToolResult): string {
  const t = text(r);
  expect(r.isError, t).toBeFalsy();
  expect(t).not.toMatch(UUID_RE);
  // The reply's own text: since spec-598 a milestone read or write ends with its stage's
  // footer (milestone-guidance.spec-598 asserts it).
  return splitToolResult(t).body.trimEnd();
}

function expectRefused(r: ToolResult, ...needles: string[]): string {
  const t = text(r);
  expect(r.isError, t).toBe(true);
  expect(t).not.toMatch(UUID_RE);
  expect(t).not.toContain("Unexpected server error");
  for (const needle of needles) expect(t).toContain(needle);
  return t;
}

/** The history lines of a response with their minute stamp taken off, for exact matches. */
const historyLines = (t: string) =>
  t
    .split("\n")
    .filter((l) => /^- \d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z /.test(l))
    .map((l) => l.replace(/^- \S+ /, ""));

let fx: MilestoneFixtureMemex;
let ctx: RequestCtx;
let slugs: { namespace: string; memex: string };
const memexArg = () => `${slugs.namespace}/${slugs.memex}`;
const specRef = (handle: string) => `${memexArg()}/specs/${handle}`;
const msRefOf = (handle: string) => `${memexArg()}/milestones/${handle}`;
const shortDate = (d: Date) => `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;

let valueSeq = 0;

/** A milestone made through the service (a person, on the page), its Specs tagged. */
async function newMilestone(label: string, specs: readonly FixtureSpec[], memexId = fx.memexId, actorId = fx.actor.id) {
  valueSeq += 1;
  const title = `Sign-off tools ${label} ${valueSeq}`;
  const tagValue = `t7-${label}-${valueSeq}`;
  const made = await createMilestone({ actorUserId: actorId, channel: "rest_ui" }, memexId, {
    title,
    ownerUserId: actorId,
    targetDate: TARGET,
    tag: { kind: "new", value: tagValue },
  });
  await linkTag(memexId, made.tag.id, specs.map((s) => s.id));
  return { id: made.id, handle: made.handle, tagId: made.tag.id, tag: `milestone::${tagValue}`, title };
}

async function finish(memexId: string, spec: FixtureSpec, c: RequestCtx) {
  await updateDocStatus(memexId, spec.id, "verify", { ctx: c });
  await updateDocStatus(memexId, spec.id, "done", { ctx: c });
}

/** A milestone taken through Start, Sign off and Mark done by a person: one Spec, one AC. */
async function doneMilestone(label: string, memexId = fx.memexId, actorId = fx.actor.id, exception?: string) {
  const c: RequestCtx = { actorUserId: actorId, channel: "rest_ui" };
  const spec = await seedSpec(memexId, { status: "build" });
  const ms = await newMilestone(label, [spec], memexId, actorId);
  await addMilestoneAc(c, memexId, ms.handle, "Orders ship the same day");
  await startMilestone(c, memexId, ms.handle);
  await finish(memexId, spec, c);
  await changeMilestoneStage(c, memexId, ms.handle, "sign_off");
  await setMilestoneAcAcceptance(c, memexId, ms.handle, 1, exception ? { kind: "accept", exception } : { kind: "accept" });
  await changeMilestoneStage(c, memexId, ms.handle, "done");
  return { ...ms, spec };
}

/** A started milestone with three member Specs, an outside Spec and one AC: its own, per test (std-37). */
async function coverFixture(label: string) {
  const s = {
    a: await seedSpec(fx.memexId),
    b: await seedSpec(fx.memexId),
    c: await seedSpec(fx.memexId),
    outside: await seedSpec(fx.memexId),
  };
  const ms = await newMilestone(label, [s.a, s.b, s.c]);
  await addMilestoneAc(ctx, fx.memexId, ms.handle, "Customers can pay by card");
  await startMilestone(ctx, fx.memexId, ms.handle);
  return { s, ms, acRef: `${msRefOf(ms.handle)}/acs/ac-1` };
}

const acCall = (acRef: string, args: Record<string, unknown>) =>
  call(fx.actor.id, "milestone", { verb: "ac", ref: acRef, ...args });

beforeAll(async () => {
  fx = await seedMilestoneMemex("s591t7");
  ctx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  slugs = (await memexSlugsById(fx.memexId))!;
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

// ── milestone ac: covers and evidence ──────────────────────────────────────

describe("milestone ac covers and evidence (ac-16, ac-30)", () => {
  it("covers sets the AC's covering Specs and replies with the set and the diff, attributed to the agent over mcp", async () => {
    tagAc(AC(16));
    tagAc(AC(30));
    const { s, ms, acRef } = await coverFixture("set");
    const first = expectOk(await acCall(acRef, { covers: [specRef(s.a.handle), specRef(s.b.handle)] }));
    expect(first).toContain(`ref: ${acRef} covering Specs set (2): +${s.a.handle}, +${s.b.handle}`);
    expect(first).toContain(`- ref: ${specRef(s.a.handle)} "fixture ${s.a.handle}"`);
    expect(first).toContain(`- ref: ${specRef(s.b.handle)} "fixture ${s.b.handle}"`);

    const second = expectOk(await acCall(acRef, { covers: [specRef(s.b.handle), specRef(s.c.handle)] }));
    // The replace dropped spec-a, and the reply says so (dec-7).
    expect(second).toContain(`ref: ${acRef} covering Specs set (2): +${s.c.handle}, −${s.a.handle}`);
    expect(second).not.toContain(`- ref: ${specRef(s.a.handle)} `);

    const detail = await getMilestone(fx.memexId, ms.id);
    expect(detail!.acs[0].coveringSpecs.map((c) => c.handle)).toEqual([s.b.handle, s.c.handle]);
    const rows = await runWithMemexId(fx.memexId, () =>
      db.select().from(milestoneAcSpecs).where(eq(milestoneAcSpecs.specId, s.c.id)),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].actorUserId).toBe(fx.actor.id);
    expect(rows[0].actorName).toBe(fx.actor.name);
    expect(rows[0].channel).toBe("mcp");
  });

  it("re-sending the same set changes nothing, and says so", async () => {
    tagAc(AC(16));
    const { s, acRef } = await coverFixture("same");
    expectOk(await acCall(acRef, { covers: [specRef(s.b.handle), specRef(s.c.handle)] }));
    const t = expectOk(await acCall(acRef, { covers: [specRef(s.c.handle), specRef(s.b.handle)] }));
    expect(t).toContain(`ref: ${acRef} covering Specs unchanged (2): already exactly these Specs.`);
  });

  it("refuses a Spec not tagged to the milestone, naming it, and changes nothing", async () => {
    tagAc(AC(16));
    const { s, ms, acRef } = await coverFixture("outside");
    expectOk(await acCall(acRef, { covers: [specRef(s.b.handle)] }));
    expectRefused(await acCall(acRef, { covers: [specRef(s.b.handle), specRef(s.outside.handle)] }), s.outside.handle, `doesn't carry ${ms.handle}'s tag`);
    const detail = await getMilestone(fx.memexId, ms.id);
    expect(detail!.acs[0].coveringSpecs.map((c) => c.handle)).toEqual([s.b.handle]);
  });

  it("a covering Spec of another Memex, an absent one and an archived one are the same not-found (std-7)", async () => {
    tagAc(AC(16));
    const { s, acRef } = await coverFixture("notfound");
    const other = expectRefused(await acCall(acRef, { covers: [`${slugs.namespace}/elsewhere-memex/specs/spec-1`] }));
    expect(other).toBe("Not found: Spec spec-1 not found");
    expect(text(await acCall(acRef, { covers: [specRef("spec-999999")] }))).toBe("Not found: Spec spec-999999 not found");
    await runWithMemexId(fx.memexId, () =>
      db.update(documents).set({ archivedAt: new Date() }).where(eq(documents.id, s.c.id)),
    );
    expect(text(await acCall(acRef, { covers: [specRef(s.c.handle)] }))).toBe(`Not found: Spec ${s.c.handle} not found`);
  });

  it("a Spec that has left the milestone keeps its link, and the reply names it", async () => {
    tagAc(AC(16));
    const { s, ms, acRef } = await coverFixture("left");
    expectOk(await acCall(acRef, { covers: [specRef(s.b.handle)] }));
    await runWithMemexId(fx.memexId, () =>
      db.delete(documentTags).where(and(eq(documentTags.docId, s.b.id), eq(documentTags.tagId, ms.tagId))),
    );
    const t = expectOk(await acCall(acRef, { covers: [specRef(s.b.handle), specRef(s.c.handle)] }));
    expect(t).toContain(`ref: ${acRef} covering Specs set (2): +${s.c.handle}`);
    expect(t).toContain(`- ref: ${specRef(s.b.handle)} "fixture ${s.b.handle}" · left the milestone`);
    expect(t).toContain(`Left the milestone, still linked: ${s.b.handle}`);
  });

  it("evidence appends one note, attributed to the agent's user over mcp", async () => {
    tagAc(AC(16));
    tagAc(AC(30));
    const { ms, acRef } = await coverFixture("evidence");
    const first = expectOk(await acCall(acRef, { evidence: "Card payments pass in CI: https://example.com/run/1" }));
    expect(first).toMatch(
      new RegExp(`^ref: ${acRef} evidence note added by ${fx.actor.name}, \\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}Z: "Card payments pass in CI: https://example\\.com/run/1"$`),
    );
    expectOk(await acCall(acRef, { evidence: "Amex is out of scope" }));

    const acId = (await getMilestone(fx.memexId, ms.id))!.acs[0].id;
    const notes = await runWithMemexId(fx.memexId, () =>
      db.select().from(milestoneAcEvidence).where(eq(milestoneAcEvidence.milestoneAcId, acId)),
    );
    expect(notes.map((n) => n.body).sort()).toEqual(["Amex is out of scope", "Card payments pass in CI: https://example.com/run/1"]);
    for (const n of notes) {
      expect(n.actorUserId).toBe(fx.actor.id);
      expect(n.actorName).toBe(fx.actor.name);
      expect(n.channel).toBe("mcp");
    }
  });

  it("covers and evidence go together in one call", async () => {
    tagAc(AC(16));
    tagAc(AC(30));
    const { s, acRef } = await coverFixture("both");
    const t = expectOk(
      await acCall(acRef, {
        covers: [specRef(s.a.handle), specRef(s.b.handle), specRef(s.c.handle)],
        evidence: "All three Specs are in",
      }),
    );
    expect(t).toContain(`ref: ${acRef} covering Specs set (3): +${s.a.handle}, +${s.b.handle}, +${s.c.handle}`);
    expect(t).toContain(`ref: ${acRef} evidence note added by ${fx.actor.name}, `);
  });

  it("get ms-N and get on the AC ref show acceptance, covering Specs and evidence count, and who acts", async () => {
    tagAc(AC(16));
    tagAc(AC(30));
    tagAc(AC(32));
    const { s, ms, acRef } = await coverFixture("reads");
    expectOk(await acCall(acRef, { covers: [specRef(s.a.handle), specRef(s.b.handle), specRef(s.c.handle)] }));
    for (const note of ["one", "two", "three"]) expectOk(await acCall(acRef, { evidence: note }));
    const t = expectOk(await call(fx.actor.id, "get", { ref: msRefOf(ms.handle) }));
    expect(t).toContain(
      `- ref: ${acRef} [active] "Customers can pay by card" · Open · covering Specs: ${s.a.handle}, ${s.b.handle}, ${s.c.handle} · evidence: 3 notes`,
    );
    expect(t).toContain(`Milestone ACs (1); accepting or withdrawing one: ${PEOPLE}.`);

    const a = expectOk(await call(fx.actor.id, "get", { ref: acRef })).split("\n");
    expect(a.slice(0, 5)).toEqual([
      `ref: ${acRef} [active] "Customers can pay by card" · Open`,
      `Accepting it: ${PEOPLE}.`,
      `Covering Specs: ${s.a.handle}, ${s.b.handle}, ${s.c.handle}`,
      "Evidence: 3 notes",
      `Removing an evidence note (its author only): ${PEOPLE}.`,
    ]);
    expect(a).toContain(`- Added by ${fx.actor.name}, ${shortDate(new Date())}: three`);
  });

  it("an exception and a note with line breaks stay on one line", async () => {
    tagAc(AC(30));
    const { ms, acRef } = await coverFixture("oneline");
    await changeMilestoneStage(ctx, fx.memexId, ms.handle, "sign_off");
    await setMilestoneAcAcceptance(ctx, fx.memexId, ms.handle, 1, {
      kind: "accept",
      exception: "Amex\nlater",
      note: "Checked\r\nby hand",
    });
    const t = expectOk(await call(fx.actor.id, "get", { ref: msRefOf(ms.handle) }));
    expect(t).toContain("· exception: Amex later · note: Checked by hand");
    const a = expectOk(await call(fx.actor.id, "get", { ref: acRef }));
    expect(a).toContain(" · note: Checked by hand\nException: Amex later\n");
  });

  it("covers and evidence need a milestone AC ref, and do not ride with statement", async () => {
    tagAc(AC(16));
    const { s, ms, acRef } = await coverFixture("shape");
    expectRefused(
      await call(fx.actor.id, "milestone", { verb: "ac", ref: msRefOf(ms.handle), covers: [specRef(s.a.handle)] }),
      "…/milestones/ms-N/acs/ac-N",
    );
    expectRefused(await acCall(acRef, { statement: "New words", evidence: "x" }), "statement", "covers");
    expectRefused(await acCall(acRef, {}), "statement", "covers", "evidence");
  });

  it("with Milestones switched off, covers and evidence get the fixed refusal before anything else", async () => {
    tagAc(AC(16));
    const off = await seedMilestoneMemex("s591t7off", { enabled: false });
    const os = (await memexSlugsById(off.memexId))!;
    const offAc = `${os.namespace}/${os.memex}/milestones/ms-1/acs/ac-1`;
    for (const args of [{ covers: ["not-a-ref"] }, { evidence: "x", statement: "y" }]) {
      expectRefused(await call(off.actor.id, "milestone", { verb: "ac", ref: offAc, ...args }), MILESTONES_DISABLED_MESSAGE);
    }
  });

  it("caps covers in the schema and an evidence note at MILESTONE_AC_EVIDENCE_MAX", async () => {
    tagAc(AC(16));
    const spec = toolSpecs.find((t) => t.name === "milestone")!;
    const covers = spec.schema.covers as unknown as { safeParse: (v: unknown) => { success: boolean } };
    expect(covers.safeParse(Array.from({ length: MILESTONE_AC_COVERS_MAX }, () => "x")).success).toBe(true);
    expect(covers.safeParse(Array.from({ length: MILESTONE_AC_COVERS_MAX + 1 }, () => "x")).success).toBe(false);
    const { acRef } = await coverFixture("cap");
    expectRefused(await acCall(acRef, { evidence: "y".repeat(MILESTONE_AC_EVIDENCE_MAX + 1) }), "at most 2,000 characters");
  });
});

// ── people-only acts and coded refusals ─────────────────────────────────────

describe("people-only acts have no MCP verb or argument (ac-32)", () => {
  // spec-592 dec-5 added pause and unpause, which agents may do (a pause is reversible in one act);
  // spec-593 dec-5 added reason, which explains a scope change and changes nothing else.
  // spec-608 t-5 (dec-1): remove-ac joins, an agent's act in Plan only (the service refuses it after Start).
  // spec-599 t-3 (dec-6): restore joins, the way back from archive (archive needs a reason).
  // spec-692 t-4: measure joins, setting what an AC counts; it signs off nothing.
  it("the verb list stays exactly these, and no people-only act is a verb", () => {
    tagAc(AC(32));
    const spec = toolSpecs.find((t) => t.name === "milestone")!;
    const verbs = (spec.schema.verb as unknown as { options: string[] }).options;
    expect([...verbs].sort()).toEqual(["ac", "archive", "create", "measure", "order", "pause", "rank", "reason", "remove-ac", "restore", "unpause", "update"]);
    for (const people of ["start", "sign_off", "sign-off", "signoff", "mark_done", "done", "reopen", "back", "accept", "withdraw"]) {
      expect(verbs).not.toContain(people);
    }
    const manifest = toolManifest.find((t) => t.name === "milestone")!;
    expect(Object.keys(manifest.verbs ?? {}).sort()).toEqual(["ac", "archive", "create", "measure", "order", "pause", "rank", "reason", "remove-ac", "restore", "unpause", "update"]);
  });

  it("no argument accepts, withdraws, sets an exception or removes evidence", async () => {
    tagAc(AC(32));
    const spec = toolSpecs.find((t) => t.name === "milestone")!;
    const args = Object.keys(spec.schema);
    for (const people of ["accept", "accepted", "withdraw", "exception", "remove", "remove_evidence", "reopen"]) {
      expect(args).not.toContain(people);
    }
    expect(args).toEqual(expect.arrayContaining(["covers", "evidence"]));
    expect(toolManifest.find((t) => t.name === "milestone")!.args).toContain("statement?, covers?, evidence?");

    const { acRef } = await coverFixture("noargs");
    for (const arg of ["accept", "remove", "exception"]) {
      expectRefused(await acCall(acRef, { [arg]: "x" }), `does not take \`${arg}\``);
    }
  });

  it("update with a stage is refused with the widened people-only message, whatever the stage", async () => {
    tagAc(AC(32));
    const ms = await newMilestone("stage", [await seedSpec(fx.memexId)]);
    for (const stage of ["in_progress", "sign_off", "done", "plan"]) {
      expectRefused(
        await call(fx.actor.id, "milestone", { verb: "update", ref: msRefOf(ms.handle), stage }),
        "A milestone's stage is not changed by update. Starting, signing off, marking done and reopening are done by a person, on its page.",
      );
    }
  });

  it("a Done milestone's AC writes are refused in clear words naming the page, never as a server error", async () => {
    tagAc(AC(16));
    tagAc(AC(32));
    const done = await doneMilestone("refusals");
    const acRef = `${msRefOf(done.handle)}/acs/ac-1`;
    expect(text(await acCall(acRef, { evidence: "Late note" }))).toBe(
      `Refused: ${done.handle} is Done, so its ACs' evidence can't change. Reopening it: ${PEOPLE}.`,
    );
    for (const args of [{ covers: [specRef(done.spec.handle)] }, { statement: "Edited after Done" }]) {
      expectRefused(await acCall(acRef, args), `${done.handle} is Done`, `Reopening it: ${PEOPLE}.`);
    }
    expectRefused(
      await call(fx.actor.id, "milestone", { verb: "ac", ref: msRefOf(done.handle), statement: "A new AC" }),
      `${done.handle} is Done`,
      PEOPLE,
    );
  });

  it("spec(update, tags) adding a Done milestone's tag is refused the same way, by the shared error rendering", async () => {
    tagAc(AC(32));
    const done = await doneMilestone("tagdone");
    const spec = await seedSpec(fx.memexId);
    const t = expectRefused(
      await call(fx.actor.id, "spec", { verb: "update", ref: specRef(spec.handle), tags: [done.tag] }),
      `${done.handle} is Done`,
      `Reopening it: ${PEOPLE}.`,
    );
    expect(t.startsWith("Refused: ")).toBe(true);
    expect(t).not.toContain("Reopen the milestone to change this.");
  });

  it("an UNCODED conflict stays on the unexpected path: its message may carry ids (std-10)", () => {
    tagAc(AC(32));
    const r = handleError(new ConflictError("AC 1b4e28ba-2fa1-11d2-883f-0016d3cca427 has no acceptance to revoke"));
    expect(r.content[0].text).toContain("Unexpected server error");
    expect(r.content[0].text).not.toContain("1b4e28ba-2fa1");
  });
});

// ── list({ of: 'milestones' }) and its stage filter ─────────────────────────

describe("list(of: milestones) with stage (ac-25)", () => {
  let lx: MilestoneFixtureMemex;
  let lmemex: string;
  let ms: Record<"plan" | "progress" | "signoff" | "done1" | "done2", { handle: string }>;

  beforeAll(async () => {
    lx = await seedMilestoneMemex("s591t7ls");
    const ls = (await memexSlugsById(lx.memexId))!;
    lmemex = `${ls.namespace}/${ls.memex}`;
    const c: RequestCtx = { actorUserId: lx.actor.id, channel: "rest_ui" };
    const plan = await newMilestone("plan", [await seedSpec(lx.memexId)], lx.memexId, lx.actor.id);
    const progress = await newMilestone("progress", [await seedSpec(lx.memexId)], lx.memexId, lx.actor.id);
    await startMilestone(c, lx.memexId, progress.handle);
    const signoff = await newMilestone("signoff", [await seedSpec(lx.memexId)], lx.memexId, lx.actor.id);
    await startMilestone(c, lx.memexId, signoff.handle);
    await changeMilestoneStage(c, lx.memexId, signoff.handle, "sign_off");
    const done1 = await doneMilestone("done1", lx.memexId, lx.actor.id);
    const done2 = await doneMilestone("done2", lx.memexId, lx.actor.id);
    ms = { plan, progress, signoff, done1, done2 };
  });

  const refIn = (handle: string) => `${lmemex}/milestones/${handle}`;

  it("the default list leaves Done out and ends with the counted pointer to stage: 'done'", async () => {
    tagAc(AC(25));
    const t = expectOk(await call(lx.actor.id, "list", { of: "milestones", memex: lmemex }));
    expect(t).toMatch(/^Milestones \(3\), in priority order:/);
    for (const m of [ms.plan, ms.progress, ms.signoff]) expect(t).toContain(`ref: ${refIn(m.handle)} `);
    for (const m of [ms.done1, ms.done2]) expect(t).not.toContain(`ref: ${refIn(m.handle)} `);
    expect(t).toContain(" · Sign off · ");
    expect(t.trimEnd().endsWith(DONE_POINTER(2))).toBe(true);
  });

  it("stage: 'done' lists Done milestones newest first, with the Done tab's words", async () => {
    tagAc(AC(25));
    const t = expectOk(await call(lx.actor.id, "list", { of: "milestones", memex: lmemex, stage: "done" }));
    expect(t).toMatch(/^Done milestones \(2\), newest first:/);
    const second = t.indexOf(`ref: ${refIn(ms.done2.handle)} `);
    const first = t.indexOf(`ref: ${refIn(ms.done1.handle)} `);
    expect(second).toBeGreaterThan(-1);
    expect(first).toBeGreaterThan(second);
    expect(t).toMatch(
      new RegExp(
        `1\\. ref: ${refIn(ms.done2.handle)} "[^"]+" · Done \\d+ \\w+ \\d{4} · Target 1 Mar 2031 · \\d+ days early · Planned 1 · delivered 1 · 0 won't do · 0 moved · owner: ${lx.actor.name}$`,
        "m",
      ),
    );
    expect(t).not.toContain("list({ of: 'milestones', stage: 'done' })");
  });

  it("a stage returns that stage only", async () => {
    tagAc(AC(25));
    const t = expectOk(await call(lx.actor.id, "list", { of: "milestones", memex: lmemex, stage: "sign_off" }));
    expect(t).toMatch(/^Milestones in Sign off \(1\), in priority order:/);
    expect(t).toContain(`ref: ${refIn(ms.signoff.handle)} `);
    for (const m of [ms.plan, ms.progress, ms.done1]) expect(t).not.toContain(`ref: ${refIn(m.handle)} `);
    const plan = expectOk(await call(lx.actor.id, "list", { of: "milestones", memex: lmemex, stage: "plan" }));
    expect(plan).toMatch(/^Milestones in Plan \(1\), in priority order:/);
    expect(plan).toContain(`ref: ${refIn(ms.plan.handle)} `);
    for (const m of [ms.progress, ms.signoff, ms.done1, ms.done2]) expect(plan).not.toContain(`ref: ${refIn(m.handle)} `);
  });

  it("refuses a stage outside the four, naming them, and stage on another of", async () => {
    tagAc(AC(25));
    expectRefused(
      await call(lx.actor.id, "list", { of: "milestones", memex: lmemex, stage: "archived" }),
      "plan, in_progress, sign_off, done",
    );
    expectRefused(
      await call(lx.actor.id, "list", { of: "tasks", ref: `${lmemex}/specs/spec-1`, stage: "done" }),
      "it belongs to of: milestones",
    );
    const spec = toolSpecs.find((t) => t.name === "list")!;
    expect(Object.keys(spec.schema)).toContain("stage");
    const manifest = toolManifest.find((t) => t.name === "list")!;
    expect(manifest.args).toContain("stage?");
    // spec-599 t-3: `archived` joined `stage` as a milestones filter.
    expect(manifest.summary).toContain("milestones (not Done; stage, archived)");
  });

  it("a reopened Done milestone with an exception reads 'reopened once' and its exception count", async () => {
    tagAc(AC(25));
    const c: RequestCtx = { actorUserId: lx.actor.id, channel: "rest_ui" };
    const d = await doneMilestone("reopened", lx.memexId, lx.actor.id, "Amex later");
    await changeMilestoneStage(c, lx.memexId, d.handle, "sign_off", "Missed a refund case");
    await changeMilestoneStage(c, lx.memexId, d.handle, "done");
    const t = expectOk(await call(lx.actor.id, "list", { of: "milestones", memex: lmemex, stage: "done" }));
    expect(t).toMatch(
      new RegExp(
        `^1\\. ref: ${refIn(d.handle)} "${d.title}" · Done \\d+ \\w+ \\d{4} · Target 1 Mar 2031 · \\d+ days early · ` +
          `Planned 1 · delivered 1 · 0 won't do · 0 moved · 1 exception · reopened once · owner: ${lx.actor.name}$`,
        "m",
      ),
    );
  });

  it("a Memex whose only milestones are Done points at them instead of saying it has none", async () => {
    tagAc(AC(25));
    const only = await seedMilestoneMemex("s591t7od");
    const os = (await memexSlugsById(only.memexId))!;
    const memex = `${os.namespace}/${os.memex}`;
    expect(expectOk(await call(only.actor.id, "list", { of: "milestones", memex }))).toBe("No milestones in this Memex yet.");
    expect(expectOk(await call(only.actor.id, "list", { of: "milestones", memex, stage: "done" }))).toBe(
      "No Done milestones in this Memex.",
    );
    await doneMilestone("only", only.memexId, only.actor.id);
    const t = expectOk(await call(only.actor.id, "list", { of: "milestones", memex }));
    expect(t).toBe(`No milestones in this Memex that aren't Done.\n${DONE_POINTER(1)}`);
  });
});

// ── get ms-N in Sign off and Done, and the history ──────────────────────────

describe("get ms-N in Sign off and Done (ac-30, ac-32)", () => {
  it("in progress: the stage, and moving to Sign off is a person's", async () => {
    tagAc(AC(32));
    const ms = await newMilestone("inprogress", [await seedSpec(fx.memexId)]);
    await startMilestone(ctx, fx.memexId, ms.handle);
    const t = expectOk(await call(fx.actor.id, "get", { ref: msRefOf(ms.handle) }));
    expect(t).toContain(`Milestone ${ms.handle} "${ms.title}" · In progress · `);
    expect(t).toContain(`Move to Sign off: ${PEOPLE}.`);
  });

  it("in Sign off: what is left to settle as counts and handles, the acts a person does, each AC's acceptance", async () => {
    tagAc(AC(30));
    tagAc(AC(32));
    const s = {
      done: await seedSpec(fx.memexId, { status: "build" }),
      build: await seedSpec(fx.memexId, { status: "build" }),
      verify: await seedSpec(fx.memexId, { status: "build" }),
    };
    const ms = await newMilestone("signoff", Object.values(s));
    await addMilestoneAc(ctx, fx.memexId, ms.handle, "Card payments work");
    await addMilestoneAc(ctx, fx.memexId, ms.handle, "Receipts are emailed");
    await startMilestone(ctx, fx.memexId, ms.handle);
    await finish(fx.memexId, s.done, ctx);
    await updateDocStatus(fx.memexId, s.verify.id, "verify", { ctx });
    await changeMilestoneStage(ctx, fx.memexId, ms.handle, "sign_off");
    const issue = await createIssue({ memexId: fx.memexId, docId: s.done.id, title: "Slow receipt", body: "x", type: "bug" });
    await setMilestoneAcAcceptance(ctx, fx.memexId, ms.handle, 1, { kind: "accept", exception: "Amex later" });
    const ac2 = `${msRefOf(ms.handle)}/acs/ac-2`;
    expectOk(await acCall(ac2, { covers: [specRef(s.done.handle)], evidence: "Sent in staging" }));

    const t = expectOk(await call(fx.actor.id, "get", { ref: msRefOf(ms.handle) }));
    const lines = t.split("\n");
    const detail = (await getMilestone(fx.memexId, ms.id))!;
    const so = detail.signOff!;
    expect(t).toContain(`Milestone ${ms.handle} "${ms.title}" · Sign off · `);
    expect(lines).toEqual(expect.arrayContaining([so.callout.title, so.callout.body, so.callout.advisory!]));
    expect(lines).toEqual(
      expect.arrayContaining([
        `Time: ${detail.time!.text}`,
        "Left to settle: 2 Specs not Done · 1 milestone AC to accept · 1 open issue",
        `Specs left (2): ${s.build.handle} (Build), ${s.verify.handle} (Verify)`,
        `Open issues (1): issue-${issue.seq} on ${s.done.handle}`,
        "Mark done needs:",
        ...so.markDone.blockers.map((b) => `- ${b}`),
        `Mark done, Back to In progress and settling what is left: ${PEOPLE}.`,
        "Specs left, in detail:",
        `- ${s.verify.handle} · Waiting on verify`,
        "Out of scope (0):",
        "Issues (1):",
        `- issue-${issue.seq} on ${s.done.handle} · bug · Open`,
      ]),
    );
    expect(t).toContain(
      `- ref: ${msRefOf(ms.handle)}/acs/ac-1 [active] "Card payments work" · Accepted with exception · accepted by ${fx.actor.name} on `,
    );
    expect(t).toContain("· exception: Amex later");
    expect(t).toContain(`- ref: ${ac2} [active] "Receipts are emailed" · Open · covering Specs: ${s.done.handle} · evidence: 1 note`);
    expect(historyLines(t)).toEqual(
      expect.arrayContaining([
        `stage In progress → Sign off · by ${fx.actor.name} (rest_ui)`,
        `milestone AC ac-1 accepted with exception: Amex later · by ${fx.actor.name} (rest_ui)`,
      ]),
    );
    expect(t).not.toContain("— → —");
  });

  it("in Sign off: a paused leftover's detail and the Out of scope lines (won't do, moved)", async () => {
    tagAc(AC(30));
    const s = {
      paused: await seedSpec(fx.memexId, { status: "build" }),
      wontDo: await seedSpec(fx.memexId, { status: "build" }),
      moved: await seedSpec(fx.memexId, { status: "build" }),
    };
    const ms = await newMilestone("outofscope", Object.values(s));
    const next = await newMilestone("outofscope-next", []);
    await startMilestone(ctx, fx.memexId, ms.handle);
    await changeMilestoneStage(ctx, fx.memexId, ms.handle, "sign_off");
    await pauseSpec(fx.memexId, s.paused.id, "Waiting for the vendor's API", { actorUserId: fx.actor.id, channel: "rest_ui" });
    await settleLeftoverSpec(ctx, fx.memexId, ms.handle, s.wontDo.handle, { wontDo: { reason: "Dropped from launch" } });
    await settleLeftoverSpec(ctx, fx.memexId, ms.handle, s.moved.handle, { moveTo: { milestone: next.handle, reason: "Next release" } });

    const lines = expectOk(await call(fx.actor.id, "get", { ref: msRefOf(ms.handle) })).split("\n");
    expect(lines).toEqual(
      expect.arrayContaining([
        `Specs left (1): ${s.paused.handle} (Build, paused)`,
        "Specs left, in detail:",
        `- ${s.paused.handle} · paused by ${fx.actor.name}, ${shortDate(new Date())}: Waiting for the vendor's API`,
        "Out of scope (2):",
        `- ${s.wontDo.handle} · Won't do: Dropped from launch`,
        `- ${s.moved.handle} · Moved to ${next.handle}: Next release`,
      ]),
    );
  });

  it("in Sign off, the leftover handles are bounded: the first 20 named, the rest counted", async () => {
    tagAc(AC(32));
    const left = await Promise.all(Array.from({ length: 25 }, () => seedSpec(fx.memexId, { status: "build" })));
    const ms = await newMilestone("many", left);
    await startMilestone(ctx, fx.memexId, ms.handle);
    await changeMilestoneStage(ctx, fx.memexId, ms.handle, "sign_off");
    const t = expectOk(await call(fx.actor.id, "get", { ref: msRefOf(ms.handle) }));
    const line = t.split("\n").find((l) => l.startsWith("Specs left (25): "))!;
    expect(line).toBeDefined();
    expect(line.endsWith(" and 5 more")).toBe(true);
    expect(line.match(/spec-\d+/g)).toHaveLength(20);
    expect(t.length).toBeLessThan(RESPONSE_BUDGET_CHARS);
  });

  it("when Done: the record in the record page's words, Since Done after a later write, and reopening is a person's", async () => {
    tagAc(AC(32));
    const done = await doneMilestone("record");
    const before = expectOk(await call(fx.actor.id, "get", { ref: msRefOf(done.handle) }));
    expect(before).not.toContain("Since Done:");
    const raised = await createIssue({ memexId: fx.memexId, docId: done.spec.id, title: "Late bug", body: "x", type: "bug" });

    const t = expectOk(await call(fx.actor.id, "get", { ref: msRefOf(done.handle) }));
    const lines = t.split("\n");
    const record = (await getMilestone(fx.memexId, done.id))!.done!;
    expect(t).toContain(`Milestone ${done.handle} "${done.title}" · Done · `);
    expect(lines).toEqual(
      expect.arrayContaining([
        record.headline,
        record.subline,
        `Since Done: issue-${raised.seq} raised on ${done.spec.handle}`,
        record.whatHappensNow,
        `Reopen: ${PEOPLE}.`,
      ]),
    );
    for (const [label, rows] of [
      ["Timeline", record.rows.timeline],
      ["Scope", record.rows.scope],
      ["Descoped", record.rows.descoped],
      ["Issues", record.rows.issues],
      ["Acceptance", record.rows.acceptance],
      ["People", record.rows.people],
    ] as const) {
      const at = lines.indexOf(`${label}:`);
      expect(at, label).toBeGreaterThan(-1);
      expect(lines.slice(at + 1, at + 1 + rows.length)).toEqual(rows.map((l) => `- ${l}`));
    }
    expect(historyLines(t)).toContain(`stage Sign off → Done · by ${fx.actor.name} (rest_ui)`);
  });

  it("the history view names settled issues (won't fix, task, new Spec) and acceptance then withdrawal", async () => {
    tagAc(AC(30));
    const s = {
      wontFix: await seedSpec(fx.memexId, { status: "build" }),
      task: await seedSpec(fx.memexId, { status: "build" }),
      spec: await seedSpec(fx.memexId, { status: "build" }),
    };
    const ms = await newMilestone("history", Object.values(s));
    const next = await newMilestone("history-next", []);
    await addMilestoneAc(ctx, fx.memexId, ms.handle, "Refunds work");
    await startMilestone(ctx, fx.memexId, ms.handle);
    await changeMilestoneStage(ctx, fx.memexId, ms.handle, "sign_off");
    const issue = async (spec: FixtureSpec, title: string) =>
      `issue-${(await createIssue({ memexId: fx.memexId, docId: spec.id, title, body: "x", type: "bug" })).seq}`;
    const i1 = await issue(s.wontFix, "Old browser");
    const i2 = await issue(s.task, "Button misaligned");
    const i3 = await issue(s.spec, "Needs a redesign");
    await settleIssue(ctx, fx.memexId, ms.handle, { spec: s.wontFix.handle, issue: i1 }, { wontFix: { reason: "Out of support" } });
    const asTask = await settleIssue(ctx, fx.memexId, ms.handle, { spec: s.task.handle, issue: i2 }, { task: {} });
    const asSpec = await settleIssue(
      ctx,
      fx.memexId,
      ms.handle,
      { spec: s.spec.handle, issue: i3 },
      { spec: { title: "Checkout redesign", milestone: next.handle } },
    );
    await setMilestoneAcAcceptance(ctx, fx.memexId, ms.handle, 1, { kind: "accept", exception: "Partial refunds later" });
    await setMilestoneAcAcceptance(ctx, fx.memexId, ms.handle, 1, { kind: "withdraw" });

    const by = ` · by ${fx.actor.name} (rest_ui)`;
    const read = async () =>
      historyLines(expectOk(await call(fx.actor.id, "get", { ref: msRefOf(ms.handle), view: "history" })));
    expect(await read()).toEqual(
      expect.arrayContaining([
        `issue ${i1} on ${s.wontFix.handle} settled: won't fix${by} · reason: "Out of support"`,
        `issue ${i2} on ${s.task.handle} settled: → ${asTask.task}${by}`,
        `issue ${i3} on ${s.spec.handle} settled: → ${asSpec.spec}${by}`,
        `milestone AC ac-1 accepted with exception: Partial refunds later${by}`,
        `milestone AC ac-1 acceptance withdrawn${by}`,
        `stage In progress → Sign off${by}`,
      ]),
    );

    // A new-Spec settlement whose later steps did not happen says which (std-53).
    await runWithMemexId(fx.memexId, async () => {
      const rows = await db.select().from(milestoneEvents).where(eq(milestoneEvents.kind, "issue_settled"));
      const row = rows.find((r) => r.specId === s.spec.id)!;
      await db
        .update(milestoneEvents)
        .set({ toValue: { ...(row.toValue as object), tagged: false, linked: false } })
        .where(eq(milestoneEvents.id, row.id));
    });
    expect(await read()).toContain(
      `issue ${i3} on ${s.spec.handle} settled: → ${asSpec.spec} (not tagged to ${next.handle}) (issue not linked)${by}`,
    );
  });
});
