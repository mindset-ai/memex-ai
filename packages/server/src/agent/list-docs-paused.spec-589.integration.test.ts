// spec-589 t-6 (dec-5, ac-18, ac-6) — list_docs marks a paused Spec's row.
//
// An agent orients with list_docs before it reads any one Spec, so a pause that
// only showed on get_doc would be missed by exactly the agent about to pick the
// paused Spec up. Asserted through the real tool dispatch (executeServerTool,
// the seam the in-app agent and MCP share), in both modes:
//   - terse: a `paused` segment inside the row's bracket, beside the superseded
//     segment, and NO reason lookup (the marker needs only the flag the listing
//     already carries) [std-39];
//   - verbose: the same marker plus who, when and why, from ONE batched
//     latest-pause lookup, passed only the paused rows' ids — and none at all
//     when nothing on the list is paused;
//   - an unpaused Spec's row reads exactly as it did before.
//
// std-37: a fresh Memex per file, per-call unique Specs. TAGGED with tagAc.

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";

// Wrap the real batched lookup so the test can count calls and read the ids it
// was given, without replacing what it does.
vi.mock("../services/spec-pause.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/spec-pause.js")>();
  return { ...actual, latestPauseByDoc: vi.fn(actual.latestPauseByDoc) };
});

import { latestPauseByDoc, pauseSpec, unpauseSpec, type PauseCtx } from "../services/spec-pause.js";
import { executeServerTool } from "./tools.js";
import { toolSpecs, type ToolCtx } from "./tool-specs.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  seedSpec,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-589/acs/ac-${n}`;

const REASON = "waiting on the pricing review";

let fx: MilestoneFixtureMemex;
let ctx: PauseCtx;
let paused: { id: string; handle: string };
let running: { id: string; handle: string };

const lookup = vi.mocked(latestPauseByDoc);

beforeAll(async () => {
  fx = await seedMilestoneMemex("ld589");
  ctx = { actorUserId: fx.actor.id, channel: "mcp" };
  paused = await seedSpec(fx.memexId, { status: "build" });
  running = await seedSpec(fx.memexId, { status: "build" });
  await pauseSpec(fx.memexId, paused.id, REASON, ctx);
});

afterEach(() => {
  lookup.mockClear();
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

const listDocs = () => executeServerTool(fx.memexId, "list_docs", {}, fx.actor.id);

/** The shared `list_docs` handler, run with a verbose ctx bound to `memexId`. */
async function listDocsVerbose(memexId: string, userId: string): Promise<string> {
  const spec = toolSpecs.find((t) => t.name === "list_docs");
  if (!spec) throw new Error("list_docs tool spec not found");
  const ctx = {
    userId,
    resolveMemex: async () => memexId,
    resolveMemexFromEntity: async () => memexId,
    resolveRef: async () => {
      throw new Error("list_docs resolves no ref");
    },
    workspaceUrl: async () => "https://test.example/ns/mx",
    verbose: true,
  } as unknown as ToolCtx;
  return spec.handler({}, ctx);
}

/** The one output line that names `handle` (as a ref suffix or in parentheses). */
function rowOf(out: string, handle: string): string {
  const row = out.split("\n").find((l) => new RegExp(`[/(]${handle}[)\\s\\]]`).test(l) || l.endsWith(`/${handle}`));
  if (!row) throw new Error(`no row for ${handle} in:\n${out}`);
  return row;
}

/** The verbose entry for `handle`: its title line plus its indented detail lines. */
function verboseEntryOf(out: string, handle: string): string {
  const lines = out.split("\n");
  const start = lines.findIndex((l) => l.startsWith("- **") && l.includes(`(${handle})`));
  if (start < 0) throw new Error(`no verbose entry for ${handle} in:\n${out}`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => !l.startsWith("  "));
  return [lines[start], ...rest.slice(0, end < 0 ? rest.length : end)].join("\n");
}

describe("list_docs terse — the paused segment in the bracket", () => {
  it("marks the paused Spec's row inside its bracket, and leaves the unpaused row as it was", async () => {
    tagAc(AC(18));
    tagAc(AC(6));
    const out = await listDocs();
    expect(rowOf(out, paused.handle)).toMatch(/\[spec, build · paused\]/);
    const plain = rowOf(out, running.handle);
    expect(plain).toMatch(/\[spec, build\] "fixture /);
    expect(plain).not.toMatch(/paused/i);
  });

  it("counts the paused rows in the header, so a pause survives the list being cut short", async () => {
    tagAc(AC(18));
    const out = await listDocs();
    expect(out.split("\n")[0]).toBe("Specs in this Memex — 2 of 2; 1 paused; nothing withheld");
  });

  it("runs no reason lookup: the marker needs only the flag the listing already carries", async () => {
    tagAc(AC(18));
    await listDocs();
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe("list_docs verbose — the same marker, plus who, when and why", () => {
  it("marks the paused entry and states the pause; the unpaused entry carries neither", async () => {
    tagAc(AC(18));
    tagAc(AC(6));
    const out = await listDocsVerbose(fx.memexId, fx.actor.id);
    const entry = verboseEntryOf(out, paused.handle);
    expect(entry).toContain("[BUILD · PAUSED]");
    expect(entry).toContain(`Paused by ${fx.actor.name} on `);
    expect(entry).toContain(`: ${REASON}.`);
    const plain = verboseEntryOf(out, running.handle);
    expect(plain).toContain("[BUILD] —");
    expect(plain).not.toMatch(/paused/i);
  });

  it("makes one batched lookup, given only the paused rows' ids", async () => {
    tagAc(AC(18));
    await listDocsVerbose(fx.memexId, fx.actor.id);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup.mock.calls[0][0]).toBe(fx.memexId);
    expect([...lookup.mock.calls[0][1]]).toEqual([paused.id]);
  });

  it("makes no lookup at all when nothing on the list is paused", async () => {
    tagAc(AC(18));
    const other = await seedMilestoneMemex("ld589b");
    const lone = await seedSpec(other.memexId, { status: "build" });
    const otherCtx: PauseCtx = { actorUserId: other.actor.id, channel: "mcp" };
    await pauseSpec(other.memexId, lone.id, "parked for a day", otherCtx);
    await unpauseSpec(other.memexId, lone.id, "back on", otherCtx);
    lookup.mockClear();

    const out = await listDocsVerbose(other.memexId, other.actor.id);
    expect(lookup).not.toHaveBeenCalled();
    expect(verboseEntryOf(out, lone.handle)).not.toMatch(/paused/i);
    // Nothing paused: the header reads exactly as it did before pausing existed.
    expect(out.split("\n")[0]).toBe("Specs in this Memex — 1 of 1; nothing withheld");
    const terse = await executeServerTool(other.memexId, "list_docs", {}, other.actor.id);
    expect(terse).not.toMatch(/paused/i);
  });
});
