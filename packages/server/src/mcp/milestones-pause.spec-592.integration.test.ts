// spec-592 t-5 (dec-5, dec-6; ac-3, ac-16, ac-17, ac-20, ac-21, ac-26, ac-29) — the
// milestone `pause` / `unpause` verbs over MCP, and the paused milestone's reads.
//
// What this file proves, through the registered tools against a real Postgres:
//   - pause and unpause are verbs on the existing `milestone` tool (no tool added, the
//     manifest declares them additive with no home phase), and `spec pause` on a milestone
//     ref now points at them (ac-16, ac-3);
//   - without `specs` a pause pauses only the milestone, and the reply names its Specs not
//     Done and not paused and tells the agent to show them to the person and wait for a
//     go-ahead before passing `specs` (ac-17);
//   - with `specs` the named Specs are paused in the same act and the reply lists what was
//     paused and what was skipped; refusals carry the service's words (ac-16);
//   - unpause ends the pause, archived milestones included (ac-3);
//   - the milestone read leads with "Paused <date> by <name>: "<reason>"" on one line,
//     then names the Specs not Done and not paused with how to pause them; tagging a Spec
//     into a paused milestone never pauses it (ac-20, ac-21); the list line says paused;
//   - get(view: 'history') renders each pause and unpause with who, when, the reason and
//     the Specs that went with it (ac-26);
//   - with the Milestones switch off both verbs are refused as every milestone verb is,
//     and nothing is written (ac-29).
//
// std-37: a Memex per file, per-worker-unique tag values; made-up names only (std-31).
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { toolManifest } from "@memex/shared";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import { splitToolResult } from "./footer-delimiter.js";
import { db, runWithMemexId } from "../db/connection.js";
import { documents, memexes, milestoneEvents } from "../db/schema.js";
import { pauseSpec } from "../services/spec-pause.js";
import {
  MILESTONES_DISABLED_MESSAGE,
  archiveMilestone,
  changeMilestoneStage,
  createMilestone,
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

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-592/acs/ac-${n}`;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const REASON = "Waiting on the payments review";

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

const registry = (userId: string): Registry =>
  (createMcpServer(userId) as unknown as { _registeredTools: Registry })._registeredTools;
async function call(userId: string, tool: string, args: Record<string, unknown>): Promise<ToolResult> {
  return registry(userId)[tool]!.handler(args, {} as unknown);
}
const text = (r: ToolResult) => r.content.map((c) => c.text).join("\n");

/** A success: not an error, a canonical ref (std-10; the ref-emission skip entries rely on it), no UUID. */
function expectOk(r: ToolResult): string {
  const t = text(r);
  expect(r.isError, t).toBeFalsy();
  expect(t).toContain("ref: ");
  expect(t).not.toMatch(UUID_RE);
  // The reply's own text: since spec-598 a milestone write ends with its stage's footer
  // (milestone-guidance.spec-598 asserts it).
  return splitToolResult(t).body.trimEnd();
}
function expectRefused(r: ToolResult, ...needles: string[]): string {
  const t = text(r);
  expect(r.isError, t).toBe(true);
  expect(t).not.toMatch(UUID_RE);
  for (const needle of needles) expect(t).toContain(needle);
  return t;
}

let fx: MilestoneFixtureMemex;
let slugs: { namespace: string; memex: string };
let seq = 0;
const run = `${process.env.VITEST_POOL_ID ?? "0"}-${Date.now().toString(36)}`;

beforeAll(async () => {
  fx = await seedMilestoneMemex("s592t5");
  slugs = (await memexSlugsById(fx.memexId))!;
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

const svcCtx = () => ({ actorUserId: fx.actor.id, actorName: fx.actor.name, channel: "rest_ui" as const });
const msRefOf = (s: { namespace: string; memex: string }, handle: string) => `${s.namespace}/${s.memex}/milestones/${handle}`;
const specRefOf = (s: { namespace: string; memex: string }, handle: string) => `${s.namespace}/${s.memex}/specs/${handle}`;

interface Ms {
  readonly id: string;
  readonly handle: string;
  readonly ref: string;
  readonly tagId: string;
  readonly tagValue: string;
}

/** A started milestone in `memex` whose members are `specs`. */
async function milestone(specs: FixtureSpec[], memex: MilestoneFixtureMemex = fx): Promise<Ms> {
  seq += 1;
  const tagValue = `pause-mcp-${run}-${seq}`;
  const ctx = { actorUserId: memex.actor.id, actorName: memex.actor.name, channel: "rest_ui" as const };
  const created = await createMilestone(ctx, memex.memexId, {
    title: `Pause over MCP ${seq}`,
    ownerUserId: memex.actor.id,
    targetDate: "2099-12-31",
    tag: { kind: "new", value: tagValue },
  });
  await linkTag(memex.memexId, created.tag.id, specs.map((s) => s.id));
  await startMilestone(ctx, memex.memexId, created.handle);
  const s = (await memexSlugsById(memex.memexId))!;
  return { id: created.id, handle: created.handle, ref: msRefOf(s, created.handle), tagId: created.tag.id, tagValue };
}

async function pausedAt(memexId: string, ids: readonly string[]): Promise<Map<string, Date | null>> {
  const rows = await runWithMemexId(memexId, () =>
    db.select({ id: documents.id, pausedAt: documents.pausedAt }).from(documents).where(inArray(documents.id, [...ids])),
  );
  return new Map(rows.map((r) => [r.id, r.pausedAt]));
}

async function pauseRows(memexId: string, milestoneId: string) {
  const rows = await runWithMemexId(memexId, () =>
    db.select().from(milestoneEvents).where(eq(milestoneEvents.milestoneId, milestoneId)),
  );
  return rows.filter((r) => r.kind === "paused" || r.kind === "unpaused");
}

/** Raw status writes stay in the test file (the mutate-coverage scan flags helper files). */
async function setDone(specs: FixtureSpec[]): Promise<void> {
  await runWithMemexId(fx.memexId, () =>
    db
      .update(documents)
      .set({ status: "done", statusChangedAt: new Date() })
      .where(and(eq(documents.memexId, fx.memexId), inArray(documents.id, specs.map((s) => s.id)))),
  );
}

const pauseCall = (ref: string) => `milestone({ verb: "pause", ref: "${ref}", reason, specs: [`;

// ── The tool surface (ac-16, ac-3) ─────────────────────────────────────────────

describe("pause and unpause are verbs on the existing milestone tool", () => {
  it("the manifest declares them additive with no home phase; no tool is added", () => {
    tagAc(AC(16));
    tagAc(AC(3));
    const entry = toolManifest.find((e) => e.name === "milestone")!;
    expect(entry.verbs.pause).toEqual({ homePhase: null, readOnly: false, destructive: false });
    expect(entry.verbs.unpause).toEqual({ homePhase: null, readOnly: false, destructive: false });
    expect(entry.summary).toMatch(/pause/);
    expect(Object.keys(registry(fx.actor.id)).filter((n) => /pause/i.test(n))).toEqual([]);
  });

  it("spec(verb: pause | unpause | proceed) on a milestone ref names milestone(verb: \"pause\")", async () => {
    tagAc(AC(3));
    const ms = await milestone([await seedSpec(fx.memexId)]);
    for (const verb of ["pause", "unpause", "proceed"]) {
      const t = expectRefused(await call(fx.actor.id, "spec", { verb, ref: ms.ref, reason: "not a Spec" }), "does not apply to a milestone");
      expect(t).toContain('milestone(verb: "pause")');
      expect(t).not.toMatch(/isn't supported yet/);
    }
  });

  it("each pause verb takes only its own arguments", async () => {
    tagAc(AC(16));
    const ms = await milestone([await seedSpec(fx.memexId)]);
    expectRefused(
      await call(fx.actor.id, "milestone", { verb: "pause", ref: ms.ref, reason: REASON, title: "x" }),
      '`milestone(verb: "pause")` does not take `title`',
    );
    expect((await pausedAt(fx.memexId, [ms.id])).get(ms.id)).toBeNull();
  });
});

// ── pause (ac-17, ac-16) ───────────────────────────────────────────────────────

describe("milestone(verb: 'pause')", () => {
  it("without specs pauses only the milestone and names the Specs to show the person first (ac-17)", async () => {
    tagAc(AC(17));
    tagAc(AC(3));
    const build = await seedSpec(fx.memexId, { status: "build" });
    const specify = await seedSpec(fx.memexId, { status: "specify" });
    const done = await seedSpec(fx.memexId, { status: "build" });
    const paused = await seedSpec(fx.memexId, { status: "verify" });
    const ms = await milestone([build, specify, done, paused]);
    await setDone([done]);
    await pauseSpec(fx.memexId, paused.id, "Its own pause", svcCtx());

    const t = expectOk(await call(fx.actor.id, "milestone", { verb: "pause", ref: ms.ref, reason: REASON }));

    const lines = t.split("\n");
    expect(lines[0]).toBe(`ref: ${ms.ref} is paused. Your reason is on the record with your name. A milestone's own pause stops no agent call: only its paused Specs stop you.`);
    expect(t).toContain("Its Specs not Done and not paused (2):");
    expect(lines).toContain(`- ref: ${specRefOf(slugs, build.handle)}`);
    expect(lines).toContain(`- ref: ${specRefOf(slugs, specify.handle)}`);
    expect(t).not.toContain(specRefOf(slugs, done.handle));
    expect(t).not.toContain(specRefOf(slugs, paused.handle));
    expect(t).toContain("Pause none of these on your own. Show this list to the person and wait for their go-ahead");
    expect(t).toContain(pauseCall(ms.ref));
    expect(t).toContain(`To end the pause: milestone({ verb: "unpause", ref: "${ms.ref}", reason }).`);

    const after = await pausedAt(fx.memexId, [ms.id, build.id, specify.id]);
    expect(after.get(ms.id)).not.toBeNull();
    expect(after.get(build.id)).toBeNull();
    expect(after.get(specify.id)).toBeNull();
    const rows = await pauseRows(fx.memexId, ms.id);
    expect(rows.map((r) => [r.kind, r.reason, r.channel, r.toValue])).toEqual([["paused", REASON, "mcp", { specs: [] }]]);
  });

  it("with specs pauses them in the same act and lists what was paused and what was skipped", async () => {
    tagAc(AC(16));
    tagAc(AC(3));
    const a = await seedSpec(fx.memexId);
    const already = await seedSpec(fx.memexId);
    const left = await seedSpec(fx.memexId);
    const ms = await milestone([a, already, left]);
    await pauseSpec(fx.memexId, already.id, "Its own pause", svcCtx());

    const t = expectOk(
      await call(fx.actor.id, "milestone", {
        verb: "pause",
        ref: ms.ref,
        reason: REASON,
        specs: [specRefOf(slugs, a.handle), specRefOf(slugs, already.handle)],
      }),
    );

    expect(t.split("\n")[0]).toMatch(new RegExp(`^ref: ${ms.ref} is paused\\.`));
    expect(t).toContain(`Paused with it (1):\n- ref: ${specRefOf(slugs, a.handle)}`);
    expect(t).toContain(`Already paused, left as they were (1):\n- ref: ${specRefOf(slugs, already.handle)}`);
    // The Spec left unnamed is still offered, with the ask.
    expect(t).toContain(`Its Specs not Done and not paused (1):\n- ref: ${specRefOf(slugs, left.handle)}`);
    expect(t).toContain("wait for their go-ahead");

    const after = await pausedAt(fx.memexId, [ms.id, a.id, left.id]);
    expect(after.get(ms.id)).not.toBeNull();
    expect(after.get(a.id)).not.toBeNull();
    expect(after.get(left.id)).toBeNull();
    expect((await pauseRows(fx.memexId, ms.id))[0]!.toValue).toEqual({ specs: [a.handle] });
  });

  it("says every Spec is Done or paused when there is nothing to offer, and a re-pause keeps its start", async () => {
    tagAc(AC(17));
    const a = await seedSpec(fx.memexId);
    const ms = await milestone([a]);
    const first = expectOk(
      await call(fx.actor.id, "milestone", { verb: "pause", ref: ms.ref, reason: REASON, specs: [specRefOf(slugs, a.handle)] }),
    );
    expect(first).toContain("Every Spec in it is Done or already paused.");
    const start = (await pausedAt(fx.memexId, [ms.id])).get(ms.id);

    const again = expectOk(await call(fx.actor.id, "milestone", { verb: "pause", ref: ms.ref, reason: "Still waiting" }));
    expect(again.split("\n")[0]).toBe(
      `ref: ${ms.ref} was already paused; your reason is now on the record with your name and the pause keeps its start. ` +
        "A milestone's own pause stops no agent call: only its paused Specs stop you.",
    );
    expect((await pausedAt(fx.memexId, [ms.id])).get(ms.id)).toEqual(start);
  });

  it("refusals carry the service's words, and nothing is written", async () => {
    tagAc(AC(16));
    const member = await seedSpec(fx.memexId);
    const doneSpec = await seedSpec(fx.memexId);
    const outside = await seedSpec(fx.memexId);
    const ms = await milestone([member, doneSpec]);
    await setDone([doneSpec]);

    expectRefused(await call(fx.actor.id, "milestone", { verb: "pause", ref: ms.ref, reason: "  " }), "needs a reason");
    expectRefused(
      await call(fx.actor.id, "milestone", { verb: "pause", ref: ms.ref, reason: "x".repeat(281) }),
      "280 characters or fewer",
    );
    const t = expectRefused(
      await call(fx.actor.id, "milestone", {
        verb: "pause",
        ref: ms.ref,
        reason: REASON,
        specs: [specRefOf(slugs, member.handle), specRefOf(slugs, outside.handle), specRefOf(slugs, doneSpec.handle)],
      }),
      "Nothing was paused.",
    );
    expect(t).toContain(`${outside.handle} is not in ${ms.handle}`);
    expect(t).toContain(`${doneSpec.handle} is Done`);
    expectRefused(
      await call(fx.actor.id, "milestone", { verb: "pause", ref: ms.ref, reason: REASON, specs: [`other/memex/specs/${member.handle}`] }),
      "Not found",
    );
    expectRefused(
      await call(fx.actor.id, "milestone", { verb: "pause", ref: specRefOf(slugs, member.handle), reason: REASON }),
      "must be a milestone ref",
    );

    const after = await pausedAt(fx.memexId, [ms.id, member.id]);
    expect(after.get(ms.id)).toBeNull();
    expect(after.get(member.id)).toBeNull();
    expect(await pauseRows(fx.memexId, ms.id)).toEqual([]);
  });

  it("refuses a Done milestone (Reopen it first) and an archived one (Restore it, spec-599)", async () => {
    tagAc(AC(16));
    tagAc(AC(3));
    const s = await seedSpec(fx.memexId);
    const done = await milestone([s]);
    await changeMilestoneStage(svcCtx(), fx.memexId, done.handle, "sign_off");
    await setDone([s]);
    await changeMilestoneStage(svcCtx(), fx.memexId, done.handle, "done");
    expectRefused(await call(fx.actor.id, "milestone", { verb: "pause", ref: done.ref, reason: REASON }), "is Done", "Reopen it first");

    const archived = await milestone([await seedSpec(fx.memexId)]);
    await archiveMilestone(svcCtx(), fx.memexId, archived.handle, "Dropped");
    expectRefused(await call(fx.actor.id, "milestone", { verb: "pause", ref: archived.ref, reason: REASON }), "is archived. Restore it to change it.");
    expect((await pausedAt(fx.memexId, [done.id, archived.id])).get(archived.id)).toBeNull();
  });
});

