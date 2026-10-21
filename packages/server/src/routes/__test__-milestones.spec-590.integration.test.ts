// spec-590 t-18 — the milestone block of the env-gated e2e seeding surface
// (routes/__test__.ts), driven over HTTP against a real test DB.
//
// std-28 cl-5: journeys seed ONLY through this surface, backed by the real services.
// So every case here seeds through the HTTP endpoint and then reads the result back
// through the milestone service's own reads (getMilestone / listMilestones) or the
// tables the services write, proving the seed went through createMilestone,
// updateMilestone, addMilestoneAc, the tag service, startMilestone, rankMilestone and
// reorderMilestoneSpecs rather than around them. It also covers t-5's follow-up: the
// /seed-tags endpoint now attributes its tag write to the seeding user (std-32).
//
// The env gate itself is pinned in __test__-milestones-gate.spec-590.regression.test.ts
// (it needs a module reset, so it lives in its own file).
//
// UNTAGGED on purpose: t-18 serves no AC (it is enabling work for journeys A and B,
// which t-19 / t-20 tag). Fixtures follow std-37: a per-worker, per-run unique user,
// org and Memex; made-up names only (std-31).

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Hono } from "hono";
import { and, eq, inArray } from "drizzle-orm";
import { testOnlyRouter } from "./__test__.js";
import { errorHandler } from "../middleware/error-handler.js";
import { db } from "../db/connection.js";
import { bus, type ChangeEvent } from "../services/bus.js";
import { documentTags, milestoneEvents, tags, users } from "../db/schema.js";
import {
  MILESTONES_DISABLED_MESSAGE,
  getMilestone,
  listMilestones,
  milestonesEnabled,
} from "../services/milestones/index.js";
import { linkTag, seedTag } from "../services/milestones/__test__/fixtures.js";

const app = new Hono();
app.onError(errorHandler);
app.route("/api/__test__", testOnlyRouter);

const runId = `${process.env.VITEST_POOL_ID ?? "0"}-${crypto.randomUUID().slice(0, 8)}`;
const actorEmail = `s590-t18-actor-${runId}@example.com`;
const assigneeEmail = `s590-t18-assignee-${runId}@example.com`;
const createdSlugs: string[] = [];
const createdEmails = [actorEmail, assigneeEmail];

