// spec-630: feature state against real Postgres and the real bus. Content is created
// through the ordinary services, so these tests prove the triggers a person or a coding
// agent actually fires.

import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import type { MemexFeatureState } from "@memex/shared";
import { db, runWithMemexId } from "../db/connection.js";
import { memexes, usageEvents } from "../db/schema.js";
import { bus, type ChangeEvent } from "./bus.js";
import { addComment } from "./comments.js";
import { createDocDraft } from "./documents.js";
import { createIssue, deleteIssue } from "./issues.js";
import { appendQaReport } from "./qa-reports.js";
import { createSkill } from "./skills/skills-service.js";
import { makeTestMemex } from "./test-helpers.js";
import {
  getFeatureContent,
  initialiseCutDownFeatures,
  noteVerifiedAcEvent,
  recordFirstAgentResult,
  recordFirstVerifiedAc,
  repairFeatureState,
  scheduleFeatureRepair,
  setFeatureEnabled,
  startMemexFeatureTriggers,
} from "./memex-features.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-630/acs/ac-${n}`;
const MCP = { channel: "mcp", actorName: "Test agent" } as const;
const REST = { channel: "rest_ui", actorName: "Test person" } as const;

let stopTriggers: () => void;
beforeAll(() => {
  stopTriggers = startMemexFeatureTriggers();
});
afterAll(() => stopTriggers());
beforeEach(() => vi.stubEnv("NEW_EXPERIENCE_ENABLED", "1"));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function stateOf(memexId: string): Promise<MemexFeatureState | null> {
  const [row] = await db
    .select({ featureState: memexes.featureState })
    .from(memexes)
    .where(eq(memexes.id, memexId));
  return row.featureState as MemexFeatureState | null;
}

async function cutDownMemex(prefix: string): Promise<string> {
  const memexId = await makeTestMemex(prefix);
  await initialiseCutDownFeatures(memexId, { channel: "server" });
  return memexId;
}

async function featureOn(memexId: string, slug: keyof MemexFeatureState["features"]) {
  await vi.waitFor(async () => {
    expect((await stateOf(memexId))?.features[slug]).toBeDefined();
  }, { timeout: 5000, interval: 25 });
  return (await stateOf(memexId))!.features[slug]!;
}

const inMemex = <T>(memexId: string, fn: () => Promise<T>) => runWithMemexId(memexId, fn);
const spec = (memexId: string, title = "A Spec", ctx: object = REST) =>
  inMemex(memexId, () => createDocDraft(memexId, title, "Why", "spec", undefined, undefined, undefined, ctx));
const SKILL_MD = (name: string) =>
  `---\nname: ${name}\ndescription: Does a useful thing for testing.\n---\n\nBody.\n`;

describe("initialiseCutDownFeatures", () => {
  it("starts an empty Memex with nothing on and leaves another Memex NULL", async () => {
    const memexId = await cutDownMemex("s630-init");
    const untouched = await makeTestMemex("s630-null");
    expect(await stateOf(memexId)).toEqual({ features: {} });
    expect(await stateOf(untouched)).toBeNull();
  });

  it("turns on what a returning user's existing content needs", async () => {
    tagAc(AC(14));
    const memexId = await makeTestMemex("s630-returning");
    const doc = await spec(memexId);
    await inMemex(memexId, () =>
      createIssue({ memexId, docId: doc.id, title: "Old issue", body: "b", type: "todo" }),
    );
    await inMemex(memexId, () => appendQaReport(memexId, doc.id, "Report", undefined, REST));
    await initialiseCutDownFeatures(memexId, { channel: "server" });
    const state = await stateOf(memexId);
    expect(state?.features.issues?.via).toBe("used");
    expect(state?.features["qa-reports"]?.via).toBe("used");
    expect(state?.features.drift).toBeUndefined();
    expect(state?.features.trails).toBeUndefined();
  });

  it("never rewrites a Memex that already has a state", async () => {
    const memexId = await cutDownMemex("s630-twice");
    await setFeatureEnabled(memexId, "drift", true, REST);
    const before = await stateOf(memexId);
    expect(await initialiseCutDownFeatures(memexId, { channel: "server" })).toBeNull();
    expect(await stateOf(memexId)).toEqual(before);
  });

  it("does nothing while the release switch is off", async () => {
    vi.stubEnv("NEW_EXPERIENCE_ENABLED", "");
    const memexId = await makeTestMemex("s630-switch");
    expect(await initialiseCutDownFeatures(memexId, { channel: "server" })).toBeNull();
    expect(await stateOf(memexId)).toBeNull();
  });
});

