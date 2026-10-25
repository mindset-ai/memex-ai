// spec-593 t-4 (dec-5; ac-21) — the `spec update` hint. After its tag writes commit, the
// handler reads pending-reasons for THIS Spec (under the read's own runWithMemexId, outside
// the tag write's transaction) and adds one line per In progress / Sign off milestone where
// the Spec now has a change needing a reason. None for Plan or Done, none with Milestones
// off. Advisory (std-53): when the read throws, the response is byte-identical to the one
// without the hint and the error OBJECT is logged (std-14). services/tags.ts gains no call
// into the milestone module (std-55 cl-3), pinned by a source scan.
//
// Driven through createMcpServer's registered `spec` handler: the real MCP surface.
//
// TAGGED with tagAc → emits to the PROD memex.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import type { DoneRecord } from "@memex/shared";
import { db } from "../db/connection.js";
import { memexes, milestones } from "../db/schema.js";
import { createMcpServer, resolveRefForUser } from "./tools.js";
import { toolSpecs, type ToolCtx } from "../agent/tool-specs.js";
import { memexSlugsById } from "./refs.js";
import type { RequestCtx } from "../services/mutate.js";
import { changeMilestoneStage, createMilestone, startMilestone } from "../services/milestones/index.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  type FixtureSpec,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";

// The hint's read, made to throw on demand; otherwise the real one runs.
const failRead = vi.hoisted(() => ({ error: null as Error | null }));
vi.mock("../services/milestones/pending-reasons.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../services/milestones/pending-reasons.js")>();
  return {
    ...real,
    readPendingForSpec: async (...args: Parameters<typeof real.readPendingForSpec>) => {
      if (failRead.error) throw failRead.error;
      return real.readPendingForSpec(...args);
    },
  };
});

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-593/acs/ac-${n}`;

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

async function call(userId: string, tool: string, args: Record<string, unknown>): Promise<ToolResult> {
  const registry = (createMcpServer(userId) as unknown as { _registeredTools: Registry })._registeredTools;
  return registry[tool].handler(args, {} as unknown);
}

/** The handler's own response: the text before the platform footer the MCP surface appends. */
function ok(r: ToolResult): string {
  const t = r.content.map((c) => c.text).join("\n");
  expect(r.isError, t).toBeFalsy();
  return t.split("\n\n##### MEMEX FOOTER")[0];
}

type Slugs = { namespace: string; memex: string };

let fx: MilestoneFixtureMemex;
let off: MilestoneFixtureMemex;
let slugs: Slugs;
let offSlugs: Slugs;
let seq = 0;

interface Ms {
  id: string;
  handle: string;
  tagString: string;
}

async function milestone(
  memex: MilestoneFixtureMemex,
  members: readonly FixtureSpec[],
  opts: { start?: boolean } = {},
): Promise<Ms> {
  const ctx: RequestCtx = { actorUserId: memex.actor.id, channel: "rest_ui" };
  seq += 1;
  const ms = await createMilestone(ctx, memex.memexId, {
    title: `Hinted ${seq}`,
    ownerUserId: memex.actor.id,
    targetDate: "2027-03-01",
    tag: { kind: "new", value: `hinted-${seq}-${Date.now().toString(36)}` },
  });
  await linkTag(memex.memexId, ms.tag.id, members.map((s) => s.id));
  if (opts.start !== false) await startMilestone(ctx, memex.memexId, ms.handle);
  return { id: ms.id, handle: ms.handle, tagString: `${ms.tag.scope}::${ms.tag.value}` };
}

const specRef = (s: Slugs, spec: FixtureSpec) => `${s.namespace}/${s.memex}/specs/${spec.handle}`;
const msRef = (s: Slugs, ms: Ms) => `${s.namespace}/${s.memex}/milestones/${ms.handle}`;

/** The response `spec update` gave before this Spec: the outcome line alone. */
const plainUntag = (s: Slugs, spec: FixtureSpec, ms: Ms) => `ref: ${specRef(s, spec)} updated. (removed ${ms.tagString})`;

const leftLine = (s: Slugs, spec: FixtureSpec, ms: Ms) =>
  `${spec.handle} left ${ms.handle} after Start. Give a reason with ` +
  `\`milestone(verb: 'reason', ref: '${msRef(s, ms)}', spec: '${spec.handle}', reason)\`.`;