async function post<T>(path: string, body: unknown): Promise<{ status: number; body: T }> {
  const res = await app.request(`/api/__test__${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as T };
}

async function postOk<T>(path: string, body: unknown): Promise<T> {
  const res = await post<T>(path, body);
  expect(res.status, `${path} → ${JSON.stringify(res.body)}`).toBe(200);
  return res.body;
}

interface Tenant {
  orgId: string;
  memexId: string;
  namespaceSlug: string;
  memexSlug: string;
}

let actorId: string;
let assigneeId: string;

/** A fresh org + Memex with the actor as administrator and the assignee as a member. */
async function seedTenant(label: string): Promise<Tenant> {
  const slug = `s590t18-${label}-${runId}`.toLowerCase();
  createdSlugs.push(slug);
  const tenant = await postOk<Tenant>("/seed-org", { ownerEmail: actorEmail, slug });
  await postOk("/org-add-member", { orgId: tenant.orgId, email: assigneeEmail });
  return tenant;
}

async function seedSpecs(memexId: string, titles: readonly string[]): Promise<Array<{ docId: string; handle: string }>> {
  const out: Array<{ docId: string; handle: string }> = [];
  for (const title of titles) {
    out.push(await postOk<{ docId: string; handle: string }>("/seed-spec", { memexId, title }));
  }
  return out;
}

async function captureBus(fn: () => Promise<void>): Promise<ChangeEvent[]> {
  const seen: ChangeEvent[] = [];
  const unsubscribe = bus.subscribe({}, (e) => seen.push(e));
  try {
    await fn();
  } finally {
    unsubscribe();
  }
  return seen;
}

interface SwitchBody {
  memexId: string;
  milestonesEnabled: boolean;
  check: {
    kind: string;
    ok: boolean;
    summary: string;
    clashCount: number;
    clashes: Array<{ kind: string; specs: Array<{ handle: string }> }>;
  };
}

interface SeededMilestoneBody {
  milestoneId: string;
  handle: string;
  ref: string;
  tag: { id: string; scope: string; value: string; label: string };
  sectionId: string | null;
  acs: Array<{ id: string; seq: number; handle: string; ref: string }>;
  specHandles: string[];
  started: boolean;
  placementWarnings: string[];
}

beforeAll(async () => {
  actorId = (await postOk<{ userId: string }>("/ensure-user", { email: actorEmail })).userId;
  await postOk("/user-name", { email: actorEmail, name: "Robin Fixture" });
  assigneeId = (await postOk<{ userId: string }>("/ensure-user", { email: assigneeEmail })).userId;
  await postOk("/user-name", { email: assigneeEmail, name: "Sky Fixture" });
});

afterAll(async () => {
  await post("/cleanup", { namespaceSlugs: createdSlugs }).catch(() => {});
  await db.delete(users).where(inArray(users.email, createdEmails)).catch(() => {});
});

describe("spec-590 t-18: POST /set-milestones-enabled", () => {
  it("switches Milestones on and off for a seeded Memex, on the bus", async () => {
    const t = await seedTenant("switch");
    expect(await milestonesEnabled(t.memexId)).toBe(false);

    const events = await captureBus(async () => {
      const on = await postOk<SwitchBody>("/set-milestones-enabled", {
        memexId: t.memexId,
        enabled: true,
        actorEmail,
      });
      expect(on).toMatchObject({ memexId: t.memexId, milestonesEnabled: true });
      // Through applyMilestoneSettings: the switch-on check ran and came back Ready.
      expect(on.check).toMatchObject({ kind: "switch_on", ok: true, summary: "Ready", clashes: [] });
    });
    expect(await milestonesEnabled(t.memexId)).toBe(true);
    // Attributed to the seeding user (std-32), not an anonymous server write.
    const switched = events.find((e) => e.entity === "memex" && e.action === "updated" && e.memexId === t.memexId);
    expect(switched).toMatchObject({ actorUserId: actorId, channel: "rest_ui" });

    const off = await postOk<SwitchBody>("/set-milestones-enabled", { memexId: t.memexId, enabled: false, actorEmail });
    expect(off).toMatchObject({ milestonesEnabled: false, check: { kind: "switch_off", ok: true } });
    expect(await milestonesEnabled(t.memexId)).toBe(false);
  });

  it("answers 409 with the check, and leaves the switch off, while a Spec carries two tags from the group (dec-13)", async () => {
    const t = await seedTenant("clash");
    const [spec] = await seedSpecs(t.memexId, ["Harbour lights survey"]);
    // Doubles predate the switch (the tag service's exclusivity never writes them), so
    // the fixture links them directly: setup only, not the surface under test.
    const one = await seedTag(t.memexId, "lantern");
    const two = await seedTag(t.memexId, "beacon");
    await linkTag(t.memexId, one, [spec.docId]);
    await linkTag(t.memexId, two, [spec.docId]);

    const refused = await post<{ error: string; code: string; check: SwitchBody["check"] }>(
      "/set-milestones-enabled",
      { memexId: t.memexId, enabled: true, actorEmail },
    );
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({
      error: "Update these first",
      code: "milestone_settings_clash",
      check: { kind: "switch_on", ok: false, summary: "Update these first", clashCount: 1 },
    });
    expect(refused.body.check.clashes[0]).toMatchObject({ kind: "two_tags", specs: [{ handle: spec.handle }] });
    expect(await milestonesEnabled(t.memexId)).toBe(false);
  });

  it("refuses an unknown seeding user, leaving the switch as it was", async () => {
    const t = await seedTenant("switchactor");
    const res = await post<{ error: string }>("/set-milestones-enabled", {
      memexId: t.memexId,
      enabled: true,
      actorEmail: `s590-t18-nobody-${runId}@example.com`,
    });
    expect(res.status).toBe(404);
    expect(await milestonesEnabled(t.memexId)).toBe(false);
  });

  it("refuses an unknown Memex and a malformed body", async () => {
    const missing = await post("/set-milestones-enabled", {
      memexId: "00000000-0000-4000-8000-000000000000",
      enabled: true,
      actorEmail,
    });
    expect(missing.status).toBe(404);
    const malformed = await post("/set-milestones-enabled", { memexId: "not-a-uuid", enabled: "yes" });
    expect(malformed.status).toBe(400);
  });
});

describe("spec-590 t-18: POST /seed-milestone", () => {
  let t: Tenant;
  let specs: Array<{ docId: string; handle: string }>;
  let seeded: SeededMilestoneBody;

  beforeAll(async () => {
    t = await seedTenant("seed");
    await postOk("/set-milestones-enabled", { memexId: t.memexId, enabled: true, actorEmail });
    specs = await seedSpecs(t.memexId, ["Lantern intake form", "Lantern export"]);
    seeded = await postOk<SeededMilestoneBody>("/seed-milestone", {
      memexId: t.memexId,
      actorEmail,
      title: "Lantern beta",
      ownerEmail: actorEmail,
      assigneeEmails: [assigneeEmail],
      targetDate: "2031-03-14",
      tag: { kind: "new", value: "lantern-beta" },
      needSection: { title: "Problem space", content: "Teams copy launch numbers by hand." },
      acs: ["A pilot team runs one launch end to end."],
      references: [{ kind: "link", label: "Pilot notes", url: "https://example.com/pilot" }],
      specDocIds: specs.map((s) => s.docId),
    });
  });

  it("returns the canonical refs and handles a journey navigates by", () => {
    expect(seeded.handle).toMatch(/^ms-\d+$/);
    expect(seeded.ref).toBe(`${t.namespaceSlug}/${t.memexSlug}/milestones/${seeded.handle}`);
    expect(seeded.tag).toMatchObject({ scope: "milestone", value: "lantern-beta", label: "milestone::lantern-beta" });
    expect(seeded.acs).toHaveLength(1);
    expect(seeded.acs[0].handle).toBe("ac-1");
    expect(seeded.acs[0].ref).toBe(`${seeded.ref}/acs/ac-1`);
    expect(seeded.sectionId).toEqual(expect.any(String));
    expect([...seeded.specHandles].sort()).toEqual(specs.map((s) => s.handle).sort());
    expect(seeded.started).toBe(false);
    expect(seeded.placementWarnings).toEqual([]);
  });

  it("wrote the milestone through the service: owner, assignee, target, need, AC, reference, members", async () => {
    const m = await getMilestone(t.memexId, seeded.milestoneId);
    expect(m).not.toBeNull();
    expect(m!.title).toBe("Lantern beta");
    expect(m!.stage).toBe("plan");
    expect(m!.owner?.userId).toBe(actorId);
    expect(m!.assignees.map((a) => a.userId)).toEqual([assigneeId]);
    expect(m!.targetDate).toBe("2031-03-14");
    expect(m!.sections.map((s) => [s.title, s.content])).toEqual([["Problem space", "Teams copy launch numbers by hand."]]);
    expect(m!.acs.map((a) => a.statement)).toEqual(["A pilot team runs one launch end to end."]);
    expect(m!.references).toEqual([{ kind: "link", label: "Pilot notes", url: "https://example.com/pilot" }]);
    expect(m!.specs.map((s) => s.handle).sort()).toEqual(specs.map((s) => s.handle).sort());
  });

  it("tagged the Specs through the tag service, attributed to the seeding user (std-32)", async () => {
    const links = await db
      .select({ docId: documentTags.docId, addedBy: documentTags.addedBy })
      .from(documentTags)
      .where(and(eq(documentTags.memexId, t.memexId), eq(documentTags.tagId, seeded.tag.id)));
    expect(links.map((l) => l.docId).sort()).toEqual(specs.map((s) => s.docId).sort());
    expect(links.every((l) => l.addedBy === actorId)).toBe(true);

    const joins = await db
      .select({ specHandle: milestoneEvents.specHandle, actor: milestoneEvents.actorUserId, channel: milestoneEvents.channel })
      .from(milestoneEvents)
      .where(and(eq(milestoneEvents.milestoneId, seeded.milestoneId), eq(milestoneEvents.kind, "spec_joined")));
    expect(joins.map((j) => j.specHandle).sort()).toEqual(specs.map((s) => s.handle).sort());
    expect(joins.every((j) => j.actor === actorId && j.channel === "rest_ui")).toBe(true);
  });

  it("starts a milestone when asked, recording its original plan", async () => {
    const [spec] = await seedSpecs(t.memexId, ["Harbor dashboard"]);
    const started = await postOk<SeededMilestoneBody>("/seed-milestone", {
      memexId: t.memexId,
      actorEmail,
      title: "Harbor launch",
      targetDate: "2031-06-01",
      tag: { kind: "new", value: "harbor-launch" },
      acs: ["Harbor reports go out weekly."],
      specDocIds: [spec.docId],
      start: true,
    });
    expect(started.started).toBe(true);
    const m = await getMilestone(t.memexId, started.milestoneId);
    expect(m!.stage).toBe("in_progress");
    expect(m!.owner?.userId).toBe(actorId);
    expect(m!.originalPlan).not.toBeNull();
    expect(m!.originalPlan!.specs.map((s) => s.handle)).toEqual([spec.handle]);
    expect(m!.originalPlan!.acs.map((a) => a.statement)).toEqual(["Harbor reports go out weekly."]);
    expect(m!.originalPlan!.targetDate).toBe("2031-06-01");
  });

  it("binds an existing tag in the group, counting the Specs that already carry it", async () => {
    const [spec] = await seedSpecs(t.memexId, ["Beacon alerts"]);
    const tagged = await postOk<{ applied: Array<{ id: string }> }>("/seed-tags", {
      memexId: t.memexId,
      docId: spec.docId,
      tags: ["milestone::beacon"],
      actorEmail,
    });
    const m = await postOk<SeededMilestoneBody>("/seed-milestone", {
      memexId: t.memexId,
      actorEmail,
      title: "Beacon",
      tag: { kind: "existing", tagId: tagged.applied[0].id },
    });
    expect(m.tag.id).toBe(tagged.applied[0].id);
    expect(m.specHandles).toEqual([spec.handle]);
  });

  it("is refused, with the switched-off message, when Milestones is off", async () => {
    const off = await seedTenant("off");
    const res = await post<{ error: string }>("/seed-milestone", {
      memexId: off.memexId,
      actorEmail,
      title: "Never written",
      tag: { kind: "new", value: "never" },
    });
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).toContain(MILESTONES_DISABLED_MESSAGE);
    expect(await listMilestones(off.memexId)).toEqual([]);
  });

  it("refuses an owner who is not a member of the Memex's org", async () => {
    const strangerEmail = `s590-t18-stranger-${runId}@example.com`;
    createdEmails.push(strangerEmail);
    await postOk("/ensure-user", { email: strangerEmail });
    const res = await post("/seed-milestone", {
      memexId: t.memexId,
      actorEmail,
      ownerEmail: strangerEmail,
      title: "Stranger owned",
      tag: { kind: "new", value: "stranger" },
    });
    expect(res.status).toBe(400);
  });

  it("refuses an unknown seeding user", async () => {
    const res = await post("/seed-milestone", {
      memexId: t.memexId,
      actorEmail: `s590-t18-nobody-${runId}@example.com`,
      title: "Nobody",
      tag: { kind: "new", value: "nobody" },
    });
    expect(res.status).toBe(404);
  });
});

describe("spec-590 t-18: membership, start, rank and order endpoints", () => {
  let t: Tenant;
  const handles: string[] = [];
  let specs: Array<{ docId: string; handle: string }>;

  beforeAll(async () => {
    t = await seedTenant("rank");
    await postOk("/set-milestones-enabled", { memexId: t.memexId, enabled: true, actorEmail });
    for (const [title, value] of [
      ["Quill one", "quill-one"],
      ["Quill two", "quill-two"],
      ["Quill three", "quill-three"],
    ]) {
      const m = await postOk<SeededMilestoneBody>("/seed-milestone", {
        memexId: t.memexId,
        actorEmail,
        title,
        tag: { kind: "new", value },
      });
      handles.push(m.handle);
    }
    specs = await seedSpecs(t.memexId, ["Quill alpha", "Quill beta", "Quill gamma"]);
  });

  it("POST /tag-specs-into-milestone tags Specs with the milestone's bound tag, recording the reason", async () => {
    const joined = await postOk<{ tag: string; specHandles: string[]; placementWarnings: string[] }>(
      "/tag-specs-into-milestone",
      { memexId: t.memexId, handle: handles[0], specDocIds: specs.map((s) => s.docId), reason: "Seeded for a journey", actorEmail },
    );
    expect(joined.tag).toBe("milestone::quill-one");
    expect(joined.specHandles).toEqual(specs.map((s) => s.handle));
    expect(joined.placementWarnings).toEqual([]);

    const reasons = await db
      .select({ reason: milestoneEvents.reason })
      .from(milestoneEvents)
      .where(and(eq(milestoneEvents.memexId, t.memexId), eq(milestoneEvents.kind, "spec_joined")));
    expect(reasons.length).toBe(3);
    expect(reasons.every((r) => r.reason === "Seeded for a journey")).toBe(true);
  });

  it("POST /reorder-milestone-specs re-orders the milestone's Specs in board order", async () => {
    const reversed = [...specs].reverse().map((s) => s.handle);
    const res = await postOk<{ order: string[]; moved: string[] }>("/reorder-milestone-specs", {
      memexId: t.memexId,
      handle: handles[0],
      specHandles: reversed,
      actorEmail,
    });
    expect(res.order).toEqual(reversed);
    const id = (await listMilestones(t.memexId)).find((m) => m.handle === handles[0])!.id;
    const m = await getMilestone(t.memexId, id);
    expect(m!.specs.map((s) => s.handle)).toEqual(reversed);
  });

  it("POST /reorder-milestone-specs refuses a list that is not exactly the milestone's Specs", async () => {
    const res = await post<{ error: string }>("/reorder-milestone-specs", {
      memexId: t.memexId,
      handle: handles[0],
      specHandles: [specs[0].handle],
      actorEmail,
    });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain("Current order");
  });

  it("POST /rank-milestones sets the whole rank order, and it holds", async () => {
    const wanted = [handles[2], handles[0], handles[1]];
    const res = await postOk<{ order: Array<{ handle: string; position: number }> }>("/rank-milestones", {
      memexId: t.memexId,
      order: wanted,
      actorEmail,
    });
    expect(res.order).toEqual(wanted.map((handle, i) => ({ handle, position: i + 1 })));
    expect((await listMilestones(t.memexId)).map((m) => m.handle)).toEqual(wanted);

    const ranked = await db
      .select({ actor: milestoneEvents.actorUserId })
      .from(milestoneEvents)
      .where(and(eq(milestoneEvents.memexId, t.memexId), eq(milestoneEvents.kind, "rank_changed")));
    expect(ranked.length).toBeGreaterThan(0);
    expect(ranked.every((r) => r.actor === actorId)).toBe(true);
  });

  it("POST /rank-milestones refuses an order that repeats a handle", async () => {
    const res = await post("/rank-milestones", { memexId: t.memexId, order: [handles[0], handles[0]] });
    expect(res.status).toBe(400);
  });

  it("POST /start-milestone starts a milestone that has a Spec and a target", async () => {
    // quill-two has no Specs and no target yet: Start is refused, naming both.
    const refused = await post<{ error: string }>("/start-milestone", { memexId: t.memexId, handle: handles[1], actorEmail });
    expect(refused.status).toBe(400);

    await postOk("/tag-specs-into-milestone", {
      memexId: t.memexId,
      handle: handles[1],
      specDocIds: [specs[0].docId],
      actorEmail,
    });
    const noTarget = await post<{ error: string }>("/start-milestone", { memexId: t.memexId, handle: handles[1], actorEmail });
    expect(noTarget.status, "no target yet").toBe(400);

    const [spec] = await seedSpecs(t.memexId, ["Quill delta"]);
    const ready = await postOk<SeededMilestoneBody>("/seed-milestone", {
      memexId: t.memexId,
      actorEmail,
      title: "Quill four",
      targetDate: "2031-09-30",
      tag: { kind: "new", value: "quill-four" },
      specDocIds: [spec.docId],
    });
    expect(ready.started).toBe(false);
    const started = await postOk<{ handle: string; startedAt: string; originalPlan: { specs: Array<{ handle: string }> } }>(
      "/start-milestone",
      { memexId: t.memexId, handle: ready.handle, actorEmail },
    );
    expect(started.handle).toBe(ready.handle);
    expect(started.originalPlan.specs.map((s) => s.handle)).toEqual([spec.handle]);
    const m = await getMilestone(t.memexId, ready.milestoneId);
    expect(m!.stage).toBe("in_progress");
    expect(m!.originalPlan).not.toBeNull();
  });

  it("GET /milestone and GET /milestones read back through the service", async () => {
    const list = await app.request(`/api/__test__/milestones?memexId=${t.memexId}`);
    expect(list.status).toBe(200);
    const { milestones } = (await list.json()) as { milestones: Array<{ handle: string; position: number }> };
    // The three ranked above, then the one the start case seeded (a new milestone ranks last).
    expect(milestones.map((m) => m.handle).slice(0, 3)).toEqual([handles[2], handles[0], handles[1]]);
    expect(milestones.map((m) => m.position)).toEqual(milestones.map((_, i) => i + 1));

    const one = await app.request(`/api/__test__/milestone?memexId=${t.memexId}&handle=${handles[0]}`);
    expect(one.status).toBe(200);
    const { milestone } = (await one.json()) as { milestone: { handle: string; ref: string; specs: unknown[] } };
    expect(milestone.handle).toBe(handles[0]);
    expect(milestone.ref).toBe(`${t.namespaceSlug}/${t.memexSlug}/milestones/${handles[0]}`);
    expect(milestone.specs).toHaveLength(2);

    const absent = await app.request(`/api/__test__/milestone?memexId=${t.memexId}&handle=ms-999`);
    expect(absent.status).toBe(404);
  });
});

describe("spec-590 t-18: a refused seed writes nothing (std-53: validation hoisted above the first write)", () => {
  let t: Tenant;
  let spec: { docId: string; handle: string };

  beforeAll(async () => {
    t = await seedTenant("refuse");
    await postOk("/set-milestones-enabled", { memexId: t.memexId, enabled: true, actorEmail });
    [spec] = await seedSpecs(t.memexId, ["Harbor tide tables"]);
  });

  /** Nothing of a milestone exists in the tenant: no milestone, no tag in the group, no history. */
  async function expectNothingWritten(): Promise<void> {
    expect(await listMilestones(t.memexId)).toEqual([]);
    const groupTags = await db
      .select({ id: tags.id })
      .from(tags)
      .where(and(eq(tags.memexId, t.memexId), eq(tags.scope, "milestone")));
    expect(groupTags).toEqual([]);
    const history = await db
      .select({ id: milestoneEvents.id })
      .from(milestoneEvents)
      .where(eq(milestoneEvents.memexId, t.memexId));
    expect(history).toEqual([]);
  }

  const base = () => ({
    memexId: t.memexId,
    actorEmail,
    title: "Harbor",
    tag: { kind: "new", value: "harbor" },
  });

  it.each([
    ["start without a target date", { start: true, specDocIds: ["<spec>"] }],
    ["start without a Spec", { start: true, targetDate: "2031-05-01" }],
    ["a target date that is not a calendar date", { targetDate: "2031-02-30" }],
    ["an AC statement over 2,000 characters", { acs: ["Fine.", "x".repeat(2001)] }],
    ["a reference that is not an http(s) link", { references: [{ kind: "link", label: "Bad", url: "javascript:alert(1)" }] }],
    ["a document that is not a live Spec in the Memex", { specDocIds: ["00000000-0000-4000-8000-000000000000"] }],
  ])("POST /seed-milestone refuses %s with 400, before creating anything", async (_label, extra) => {
    const body = { ...base(), ...extra } as Record<string, unknown>;
    if (Array.isArray(body.specDocIds)) {
      body.specDocIds = (body.specDocIds as string[]).map((id) => (id === "<spec>" ? spec.docId : id));
    }
    const res = await post<{ error: string }>("/seed-milestone", body);
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    await expectNothingWritten();
  });

  it("so the same seed, corrected, then succeeds with the same tag (no half-seeded milestone blocks it)", async () => {
    const m = await postOk<SeededMilestoneBody>("/seed-milestone", {
      ...base(),
      targetDate: "2031-05-01",
      specDocIds: [spec.docId],
      start: true,
    });
    expect(m).toMatchObject({ started: true, tag: { label: "milestone::harbor" }, specHandles: [spec.handle] });
  });

  it("POST /rank-milestones resolves every handle first: an unknown one moves nothing", async () => {
    const second = await postOk<SeededMilestoneBody>("/seed-milestone", {
      ...base(),
      title: "Harbor two",
      tag: { kind: "new", value: "harbor-two" },
    });
    const before = (await listMilestones(t.memexId)).map((m) => m.handle);
    expect(before[before.length - 1]).toBe(second.handle);

    const res = await post<{ error: string }>("/rank-milestones", {
      memexId: t.memexId,
      order: [second.handle, "ms-999"],
      actorEmail,
    });
    expect(res.status).toBe(404);
    expect(res.body.error).toContain("ms-999");
    expect((await listMilestones(t.memexId)).map((m) => m.handle)).toEqual(before);
    const ranked = await db
      .select({ id: milestoneEvents.id })
      .from(milestoneEvents)
      .where(and(eq(milestoneEvents.memexId, t.memexId), eq(milestoneEvents.kind, "rank_changed")));
    expect(ranked).toEqual([]);
  });

  it("GET /milestone and GET /milestones answer 400, not 500, to a malformed memexId or handle", async () => {
    const badMemex = await app.request(`/api/__test__/milestone?memexId=not-a-uuid&handle=ms-1`);
    expect(badMemex.status).toBe(400);
    const badHandle = await app.request(`/api/__test__/milestone?memexId=${t.memexId}&handle=spec-1`);
    expect(badHandle.status).toBe(400);
    const missingHandle = await app.request(`/api/__test__/milestone?memexId=${t.memexId}`);
    expect(missingHandle.status).toBe(400);
    const badList = await app.request(`/api/__test__/milestones?memexId=not-a-uuid`);
    expect(badList.status).toBe(400);
  });
});

describe("spec-590 t-18 (t-5 follow-up): POST /seed-tags is attributed (std-32)", () => {
  it("stamps the seeding user on the tag link and the bus event", async () => {
    const t = await seedTenant("tags");
    const [spec] = await seedSpecs(t.memexId, ["Copper notes"]);
    const events = await captureBus(async () => {
      await postOk("/seed-tags", { memexId: t.memexId, docId: spec.docId, tags: ["area::copper"], actorEmail });
    });
    const updated = events.filter((e) => e.entity === "document" && e.action === "updated" && e.docId === spec.docId);
    expect(updated.length).toBeGreaterThan(0);
    expect(updated.every((e) => e.actorUserId === actorId && e.channel === "rest_ui")).toBe(true);
    const [link] = await db
      .select({ addedBy: documentTags.addedBy })
      .from(documentTags)
      .where(eq(documentTags.docId, spec.docId));
    expect(link.addedBy).toBe(actorId);
  });

  it("defaults to the e2e seeding user, dev@memex.ai, when no actor is named", async () => {
    const dev = (await postOk<{ userId: string }>("/ensure-user", { email: "dev@memex.ai" })).userId;
    const t = await seedTenant("tagsdefault");
    const [spec] = await seedSpecs(t.memexId, ["Copper defaults"]);
    const events = await captureBus(async () => {
      await postOk("/seed-tags", { memexId: t.memexId, docId: spec.docId, tags: ["area::copper"] });
    });
    const updated = events.filter((e) => e.entity === "document" && e.action === "updated" && e.docId === spec.docId);
    expect(updated.length).toBeGreaterThan(0);
    expect(updated.every((e) => e.actorUserId === dev)).toBe(true);
  });
});

describe("spec-590 t-18: /cleanup tears down a tenant that holds milestones", () => {
  it("removes the namespace, its milestones and their tags without a constraint error", async () => {
    const t = await seedTenant("cleanup");
    await postOk("/set-milestones-enabled", { memexId: t.memexId, enabled: true, actorEmail });
    const [spec] = await seedSpecs(t.memexId, ["Ember intake"]);
    await postOk("/seed-milestone", {
      memexId: t.memexId,
      actorEmail,
      title: "Ember",
      targetDate: "2031-01-01",
      tag: { kind: "new", value: "ember" },
      specDocIds: [spec.docId],
      start: true,
    });
    const slug = createdSlugs.pop()!;
    const res = await post("/cleanup", { namespaceSlugs: [slug] });
    expect(res.status).toBe(200);
    expect(await listMilestones(t.memexId)).toEqual([]);
  });
});
