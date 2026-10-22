// spec-589 t-3 — `spec(verb: "pause" | "unpause" | "proceed")`, end to end through the
// MCP surface (createMcpServer's registered handler: membership + the spec-596 write
// gate, the spec-traffic seam with its checkout gate, the real `spec` tool handler,
// t-1's services, the DB).
//
// The verbs carry no pause logic of their own — the rules live in services/spec-pause.ts
// and are pinned by t-1's suites. What is pinned here is the SURFACE (ac-19, ac-5):
//   - each verb runs over MCP with a required reason, writes its journal row on the
//     mcp channel [std-32], and answers with a terse confirmation naming the Spec;
//   - the refusals reach the caller: no / blank / over-long reason, proceed with
//     nothing paused, a milestone ref, another verb's arguments;
//   - none of the three is checkout-gated: a colleague's live checkout neither stops
//     them nor is taken over by them;
//   - a read-only caller (a signed-in visitor to a public Memex, spec-596) is refused;
//   - the tool surface: the zod enum, the in-app definitions, the rewritten
//     description, and no new tool.
//
// Fixtures follow std-37: a fresh Memex per file (milestone fixtures: users with real
// org memberships), a fresh Spec per test, cleanup in afterAll.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import type { ZodType } from "zod";
import { tagAc } from "@memex-ai-ac/vitest";
import { PAUSE_CONFIRMATION_PROSE, toolManifest } from "@memex/shared";
import { db } from "../db/connection.js";
import { documents, memexes, specLifecycleEvents } from "../db/schema.js";
import { createDocDraft } from "../services/documents.js";
import { createStandard } from "../services/standards.js";
import { addSection } from "../services/sections.js";
import { createMcpServer } from "./tools.js";
import { buildDocRef, memexSlugsById } from "./refs.js";
import { toolSpecs } from "../agent/tool-specs.js";
import { getToolDefinitions } from "../agent/tools.js";
import { stampCheckout } from "../services/checkout.js";
import { checkoutEffectOf, isCheckoutGated } from "../services/checkout-gate.js";
import { PAUSE_REASON_MAX_LENGTH, pauseSpec } from "../services/spec-pause.js";
import { createMilestone } from "../services/milestones/index.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  seedSpec,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-589/acs/ac-${n}`;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const PAUSE_VERBS = ["pause", "unpause", "proceed"] as const;

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}

type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

async function call(userId: string, args: Record<string, unknown>): Promise<ToolResult> {
  const registry = (createMcpServer(userId) as unknown as { _registeredTools: Registry })._registeredTools;
  return registry.spec.handler(args, {} as unknown);
}

// The confirmations are asserted with toContain, not toBe: the guidance envelope adds
// a footer after the handler's text, and t-5's paused header line leads it.
const text = (r: ToolResult) => r.content.map((c) => c.text).join("\n");

function expectOk(r: ToolResult): string {
  const t = text(r);
  expect(r.isError, t).toBeFalsy();
  expect(t).not.toMatch(UUID_RE);
  return t;
}

function expectRefused(r: ToolResult, pattern: RegExp): string {
  const t = text(r);
  expect(r.isError, t).toBe(true);
  expect(t).toMatch(pattern);
  return t;
}

let fx: MilestoneFixtureMemex;
let pub: MilestoneFixtureMemex;
let slugs: { namespace: string; memex: string };
let pubSlugs: { namespace: string; memex: string };

const refIn = (s: { namespace: string; memex: string }, handle: string) => `${s.namespace}/${s.memex}/specs/${handle}`;