describe("features come on when used", () => {
  for (const [label, ctx] of [["REST", REST], ["MCP", MCP]] as const) {
    it(`${label}: a drift item, Issue, QA report and Skill each turn on their feature`, async () => {
      tagAc(AC(8));
      tagAc(AC(2));
      const memexId = await cutDownMemex("s630-used");
      const doc = await spec(memexId, "Host", REST);
      const standard = await inMemex(memexId, () =>
        createDocDraft(memexId, "Rule", "", "standard", undefined, undefined, undefined, REST),
      );
      const { addSection } = await import("./sections.js");
      const section = await inMemex(memexId, () =>
        addSection(memexId, standard.id, "rule", "Body", "Rule", undefined, REST),
      );
      await inMemex(memexId, () =>
        addComment(memexId, section.id, "Agent", "Code drifted", { type: "drift" }),
      );
      expect((await featureOn(memexId, "drift")).via).toBe("used");

      await inMemex(memexId, () =>
        createIssue({ memexId, docId: doc.id, title: "Bug", body: "b", type: "bug" }),
      );
      expect((await featureOn(memexId, "issues")).via).toBe("used");

      await inMemex(memexId, () => appendQaReport(memexId, doc.id, "Report", undefined, ctx));
      expect((await featureOn(memexId, "qa-reports")).via).toBe("used");

      await inMemex(memexId, () =>
        createSkill(memexId, { filename: "SKILL.md", skillMd: SKILL_MD(`skill-${ctx.channel.replace("_", "-")}`) }, ctx),
      );
      await featureOn(memexId, "skills");
    });
  }

  it("ignores an ordinary comment and a non-QA section", async () => {
    const memexId = await cutDownMemex("s630-quiet");
    const doc = await spec(memexId);
    const { addSection } = await import("./sections.js");
    const section = await inMemex(memexId, () =>
      addSection(memexId, doc.id, "context", "Body", "Context", undefined, REST),
    );
    await inMemex(memexId, () => addComment(memexId, section.id, "Person", "Hello"));
    await new Promise((r) => setTimeout(r, 100));
    expect((await stateOf(memexId))?.features).toEqual({});
  });

  it("leaves a NULL Memex NULL", async () => {
    tagAc(AC(13));
    const memexId = await makeTestMemex("s630-null-used");
    const doc = await spec(memexId, "By agent", MCP);
    await inMemex(memexId, () =>
      createIssue({ memexId, docId: doc.id, title: "Bug", body: "b", type: "bug" }),
    );
    await new Promise((r) => setTimeout(r, 100));
    expect(await stateOf(memexId)).toBeNull();
  });
});

describe("progressive unlocks", () => {
  it("the first MCP-created document unlocks Trails and Skills; seeds and people do not", async () => {
    tagAc(AC(9));
    tagAc(AC(7));
    const memexId = await cutDownMemex("s630-agent");
    await inMemex(memexId, () => createDocDraft(memexId, "Seed standard", "", "standard"));
    await spec(memexId, "By a person", REST);
    await new Promise((r) => setTimeout(r, 100));
    expect((await stateOf(memexId))?.firstAgentResultAt).toBeUndefined();

    await spec(memexId, "By the agent", MCP);
    expect((await featureOn(memexId, "trails")).via).toBe("unlocked");
    expect((await featureOn(memexId, "skills")).via).toBe("unlocked");
    expect((await stateOf(memexId))?.firstAgentResultAt).toEqual(expect.any(String));
  });

  it("a passing Spec AC event unlocks Insights (spec-646: not Pulse); other refs do not", async () => {
    tagAc(AC(9));
    tagAc(AC(7));
    tagAc("mindset-prod/memex-building-itself/specs/spec-646/acs/ac-6");
    const memexId = await cutDownMemex("s630-ac");
    noteVerifiedAcEvent(memexId, "ns/mx/standards/std-1/clauses/cl-1");
    noteVerifiedAcEvent(memexId, "ns/mx/milestones/ms-1/acs/ac-1");
    await new Promise((r) => setTimeout(r, 100));
    expect((await stateOf(memexId))?.firstVerifiedAcAt).toBeUndefined();

    noteVerifiedAcEvent(memexId, "ns/mx/specs/spec-1/acs/ac-1");
    expect((await featureOn(memexId, "insights")).via).toBe("unlocked");
    expect(Object.keys((await stateOf(memexId))?.features ?? {})).not.toContain("pulse");
  });
});

