// spec-590 t-12 — the MCP surface for milestones, driven through createMcpServer's
// registered handlers so the production resolver (membership + tenancy, std-7), the
// shared tool seam (the "<tool>:<verb>" operation) and the MCP error rendering are the
// ones in play:
//   - the `milestone` write tool's six verbs (ac-9, ac-39);
//   - the reads: list(of: "milestones"), get on ms-N with the latest 10 history events
//     and the paged history view, get on a milestone AC (ac-9, ac-25);
//   - the Milestones switch off: not-found for ms-N refs, the fixed refusal for the list
//     and every verb, search silent, the tool list unchanged (ac-10, ac-38);
//   - the refusals: create_doc / move_doc of a milestone (ac-36), `ac` create on a
//     milestone (ac-26), and every Spec-only verb on an ms-N ref.
// Every response is checked for a canonical ref and the absence of any UUID (std-10).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { memexes } from "../db/schema.js";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import { toolSpecs } from "../agent/tool-specs.js";
import { moveDoc } from "../services/doc-move.js";
import { resolveJumpTo, searchMemex } from "../services/memex-search.js";
import { addSection } from "../services/sections.js";
import {
  MILESTONES_DISABLED_MESSAGE,
  createMilestone,
  updateMilestone,
} from "../services/milestones/index.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  seedTag,
  type FixtureSpec,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const CTX = { channel: "rest_ui" as const };

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}

type Registry = Record<
  string,
  { description?: string; annotations?: unknown; handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }
>;

const registryFor = (userId: string): Registry =>
  (createMcpServer(userId) as unknown as { _registeredTools: Registry })._registeredTools;

async function call(userId: string, tool: string, args: Record<string, unknown>): Promise<ToolResult> {
  return registryFor(userId)[tool].handler(args, {} as unknown);
}

const text = (r: ToolResult) => r.content.map((c) => c.text).join("\n");

/** A successful response: not an error, a canonical ref, no UUID (std-10). */
function expectOk(r: ToolResult): string {
  const t = text(r);
  expect(r.isError, t).toBeFalsy();
  expect(t).toContain("ref: ");
  expect(t).not.toMatch(UUID_RE);
  return t;
}

function expectRefused(r: ToolResult, ...needles: string[]): string {
  const t = text(r);
  expect(r.isError, t).toBe(true);
  expect(t).not.toMatch(UUID_RE);
  for (const needle of needles) expect(t).toContain(needle);
  return t;
}

let on: MilestoneFixtureMemex;
let off: MilestoneFixtureMemex;
let onSlugs: { namespace: string; memex: string };
let offSlugs: { namespace: string; memex: string };
let actorEmail: string;
let memberEmail: string;
let specs: FixtureSpec[];
let msRef: string;
let offMsRef: string;
let offSectionRef: string;
let offAcRef: string;

const memexOf = (s: { namespace: string; memex: string }) => `${s.namespace}/${s.memex}`;
const specRefOf = (s: { namespace: string; memex: string }, handle: string) => `${memexOf(s)}/specs/${handle}`;

async function emailOf(userId: string): Promise<string> {
  const row = await db.query.users.findFirst({ where: (u, { eq: e }) => e(u.id, userId) });
  if (!row?.email) throw new Error("fixture user has no email");
  return row.email;
}

beforeAll(async () => {
  on = await seedMilestoneMemex("s590t12on");
  off = await seedMilestoneMemex("s590t12off");
  onSlugs = (await memexSlugsById(on.memexId))!;
  offSlugs = (await memexSlugsById(off.memexId))!;
  actorEmail = await emailOf(on.actor.id);
  memberEmail = await emailOf(on.member.id);
  specs = [await seedSpec(on.memexId), await seedSpec(on.memexId), await seedSpec(on.memexId)];

  // The switched-off Memex holds a milestone made while it was on, with a section and
  // an AC, so every "as if it did not exist" answer has something real to hide.
  const offActor = { actorUserId: off.actor.id, channel: "rest_ui" as const };
  const made = await createMilestone(offActor, off.memexId, {
    title: "Hidden launch",
    ownerUserId: off.actor.id,
    tag: { kind: "new", value: "hidden-launch" },
  });
  offMsRef = `${memexOf(offSlugs)}/milestones/${made.handle}`;
  const section = await addSection(off.memexId, made.id, "problem", "Hidden need text about zebra crossings");
  offSectionRef = `${offMsRef}/sections/s-${section.seq}`;
  const { addMilestoneAc } = await import("../services/milestones/index.js");
  const ac = await addMilestoneAc(offActor, off.memexId, made.handle, "Hidden acceptance");
  offAcRef = `${offMsRef}/acs/${ac.handle}`;
  await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, off.memexId));
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

