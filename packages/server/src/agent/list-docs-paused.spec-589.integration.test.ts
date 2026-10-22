// spec-589 t-6 (dec-5, ac-18, ac-6) — list_docs marks a paused Spec's row, and says why.
//
// An agent orients with list_docs before it reads any one Spec, so a pause that
// only showed on get_doc would be missed by exactly the agent about to pick the
// paused Spec up. ac-6 asks for the pause AND its reason, in the default (terse)
// listing too. Asserted through the shared `list_docs` handler — the one the MCP
// surface and the in-app agent both run. Terse goes through the agent dispatch
// (executeServerTool); verbose calls the handler with a verbose ctx, because the
// agent ctx is terse by construction and only the MCP ctx turns verbose on.
//   - terse: `· paused: <reason>` inside the row's bracket, after the superseded
//     segment, the reason kept short;
//   - verbose: `· PAUSED` plus a who / when / why line;
//   - both: ONE batched latest-pause lookup, given only the paused rows' ids, and
//     none at all when nothing shown is paused [std-39];
//   - the header counts the paused rows, and a list cut short by the response
//     budget names the paused handles it left out;
//   - a flag with no journal row still shows the pause (no name, no reason);
//   - an unpaused Spec's row reads exactly as it did before.
//
// std-37: a fresh Memex per describe-group that needs one, per-call unique Specs.
// TAGGED with tagAc.

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";

// Wrap the real batched lookup so the test can count calls and read the ids it
// was given, without replacing what it does.
vi.mock("../services/spec-pause.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/spec-pause.js")>();
  return { ...actual, latestPauseByDoc: vi.fn(actual.latestPauseByDoc) };
});

import { db, runWithMemexId } from "../db/connection.js";
import { documents } from "../db/schema.js";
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

const listDocs = (memexId = fx.memexId, userId = fx.actor.id) =>
  executeServerTool(memexId, "list_docs", {}, userId);

/** The shared `list_docs` handler, run with a verbose ctx bound to `memexId`. */
async function listDocsVerbose(memexId: string, userId: string): Promise<string> {
  const spec = toolSpecs.find((t) => t.name === "list_docs");
  if (!spec) throw new Error("list_docs tool spec not found");
  const verboseCtx = {
    userId,
    resolveMemex: async () => memexId,
    resolveMemexFromEntity: async () => memexId,
    resolveRef: async () => {
      throw new Error("list_docs resolves no ref");
    },
    workspaceUrl: async () => "https://test.example/ns/mx",
    verbose: true,
  } as unknown as ToolCtx;
  return spec.handler({}, verboseCtx);
}

/** The one terse row that names `handle` as its ref's last segment. */
function rowOf(out: string, handle: string): string {
  const row = out.split("\n").find((l) => l.startsWith("- ref: ") && l.includes(`/${handle} [`));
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

describe("list_docs terse — the pause and its reason, in the bracket", () => {
  it("marks the paused row with its reason, and leaves the unpaused row as it was", async () => {
    tagAc(AC(18));
    tagAc(AC(6));
    const out = await listDocs();
    expect(rowOf(out, paused.handle)).toContain(`[spec, build · paused: ${REASON}] "fixture `);
    const plain = rowOf(out, running.handle);
    expect(plain).toMatch(/\[spec, build\] "fixture /);
    expect(plain).not.toMatch(/paused/i);
  });

  it("counts the paused rows in the header", async () => {
    tagAc(AC(18));
    const out = await listDocs();
    expect(out.split("\n")[0]).toBe("Specs in this Memex — 2 of 2; 1 paused; nothing withheld");
  });

  it("makes exactly one batched lookup, given only the paused rows' ids", async () => {
    tagAc(AC(18));
    await listDocs();
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup.mock.calls[0][0]).toBe(fx.memexId);
    expect([...lookup.mock.calls[0][1]]).toEqual([paused.id]);
  });
});

describe("list_docs verbose — the marker, plus who, when and why", () => {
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
    expect([...lookup.mock.calls[0][1]]).toEqual([paused.id]);
  });
});

describe("list_docs with nothing paused — no lookup, output as before", () => {
  it("makes no lookup in either mode, and nothing reads paused", async () => {
    tagAc(AC(18));
    const other = await seedMilestoneMemex("ld589b");
    const lone = await seedSpec(other.memexId, { status: "build" });
    const otherCtx: PauseCtx = { actorUserId: other.actor.id, channel: "mcp" };
    await pauseSpec(other.memexId, lone.id, "parked for a day", otherCtx);
    await unpauseSpec(other.memexId, lone.id, "back on", otherCtx);
    lookup.mockClear();

    const verbose = await listDocsVerbose(other.memexId, other.actor.id);
    const terse = await listDocs(other.memexId, other.actor.id);
    expect(lookup).not.toHaveBeenCalled();
    expect(verboseEntryOf(verbose, lone.handle)).not.toMatch(/paused/i);
    expect(verbose.split("\n")[0]).toBe("Specs in this Memex — 1 of 1; nothing withheld");
    expect(terse.split("\n")[0]).toBe("Specs in this Memex — 1 of 1; nothing withheld");
    expect(terse).not.toMatch(/paused/i);
  });
});

describe("list_docs — a flag with no journal row still shows the pause", () => {
  it("renders the pause with no name and no reason in both modes, rather than hiding it", async () => {
    tagAc(AC(18));
    const other = await seedMilestoneMemex("ld589c");
    const orphan = await seedSpec(other.memexId, { status: "build" });
    await runWithMemexId(other.memexId, async () =>
      db.update(documents).set({ pausedAt: new Date("2026-10-21T09:30:00Z") }).where(eq(documents.id, orphan.id)),
    );
    const terse = await listDocs(other.memexId, other.actor.id);
    expect(rowOf(terse, orphan.handle)).toContain("[spec, build · paused: (no reason given)]");
    const verbose = await listDocsVerbose(other.memexId, other.actor.id);
    expect(verboseEntryOf(verbose, orphan.handle)).toContain(
      "Paused on 21 Oct 2026 (no name recorded): (no reason given).",
    );
  });
});

describe("list_docs cut short by the response budget", () => {
  it("names the paused handles it left out, so a cut never hides a pause", async () => {
    tagAc(AC(18));
    tagAc(AC(6));
    const big = await seedMilestoneMemex("ld589d");
    const bigCtx: PauseCtx = { actorUserId: big.actor.id, channel: "mcp" };
    // Rows long enough that ~35 of them overrun the response budget. Seeded in
    // board order, so the LAST one — the paused one — is the row the cut drops.
    const longTitle = "a long fixture title ".repeat(100);
    const seeded: { id: string; handle: string }[] = [];
    for (let i = 0; i < 35; i += 1) {
      const s = await seedSpec(big.memexId, { status: "build" });
      seeded.push(s);
    }
    await runWithMemexId(big.memexId, async () =>
      db.update(documents).set({ title: longTitle }).where(eq(documents.memexId, big.memexId)),
    );
    const last = seeded[seeded.length - 1];
    await pauseSpec(big.memexId, last.id, REASON, bigCtx);

    const out = await listDocs(big.memexId, big.actor.id);
    expect(out).toContain("more not shown");
    expect(out).not.toContain(`/${last.handle} [`);
    expect(out).toContain(`Paused among those not shown: ${last.handle}.`);
    expect(out.split("\n")[0]).toContain("1 paused");
  });
});