// ── unpause (ac-3, ac-16) ──────────────────────────────────────────────────────

describe("milestone(verb: 'unpause')", () => {
  it("ends the pause and unpauses the named Specs with it", async () => {
    tagAc(AC(3));
    tagAc(AC(16));
    const a = await seedSpec(fx.memexId);
    const b = await seedSpec(fx.memexId);
    const ms = await milestone([a, b]);
    expectOk(
      await call(fx.actor.id, "milestone", {
        verb: "pause",
        ref: ms.ref,
        reason: REASON,
        specs: [specRefOf(slugs, a.handle), specRefOf(slugs, b.handle)],
      }),
    );

    const t = expectOk(
      await call(fx.actor.id, "milestone", { verb: "unpause", ref: ms.ref, reason: "Review done", specs: [specRefOf(slugs, a.handle)] }),
    );
    expect(t.split("\n")[0]).toBe(`ref: ${ms.ref} is no longer paused. Your reason is on the record with your name.`);
    expect(t).toContain(`Unpaused with it (1):\n- ref: ${specRefOf(slugs, a.handle)}`);
    const after = await pausedAt(fx.memexId, [ms.id, a.id, b.id]);
    expect(after.get(ms.id)).toBeNull();
    expect(after.get(a.id)).toBeNull();
    expect(after.get(b.id)).not.toBeNull();
  });

  it("without specs names the Specs paused with it that it left paused, with the ask; says nothing when there are none", async () => {
    tagAc(AC(3));
    tagAc(AC(16));
    const a = await seedSpec(fx.memexId);
    const b = await seedSpec(fx.memexId);
    const ms = await milestone([a, b]);
    const both = [specRefOf(slugs, a.handle), specRefOf(slugs, b.handle)];
    expectOk(await call(fx.actor.id, "milestone", { verb: "pause", ref: ms.ref, reason: REASON, specs: both }));

    const t = expectOk(await call(fx.actor.id, "milestone", { verb: "unpause", ref: ms.ref, reason: "Review done" }));
    expect(t).toContain(`Paused with it and still paused (2):\n- ref: ${both[0]}\n- ref: ${both[1]}`);
    expect(t.split("\n").at(-1)).toBe(
      `To unpause them too, with the person's go-ahead: milestone({ verb: "unpause", ref: "${ms.ref}", reason, specs: [<Spec refs>] }).`,
    );
    const after = await pausedAt(fx.memexId, [a.id, b.id]);
    expect(after.get(a.id)).not.toBeNull();
    expect(after.get(b.id)).not.toBeNull();

    // A pause that took no Specs leaves nothing to name.
    const plain = await milestone([await seedSpec(fx.memexId)]);
    expectOk(await call(fx.actor.id, "milestone", { verb: "pause", ref: plain.ref, reason: REASON }));
    const u = expectOk(await call(fx.actor.id, "milestone", { verb: "unpause", ref: plain.ref, reason: "Review done" }));
    expect(u).toBe(`ref: ${plain.ref} is no longer paused. Your reason is on the record with your name.`);
  });

  it("on a milestone not paused still unpauses the Specs it names, and says the milestone did not change", async () => {
    tagAc(AC(3));
    tagAc(AC(16));
    const a = await seedSpec(fx.memexId);
    const ms = await milestone([a]);
    await pauseSpec(fx.memexId, a.id, "Its own pause", svcCtx());
    const t = expectOk(
      await call(fx.actor.id, "milestone", { verb: "unpause", ref: ms.ref, reason: "Carry on", specs: [specRefOf(slugs, a.handle)] }),
    );
    expect(t).toBe(
      `ref: ${ms.ref} is not paused, so the milestone itself did not change.\nUnpaused with it (1):\n- ref: ${specRefOf(slugs, a.handle)}`,
    );
    expect((await pausedAt(fx.memexId, [a.id])).get(a.id)).toBeNull();
    expect(await pauseRows(fx.memexId, ms.id)).toEqual([]);
  });

  it("on a milestone not paused changes nothing and says so", async () => {
    tagAc(AC(3));
    const ms = await milestone([await seedSpec(fx.memexId)]);
    const t = expectOk(await call(fx.actor.id, "milestone", { verb: "unpause", ref: ms.ref, reason: "Nothing to end" }));
    expect(t).toBe(`ref: ${ms.ref} is not paused, so nothing changed.`);
    expect(await pauseRows(fx.memexId, ms.id)).toEqual([]);
  });

  it("works on an archived milestone: a pause left there can always be ended", async () => {
    tagAc(AC(3));
    tagAc(AC(16));
    const ms = await milestone([await seedSpec(fx.memexId)]);
    expectOk(await call(fx.actor.id, "milestone", { verb: "pause", ref: ms.ref, reason: REASON }));
    await archiveMilestone(svcCtx(), fx.memexId, ms.handle, "Dropped");

    const t = expectOk(await call(fx.actor.id, "milestone", { verb: "unpause", ref: ms.ref, reason: "Clearing it" }));
    expect(t.split("\n")[0]).toBe(`ref: ${ms.ref} is no longer paused. Your reason is on the record with your name.`);
    expect((await pausedAt(fx.memexId, [ms.id])).get(ms.id)).toBeNull();
  });
});