// ── The write tool ──────────────────────────────────────────────────────────

describe("milestone create (ac-9, ac-39)", () => {
  it("creates a milestone bound to a new tag, owner and assignees by email, leading with the ms-N ref", async () => {
    tagAc(AC(9));
    tagAc(AC(39));
    const r = await call(on.actor.id, "milestone", {
      verb: "create",
      memex: memexOf(onSlugs),
      title: "Quarterly launch",
      owner: actorEmail,
      assignees: [memberEmail],
      target: "2030-01-15",
      tag: { kind: "new", value: "quarterly-launch" },
    });
    const t = expectOk(r);
    const match = t.match(new RegExp(`ref: (${memexOf(onSlugs)}/milestones/ms-\\d+) created "Quarterly launch"`));
    expect(match, t).not.toBeNull();
    msRef = match![1];
    expect(t).toContain("milestone::quarterly-launch");
  });

  it("binds an existing tag of the group, and the Specs already carrying it join", async () => {
    tagAc(AC(9));
    const tagId = await seedTag(on.memexId, "existing-bind");
    const carrier = await seedSpec(on.memexId);
    await linkTag(on.memexId, tagId, [carrier.id]);
    const r = await call(on.actor.id, "milestone", {
      verb: "create",
      memex: memexOf(onSlugs),
      title: "Bound to an existing tag",
      owner: actorEmail,
      tag: { kind: "existing", value: "milestone::existing-bind" },
    });
    const t = expectOk(r);
    expect(t).toContain(specRefOf(onSlugs, carrier.handle));
  });

  it("refuses an owner who is not a member of the Memex's org, without saying whether the account exists", async () => {
    tagAc(AC(9));
    const r = await call(on.actor.id, "milestone", {
      verb: "create",
      memex: memexOf(onSlugs),
      title: "Nobody owns this",
      owner: "nobody-at-all@example.com",
      tag: { kind: "new", value: "nobody" },
    });
    expectRefused(r, "is not a member of this Memex's org");
  });
});

describe("milestone update (ac-9, ac-39)", () => {
  it("changes title, target and references, reporting what changed", async () => {
    tagAc(AC(9));
    const r = await call(on.actor.id, "milestone", {
      verb: "update",
      ref: msRef,
      title: "Quarterly launch, revised",
      target: "2030-02-01",
      references: [{ kind: "link", label: "Design notes [click](javascript:x)", url: "https://example.com/design-notes", note: "**not bold**" }],
    });
    const t = expectOk(r);
    expect(t).toContain(`ref: ${msRef} updated: title, target, references`);
  });

  it("refuses a stage change, naming that a person starts a milestone", async () => {
    tagAc(AC(39));
    const r = await call(on.actor.id, "milestone", { verb: "update", ref: msRef, stage: "in_progress" });
    expectRefused(r, "stage is not changed by update", "done by a person");
  });

  it("no verb starts, signs off, accepts or marks done", () => {
    tagAc(AC(9));
    tagAc(AC(39));
    const spec = toolSpecs.find((s) => s.name === "milestone")!;
    expect(spec.annotations).toEqual({ title: "Milestone", readOnlyHint: false, destructiveHint: false });
    const verbs = (spec.schema.verb as unknown as { options: string[] }).options;
    // spec-592 dec-5: pause and unpause are agents' acts too; starting and the rest are not.
    // spec-593 dec-5: so is giving a scope change its reason.
    // spec-608 dec-1: and removing an AC in Plan (refused after Start: a person's act then).
    // spec-599 dec-6: and restoring an archived milestone.
    // spec-692 t-4: and setting an AC's measure.
    expect([...verbs].sort()).toEqual(["ac", "archive", "create", "measure", "order", "pause", "rank", "reason", "remove-ac", "restore", "unpause", "update"]);
    // spec-591 t-7: reopening a Done milestone is a person's act too (ac-32).
    for (const people of ["start", "sign-off", "signoff", "accept", "done", "reopen"]) expect(verbs).not.toContain(people);
  });
});

