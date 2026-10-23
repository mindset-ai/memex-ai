// spec-591 t-7 — the MCP surface for sign-off and Done, driven through createMcpServer's
// registered handlers so the production resolver, the tool seam and the MCP error
// rendering are the ones in play:
//   - `milestone ac` gains `covers` (replaces the AC's covering Specs; the reply echoes
//     the set and the diff, and names a Spec that has left) and `evidence` (appends one
//     note, attributed, channel mcp) — ac-16, ac-30;
//   - no verb or argument does a people-only act; `update` with a stage is refused with
//     the widened message; a Done refusal reads clearly, naming the page — ac-32;
//   - list({ of: 'milestones' }) leaves Done out and points at it; `stage` filters, Done
//     newest first — ac-25;
//   - get ms-N in Sign off (what is left, bounded) and in Done (the record, in t-6's
//     words), each AC's acceptance, exception, covering Specs and evidence count.
// Every response is checked for the absence of any UUID (std-10).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { MILESTONES_DISABLED_MESSAGE, MILESTONE_AC_COVERS_MAX, MILESTONE_AC_EVIDENCE_MAX, toolManifest } from "@memex/shared";
import { db, runWithMemexId } from "../db/connection.js";
import { documentTags, milestoneAcEvidence, milestoneAcSpecs } from "../db/schema.js";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import { toolSpecs } from "../agent/tool-specs.js";
import { updateDocStatus } from "../services/documents.js";
import { createIssue } from "../services/issues.js";
import type { RequestCtx } from "../services/mutate.js";
import {
  addMilestoneAc,
  changeMilestoneStage,
  createMilestone,
  getMilestone,
  setMilestoneAcAcceptance,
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
const PEOPLE = "a person does this on the milestone page";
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
  return t;
}

function expectRefused(r: ToolResult, ...needles: string[]): string {
  const t = text(r);
  expect(r.isError, t).toBe(true);
  expect(t).not.toMatch(UUID_RE);
  expect(t).not.toContain("Unexpected server error");
  for (const needle of needles) expect(t).toContain(needle);
  return t;
}

let fx: MilestoneFixtureMemex;
let ctx: RequestCtx;
let slugs: { namespace: string; memex: string };
const memexArg = () => `${slugs.namespace}/${slugs.memex}`;
const specRef = (handle: string) => `${memexArg()}/specs/${handle}`;
const msRefOf = (handle: string) => `${memexArg()}/milestones/${handle}`;

let valueSeq = 0;

/** A milestone made through the service (a person, on the page), its Specs tagged. */
async function newMilestone(label: string, specs: readonly FixtureSpec[], memexId = fx.memexId, actorId = fx.actor.id) {
  valueSeq += 1;
  const title = `Sign-off tools ${label} ${valueSeq}`;
  const made = await createMilestone({ actorUserId: actorId, channel: "rest_ui" }, memexId, {
    title,
    ownerUserId: actorId,
    targetDate: TARGET,
    tag: { kind: "new", value: `t7-${label}-${valueSeq}` },
  });
  await linkTag(memexId, made.tag.id, specs.map((s) => s.id));
  return { id: made.id, handle: made.handle, tagId: made.tag.id, title };
}

async function finish(memexId: string, spec: FixtureSpec, c: RequestCtx) {
  await updateDocStatus(memexId, spec.id, "verify", { ctx: c });
  await updateDocStatus(memexId, spec.id, "done", { ctx: c });
}

