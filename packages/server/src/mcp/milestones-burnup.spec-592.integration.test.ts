// spec-592 t-6 (dec-4; ac-14, ac-22, ac-29) — get({ ref: 'ms-N', view: 'burnup' }) over MCP.
//
// What this file proves, through the registered `get` tool against a real Postgres:
//   - the view returns the header (original plan, scope now, Reached Verify, Done, days to
//     target, active and paused days), the change points with the Spec and the reason behind
//     each, the pauses, and each Spec's phase timeline with its days in each phase — refs
//     only, no UUID (std-10);
//   - it is a view on the existing `get` tool (no tool added, std-54), and the default
//     milestone read gains only a pointer line to it, on a started milestone;
//   - it pages under the response budget: a milestone too big for one response reads in
//     pages, each under the budget, with a Next pointer, every line exactly once;
//   - `page` is still refused on views that do not page; a milestone in Plan is refused
//     with the service's sentence; with the Milestones switch off the ref reads as absent
//     (ac-29).
//
// Rows are inserted directly where the series needs a past (std-37: a Memex per file).
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { boardSeedKey, toolManifest } from "@memex/shared";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import { RESPONSE_BUDGET_CHARS } from "./response-budget.js";
import { db, runWithMemexId } from "../db/connection.js";
import { documents, memexes, milestoneEvents, milestones, type MilestoneEventKind } from "../db/schema.js";
import { createMilestone, startMilestone } from "../services/milestones/index.js";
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
const DAY = 86_400_000;

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

function registry(userId: string): Registry {
  return (createMcpServer(userId) as unknown as { _registeredTools: Registry })._registeredTools;
}
async function call(userId: string, tool: string, args: Record<string, unknown>): Promise<ToolResult> {
  return registry(userId)[tool]!.handler(args, {} as unknown);
}
const text = (r: ToolResult) => r.content.map((c) => c.text).join("\n");

let fx: MilestoneFixtureMemex;
let slugs: { namespace: string; memex: string };
let seq = 0;