describe("milestone ac (ac-9, ac-26, ac-39)", () => {
  let acRef: string;

  it("an ms-N ref plus a statement adds a milestone AC; an ac-N ref plus a statement edits it", async () => {
    tagAc(AC(26));
    tagAc(AC(39));
    const added = expectOk(
      await call(on.actor.id, "milestone", { verb: "ac", ref: msRef, statement: "Customers can buy the launch bundle" }),
    );
    const match = added.match(new RegExp(`ref: (${msRef}/acs/ac-\\d+) added \\[active\\]`));
    expect(match, added).not.toBeNull();
    acRef = match![1];

    const edited = expectOk(
      await call(on.actor.id, "milestone", { verb: "ac", ref: acRef, statement: "Customers can buy the bundle online" }),
    );
    expect(edited).toContain(`ref: ${acRef} edited [active] "Customers can buy the bundle online"`);
  });

  it("get on the milestone AC ref reads it", async () => {
    tagAc(AC(9));
    tagAc(AC(26));
    const t = expectOk(await call(on.actor.id, "get", { ref: acRef }));
    expect(t).toContain(`ref: ${acRef} [active] "Customers can buy the bundle online"`);
  });

  it("ac(verb: create) on a milestone ref is refused, naming milestone(verb: \"ac\")", async () => {
    tagAc(AC(26));
    const r = await call(on.actor.id, "ac", { verb: "create", ref: msRef, kind: "scope", statement: "x" });
    expectRefused(r, 'ac(verb: "create") does not apply to a milestone', 'milestone(verb: "ac")');
  });

  it("ac(verb: update) on a milestone AC ref is refused the same way", async () => {
    tagAc(AC(26));
    const r = await call(on.actor.id, "ac", { verb: "update", ref: acRef, statement: "x" });
    expectRefused(r, 'milestone(verb: "ac")');
  });

  it("milestone ACs never appear in list(of: acs) for a Spec in the milestone", async () => {
    tagAc(AC(26));
    await call(on.actor.id, "spec", { verb: "update", ref: specRefOf(onSlugs, specs[0].handle), tags: ["milestone::quarterly-launch"] });
    const r = await call(on.actor.id, "list", { of: "acs", ref: specRefOf(onSlugs, specs[0].handle) });
    expect(r.isError, text(r)).toBeFalsy();
    expect(text(r)).not.toContain("Customers can buy");
  });
});