/** A milestone taken through Start, Sign off and Mark done by a person: one Spec, one AC. */
async function doneMilestone(label: string, memexId = fx.memexId, actorId = fx.actor.id) {
  const c: RequestCtx = { actorUserId: actorId, channel: "rest_ui" };
  const spec = await seedSpec(memexId, { status: "build" });
  const ms = await newMilestone(label, [spec], memexId, actorId);
  await addMilestoneAc(c, memexId, ms.handle, "Orders ship the same day");
  await startMilestone(c, memexId, ms.handle);
  await finish(memexId, spec, c);
  await changeMilestoneStage(c, memexId, ms.handle, "sign_off");
  await setMilestoneAcAcceptance(c, memexId, ms.handle, 1, { kind: "accept" });
  await changeMilestoneStage(c, memexId, ms.handle, "done");
  return { ...ms, spec };
}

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
  let s: Record<"a" | "b" | "c" | "outside", FixtureSpec>;
  let ms: Awaited<ReturnType<typeof newMilestone>>;
  let acRef: string;

  beforeAll(async () => {
    s = {
      a: await seedSpec(fx.memexId),
      b: await seedSpec(fx.memexId),
      c: await seedSpec(fx.memexId),
      outside: await seedSpec(fx.memexId),
    };
    ms = await newMilestone("covers", [s.a, s.b, s.c]);
    await addMilestoneAc(ctx, fx.memexId, ms.handle, "Customers can pay by card");
    await startMilestone(ctx, fx.memexId, ms.handle);
    acRef = `${msRefOf(ms.handle)}/acs/ac-1`;
  });

  it("covers sets the AC's covering Specs and replies with the set and the diff, attributed to the agent over mcp", async () => {
    tagAc(AC(16));
    tagAc(AC(30));
    const first = expectOk(
      await call(fx.actor.id, "milestone", { verb: "ac", ref: acRef, covers: [specRef(s.a.handle), specRef(s.b.handle)] }),
    );
    expect(first).toContain(`ref: ${acRef} covering Specs set (2): +${s.a.handle}, +${s.b.handle}`);
    expect(first).toContain(`- ref: ${specRef(s.a.handle)} "fixture ${s.a.handle}"`);
    expect(first).toContain(`- ref: ${specRef(s.b.handle)} "fixture ${s.b.handle}"`);

    const second = expectOk(
      await call(fx.actor.id, "milestone", { verb: "ac", ref: acRef, covers: [specRef(s.b.handle), specRef(s.c.handle)] }),
    );
    // The replace dropped spec-a, and the reply says so (dec-7).
    expect(second).toContain(`ref: ${acRef} covering Specs set (2): +${s.c.handle}, −${s.a.handle}`);
    expect(second).not.toContain(`- ref: ${specRef(s.a.handle)} `);

    const detail = await getMilestone(fx.memexId, ms.id);
    expect(detail!.acs[0].coveringSpecs.map((c) => c.handle)).toEqual([s.b.handle, s.c.handle]);
    const rows = await runWithMemexId(fx.memexId, () =>
      db.select().from(milestoneAcSpecs).where(eq(milestoneAcSpecs.memexId, fx.memexId)),
    );
    const added = rows.find((r) => r.specId === s.c.id)!;
    expect(added.actorUserId).toBe(fx.actor.id);
    expect(added.actorName).toBe(fx.actor.name);
    expect(added.channel).toBe("mcp");
  });

  it("re-sending the same set changes nothing, and says so", async () => {
    tagAc(AC(16));
    const t = expectOk(
      await call(fx.actor.id, "milestone", { verb: "ac", ref: acRef, covers: [specRef(s.c.handle), specRef(s.b.handle)] }),
    );
    expect(t).toContain(`ref: ${acRef} covering Specs unchanged (2)`);
  });

  it("refuses a Spec not tagged to the milestone, naming it, and changes nothing", async () => {
    tagAc(AC(16));
    const r = await call(fx.actor.id, "milestone", {
      verb: "ac",
      ref: acRef,
      covers: [specRef(s.b.handle), specRef(s.outside.handle)],
    });
    expectRefused(r, s.outside.handle, `doesn't carry ${ms.handle}'s tag`);
    const detail = await getMilestone(fx.memexId, ms.id);
    expect(detail!.acs[0].coveringSpecs.map((c) => c.handle)).toEqual([s.b.handle, s.c.handle]);
  });

  it("refuses a covering Spec ref from another Memex", async () => {
    tagAc(AC(16));
    const r = await call(fx.actor.id, "milestone", {
      verb: "ac",
      ref: acRef,
      covers: [`${slugs.namespace}/elsewhere-memex/specs/spec-1`],
    });
    expectRefused(r, "another Memex");
  });

  it("a Spec that has left the milestone keeps its link, and the reply names it", async () => {
    tagAc(AC(16));
    await runWithMemexId(fx.memexId, () =>
      db.delete(documentTags).where(and(eq(documentTags.docId, s.b.id), eq(documentTags.tagId, ms.tagId))),
    );
    const t = expectOk(
      await call(fx.actor.id, "milestone", { verb: "ac", ref: acRef, covers: [specRef(s.b.handle), specRef(s.c.handle)] }),
    );
    expect(t).toContain(`- ref: ${specRef(s.b.handle)} "fixture ${s.b.handle}" · left the milestone`);
    expect(t).toContain(`Left the milestone, still linked: ${s.b.handle}`);
    await linkTag(fx.memexId, ms.tagId, [s.b.id]);
  });

  it("evidence appends one note, attributed to the agent's user over mcp", async () => {
    tagAc(AC(16));
    tagAc(AC(30));
    const first = expectOk(
      await call(fx.actor.id, "milestone", { verb: "ac", ref: acRef, evidence: "Card payments pass in CI: https://example.com/run/1" }),
    );
    expect(first).toContain(`ref: ${acRef} evidence note added by ${fx.actor.name}`);
    expect(first).toContain('"Card payments pass in CI: https://example.com/run/1"');
    expectOk(await call(fx.actor.id, "milestone", { verb: "ac", ref: acRef, evidence: "Amex is out of scope" }));

    const notes = await runWithMemexId(fx.memexId, () =>
      db.select().from(milestoneAcEvidence).where(eq(milestoneAcEvidence.memexId, fx.memexId)),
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
    const t = expectOk(
      await call(fx.actor.id, "milestone", {
        verb: "ac",
        ref: acRef,
        covers: [specRef(s.a.handle), specRef(s.b.handle), specRef(s.c.handle)],
        evidence: "All three Specs are in",
      }),
    );
    expect(t).toContain(`covering Specs set (3): +${s.a.handle}`);
    expect(t).toContain("evidence note added by");
  });

  it("get ms-N shows each AC's acceptance, covering Specs and evidence count", async () => {
    tagAc(AC(16));
    tagAc(AC(30));
    const t = expectOk(await call(fx.actor.id, "get", { ref: msRefOf(ms.handle) }));
    expect(t).toContain(
      `- ref: ${acRef} [active] "Customers can pay by card" · Open · covering Specs: ${s.a.handle}, ${s.b.handle}, ${s.c.handle} · evidence: 3 notes`,
    );
    expect(t).toContain(`accepting or withdrawing one: ${PEOPLE}`);
  });

  it("get on the AC ref shows its acceptance, covering Specs and evidence count, and that removing a note is a person's", async () => {
    tagAc(AC(16));
    tagAc(AC(32));
    const t = expectOk(await call(fx.actor.id, "get", { ref: acRef }));
    expect(t).toContain(`ref: ${acRef} [active] "Customers can pay by card" · Open`);
    expect(t).toContain(`Covering Specs: ${s.a.handle}, ${s.b.handle}, ${s.c.handle}`);
    expect(t).toContain("Evidence: 3 notes");
    expect(t).toContain(`Accepting it: ${PEOPLE}.`);
    expect(t).toContain(`Removing an evidence note (its author only): ${PEOPLE}.`);
  });

  it("covers and evidence need a milestone AC ref, and do not ride with statement", async () => {
    tagAc(AC(16));
    expectRefused(
      await call(fx.actor.id, "milestone", { verb: "ac", ref: msRefOf(ms.handle), covers: [specRef(s.a.handle)] }),
      "…/milestones/ms-N/acs/ac-N",
    );
    expectRefused(
      await call(fx.actor.id, "milestone", { verb: "ac", ref: acRef, statement: "New words", evidence: "x" }),
      "statement",
      "covers",
    );
    expectRefused(await call(fx.actor.id, "milestone", { verb: "ac", ref: acRef }), "statement", "covers", "evidence");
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
    expectRefused(
      await call(fx.actor.id, "milestone", { verb: "ac", ref: acRef, evidence: "y".repeat(MILESTONE_AC_EVIDENCE_MAX + 1) }),
      "at most 2,000 characters",
    );
  });
});