beforeAll(async () => {
  fx = await seedMilestoneMemex("s592bmcp");
  slugs = (await memexSlugsById(fx.memexId))!;
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

const ctx = () => ({ actorUserId: fx.actor.id, channel: "rest_ui" as const });
const msRef = (handle: string) => `${slugs.namespace}/${slugs.memex}/milestones/${handle}`;
const specRef = (handle: string) => `${slugs.namespace}/${slugs.memex}/specs/${handle}`;

/** A milestone with `specs` as members; started `daysAgo` days ago unless `start` is false. */
async function milestone(specs: FixtureSpec[], opts: { start?: boolean; daysAgo?: number } = {}) {
  seq += 1;
  const ms = await createMilestone(ctx(), fx.memexId, {
    title: `Burn-up over MCP ${seq}`,
    ownerUserId: fx.actor.id,
    targetDate: "2099-12-31",
    tag: { kind: "new", value: `burnup-mcp-${Date.now().toString(36)}-${seq}` },
  });
  await linkTag(fx.memexId, ms.tag.id, specs.map((s) => s.id));
  if (opts.start !== false) {
    await startMilestone(ctx(), fx.memexId, ms.handle);
    const startedAt = new Date(Date.now() - (opts.daysAgo ?? 0) * DAY);
    await runWithMemexId(fx.memexId, () =>
      db.update(milestones).set({ startedAt }).where(and(eq(milestones.memexId, fx.memexId), eq(milestones.documentId, ms.id))),
    );
  }
  return { id: ms.id, handle: ms.handle, ref: msRef(ms.handle) };
}

async function events(
  ms: { id: string; handle: string },
  rows: Array<{ kind: MilestoneEventKind; daysAgo: number; spec?: FixtureSpec; from?: unknown; to?: unknown; reason?: string }>,
): Promise<void> {
  await runWithMemexId(fx.memexId, () =>
    db.insert(milestoneEvents).values(
      rows.map((r) => ({
        memexId: fx.memexId,
        milestoneId: ms.id,
        milestoneHandle: ms.handle,
        kind: r.kind,
        specId: r.spec?.id ?? null,
        specHandle: r.spec?.handle ?? null,
        fromValue: r.from ?? null,
        toValue: r.to ?? null,
        reason: r.reason ?? null,
        actorUserId: fx.actor.id,
        actorName: fx.actor.name,
        channel: "mcp",
        createdAt: new Date(Date.now() - r.daysAgo * DAY),
      })),
    ),
  );
}

describe("spec-592 t-6: get(view: 'burnup') over MCP", () => {
  it("renders the header, the change points with Specs and reasons, the pauses and each Spec's days per phase", async () => {
    tagAc(AC(14));
    tagAc(AC(22));
    const a = await seedSpec(fx.memexId, { status: "verify" });
    const b = await seedSpec(fx.memexId, { status: "build" });
    const ms = await milestone([a, b], { daysAgo: 6 });
    const joiner = await seedSpec(fx.memexId, { status: "build" });
    await linkTag(fx.memexId, (await tagOf(ms.id))!, [joiner.id]);
    await events(ms, [
      { kind: "spec_joined", daysAgo: 4, spec: joiner, reason: "Needed for the launch" },
      { kind: "paused", daysAgo: 3.5, reason: "Waiting on review" },
      { kind: "unpaused", daysAgo: 2.5, reason: "Review done" },
      { kind: "spec_phase_changed", daysAgo: 2, spec: a, from: { phase: "build" }, to: { phase: "verify" } },
      { kind: "spec_left", daysAgo: 1, spec: b, reason: "Moved to the next milestone" },
    ]);

    const r = await call(fx.actor.id, "get", { ref: ms.ref, view: "burnup" });
    const t = text(r);
    expect(r.isError, t).toBeFalsy();
    expect(t).not.toMatch(UUID_RE);
    const lines = t.split("\n");
    expect(lines[0]).toBe(`ref: ${ms.ref}`);
    expect(t).toContain("Original plan: 2 Specs at Start");
    expect(t).toContain("Now: 2 Specs in scope · 1 reached Verify · 0 Done");
    expect(t).toMatch(/Target: 2099-12-31 · \d+ days to target/);
    expect(t).toMatch(/Time: 6 days elapsed · 5 active · paused 1 day/);
    const joined = lines.find((l) => l.includes(specRef(joiner.handle)) && l.includes("joined"));
    expect(joined, t).toContain('reason: "Needed for the launch"');
    expect(joined).toContain(`by ${fx.actor.name}`);
    const left = lines.find((l) => l.includes(specRef(b.handle)) && l.includes(" left"));
    expect(left, t).toContain('reason: "Moved to the next milestone"');
    expect(lines.find((l) => l.includes(specRef(a.handle)) && l.includes("Build → Verify"))).toBeDefined();
    expect(t).toMatch(/scope 3 \(\+1\)/);
    expect(t).toMatch(/scope 2 \(−1\)/);
    expect(t).toContain("Pauses (1):");
    expect(lines.find((l) => l.includes('paused by') && l.includes('"Waiting on review"'))).toContain('unpaused by');
    expect(t).toContain("Spec timelines");
    const timeline = lines.find((l) => l.startsWith(`- ref: ${specRef(a.handle)} `));
    expect(timeline, t).toMatch(/Build 4(\.0)? days → Verify 2(\.0)? days \(now\)/);
    expect(lines.find((l) => l.startsWith(`- ref: ${specRef(b.handle)} `))).toContain("left the milestone");
  });

  it("a Done milestone's series ends at its Done day, and its header says when it was Done", async () => {
    tagAc(AC(14));
    const ms = await milestone([await seedSpec(fx.memexId)], { daysAgo: 6 });
    const doneAt = new Date(Date.now() - 2 * DAY);
    await runWithMemexId(fx.memexId, () =>
      db
        .update(milestones)
        .set({ stage: "done", doneAt, doneRecord: {} })
        .where(and(eq(milestones.memexId, fx.memexId), eq(milestones.documentId, ms.id))),
    );
    const t = text(await call(fx.actor.id, "get", { ref: ms.ref, view: "burnup" }));
    const day = doneAt.toISOString().slice(0, 10);
    const start = new Date(Date.now() - 6 * DAY).toISOString().slice(0, 10);
    expect(t).toContain(`Series: one point a day, ${start} → ${day}; the axis runs to ${day}.`);
    expect(t).toContain(`Done ${day} · target 2099-12-31`);
  });

  it("is a view on the existing get tool, and the default read carries only a pointer line to it", async () => {
    tagAc(AC(14));
    const get = toolManifest.find((e) => e.name === "get")!;
    expect(Object.keys(get.verbs)).toContain("burnup");
    expect(Object.keys(registry(fx.actor.id)).filter((n) => /burn/i.test(n))).toEqual([]);

    const started = await milestone([await seedSpec(fx.memexId)]);
    const read = text(await call(fx.actor.id, "get", { ref: started.ref }));
    const pointers = read.split("\n").filter((l) => l.includes('view: "burnup"'));
    expect(pointers).toEqual([`Burn-up: get({ ref: "${started.ref}", view: "burnup" })`]);

    const plan = await milestone([await seedSpec(fx.memexId)], { start: false });
    expect(text(await call(fx.actor.id, "get", { ref: plan.ref }))).not.toContain(`view: "burnup"`);
  });

  it("pages under the response budget, each line once, with a Next pointer", async () => {
    tagAc(AC(14));
    tagAc(AC(22));
    const specs = await manySpecs(420);
    const ms = await milestone(specs, { daysAgo: 3 });
    const first = text(await call(fx.actor.id, "get", { ref: ms.ref, view: "burnup" }));
    expect(first.length).toBeLessThan(RESPONSE_BUDGET_CHARS);
    const pageCount = Number(/page 1 of (\d+)/.exec(first)?.[1]);
    expect(pageCount).toBeGreaterThan(1);
    expect(first).toContain(`Next: get({ ref: "${ms.ref}", view: "burnup", page: 2 })`);

    const timelines: string[] = [];
    for (let page = 1; page <= pageCount; page += 1) {
      const t = page === 1 ? first : text(await call(fx.actor.id, "get", { ref: ms.ref, view: "burnup", page }));
      expect(t.length).toBeLessThan(RESPONSE_BUDGET_CHARS);
      expect(t).toContain("Now: 420 Specs in scope");
      expect(t.includes("Next:")).toBe(page < pageCount);
      timelines.push(...t.split("\n").filter((l) => l.startsWith("- ref: ") && l.includes("/specs/")));
    }
    expect(timelines).toHaveLength(420);
    expect(new Set(timelines).size).toBe(420);

    const past = text(await call(fx.actor.id, "get", { ref: ms.ref, view: "burnup", page: pageCount + 1 }));
    expect(past).toContain("No lines on this page.");
  });

  it("refuses `page` on views that do not page, and a milestone in Plan with the service's sentence", async () => {
    tagAc(AC(14));
    const plan = await milestone([await seedSpec(fx.memexId)], { start: false });
    const paged = await call(fx.actor.id, "get", { ref: plan.ref, page: 2 });
    expect(paged.isError).toBe(true);
    expect(text(paged)).toMatch(/only the history and burnup views page/);
    const r = await call(fx.actor.id, "get", { ref: plan.ref, view: "burnup" });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain(`${plan.handle} has not started: its burn-up begins when it starts.`);
  });

  it("with the Milestones switch off the view reads the ref as absent (ac-29)", async () => {
    tagAc(AC(29));
    const ms = await milestone([await seedSpec(fx.memexId)]);
    await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, fx.memexId));
    try {
      const r = await call(fx.actor.id, "get", { ref: ms.ref, view: "burnup" });
      expect(r.isError).toBe(true);
      expect(text(r)).toMatch(/not found/i);
      expect(text(r)).not.toMatch(/burn-?up of/i);
    } finally {
      // std-37 cl-5: restore what the test changed.
      await db.update(memexes).set({ milestonesEnabled: true }).where(eq(memexes.id, fx.memexId));
    }
  });
});

// ── fixtures local to this file (raw inserts stay in the test file, per the mutate-coverage scan) ──

async function tagOf(milestoneId: string): Promise<string | undefined> {
  const [row] = await runWithMemexId(fx.memexId, () =>
    db.select({ tagId: milestones.tagId }).from(milestones).where(eq(milestones.documentId, milestoneId)),
  );
  return row?.tagId;
}

/** `n` Specs on the board in one insert, each with a long title so the view must page. */
async function manySpecs(n: number): Promise<FixtureSpec[]> {
  const base = 100_000 + seq * 1_000;
  return runWithMemexId(fx.memexId, () =>
    db
      .insert(documents)
      .values(
        Array.from({ length: n }, (_, i) => ({
          memexId: fx.memexId,
          handle: `spec-${base + i}`,
          title: `Burn-up paging fixture ${i} ${"x".repeat(140)}`,
          docType: "spec" as const,
          status: "build",
          boardKey: boardSeedKey(base + i),
        })),
      )
      .returning({ id: documents.id, handle: documents.handle }),
  );
}