describe("milestone order and rank (ac-9)", () => {
  it("order takes the milestone's full list of Spec refs and reports the new order", async () => {
    tagAc(AC(9));
    for (const s of specs.slice(1)) {
      await call(on.actor.id, "spec", { verb: "update", ref: specRefOf(onSlugs, s.handle), tags: ["milestone::quarterly-launch"] });
    }
    const wanted = [specs[2], specs[0], specs[1]].map((s) => specRefOf(onSlugs, s.handle));
    const t = expectOk(await call(on.actor.id, "milestone", { verb: "order", ref: msRef, specs: wanted }));
    expect(t).toContain(`ref: ${msRef} order of work set: 3 Specs`);
    const listed = t.split("\n").filter((l) => /^\d+\. /.test(l)).map((l) => l.replace(/^\d+\. /, ""));
    expect(listed).toEqual(wanted);
  });

  it("order refuses a list that is not exactly the milestone's Specs, with the current list", async () => {
    tagAc(AC(9));
    const r = await call(on.actor.id, "milestone", {
      verb: "order",
      ref: msRef,
      specs: [specRefOf(onSlugs, specs[0].handle)],
    });
    expectRefused(r, "Current order");
  });

  it("order refuses a Spec ref from another Memex", async () => {
    tagAc(AC(9));
    const r = await call(on.actor.id, "milestone", {
      verb: "order",
      ref: msRef,
      specs: [specRefOf(offSlugs, "spec-1")],
    });
    expectRefused(r, "is in another Memex");
  });

  it("the order list is capped in the schema at the placement limit (500)", () => {
    tagAc(AC(9));
    const spec = toolSpecs.find((s) => s.name === "milestone")!;
    const field = spec.schema.specs as unknown as { safeParse: (v: unknown) => { success: boolean } };
    expect(field.safeParse(Array.from({ length: 500 }, () => "a")).success).toBe(true);
    expect(field.safeParse(Array.from({ length: 501 }, () => "a")).success).toBe(false);
  });

  it("rank moves a milestone to the top, then after another, by ref", async () => {
    tagAc(AC(9));
    const list = text(await call(on.actor.id, "list", { of: "milestones", memex: memexOf(onSlugs) }));
    const second = list.match(new RegExp(`2\\. ref: (${memexOf(onSlugs)}/milestones/ms-\\d+)`))![1];
    const top = expectOk(await call(on.actor.id, "milestone", { verb: "rank", ref: second, top: true }));
    expect(top).toContain(`ref: ${second} ranked #2 → #1`);
    const back = expectOk(await call(on.actor.id, "milestone", { verb: "rank", ref: second, after: msRef }));
    expect(back).toContain(`ref: ${second} ranked #1 → #2`);
  });

  it("rank takes exactly one of top, before and after", async () => {
    tagAc(AC(9));
    const r = await call(on.actor.id, "milestone", { verb: "rank", ref: msRef, top: true, after: msRef });
    expectRefused(r, "exactly one of top, before or after");
  });
});

// ── The reads ───────────────────────────────────────────────────────────────