beforeAll(async () => {
  fx = await seedMilestoneMemex("s589t3");
  pub = await seedMilestoneMemex("s589t3pub");
  slugs = (await memexSlugsById(fx.memexId))!;
  pubSlugs = (await memexSlugsById(pub.memexId))!;
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

/** A fresh Spec in the fixture Memex, with its canonical ref. */
async function newSpec(): Promise<{ id: string; handle: string; ref: string }> {
  const s = await seedSpec(fx.memexId);
  return { ...s, ref: refIn(slugs, s.handle) };
}

async function rowOf(docId: string) {
  const [row] = await db.select().from(documents).where(eq(documents.id, docId));
  return row!;
}

async function journal(docId: string) {
  return db
    .select()
    .from(specLifecycleEvents)
    .where(eq(specLifecycleEvents.briefId, docId))
    .orderBy(asc(specLifecycleEvents.createdAt));
}

// ── The three verbs, over MCP ──────────────────────────────────────────────────

describe("spec(verb: pause) over MCP (ac-19, ac-5)", () => {
  it("pauses the Spec with its reason, on the mcp channel, and says what that means", async () => {
    tagAc(AC(19));
    tagAc(AC(5));
    const s = await newSpec();
    const out = expectOk(await call(fx.actor.id, { verb: "pause", ref: s.ref, reason: "  waiting on the API review  " }));
    expect(out).toContain(PAUSE_CONFIRMATION_PROSE.paused(s.ref));
    expect((await rowOf(s.id)).pausedAt).toBeInstanceOf(Date);
    const rows = await journal(s.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "paused",
      reason: "waiting on the API review",
      channel: "mcp",
      actorUserId: fx.actor.id,
    });
  });

  it("re-pausing says the pause was already on and records the new reason as the latest", async () => {
    tagAc(AC(19));
    const s = await newSpec();
    expectOk(await call(fx.actor.id, { verb: "pause", ref: s.ref, reason: "first" }));
    const startedAt = (await rowOf(s.id)).pausedAt;
    const out = expectOk(await call(fx.actor.id, { verb: "pause", ref: s.ref, reason: "second" }));
    expect(out).toContain(PAUSE_CONFIRMATION_PROSE.alreadyPaused(s.ref));
    expect(out).not.toContain(PAUSE_CONFIRMATION_PROSE.paused(s.ref));
    expect((await rowOf(s.id)).pausedAt).toEqual(startedAt);
    expect((await journal(s.id)).map((r) => r.reason)).toEqual(["first", "second"]);
  });

  it("verbose returns the Spec's full state, like the tool's other verbs", async () => {
    tagAc(AC(19));
    // seedSpec, not createDocDraft: the fixture numbers its own spec-N handles, so a
    // handle the sequence hands out could collide with a later seedSpec.
    const doc = await newSpec();
    await addSection(fx.memexId, doc.id, "overview", "Why this Spec exists, for the verbose read.");
    await addSection(fx.memexId, doc.id, "design-ux", "A design section body only the full state carries.");
    const ref = doc.ref;
    const out = expectOk(await call(fx.actor.id, { verb: "pause", ref, reason: "verbose", verbose: true }));
    // The full state, not the terse confirmation: title and both section bodies.
    expect(out).toContain(`fixture ${doc.handle}`);
    expect(out).toContain("Why this Spec exists, for the verbose read.");
    expect(out).toContain("A design section body only the full state carries.");
    expect(out).not.toContain(PAUSE_CONFIRMATION_PROSE.paused(ref));
    expect((await rowOf(doc.id)).pausedAt).toBeInstanceOf(Date);
  });
});

describe("spec(verb: unpause) over MCP (ac-19, ac-5)", () => {
  it("ends the pause with its reason and tells the agent it may retry now", async () => {
    tagAc(AC(19));
    tagAc(AC(5));
    const s = await newSpec();
    expectOk(await call(fx.actor.id, { verb: "pause", ref: s.ref, reason: "parked" }));
    const out = expectOk(await call(fx.member.id, { verb: "unpause", ref: s.ref, reason: "review done" }));
    expect(out).toContain(PAUSE_CONFIRMATION_PROSE.unpaused(s.ref));
    expect((await rowOf(s.id)).pausedAt).toBeNull();
    const last = (await journal(s.id)).at(-1)!;
    expect(last).toMatchObject({ kind: "unpaused", reason: "review done", channel: "mcp", actorUserId: fx.member.id });
  });

  it("on a Spec that is not paused, changes nothing and says so", async () => {
    tagAc(AC(19));
    const s = await newSpec();
    const out = expectOk(await call(fx.actor.id, { verb: "unpause", ref: s.ref, reason: "just in case" }));
    expect(out).toContain(PAUSE_CONFIRMATION_PROSE.notPaused(s.ref));
    expect(out).toContain("nothing is blocked");
    expect(await journal(s.id)).toEqual([]);
  });
});

describe("spec(verb: proceed) over MCP (ac-19)", () => {
  it("records the override with its reason and leaves the pause in place", async () => {
    tagAc(AC(19));
    const s = await newSpec();
    expectOk(await call(fx.member.id, { verb: "pause", ref: s.ref, reason: "parked" }));
    const out = expectOk(await call(fx.actor.id, { verb: "proceed", ref: s.ref, reason: "hot fix needs it" }));
    expect(out).toContain(PAUSE_CONFIRMATION_PROSE.proceeding(s.ref));
    expect((await rowOf(s.id)).pausedAt).toBeInstanceOf(Date);
    const last = (await journal(s.id)).at(-1)!;
    expect(last).toMatchObject({
      kind: "pause_overridden",
      reason: "hot fix needs it",
      channel: "mcp",
      actorUserId: fx.actor.id,
    });
  });
});

// ── Refusals ────────────────────────────────────────────────────────────────────

describe("the pause verbs' refusals (ac-19)", () => {
  it.each(PAUSE_VERBS)("%s without a reason is refused before anything is read or written", async (verb) => {
    tagAc(AC(19));
    const s = await newSpec();
    expectRefused(await call(fx.actor.id, { verb, ref: s.ref }), /`spec\(verb: "\w+"\)` needs `reason`/);
    expectRefused(await call(fx.actor.id, { verb, ref: s.ref, reason: "" }), /needs `reason`/);
    expect(await journal(s.id)).toEqual([]);
  });

  it.each(PAUSE_VERBS)("%s with a blank or over-long reason is refused, writing nothing", async (verb) => {
    tagAc(AC(19));
    const s = await newSpec();
    // proceed / unpause need something to act on, so the blank-reason refusal is the
    // reason's, not the state's.
    await pauseSpec(fx.memexId, s.id, "fixture pause", { actorUserId: fx.actor.id, channel: "mcp" });
    const before = await journal(s.id);
    expectRefused(await call(fx.actor.id, { verb, ref: s.ref, reason: "   " }), /needs a reason/);
    expectRefused(
      await call(fx.actor.id, { verb, ref: s.ref, reason: "x".repeat(PAUSE_REASON_MAX_LENGTH + 1) }),
      new RegExp(`${PAUSE_REASON_MAX_LENGTH} characters or fewer`),
    );
    expect(await journal(s.id)).toEqual(before);
  });

  it("proceed on a Spec that is not paused is refused", async () => {
    tagAc(AC(19));
    const s = await newSpec();
    expectRefused(await call(fx.actor.id, { verb: "proceed", ref: s.ref, reason: "no pause here" }), /is not paused/);
    expect(await journal(s.id)).toEqual([]);
  });

  it.each(PAUSE_VERBS)("%s on a milestone ref is refused: only a Spec pauses here", async (verb) => {
    tagAc(AC(19));
    const ms = await createMilestone({ actorUserId: fx.actor.id, channel: "rest_ui" }, fx.memexId, {
      title: `pause verbs ${verb}`,
      ownerUserId: fx.actor.id,
      tag: { kind: "new", value: `s589t3-${verb}-${Date.now().toString(36)}` },
    });
    const msRef = `${slugs.namespace}/${slugs.memex}/milestones/${ms.handle}`;
    const t = expectRefused(await call(fx.actor.id, { verb, ref: msRef, reason: "not a Spec" }), /milestone/);
    expect(t).not.toMatch(UUID_RE);
    // The tool surface ships to arbitrary codebases: no Spec handle in it [per std-22].
    expect(t).not.toMatch(/\bspec-\d+/);
    expect(t).toMatch(/pause its Specs/);
    expect((await rowOf(ms.id)).pausedAt).toBeNull();
    expect(await journal(ms.id)).toEqual([]);
  });

  it.each(PAUSE_VERBS)("%s on a Standard or a plain document is refused: only a Spec pauses", async (verb) => {
    tagAc(AC(19));
    const std = await createStandard(fx.memexId, {
      title: `Pause target standard ${verb}`,
      sections: [{ sectionType: "rule", content: "A rule body." }],
    });
    const doc = await createDocDraft(fx.memexId, `Pause target doc ${verb}`, "body", "document");
    for (const target of [std, doc]) {
      const ref = buildDocRef(slugs, target);
      const t = expectRefused(await call(fx.actor.id, { verb, ref, reason: "not a Spec" }), /Spec/);
      expect(t, ref).not.toMatch(UUID_RE);
      expect((await rowOf(target.id)).pausedAt).toBeNull();
      expect(await journal(target.id)).toEqual([]);
    }
  });

  // Every argument the three verbs refuse (PAUSE_FORBIDS): the other verbs' own.
  it.each([
    ["status", { status: "build" }],
    ["from", { from: "build" }],
    ["title", { title: "renamed" }],
    ["tags", { tags: ["bug"] }],
    ["removeTags", { removeTags: ["bug"] }],
    ["supersededBy", { supersededBy: null }],
    ["note", { note: "n" }],
    ["refs", { refs: ["x"] }],
    ["after", { after: "x" }],
    ["before", { before: "x" }],
    ["top", { top: true }],
  ])("refuses another verb's argument (%s) rather than ignoring it", async (arg, extra) => {
    tagAc(AC(19));
    const s = await newSpec();
    for (const verb of PAUSE_VERBS) {
      const t = expectRefused(await call(fx.actor.id, { verb, ref: s.ref, reason: "r", ...extra }), /does not take/);
      expect(t).toContain(`\`${arg}\``);
    }
    expect((await rowOf(s.id)).pausedAt).toBeNull();
    expect(await journal(s.id)).toEqual([]);
  });
});

// ── Not checkout-gated ──────────────────────────────────────────────────────────

describe("the pause verbs are not checkout-gated (ac-19)", () => {
  it("pause and unpause work while a colleague holds the checkout, and leave it with them", async () => {
    tagAc(AC(19));
    const s = await newSpec();
    // The colleague is on it right now, well inside the collision window.
    await stampCheckout({ docId: s.id, userId: fx.member.id, thread: "their-session" });

    // CONTROL: a gated verb refuses in these conditions, so the claim below means something.
    expectRefused(await call(fx.actor.id, { verb: "update", ref: s.ref, title: "mine now" }), /claim/);

    expectOk(await call(fx.actor.id, { verb: "pause", ref: s.ref, reason: "parking it for the colleague" }));
    expectOk(await call(fx.actor.id, { verb: "proceed", ref: s.ref, reason: "carry on anyway" }));
    expectOk(await call(fx.actor.id, { verb: "unpause", ref: s.ref, reason: "ready again" }));

    const row = await rowOf(s.id);
    expect(row.checkedOutBy).toBe(fx.member.id);
    expect(row.checkedOutThread).toBe("their-session");
  });

  it.each(PAUSE_VERBS)("%s is outside GATED_SPEC_OPERATIONS and arms no checkout", (verb) => {
    tagAc(AC(19));
    expect(isCheckoutGated("spec", { verb })).toBe(false);
    expect(checkoutEffectOf("spec", { verb })).toBeNull();
    // Contrast: the tool's update verb is gated.
    expect(isCheckoutGated("spec", { verb: "update" })).toBe(true);
  });
});

// ── A read-only caller (spec-596) ──────────────────────────────────────────────

describe("a read-only caller is refused (ac-19)", () => {
  it.each(PAUSE_VERBS)("a signed-in visitor of a PUBLIC Memex cannot %s: it is a write", async (verb) => {
    tagAc(AC(19));
    const target = await seedSpec(pub.memexId);
    await db.update(memexes).set({ visibility: "public" }).where(eq(memexes.id, pub.memexId));
    try {
      const r = await call(pub.outsider.id, { verb, ref: refIn(pubSlugs, target.handle), reason: "visitor" });
      expect(r.isError).toBe(true);
      expect(text(r)).toBe("Public Memexes are read-only for non-members");
      expect((await rowOf(target.id)).pausedAt).toBeNull();
      expect(await journal(target.id)).toEqual([]);
    } finally {
      await db.update(memexes).set({ visibility: "private" }).where(eq(memexes.id, pub.memexId));
    }
  });
});

// ── The tool surface ────────────────────────────────────────────────────────────

describe("the spec tool's surface carries the verbs (ac-19)", () => {
  const specTool = () => toolSpecs.find((s) => s.name === "spec")!;

  it("the runtime zod enum accepts the three verbs, matching the manifest", () => {
    tagAc(AC(19));
    const verbs = specTool().schema.verb as unknown as ZodType & { options: readonly string[] };
    for (const verb of PAUSE_VERBS) expect(verbs.safeParse(verb).success).toBe(true);
    const manifestVerbs = Object.keys(toolManifest.find((e) => e.name === "spec")!.verbs).sort();
    expect([...verbs.options].sort()).toEqual(manifestVerbs);
  });

  it("the in-app agent sees the same verbs [per std-38]", () => {
    tagAc(AC(19));
    const def = getToolDefinitions().find((t) => t.name === "spec")!;
    const verbProp = (def.input_schema.properties as Record<string, { enum?: string[] }>).verb;
    for (const verb of PAUSE_VERBS) expect(verbProp.enum).toContain(verb);
  });

  it("the description teaches the verbs and no longer says pauses ride on update", () => {
    tagAc(AC(19));
    const description = specTool().description;
    expect(description).not.toMatch(/pauses are supported/);
    for (const verb of PAUSE_VERBS) expect(description).toMatch(new RegExp(`^${verb}: `, "m"));
    expect(description).toMatch(/ask/i);
    // The tool surface ships to arbitrary codebases: no Spec handle in it [per std-22].
    expect(description).not.toMatch(/\bspec-\d+/);
  });

  it("adds no tool: the catalogue still has one `spec` and no pause tool", () => {
    tagAc(AC(19));
    expect(toolSpecs.filter((s) => s.name === "spec")).toHaveLength(1);
    for (const stray of ["pause", "unpause", "proceed", "pause_spec", "unpause_spec"]) {
      expect(toolSpecs.some((s) => s.name === stray), stray).toBe(false);
    }
  });
});