const untag = (memex: MilestoneFixtureMemex, s: Slugs, spec: FixtureSpec, ms: Ms) =>
  call(memex.actor.id, "spec", { verb: "update", ref: specRef(s, spec), removeTags: [ms.tagString] });

/** Puts `ms` in Done directly: only the stage matters here (fixture write). */
async function markDoneDirectly(ms: Ms) {
  const doneAt = new Date();
  const record: DoneRecord = {
    doneAt: doneAt.toISOString(),
    originalPlan: { targetDate: "2027-03-01", specs: [], acs: [] },
    delivered: [],
    doneBeforeStart: [],
    wontDo: [],
    moved: [],
    removed: [],
    archivedElsewhere: [],
    issues: { settled: [], open: [] },
    acs: [],
    owner: fx.actor.name,
    assignees: [],
    targetDate: "2027-03-01",
    time: { elapsedDays: 1, activeDays: 1, reopenCount: 0 },
  };
  await db.update(milestones).set({ stage: "done", doneAt, doneRecord: record }).where(eq(milestones.documentId, ms.id));
}

beforeAll(async () => {
  fx = await seedMilestoneMemex("s593t4h");
  off = await seedMilestoneMemex("s593t4h-off");
  slugs = (await memexSlugsById(fx.memexId))!;
  offSlugs = (await memexSlugsById(off.memexId))!;
});

afterEach(() => {
  failRead.error = null;
  vi.restoreAllMocks();
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-593 ac-21: spec update names each milestone where the Spec's change needs a reason", () => {
  it("an untag after Start on an In progress milestone adds the one line", async () => {
    tagAc(AC(21));
    const leaver = await seedSpec(fx.memexId);
    const ms = await milestone(fx, [leaver, await seedSpec(fx.memexId)]);
    const t = ok(await untag(fx, slugs, leaver, ms));
    expect(t).toBe(`${plainUntag(slugs, leaver, ms)}\n\n${leftLine(slugs, leaver, ms)}`);
  });

  it("at Sign off too", async () => {
    tagAc(AC(21));
    const leaver = await seedSpec(fx.memexId);
    const ms = await milestone(fx, [leaver, await seedSpec(fx.memexId)]);
    await changeMilestoneStage({ actorUserId: fx.actor.id, channel: "rest_ui" }, fx.memexId, ms.handle, "sign_off");
    expect(ok(await untag(fx, slugs, leaver, ms))).toContain(leftLine(slugs, leaver, ms));
  });

  it("a move names the milestone it left only; a join after Start reads as joined", async () => {
    tagAc(AC(21));
    const mover = await seedSpec(fx.memexId);
    const from = await milestone(fx, [mover, await seedSpec(fx.memexId)]);
    const to = await milestone(fx, [await seedSpec(fx.memexId)]);
    const moved = ok(await call(fx.actor.id, "spec", { verb: "update", ref: specRef(slugs, mover), tags: [to.tagString] }));
    expect(moved).toContain(leftLine(slugs, mover, from));
    expect(moved).not.toContain(`${to.handle} after Start`);

    const joiner = await seedSpec(fx.memexId);
    const joined = ok(await call(fx.actor.id, "spec", { verb: "update", ref: specRef(slugs, joiner), tags: [to.tagString] }));
    expect(joined).toContain(
      `${joiner.handle} joined ${to.handle} after Start. Give a reason with ` +
        `\`milestone(verb: 'reason', ref: '${msRef(slugs, to)}', spec: '${joiner.handle}', reason)\`.`,
    );
  });

  it("no line for a Plan milestone, a Done one, or with Milestones off: the response is the outcome line alone", async () => {
    tagAc(AC(21));
    const inPlan = await seedSpec(fx.memexId);
    const plan = await milestone(fx, [inPlan, await seedSpec(fx.memexId)], { start: false });
    expect(ok(await untag(fx, slugs, inPlan, plan))).toBe(plainUntag(slugs, inPlan, plan));

    // Done: the change is made while In progress, then the milestone is Done.
    const inDone = await seedSpec(fx.memexId);
    const done = await milestone(fx, [inDone, await seedSpec(fx.memexId)]);
    await markDoneDirectly(done);
    expect(ok(await untag(fx, slugs, inDone, done))).toBe(plainUntag(slugs, inDone, done));

    const inOff = await seedSpec(off.memexId);
    const offMs = await milestone(off, [inOff, await seedSpec(off.memexId)]);
    await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, off.memexId));
    expect(ok(await untag(off, offSlugs, inOff, offMs))).toBe(plainUntag(offSlugs, inOff, offMs));
  });

  it("when the read throws, the response is byte-identical to the one without a hint and the error object is logged", async () => {
    tagAc(AC(21));
    const leaver = await seedSpec(fx.memexId);
    const ms = await milestone(fx, [leaver, await seedSpec(fx.memexId)]);
    const boom = new Error("pending-reasons read failed");
    failRead.error = boom;
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const t = ok(await untag(fx, slugs, leaver, ms));
    expect(t).toBe(plainUntag(slugs, leaver, ms));
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("the write STANDS"), boom);
  });

  it("the in-app agent gets no line: it has no milestone tool to answer with", async () => {
    tagAc(AC(21));
    const spec = toolSpecs.find((t) => t.name === "spec")!;
    const run = async (channel: ToolCtx["channel"]) => {
      const leaver = await seedSpec(fx.memexId);
      const ms = await milestone(fx, [leaver, await seedSpec(fx.memexId)]);
      const ctx = {
        userId: fx.actor.id,
        channel,
        resolveMemex: async () => fx.memexId,
        resolveMemexFromEntity: async () => fx.memexId,
        resolveRef: (ref: string) => resolveRefForUser(fx.actor.id, ref),
        workspaceUrl: async () => "",
        verbose: false,
      } as unknown as ToolCtx;
      const out = await spec.handler({ verb: "update", ref: specRef(slugs, leaver), removeTags: [ms.tagString] }, ctx);
      return { out: String(out), leaver, ms };
    };
    // The same handler on the MCP channel: the control.
    const mcp = await run("mcp");
    expect(mcp.out).toContain(leftLine(slugs, mcp.leaver, mcp.ms));
    const inApp = await run("in_app_agent");
    expect(inApp.out).toBe(plainUntag(slugs, inApp.leaver, inApp.ms));
  });

  it("the verbose shape carries the same line after the state", async () => {
    tagAc(AC(21));
    const leaver = await seedSpec(fx.memexId);
    const ms = await milestone(fx, [leaver, await seedSpec(fx.memexId)]);
    const t = ok(await call(fx.actor.id, "spec", { verb: "update", ref: specRef(slugs, leaver), removeTags: [ms.tagString], verbose: true }));
    expect(t).toContain(leftLine(slugs, leaver, ms));
  });
});