describe("list(of: milestones) and get on ms-N (ac-9, ac-25)", () => {
  it("list returns the Memex's milestones in priority order with the page's words", async () => {
    tagAc(AC(9));
    const t = expectOk(await call(on.actor.id, "list", { of: "milestones", memex: memexOf(onSlugs) }));
    expect(t).toMatch(/^Milestones \(2\), in priority order:/);
    expect(t).toContain(`1. ref: ${msRef} "Quarterly launch, revised" · Plan · Specs 0/3 done · Due 1 Feb 2030 · Ready to start`);
  });

  it("list refuses a ref: milestones are listed by Memex", async () => {
    tagAc(AC(9));
    const r = await call(on.actor.id, "list", { of: "milestones", ref: msRef });
    expectRefused(r, "does not take `ref`");
  });

  it("get on ms-N returns the milestone, references as plain fields, and its Specs by ref", async () => {
    tagAc(AC(9));
    const t = expectOk(await call(on.actor.id, "get", { ref: msRef }));
    expect(t).toContain(`ref: ${msRef}`);
    expect(t).toContain(`Milestone ${msRef.split("/").pop()} "Quarterly launch, revised" · Plan · tag milestone::quarterly-launch`);
    expect(t).toContain("Status: Ready to start · Due 1 Feb 2030");
    // c-30: never a markdown link — label, url and note are separate plain fields.
    expect(t).toContain(
      "- kind: link · label: Design notes [click](javascript:x) · url: https://example.com/design-notes · note: **not bold**",
    );
    expect(t).not.toMatch(/\]\(https:\/\/example\.com/);
    for (const s of specs) expect(t).toContain(`ref: ${specRefOf(onSlugs, s.handle)}`);
    expect(t).toContain("Customers can buy the bundle online");
  });

  it("get carries the latest 10 history events plus the count and a pointer to view 'history', which pages", async () => {
    tagAc(AC(25));
    const handle = msRef.split("/").pop()!;
    const actor = { actorUserId: on.actor.id, channel: "rest_ui" as const };
    for (let day = 10; day < 40; day += 1) {
      await updateMilestone(actor, on.memexId, handle, { targetDate: `2031-01-${String((day % 28) + 1).padStart(2, "0")}` });
    }
    const t = expectOk(await call(on.actor.id, "get", { ref: msRef }));
    const latest = t.match(/History \(latest (\d+) of (\d+), newest first\):/);
    expect(latest, t).not.toBeNull();
    expect(Number(latest![1])).toBe(10);
    const total = Number(latest![2]);
    expect(total).toBeGreaterThan(30);
    expect(t).toContain(`${total - 10} more → get({ ref: "${msRef}", view: "history" })`);
    expect(t.split("\n").filter((l) => /^- \d{4}-\d{2}-\d{2}T/.test(l))).toHaveLength(10);

    const page1 = expectOk(await call(on.actor.id, "get", { ref: msRef, view: "history" }));
    expect(page1).toContain(`(${total} events, newest first)`);
    const pageCount = Math.ceil(total / 50);
    if (pageCount > 1) expect(page1).toContain(`page: 2 })`);
    const last = expectOk(await call(on.actor.id, "get", { ref: msRef, view: "history", page: pageCount }));
    expect(last).toContain(`page ${pageCount} of ${pageCount}`);
    expect(last).toContain("created ");
  });

  it("the history view stays within the response budget for hundreds of events", async () => {
    tagAc(AC(25));
    const handle = msRef.split("/").pop()!;
    const actor = { actorUserId: on.actor.id, channel: "rest_ui" as const };
    for (let i = 0; i < 200; i += 1) {
      await updateMilestone(actor, on.memexId, handle, { targetDate: `2032-0${(i % 9) + 1}-1${i % 10}` });
    }
    const page = expectOk(await call(on.actor.id, "get", { ref: msRef, view: "history", page: 2 }));
    expect(page.length).toBeLessThan(58_000);
    expect(page).toContain("page 2 of");
  });

  // spec-592 t-6: the burn-up view pages too.
  it("page is refused on any view but history and burnup", async () => {
    tagAc(AC(25));
    expectRefused(await call(on.actor.id, "get", { ref: msRef, page: 2 }), "only the history and burnup views page");
  });
});

// ── The switch off ──────────────────────────────────────────────────────────