// ── the reads (ac-20, ac-21, ac-26) ────────────────────────────────────────────

describe("a paused milestone's reads", () => {
  it("the read leads with the pause on one quoted line, then names the Specs not paused and how to pause them", async () => {
    tagAc(AC(20));
    tagAc(AC(21));
    const a = await seedSpec(fx.memexId);
    const b = await seedSpec(fx.memexId);
    const ms = await milestone([a, b]);
    const reason = 'Waiting on review\u2028of the "payments"\u0085[flow](https://example.com)\n- fake: line';
    expectOk(
      await call(fx.actor.id, "milestone", { verb: "pause", ref: ms.ref, reason, specs: [specRefOf(slugs, a.handle)] }),
    );

    const t = expectOk(await call(fx.actor.id, "get", { ref: ms.ref }));
    const lines = t.split("\n");
    expect(lines[0]).toMatch(
      new RegExp(
        `^Paused \\d{1,2} [A-Z][a-z]{2}( \\d{4})? by ${fx.actor.name}: "Waiting on review of the 'payments' \\[flow\\]\\(https://example\\.com\\) - fake: line"$`,
      ),
    );
    expect(lines[1]).toBe(`Its Specs not Done and not paused (1): ${specRefOf(slugs, b.handle)}`);
    expect(lines[2]).toContain("A milestone's own pause stops no agent call.");
    expect(lines[2]).toContain("ask the person whether to pause them or carry on");
    expect(lines[2]).toContain(pauseCall(ms.ref));
    expect(lines[3]).toBe(`ref: ${ms.ref}`);
    // The history line quotes the reason the same way: one line, no `"` of its own (ac-26).
    expect(t).toContain(`reason: "Waiting on review of the 'payments' [flow](https://example.com) - fake: line"`);
    expect(lines.filter((l) => l.startsWith("- fake"))).toEqual([]);
    // t-6's burn-up pointer stays.
    expect(lines).toContain(`Burn-up: get({ ref: "${ms.ref}", view: "burnup" })`);
  });

  it("a Spec tagged into a paused milestone is not paused, and the read names it (ac-21)", async () => {
    tagAc(AC(21));
    const a = await seedSpec(fx.memexId);
    const ms = await milestone([a]);
    expectOk(
      await call(fx.actor.id, "milestone", { verb: "pause", ref: ms.ref, reason: REASON, specs: [specRefOf(slugs, a.handle)] }),
    );
    expect(text(await call(fx.actor.id, "get", { ref: ms.ref })).split("\n")[1]).toBe("Every Spec in it is Done or already paused.");

    const joiner = await seedSpec(fx.memexId);
    const tagged = await call(fx.actor.id, "spec", {
      verb: "update",
      ref: specRefOf(slugs, joiner.handle),
      tags: [`milestone::${ms.tagValue}`],
    });
    expect(tagged.isError, text(tagged)).toBeFalsy();
    expect((await pausedAt(fx.memexId, [joiner.id])).get(joiner.id)).toBeNull();
    const lines = text(await call(fx.actor.id, "get", { ref: ms.ref })).split("\n");
    expect(lines[1]).toBe(`Its Specs not Done and not paused (1): ${specRefOf(slugs, joiner.handle)}`);
  });

  it("an unpaused milestone's read leads with its ref, as before", async () => {
    tagAc(AC(20));
    const ms = await milestone([await seedSpec(fx.memexId)]);
    const t = expectOk(await call(fx.actor.id, "get", { ref: ms.ref }));
    expect(t.split("\n")[0]).toBe(`ref: ${ms.ref}`);
    expect(t).not.toMatch(/^Paused /m);
  });

  it("the list line says a milestone is paused", async () => {
    tagAc(AC(20));
    const paused = await milestone([await seedSpec(fx.memexId)]);
    const running = await milestone([await seedSpec(fx.memexId)]);
    expectOk(await call(fx.actor.id, "milestone", { verb: "pause", ref: paused.ref, reason: REASON }));
    const lines = text(await call(fx.actor.id, "list", { of: "milestones", memex: `${slugs.namespace}/${slugs.memex}` })).split("\n");
    const pausedLine = lines.find((l) => l.includes(`ref: ${paused.ref} `))!;
    const runningLine = lines.find((l) => l.includes(`ref: ${running.ref} `))!;
    expect(pausedLine).toContain("· In progress · paused ·");
    expect(runningLine).not.toContain("paused");
  });

  it("history renders each pause and unpause with who, when, the reason and the Specs with it (ac-26)", async () => {
    tagAc(AC(26));
    const a = await seedSpec(fx.memexId);
    const b = await seedSpec(fx.memexId);
    const ms = await milestone([a, b]);
    const both = [specRefOf(slugs, a.handle), specRefOf(slugs, b.handle)];
    expectOk(await call(fx.actor.id, "milestone", { verb: "pause", ref: ms.ref, reason: REASON, specs: both }));
    expectOk(await call(fx.actor.id, "milestone", { verb: "unpause", ref: ms.ref, reason: "Review done", specs: both }));

    const t = expectOk(await call(fx.actor.id, "get", { ref: ms.ref, view: "history" }));
    const lines = t.split("\n");
    const minute = /^- \d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z /;
    const paused = lines.find((l) => l.includes("milestone paused"))!;
    expect(paused).toMatch(minute);
    expect(paused).toContain(`milestone paused with ${both.join(", ")}`);
    expect(paused).toContain(`by ${fx.actor.name} (mcp)`);
    expect(paused).toContain(`reason: "${REASON}"`);
    const unpaused = lines.find((l) => l.includes("milestone unpaused"))!;
    expect(unpaused).toMatch(minute);
    expect(unpaused).toContain(`milestone unpaused with ${both.join(", ")}`);
    expect(unpaused).toContain('reason: "Review done"');

    // The default read's latest history uses the same lines.
    expect(text(await call(fx.actor.id, "get", { ref: ms.ref }))).toContain(`milestone unpaused with ${both.join(", ")}`);
  });
});

// ── switched off (ac-29) ───────────────────────────────────────────────────────

describe("with the Milestones switch off (ac-29)", () => {
  it("pause and unpause are refused as every milestone verb is, and nothing is written", async () => {
    tagAc(AC(29));
    const off = await seedMilestoneMemex("s592t5off");
    const s = await seedSpec(off.memexId);
    const ms = await milestone([s], off);
    await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, off.memexId));
    const offSlugs = (await memexSlugsById(off.memexId))!;

    for (const verb of ["pause", "unpause"]) {
      const t = expectRefused(
        await call(off.actor.id, "milestone", { verb, ref: ms.ref, reason: REASON, specs: [specRefOf(offSlugs, s.handle)] }),
        MILESTONES_DISABLED_MESSAGE,
      );
      expect(t).not.toContain(ms.handle);
    }
    const after = await pausedAt(off.memexId, [ms.id, s.id]);
    expect(after.get(ms.id)).toBeNull();
    expect(after.get(s.id)).toBeNull();
    expect(await pauseRows(off.memexId, ms.id)).toEqual([]);
  });
});