// ── people-only acts and Done refusals ──────────────────────────────────────

describe("people-only acts have no MCP verb or argument (ac-32)", () => {
  it("the verb list stays exactly the six, and no people-only act is a verb", () => {
    tagAc(AC(32));
    const spec = toolSpecs.find((t) => t.name === "milestone")!;
    const verbs = (spec.schema.verb as unknown as { options: string[] }).options;
    expect([...verbs].sort()).toEqual(["ac", "archive", "create", "order", "rank", "update"]);
    for (const people of ["start", "sign_off", "sign-off", "signoff", "mark_done", "done", "reopen", "back", "accept", "withdraw"]) {
      expect(verbs).not.toContain(people);
    }
    const manifest = toolManifest.find((t) => t.name === "milestone")!;
    expect(Object.keys(manifest.verbs ?? {}).sort()).toEqual(["ac", "archive", "create", "order", "rank", "update"]);
  });

  it("no argument accepts, withdraws, sets an exception or removes evidence", async () => {
    tagAc(AC(32));
    const spec = toolSpecs.find((t) => t.name === "milestone")!;
    const args = Object.keys(spec.schema);
    for (const people of ["accept", "accepted", "withdraw", "exception", "remove", "remove_evidence", "reopen"]) {
      expect(args).not.toContain(people);
    }
    expect(args).toEqual(expect.arrayContaining(["covers", "evidence"]));
    const manifest = toolManifest.find((t) => t.name === "milestone")!;
    expect(manifest.args).toContain("statement?, covers?, evidence?");

    const ms = await newMilestone("noargs", [await seedSpec(fx.memexId)]);
    await addMilestoneAc(ctx, fx.memexId, ms.handle, "An AC");
    const acRef = `${msRefOf(ms.handle)}/acs/ac-1`;
    for (const arg of ["accept", "remove", "exception"]) {
      expectRefused(await call(fx.actor.id, "milestone", { verb: "ac", ref: acRef, [arg]: "x" }), `does not take \`${arg}\``);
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
    for (const args of [{ covers: [specRef(done.spec.handle)] }, { evidence: "Late note" }, { statement: "Edited after Done" }]) {
      expectRefused(
        await call(fx.actor.id, "milestone", { verb: "ac", ref: acRef, ...args }),
        `${done.handle} is Done`,
        `Reopening it: ${PEOPLE}.`,
      );
    }
    expectRefused(
      await call(fx.actor.id, "milestone", { verb: "ac", ref: msRefOf(done.handle), statement: "A new AC" }),
      `${done.handle} is Done`,
      PEOPLE,
    );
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
    expect(t).toMatch(new RegExp(`1\\. ref: ${refIn(ms.done2.handle)} "[^"]+" · Done \\d+ \\w+ \\d{4} · \\d+ days early · Planned 1 · delivered 1 · 0 won't do · 0 moved`));
    expect(t).not.toContain("list({ of: 'milestones', stage: 'done' })");
  });

  it("a stage returns that stage only", async () => {
    tagAc(AC(25));
    const t = expectOk(await call(lx.actor.id, "list", { of: "milestones", memex: lmemex, stage: "sign_off" }));
    expect(t).toMatch(/^Milestones in Sign off \(1\), in priority order:/);
    expect(t).toContain(`ref: ${refIn(ms.signoff.handle)} `);
    expect(t).not.toContain(`ref: ${refIn(ms.plan.handle)} `);
    const none = expectOk(await call(lx.actor.id, "list", { of: "milestones", memex: lmemex, stage: "plan" }));
    expect(none).toContain(`ref: ${refIn(ms.plan.handle)} `);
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
    expect(toolManifest.find((t) => t.name === "list")!.args).toContain("stage?");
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
    expect(t).not.toContain("No milestones in this Memex yet.");
    expect(t).toBe(`No milestones in this Memex that aren't Done.\n${DONE_POINTER(1)}`);
  });
});

// ── get ms-N in Sign off and Done ───────────────────────────────────────────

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
    expectOk(await call(fx.actor.id, "milestone", { verb: "ac", ref: ac2, covers: [specRef(s.done.handle)], evidence: "Sent in staging" }));

    const t = expectOk(await call(fx.actor.id, "get", { ref: msRefOf(ms.handle) }));
    const detail = (await getMilestone(fx.memexId, ms.id))!;
    const so = detail.signOff!;
    expect(t).toContain(`Milestone ${ms.handle} "${ms.title}" · Sign off · `);
    expect(t).toContain(so.callout.title);
    expect(t).toContain(so.callout.body);
    expect(t).toContain(so.callout.advisory!);
    expect(t).toContain("Left to settle: 2 Specs not Done · 1 milestone AC to accept · 1 open issue");
    expect(t).toContain(`Specs left (2): ${s.build.handle} (Build), ${s.verify.handle} (Verify)`);
    expect(t).toContain(`Open issues (1): issue-${issue.seq} on ${s.done.handle}`);
    expect(t).toContain("Mark done needs:");
    for (const b of so.markDone.blockers) expect(t).toContain(`- ${b}`);
    expect(t).toContain(`Mark done, Back to In progress and settling what is left: ${PEOPLE}.`);
    expect(t).toContain(`Time: ${detail.time!.text}`);
    expect(t).toContain(
      `- ref: ${msRefOf(ms.handle)}/acs/ac-1 [active] "Card payments work" · Accepted with exception · accepted by ${fx.actor.name} on `,
    );
    expect(t).toContain("· exception: Amex later");
    expect(t).toContain(`- ref: ${ac2} [active] "Receipts are emailed" · Open · covering Specs: ${s.done.handle} · evidence: 1 note`);
    // The history names the sign-off kinds rather than "— → —".
    expect(t).toContain("stage In progress → Sign off · by ");
    expect(t).toContain("milestone AC ac-1 accepted with exception: Amex later · by ");
    expect(t).not.toContain("— → —");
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
    expect(t.length).toBeLessThan(58_000);
  });

  it("when Done: the record in the record page's words, and reopening is a person's", async () => {
    tagAc(AC(32));
    const done = await doneMilestone("record");
    const t = expectOk(await call(fx.actor.id, "get", { ref: msRefOf(done.handle) }));
    const record = (await getMilestone(fx.memexId, done.id))!.done!;
    expect(t).toContain(`Milestone ${done.handle} "${done.title}" · Done · `);
    expect(t).toContain(record.headline);
    expect(t).toContain(record.subline);
    for (const [label, lines] of [
      ["Timeline", record.rows.timeline],
      ["Scope", record.rows.scope],
      ["Descoped", record.rows.descoped],
      ["Issues", record.rows.issues],
      ["Acceptance", record.rows.acceptance],
      ["People", record.rows.people],
    ] as const) {
      expect(t).toContain(`${label}:`);
      for (const line of lines) expect(t).toContain(`- ${line}`);
    }
    expect(t).toContain(record.whatHappensNow);
    expect(t).toContain(`Reopen: ${PEOPLE}.`);
    expect(t).not.toContain("Since Done:");
    expect(t).toContain("stage Sign off → Done · by ");
  });
});