describe("feature.enabled telemetry", () => {
  const enabledEvents = (memexId: string) =>
    db
      .select()
      .from(usageEvents)
      .where(and(eq(usageEvents.memexId, memexId), eq(usageEvents.name, "feature.enabled")));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

  it("reports each feature once however many triggers race", async () => {
    const memexId = await cutDownMemex("s630-event");
    await Promise.all([1, 2, 3].map(() => recordFirstAgentResult(memexId, MCP)));
    await vi.waitFor(async () => expect(await enabledEvents(memexId)).toHaveLength(2));
    await settle();
    const rows = await enabledEvents(memexId);
    const props = rows.map((r) => r.props as { feature: string; how: string });
    expect(props.sort((a, b) => a.feature.localeCompare(b.feature))).toEqual([
      { feature: "skills", how: "unlocked" },
      { feature: "trails", how: "unlocked" },
    ]);
  });

  it("reports a manual switch on, but not a switch off or a Memex that already showed everything", async () => {
    const memexId = await cutDownMemex("s630-event-manual");
    await setFeatureEnabled(memexId, "issues", true, REST);
    await setFeatureEnabled(memexId, "issues", true, REST);
    await setFeatureEnabled(memexId, "issues", false, REST);
    await vi.waitFor(async () => expect(await enabledEvents(memexId)).toHaveLength(1));
    expect((await enabledEvents(memexId))[0]?.props).toEqual({ feature: "issues", how: "manual" });

    const allOn = await makeTestMemex("s630-event-null");
    await setFeatureEnabled(allOn, "issues", true, REST);
    await settle();
    expect(await enabledEvents(allOn)).toHaveLength(0);
  });
});

describe("what an automatic change stores", () => {
  it("is stored once and stays after its content is deleted", async () => {
    tagAc(AC(16));
    const memexId = await cutDownMemex("s630-once");
    const doc = await spec(memexId);
    const issue = await inMemex(memexId, () =>
      createIssue({ memexId, docId: doc.id, title: "First", body: "b", type: "bug" }),
    );
    const first = await featureOn(memexId, "issues");
    await inMemex(memexId, () =>
      createIssue({ memexId, docId: doc.id, title: "Second", body: "b", type: "bug" }),
    );
    await new Promise((r) => setTimeout(r, 100));
    await inMemex(memexId, () => deleteIssue(memexId, issue.id));
    await repairFeatureState(memexId);
    expect((await stateOf(memexId))?.features.issues).toEqual(first);
  });

  it("concurrent first results record one change", async () => {
    tagAc(AC(16));
    const memexId = await cutDownMemex("s630-race");
    const events: ChangeEvent[] = [];
    const off = bus.subscribe({ memexId, entity: "memex" }, (e) => events.push(e));
    await Promise.all([1, 2, 3].map(() => recordFirstAgentResult(memexId, MCP)));
    off();
    const changes = events.flatMap((e) => (e.payload?.featureChanges as unknown[]) ?? []);
    expect(changes).toHaveLength(2);
  });

  it("a failure storing it neither fails the content write nor goes unlogged", async () => {
    tagAc(AC(16));
    const memexId = await cutDownMemex("s630-fail");
    const failure = new Error("feature store down");
    const doc = await spec(memexId);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const realSelect = db.select.bind(db) as (fields?: object) => unknown;
    const select = vi.spyOn(db, "select").mockImplementation(((fields?: object) => {
      if (fields && "featureState" in fields) throw failure;
      return realSelect(fields);
    }) as typeof db.select);
    const issue = await inMemex(memexId, () =>
      createIssue({ memexId, docId: doc.id, title: "Still saved", body: "b", type: "bug" }),
    );
    expect(issue.title).toBe("Still saved");
    await vi.waitFor(() => {
      expect(errors.mock.calls.some((call) => call.includes(failure))).toBe(true);
    });
    select.mockRestore();
    expect((await stateOf(memexId))?.features.issues).toBeUndefined();
  });

  it("emits one memex change event carrying what changed", async () => {
    tagAc(AC(10));
    const memexId = await cutDownMemex("s630-event");
    const events: ChangeEvent[] = [];
    const off = bus.subscribe({ memexId, entity: "memex" }, (e) => events.push(e));
    await recordFirstVerifiedAc(memexId, { channel: "server" });
    off();
    expect(events).toHaveLength(1);
    expect(events[0].action).toBe("updated");
    expect(events[0].payload?.featureChanges).toEqual([
      { slug: "insights", on: true, via: "unlocked" },
    ]);
  });
});