describe("Milestones switched off (ac-10, ac-38)", () => {
  /** The not-found an absent ms ref gets, with the handle swapped for comparison. */
  async function sameAsAbsent(ref: string, view?: string) {
    const handle = ref.match(/milestones\/(ms-\d+)/)![1];
    const absentRef = ref.replace(`milestones/${handle}`, "milestones/ms-9999");
    const args = (r: string) => ({ ref: r, ...(view ? { view } : {}) });
    const hidden = await call(off.actor.id, "get", args(ref));
    const absent = await call(off.actor.id, "get", args(absentRef));
    expect(hidden.isError).toBe(true);
    expect(absent.isError).toBe(true);
    expect(text(hidden).replaceAll(handle, "ms-X")).toBe(text(absent).replaceAll("ms-9999", "ms-X"));
    expect(text(hidden)).not.toContain("Hidden");
  }

  it("get on an ms-N ref returns the identical not-found an absent ref gets", async () => {
    tagAc(AC(38));
    tagAc(AC(10));
    await sameAsAbsent(offMsRef);
    await sameAsAbsent(offMsRef, "history");
    await sameAsAbsent(offMsRef, "export");
  });

  it("get on its children (a section, an AC) returns the identical not-found too", async () => {
    tagAc(AC(38));
    tagAc(AC(10));
    await sameAsAbsent(offSectionRef);
    await sameAsAbsent(offAcRef);
  });

  it("get on a MISSING child of a hidden milestone (a section, an AC) is the identical not-found too", async () => {
    tagAc(AC(38));
    // A missing child must not answer "section_not_found … on doc ms-N", which would
    // confirm the hidden milestone exists.
    await sameAsAbsent(`${offMsRef}/sections/s-99`);
    await sameAsAbsent(`${offMsRef}/acs/ac-99`);
  });

  it("an archived milestone in a switched-off Memex reads as absent too, not as its archive stub", async () => {
    tagAc(AC(38));
    const offActor = { actorUserId: off.actor.id, channel: "rest_ui" as const };
    await db.update(memexes).set({ milestonesEnabled: true }).where(eq(memexes.id, off.memexId));
    const made = await createMilestone(offActor, off.memexId, {
      title: "Hidden archived",
      ownerUserId: off.actor.id,
      tag: { kind: "new", value: "hidden-archived" },
    });
    const { archiveMilestone } = await import("../services/milestones/index.js");
    await archiveMilestone(offActor, off.memexId, made.handle, "Hidden reason");
    await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, off.memexId));
    await sameAsAbsent(`${memexOf(offSlugs)}/milestones/${made.handle}`);
  });

  it("list(of: milestones) returns the fixed refusal", async () => {
    tagAc(AC(38));
    tagAc(AC(10));
    const r = await call(off.actor.id, "list", { of: "milestones", memex: memexOf(offSlugs) });
    expectRefused(r, MILESTONES_DISABLED_MESSAGE);
    expect(text(r)).not.toContain("Hidden");
  });

  it("every milestone verb returns the fixed refusal and reveals nothing", async () => {
    tagAc(AC(38));
    tagAc(AC(10));
    const calls: Array<Record<string, unknown>> = [
      { verb: "create", memex: memexOf(offSlugs), title: "x", owner: actorEmail, tag: { kind: "new", value: "x" } },
      { verb: "update", ref: offMsRef, title: "x" },
      { verb: "ac", ref: offMsRef, statement: "x" },
      { verb: "ac", ref: offAcRef, statement: "x" },
      { verb: "order", ref: offMsRef, specs: [] },
      { verb: "rank", ref: offMsRef, top: true },
      { verb: "archive", ref: offMsRef },
    ];
    for (const args of calls) {
      const r = await call(off.actor.id, "milestone", args);
      expect(text(r), JSON.stringify(args)).toBe(`Not found: ${MILESTONES_DISABLED_MESSAGE}`);
      expect(r.isError).toBe(true);
    }
  });

  it("section and comment verbs on a milestone in a switched-off Memex read as absent", async () => {
    tagAc(AC(38));
    const r = await call(off.actor.id, "section", { verb: "add", ref: offMsRef, sectionType: "goals", content: "x" });
    expectRefused(r, "not found (doc_not_found: milestones/");
  });

  it("search_memex and the search service surface no milestone", async () => {
    tagAc(AC(38));
    tagAc(AC(10));
    const handle = offMsRef.split("/").pop()!;
    for (const query of ["zebra crossings", handle, "Hidden launch"]) {
      const hits = await searchMemex(off.memexId, query, { disableVector: true });
      expect(hits.filter((h) => h.kind === "milestone"), query).toEqual([]);
      const scoped = await searchMemex(off.memexId, query, { disableVector: true, kind: "milestone" });
      expect(scoped, query).toEqual([]);
    }
    const jumps = [...(await resolveJumpTo(off.memexId, handle)), ...(await resolveJumpTo(off.memexId, "1"))];
    expect(jumps.filter((h) => h.kind === "milestone")).toEqual([]);
    const r = await call(off.actor.id, "search_memex", { memex: memexOf(offSlugs), query: "zebra crossings", kind: "milestone" });
    expect(r.isError, text(r)).toBeFalsy();
    expect(text(r)).not.toContain("/milestones/");
  });

  it("the same search surfaces the milestone once the switch is on", async () => {
    tagAc(AC(38));
    const hits = await searchMemex(on.memexId, msRef.split("/").pop()!, { disableVector: true });
    expect(hits[0]?.kind).toBe("milestone");
    const r = await call(on.actor.id, "search_memex", { memex: memexOf(onSlugs), query: "Quarterly", kind: "milestone" });
    expect(r.isError, text(r)).toBeFalsy();
  });

  it("the MCP tool list is byte-identical whatever the caller's Memex says", () => {
    tagAc(AC(38));
    const shape = (userId: string) =>
      JSON.stringify(
        Object.entries(registryFor(userId)).map(([name, t]) => [name, t.description, t.annotations]),
      );
    expect(shape(off.actor.id)).toBe(shape(on.actor.id));
    expect(Object.keys(registryFor(off.actor.id))).toContain("milestone");
  });
});

