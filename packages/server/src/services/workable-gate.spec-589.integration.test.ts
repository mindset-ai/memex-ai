// spec-589 t-4 (dec-1) — the workable gate, end to end through the tool seam.
//
// Every case drives a REAL tool through `runToolWithSpecTraffic` on both agent
// surfaces [per std-38]: the MCP registry (createMcpServer → membership + write gate
// → the seam) and the in-app agent (executeServerTool → the seam). Nothing is
// stubbed: the gate reads the resolved Spec row, t-1's journal and t-2's stop text.
//
// What is pinned:
//   - ac-7: each call that does work on a paused Spec — task create / update / delete,
//     the QA report, a forward move into build / verify / done — is stopped. It writes
//     nothing (no row changes, no checkout stamp) and returns the pause (who, when,
//     why) with both ways on: unpause and proceed.
//   - ac-4 (scope): reading and thinking carry on. Title and tag edits, backward moves,
//     sections, decisions, ACs, comments, reads, assess_spec, ground_spec and the three
//     pause verbs themselves all run on a paused Spec.
//   - ac-8: after proceed, that person's calls go through; a colleague is still
//     stopped; a re-pause stops the first person again.
//   - ac-9: the gate answers with a list of reasons, each carrying its own stop text and
//     whether this caller overrode it (spec-463 adds `blocked_by` as a second entry); and
//     one gated call on an UNPAUSED Spec costs exactly what it cost before the gate
//     existed — the query count is pinned, measured on the integration branch without
//     the gate (17c1a1f3). REST never consulting it is pinned in
//     routes/workable-gate.rest.spec-589.integration.test.ts.
//
// std-37: a fresh Memex per file (real org memberships via the milestone fixtures), a
// fresh Spec per case, cleanup in afterAll. TAGGED with tagAc → emits to the PROD memex.

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { and, asc, desc, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { WORKABLE_STOP_PROSE } from "@memex/shared";
import { db, sqlClient } from "../db/connection.js";
import { docSections, documents, specLifecycleEvents, tasks } from "../db/schema.js";
import { createMcpServer } from "../mcp/tools.js";
import { memexSlugsById } from "../mcp/refs.js";
import { executeServerTool } from "../agent/tools.js";
import { createTask } from "./tasks.js";
import { addSection } from "./sections.js";
import { pauseSpec, proceedPausedSpec } from "./spec-pause.js";
import { resolveRef as resolveCanonicalRef } from "./resolver.js";
import { parseRef } from "./refs.js";
import { enforceWorkableGate } from "./workable-gate.js";
import { ValidationError } from "../types/errors.js";
import type { ToolCtx } from "../agent/handlers/tool-contract.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  seedSpec,
  type MilestoneFixtureMemex,
} from "./milestones/__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-589/acs/ac-${n}`;
const REASON = "Parked until the API review lands";

let fx: MilestoneFixtureMemex;
let slugs: { namespace: string; memex: string };