describe("spec-593 ac-21: services/tags.ts gains no call into the milestone module (std-55 cl-3)", () => {
  it("its only milestone import is tag-binding's three calls (plus their types)", () => {
    tagAc(AC(21));
    const here = dirname(fileURLToPath(import.meta.url));
    const src = readFileSync(resolve(here, "../services/tags.ts"), "utf8");
    // Every module specifier, whatever the form: import/export … from, a side-effect
    // import, a dynamic import(), a require(); either quote.
    const forms = [
      /\bfrom\s*["']([^"']+)["']/g,
      /\bimport\s*["']([^"']+)["']/g,
      /\bimport\s*\(\s*["']([^"']+)["']/g,
      /\brequire\s*\(\s*["']([^"']+)["']/g,
    ];
    const specifiers = forms.flatMap((re) => [...src.matchAll(re)].map((m) => m[1]));
    expect(specifiers.filter((m) => m.includes("milestones"))).toEqual(["./milestones/tag-binding.js"]);
    // …and that one is a named import of exactly the three calls (types aside).
    const named = [...src.matchAll(/\bimport\s*\{([^}]*)\}\s*from\s*["']\.\/milestones\/tag-binding\.js["']/g)];
    expect(named).toHaveLength(1);
    const values = named[0][1]
      .split(",")
      .map((v) => v.trim())
      .filter((v) => v.length > 0 && !v.startsWith("type "));
    expect(values.sort()).toEqual(["assertTagChangeAllowed", "boundMilestoneFor", "recordScopeChange"]);
    expect(src).not.toMatch(/pending-reasons|readPendingForSpec|readPendingReasons/);
  });
});