// ── Refusals ────────────────────────────────────────────────────────────────

describe("create_doc and move_doc of a milestone are refused (ac-36)", () => {
  it("create_doc with docType 'milestone' names milestone(verb: \"create\")", async () => {
    tagAc(AC(36));
    const r = await call(on.actor.id, "create_doc", {
      memex: memexOf(onSlugs),
      title: "Not this way",
      purpose: "x",
      docType: "milestone",
    });
    expectRefused(r, 'milestone(verb: "create"');
  });

  it("move_doc of a milestone is refused before anything moves", async () => {
    tagAc(AC(36));
    const doc = await db.query.documents.findFirst({
      where: (d, { and: a, eq: e }) => a(e(d.memexId, on.memexId), e(d.handle, msRef.split("/").pop()!)),
    });
    await expect(moveDoc(on.memexId, doc!.id, off.memexId, { actorUserId: on.actor.id, ...CTX })).rejects.toThrow(
      /is a milestone, and a milestone cannot be moved to another Memex/,
    );
    const still = await db.query.documents.findFirst({ where: (d, { eq: e }) => e(d.id, doc!.id) });
    expect(still?.memexId).toBe(on.memexId);
  });
});

describe("Spec-only verbs refuse an ms-N ref, naming the right path", () => {
  const cases: Array<[string, string, () => Record<string, unknown>, string]> = [
    ["task", "create", () => ({ verb: "create", ref: msRef, title: "x", description: "x" }), "its work is its Specs"],
    ["decision", "create", () => ({ verb: "create", ref: msRef, title: "x" }), "record the decision on one of its Specs"],
    ["spec", "update", () => ({ verb: "update", ref: msRef, title: "x" }), 'milestone(verb: "update")'],
    ["spec", "supersede", () => ({ verb: "supersede", ref: msRef, supersededBy: null }), "no phase lifecycle"],
    ["spec", "override", () => ({ verb: "override", ref: msRef, reason: "x" }), "no phase lifecycle"],
    ["assess_spec", "", () => ({ ref: msRef, mode: "phase", target: "build" }), "no phase lifecycle"],
    ["ground_spec", "", () => ({ ref: msRef, codebase_present: true }), "ground the milestone's Specs"],
    ["set_sensitive", "", () => ({ ref: msRef, sensitive: true }), "set it on one of the milestone's Specs"],
    ["list", "acs", () => ({ of: "acs", ref: msRef }), "get({ ref }) on the milestone"],
    ["list", "tasks", () => ({ of: "tasks", ref: msRef }), "list the tasks of one of its Specs"],
  ];

  for (const [tool, verb, args, remedy] of cases) {
    it(`${tool}${verb ? `:${verb}` : ""} refuses a milestone ref`, async () => {
      tagAc(AC(26));
      tagAc(AC(36));
      expectRefused(await call(on.actor.id, tool, args()), "does not apply to a milestone", remedy);
    });
  }

  // spec-598 dec-4 gave a milestone ref the `prompt` view, so `roles` (Spec refs only)
  // is the view that now stands for "a view a milestone ref does not take".
  // spec-651 removed the `roles` view this used to probe; `tests` is another Spec-and-AC
  // view a milestone ref does not take.
  it("get(view: tests) refuses a milestone ref, naming the views that apply", async () => {
    tagAc(AC(36));
    expectRefused(
      await call(on.actor.id, "get", { ref: msRef, view: "tests" }),
      'does not apply to a milestone ref',
      "content, export, prompt, history, burnup",
    );
  });

  it("spec claim, write_qa_report and spec place already refuse a non-Spec ref by its shape or type", async () => {
    tagAc(AC(36));
    expectRefused(await call(on.actor.id, "spec", { verb: "place", ref: msRef, top: true }), "must be a Spec ref");
    expect((await call(on.actor.id, "spec", { verb: "claim", ref: msRef })).isError).toBe(true);
    expect((await call(on.actor.id, "write_qa_report", { ref: msRef, content: "x" })).isError).toBe(true);
  });

  it("section and comment verbs still accept the milestone ref (the doc-like kind is kept)", async () => {
    tagAc(AC(36));
    const r = await call(on.actor.id, "section", { verb: "add", ref: msRef, sectionType: "goals", content: "Ship it" });
    expectOk(r);
  });
});