beforeAll(async () => {
  fx = await seedMilestoneMemex("s589t4");
  slugs = (await memexSlugsById(fx.memexId))!;
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ── The two agent surfaces, one shape ───────────────────────────────────────────

interface Outcome {
  ok: boolean;
  text: string;
}

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}

type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

type Surface = (userId: string, tool: string, args: Record<string, unknown>) => Promise<Outcome>;

const SURFACES: ReadonlyArray<readonly [string, Surface]> = [
  [
    "mcp",
    async (userId, tool, args) => {
      const registry = (createMcpServer(userId) as unknown as { _registeredTools: Registry })._registeredTools;
      const result = await registry[tool]!.handler(args, {} as unknown);
      return { ok: !result.isError, text: result.content.map((c) => c.text).join("\n") };
    },
  ],
  [
    "in_app_agent",
    async (userId, tool, args) => {
      try {
        return { ok: true, text: await executeServerTool(fx.memexId, tool, args, userId) };
      } catch (err) {
        return { ok: false, text: err instanceof Error ? err.message : String(err) };
      }
    },
  ],
];

// ── Fixtures ────────────────────────────────────────────────────────────────────

interface Spec {
  id: string;
  ref: string;
}

async function newSpec(status = "build"): Promise<Spec> {
  const s = await seedSpec(fx.memexId, { status });
  return { id: s.id, ref: `${slugs.namespace}/${slugs.memex}/specs/${s.handle}` };
}

async function seedTaskRef(spec: Spec): Promise<string> {
  const t = await createTask(fx.memexId, spec.id, "Seeded task", "Seeded through the service, seam-exempt.");
  return `${spec.ref}/tasks/t-${t.seq}`;
}

async function pause(spec: Spec, reason = REASON): Promise<void> {
  await pauseSpec(fx.memexId, spec.id, reason, { actorUserId: fx.member.id, channel: "rest_ui" });
}

/** The stop text the gate must return, built from the journal the pause wrote. */
async function expectedStop(spec: Spec): Promise<string> {
  const [paused] = await db
    .select()
    .from(specLifecycleEvents)
    .where(and(eq(specLifecycleEvents.briefId, spec.id), eq(specLifecycleEvents.kind, "paused")))
    .orderBy(desc(specLifecycleEvents.createdAt))
    .limit(1);
  return WORKABLE_STOP_PROSE.paused({ by: paused!.actorName, at: paused!.createdAt, reason: paused!.reason, ref: spec.ref });
}

/** Everything a stopped call could have written: the Spec row (checkout columns
 *  included), its tasks and its sections (the QA report is a section). */
async function snapshot(docId: string) {
  const [doc] = await db.select().from(documents).where(eq(documents.id, docId));
  const taskRows = await db.select().from(tasks).where(eq(tasks.docId, docId)).orderBy(asc(tasks.seq));
  const sectionRows = await db.select().from(docSections).where(eq(docSections.docId, docId)).orderBy(asc(docSections.seq));
  return { doc, tasks: taskRows, sections: sectionRows };
}

// ── The calls that do work (dec-1) ──────────────────────────────────────────────

interface WorkCall {
  name: string;
  /** The phase the Spec sits in when the call is made. */
  status: string;
  build: (spec: Spec) => Promise<readonly [string, Record<string, unknown>]>;
}

const WORK_CALLS: readonly WorkCall[] = [
  {
    name: "task:create",
    status: "build",
    build: async (s) => ["task", { verb: "create", ref: s.ref, title: "Wire the thing", description: "Do it." }],
  },
  {
    name: "task:update (start)",
    status: "build",
    build: async (s) => ["task", { verb: "update", ref: await seedTaskRef(s), status: "in_progress" }],
  },
  {
    name: "task:update (complete)",
    status: "build",
    build: async (s) => ["task", { verb: "update", ref: await seedTaskRef(s), status: "complete" }],
  },
  {
    name: "task_delete:delete",
    status: "build",
    build: async (s) => ["task_delete", { ref: await seedTaskRef(s) }],
  },
  {
    name: "write_qa_report",
    status: "build",
    build: async (s) => ["write_qa_report", { ref: s.ref, content: "What this session changed." }],
  },
  {
    name: "spec:update into build",
    status: "specify",
    build: async (s) => ["spec", { verb: "update", ref: s.ref, status: "build" }],
  },
  {
    name: "spec:update into verify",
    status: "build",
    build: async (s) => ["spec", { verb: "update", ref: s.ref, status: "verify" }],
  },
  {
    name: "spec:update into done",
    status: "verify",
    build: async (s) => ["spec", { verb: "update", ref: s.ref, status: "done" }],
  },
];

describe.each(SURFACES)("on a paused Spec, a call that does work stops and asks (%s)", (_surface, call) => {
  it.each(WORK_CALLS.map((c) => [c.name, c] as const))(
    "%s writes nothing, stamps no checkout, and offers unpause or proceed",
    async (_name, work) => {
      tagAc(AC(7));
      tagAc(AC(4));
      const spec = await newSpec(work.status);
      const [tool, args] = await work.build(spec);
      await pause(spec);
      const before = await snapshot(spec.id);
      expect(before.doc!.checkedOutAt).toBeNull();

      const out = await call(fx.actor.id, tool, args);

      expect(out.ok, out.text).toBe(false);
      const stop = await expectedStop(spec);
      expect(out.text).toContain(stop);
      // Who, when and why, and both ways on, each naming the Spec.
      expect(stop).toContain(REASON);
      expect(stop).toContain(`spec({ verb: "unpause", ref: "${spec.ref}", reason })`);
      expect(stop).toContain(`spec({ verb: "proceed", ref: "${spec.ref}", reason })`);
      // Nothing written: no row changed, no checkout stamped, no task, no QA report.
      expect(await snapshot(spec.id)).toEqual(before);
    },
  );

  it("a forward move on an UNPAUSED Spec still runs (the gate is the pause, not the move)", async () => {
    tagAc(AC(7));
    const spec = await newSpec("build");
    const out = await call(fx.actor.id, "spec", { verb: "update", ref: spec.ref, status: "verify" });
    expect(out.ok, out.text).toBe(true);
    expect((await snapshot(spec.id)).doc!.status).toBe("verify");
  });
});

// ── Everything else runs (dec-1: thinking is never frozen) ──────────────────────

interface OpenCall {
  name: string;
  /** ground_spec grounds over MCP only (spec-219 dec-3); the in-app agent cannot. */
  mcpOnly?: boolean;
  build: (spec: Spec) => Promise<readonly [string, Record<string, unknown>]>;
  /** What the call must have changed, read back after it ran. */
  check?: (spec: Spec) => Promise<void>;
}

const OPEN_CALLS: readonly OpenCall[] = [
  {
    name: "spec:update title",
    build: async (s) => ["spec", { verb: "update", ref: s.ref, title: "Retitled while paused" }],
    check: async (s) => expect((await snapshot(s.id)).doc!.title).toBe("Retitled while paused"),
  },
  {
    name: "spec:update tags",
    build: async (s) => ["spec", { verb: "update", ref: s.ref, tags: ["area::pause"] }],
  },
  {
    name: "spec:update backward",
    build: async (s) => ["spec", { verb: "update", ref: s.ref, status: "specify" }],
    check: async (s) => expect((await snapshot(s.id)).doc!.status).toBe("specify"),
  },
  {
    name: "spec:update to the phase it is already in",
    build: async (s) => ["spec", { verb: "update", ref: s.ref, status: "build" }],
  },
  {
    name: "section:add",
    build: async (s) => ["section", { verb: "add", ref: s.ref, sectionType: "notes", content: "Thinking it through." }],
  },
  {
    name: "decision:create",
    build: async (s) => ["decision", { verb: "create", ref: s.ref, title: "Which way while parked?" }],
  },
  {
    name: "ac:create",
    build: async (s) => ["ac", { verb: "create", ref: s.ref, kind: "scope", statement: "Done means the thing works." }],
  },
  {
    name: "comment:add",
    build: async (s) => {
      const section = await addSection(fx.memexId, s.id, "overview", "Why this Spec exists.");
      return ["comment", { verb: "add", ref: `${s.ref}/sections/s-${section.seq}`, content: "A question while parked?" }];
    },
  },
  { name: "get_doc", build: async (s) => ["get_doc", { ref: s.ref }] },
  { name: "assess_spec", build: async (s) => ["assess_spec", { ref: s.ref, mode: "phase", target: "verify" }] },
  {
    name: "ground_spec",
    mcpOnly: true,
    build: async (s) => ["ground_spec", { ref: s.ref, codebase_present: true }],
  },
  {
    name: "spec:pause (again)",
    build: async (s) => ["spec", { verb: "pause", ref: s.ref, reason: "Still parked" }],
  },
  {
    name: "spec:unpause",
    build: async (s) => ["spec", { verb: "unpause", ref: s.ref, reason: "Review landed" }],
    check: async (s) => expect((await snapshot(s.id)).doc!.pausedAt).toBeNull(),
  },
  {
    name: "spec:proceed",
    build: async (s) => ["spec", { verb: "proceed", ref: s.ref, reason: "Hot fix needs it" }],
  },
];

describe.each(SURFACES)("on a paused Spec, everything else runs unchanged (%s)", (surface, call) => {
  it.each(OPEN_CALLS.filter((c) => surface === "mcp" || !c.mcpOnly).map((c) => [c.name, c] as const))(
    "%s runs",
    async (_name, open) => {
      tagAc(AC(4));
      tagAc(AC(7));
      const spec = await newSpec("build");
      const [tool, args] = await open.build(spec);
      await pause(spec);

      const out = await call(fx.actor.id, tool, args);

      expect(out.ok, out.text).toBe(true);
      expect(out.text).not.toContain("Nothing was written.");
      await open.check?.(spec);
    },
  );
});

// ── proceed: per person, until the next pause (dec-1, c-6) ──────────────────────

describe.each(SURFACES)("proceed lets that person through until the Spec is paused again (%s)", (_surface, call) => {
  it("after proceed the same user passes, a colleague is still stopped, a re-pause stops the first again", async () => {
    tagAc(AC(8));
    tagAc(AC(7));
    const spec = await newSpec("build");
    await pause(spec);
    const create = (title: string) => ({ verb: "create", ref: spec.ref, title, description: "Work." });

    // Stopped first.
    expect((await call(fx.actor.id, "task", create("Before proceed"))).ok).toBe(false);

    // The proceed verb itself is never stopped, and it goes through the same seam.
    const proceeded = await call(fx.actor.id, "spec", { verb: "proceed", ref: spec.ref, reason: "Hot fix needs it" });
    expect(proceeded.ok, proceeded.text).toBe(true);

    // The same person now passes: the task is written.
    const passed = await call(fx.actor.id, "task", create("After proceed"));
    expect(passed.ok, passed.text).toBe(true);
    expect((await snapshot(spec.id)).tasks.map((t) => t.title)).toEqual(["After proceed"]);

    // A colleague who has not proceeded is still stopped, and writes nothing.
    const before = await snapshot(spec.id);
    const colleague = await call(fx.member.id, "task", create("Colleague"));
    expect(colleague.ok).toBe(false);
    expect(colleague.text).toContain(await expectedStop(spec));
    expect(await snapshot(spec.id)).toEqual(before);

    // A fresh pause asks again, the first person included, with the NEW reason.
    await pause(spec, "Parked again for the security review");
    const again = await call(fx.actor.id, "task", create("After re-pause"));
    expect(again.ok).toBe(false);
    const stop = await expectedStop(spec);
    expect(stop).toContain("Parked again for the security review");
    expect(again.text).toContain(stop);
    expect((await snapshot(spec.id)).tasks.map((t) => t.title)).toEqual(["After proceed"]);
  });

  it("an override made on another surface (the web app) counts for that person's agents", async () => {
    tagAc(AC(8));
    const spec = await newSpec("build");
    await pause(spec);
    await proceedPausedSpec(fx.memexId, spec.id, "Carrying on from the board", {
      actorUserId: fx.actor.id,
      channel: "rest_ui",
    });
    const out = await call(fx.actor.id, "write_qa_report", { ref: spec.ref, content: "Report while proceeding." });
    expect(out.ok, out.text).toBe(true);
  });
});

// ── Cost: zero extra queries on an unpaused Spec (c-7, std-39) ───────────────────
//
// Counted at the driver: every statement or transaction the pooled client is asked
// for. `unsafe` is one statement outside a tenant context; `begin` is one tenant-scoped
// statement (the RLS proxy wraps each in a micro-transaction) or one explicit
// transaction. Pinned, not bounded: the number is what this call cost on the
// integration branch BEFORE the gate existed (17c1a1f3, measured with this test), so
// the gate is proven to add nothing — and whoever adds a query here has to justify it.

const QUERIES_PER_UNPAUSED_TASK_UPDATE = 60;

describe("one gated call on an unpaused Spec costs no extra query (ac-9)", () => {
  it("task:update in build, over the in-app agent, issues exactly what it issued before the gate", async () => {
    tagAc(AC(9));
    const counts: number[] = [];
    for (let i = 0; i < 2; i += 1) {
      const spec = await newSpec("build");
      const taskRef = await seedTaskRef(spec);
      const unsafeSpy = vi.spyOn(sqlClient, "unsafe");
      const beginSpy = vi.spyOn(sqlClient, "begin");
      try {
        const out = await executeServerTool(
          fx.memexId,
          "task",
          { verb: "update", ref: taskRef, status: "in_progress" },
          fx.actor.id,
        );
        expect(out).toContain("t-");
        counts.push(unsafeSpy.mock.calls.length + beginSpy.mock.calls.length);
      } finally {
        unsafeSpy.mockRestore();
        beginSpy.mockRestore();
      }
    }
    // Deterministic run to run, so the pin means something.
    expect(counts[0]).toBe(counts[1]);
    expect(counts[0]).toBe(QUERIES_PER_UNPAUSED_TASK_UPDATE);
  });
});

// ── The reasons list, through the gate's own interface (ac-9) ───────────────────
//
// A ctx over the real resolver, the shape both surfaces hand the seam, with the number
// of resolves counted so "a read resolves nothing here" is observable.

function resolverCtx(userId: string): { ctx: ToolCtx; resolves: () => number } {
  let count = 0;
  const ctx = {
    userId,
    resolveRef: async (ref: string) => {
      count += 1;
      const parsed = parseRef(ref);
      if (!parsed.ok) throw new ValidationError(`Invalid ref "${ref}"`);
      const result = await resolveCanonicalRef(parsed.ref);
      if (!("entity" in result)) throw new ValidationError(`Ref "${ref}" did not resolve`);
      const doc = "doc" in result.entity ? result.entity.doc : result.entity.row;
      return { entity: result.entity, memexId: doc.memexId, doc, slugs };
    },
  } as unknown as ToolCtx;
  return { ctx, resolves: () => count };
}

describe("enforceWorkableGate answers with a list of reasons (ac-9)", () => {
  const work = (ref: string) => ({ verb: "create", ref, title: "Work", description: "Work." });

  it("is empty on a Spec that can be worked on", async () => {
    tagAc(AC(9));
    const spec = await newSpec("build");
    const { ctx } = resolverCtx(fx.actor.id);
    expect(await enforceWorkableGate("task", work(spec.ref), ctx)).toEqual([]);
  });

  it("names the pause, its stop text and the caller's override once that caller has proceeded", async () => {
    tagAc(AC(9));
    tagAc(AC(8));
    const spec = await newSpec("build");
    await pause(spec);
    await proceedPausedSpec(fx.memexId, spec.id, "Hot fix", { actorUserId: fx.actor.id, channel: "mcp" });
    const { ctx } = resolverCtx(fx.actor.id);
    expect(await enforceWorkableGate("task", work(spec.ref), ctx)).toEqual([
      { kind: "paused", overridden: true, stopText: await expectedStop(spec) },
    ]);
  });

  it("throws the stop text of a reason the caller has not overridden", async () => {
    tagAc(AC(9));
    tagAc(AC(7));
    const spec = await newSpec("build");
    await pause(spec);
    const { ctx } = resolverCtx(fx.actor.id);
    const stopped = enforceWorkableGate("task", work(spec.ref), ctx);
    await expect(stopped).rejects.toBeInstanceOf(ValidationError);
    await expect(stopped).rejects.toThrow(await expectedStop(spec));
  });

  it("resolves nothing for a call that does no work, paused or not", async () => {
    tagAc(AC(9));
    tagAc(AC(4));
    const spec = await newSpec("build");
    await pause(spec);
    const { ctx, resolves } = resolverCtx(fx.actor.id);
    for (const [tool, args] of [
      ["decision", { verb: "create", ref: spec.ref, title: "Still thinking" }],
      ["get_doc", { ref: spec.ref }],
      ["spec", { verb: "update", ref: spec.ref, title: "Renamed" }],
      ["spec", { verb: "proceed", ref: spec.ref, reason: "Carry on" }],
    ] as const) {
      expect(await enforceWorkableGate(tool, { ...args }, ctx)).toEqual([]);
    }
    expect(resolves()).toBe(0);
  });

  it("a set flag with no pause on the record still stops, from when the pause began", async () => {
    tagAc(AC(9));
    const spec = await newSpec("build");
    const pausedAt = new Date("2026-10-01T09:00:00Z");
    await db.update(documents).set({ pausedAt }).where(eq(documents.id, spec.id));
    const { ctx } = resolverCtx(fx.actor.id);
    await expect(enforceWorkableGate("task", work(spec.ref), ctx)).rejects.toThrow(
      WORKABLE_STOP_PROSE.paused({ by: null, at: pausedAt, reason: "", ref: spec.ref }),
    );
  });
});