describe("manual switches", () => {
  it("an admin's off stays off when more content or a milestone arrives", async () => {
    const memexId = await cutDownMemex("s630-manual");
    const doc = await spec(memexId);
    await setFeatureEnabled(memexId, "issues", true, REST);
    expect((await stateOf(memexId))?.features.issues?.via).toBe("manual");
    await setFeatureEnabled(memexId, "issues", false, REST);
    await setFeatureEnabled(memexId, "trails", false, REST);
    await inMemex(memexId, () =>
      createIssue({ memexId, docId: doc.id, title: "Bug", body: "b", type: "bug" }),
    );
    await recordFirstAgentResult(memexId, MCP);
    await repairFeatureState(memexId);
    const state = await stateOf(memexId);
    expect(state?.features.issues).toBeUndefined();
    expect(state?.features.trails).toBeUndefined();
    expect(state?.features.skills?.via).toBe("unlocked");
  });

  it("switching one off on a NULL Memex keeps every other feature on", async () => {
    tagAc(AC(13));
    const memexId = await makeTestMemex("s630-null-off");
    await setFeatureEnabled(memexId, "insights", false, REST);
    const state = await stateOf(memexId);
    expect(state?.features.insights).toBeUndefined();
    expect(state?.features.trails?.via).toBe("manual");
    expect(state?.features.scaffold?.via).toBe("manual");
  });

  it("refuses Milestones, which keeps its own switch", async () => {
    const memexId = await cutDownMemex("s630-ms");
    await expect(setFeatureEnabled(memexId, "milestones", true, REST)).rejects.toThrow(/Milestones/);
    expect((await stateOf(memexId))?.features).toEqual({});
  });
});

describe("repair", () => {
  async function missedContent(prefix: string) {
    // Created before the state exists, so no trigger could have seen it.
    const memexId = await cutDownMemex(prefix);
    stopTriggers();
    const doc = await spec(memexId, "Agent work", MCP);
    await inMemex(memexId, () =>
      createIssue({ memexId, docId: doc.id, title: "Missed", body: "b", type: "bug" }),
    );
    stopTriggers = startMemexFeatureTriggers();
    return memexId;
  }

  it("turns on a feature whose content exists after a missed event", async () => {
    tagAc(AC(17));
    const memexId = await missedContent("s630-repair");
    expect((await stateOf(memexId))?.features).toEqual({});
    await repairFeatureState(memexId);
    const state = await stateOf(memexId);
    expect(state?.features.issues?.via).toBe("used");
    expect(state?.features.trails?.via).toBe("unlocked");
    expect(state?.firstAgentResultAt).toEqual(expect.any(String));
  });

  it("is bounded: one scheduled run per Memex per window, and none for NULL", async () => {
    tagAc(AC(17));
    const memexId = await missedContent("s630-bounded");
    scheduleFeatureRepair(memexId);
    await featureOn(memexId, "issues");
    await setFeatureEnabled(memexId, "issues", false, REST);
    const reset = await stateOf(memexId);
    await db.update(memexes).set({ featureState: { ...reset!, off: {} } }).where(eq(memexes.id, memexId));
    scheduleFeatureRepair(memexId);
    await new Promise((r) => setTimeout(r, 100));
    expect((await stateOf(memexId))?.features.issues).toBeUndefined();

    const nullMemex = await makeTestMemex("s630-repair-null");
    await repairFeatureState(nullMemex);
    expect(await stateOf(nullMemex)).toBeNull();
  });

  it("reports which features already have content", async () => {
    const memexId = await missedContent("s630-content");
    const content = await getFeatureContent(memexId);
    expect(content).toMatchObject({ issues: true, trails: true, drift: false, scaffold: false });
    expect(content).not.toHaveProperty("pulse");
  });
});