describe("archive, the tag_delete wording and the search kind", () => {
  it("milestone archive keeps the record; the milestone leaves the list", async () => {
    tagAc(AC(9));
    const made = expectOk(
      await call(on.actor.id, "milestone", {
        verb: "create",
        memex: memexOf(onSlugs),
        title: "To archive",
        owner: actorEmail,
        tag: { kind: "new", value: "to-archive" },
      }),
    );
    const ref = made.match(/ref: (\S+milestones\/ms-\d+)/)![1];
    const t = expectOk(await call(on.actor.id, "milestone", { verb: "archive", ref, reason: "Folded into another" }));
    expect(t).toContain(`ref: ${ref} archived`);
    const list = text(await call(on.actor.id, "list", { of: "milestones", memex: memexOf(onSlugs) }));
    expect(list).not.toContain(ref);
  });

  it("tag_delete no longer claims it is never blocked", () => {
    tagAc(AC(39));
    const spec = toolSpecs.find((s) => s.name === "tag_delete")!;
    expect(spec.description).not.toContain("never blocked");
    expect(spec.description).toContain("bound to a milestone is refused");
  });

  it("search_memex accepts kind 'milestone'", () => {
    tagAc(AC(39));
    const spec = toolSpecs.find((s) => s.name === "search_memex")!;
    const kind = spec.schema.kind as unknown as { safeParse: (v: unknown) => { success: boolean } };
    expect(kind.safeParse("milestone").success).toBe(true);
  });
});

// spec-603 t-4 (dec-1, ac-7): over MCP, `get` names the milestone's revision and `update`
// takes expectedRevision; a stale one is refused naming the conflict and writes nothing.
describe("milestone update — expectedRevision (spec-603)", () => {
  const AC_7 = "mindset-prod/memex-building-itself/specs/spec-603/acs/ac-7";

  it("get names the revision; a matching expectedRevision writes; a stale one is refused", async () => {
    tagAc(AC_7);
    const created = expectOk(
      await call(on.actor.id, "milestone", {
        verb: "create",
        memex: memexOf(onSlugs),
        title: "Revision over MCP",
        owner: actorEmail,
        tag: { kind: "new", value: "revision-over-mcp" },
      }),
    );
    const ref = created.match(new RegExp(`ref: (${memexOf(onSlugs)}/milestones/ms-\\d+) created`))![1];
    const revisionOf = async () => {
      const t = expectOk(await call(on.actor.id, "get", { ref }));
      const m = t.match(/Revision: (\d+)/);
      expect(m, t).not.toBeNull();
      return Number(m![1]);
    };
    expect(await revisionOf()).toBe(0);

    const link = { kind: "link", label: "R1", url: "https://example.com/r1" };
    const ok = expectOk(await call(on.actor.id, "milestone", { verb: "update", ref, references: [link], expectedRevision: 0 }));
    expect(ok).toContain("updated: references");
    expect(ok).toContain("revision 1");
    expect(await revisionOf()).toBe(1);

    const stale = await call(on.actor.id, "milestone", { verb: "update", ref, references: [], expectedRevision: 0 });
    expectRefused(stale, "has changed since you read it", "revision 1");
    expect(expectOk(await call(on.actor.id, "get", { ref }))).toContain("R1");
  });
});
