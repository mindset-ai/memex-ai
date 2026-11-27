// spec-649 dec-1: the one-off scan that gives every Memex with no feature state one derived
// from its content. Run against real Postgres; scoped to this test's own Memexes so a
// parallel worker's rows are never touched (std-37).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import type { MemexFeatureState } from "@memex/shared";
import { db, runWithMemexId } from "../db/connection.js";
import { memexes } from "../db/schema.js";
import { createDocDraft } from "./documents.js";
import { createIssue } from "./issues.js";
import { deriveMissingFeatureStates, setFeatureEnabled, startMemexFeatureTriggers } from "./memex-features.js";
import { makeTestMemex } from "./test-helpers.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-649/acs/ac-${n}`;
const REST = { channel: "rest_ui", actorName: "Test person" } as const;

let stopTriggers: () => void;
beforeAll(() => {
  stopTriggers = startMemexFeatureTriggers();
});
afterAll(() => stopTriggers());

async function stateOf(memexId: string): Promise<MemexFeatureState | null> {
  const [row] = await db
    .select({ featureState: memexes.featureState })
    .from(memexes)
    .where(eq(memexes.id, memexId));
  return row.featureState as MemexFeatureState | null;
}

/** A Memex as every pre-spec-630 Memex is: some content, no state. */
async function legacyMemexWithAnIssue(prefix: string): Promise<string> {
  const memexId = await makeTestMemex(prefix);
  const doc = await runWithMemexId(memexId, () =>
    createDocDraft(memexId, "A Spec", "Why", "spec", undefined, undefined, undefined, REST),
  );
  await runWithMemexId(memexId, () =>
    createIssue({ memexId, docId: doc.id, title: "An issue", body: "b", type: "bug" }),
  );
  // The issue trigger only acts on a Memex that has a state; make sure none was written.
  await db.update(memexes).set({ featureState: null }).where(eq(memexes.id, memexId));
  return memexId;
}

describe("deriveMissingFeatureStates", () => {
  it("keeps features with content on and hides the rest, for a Memex with no state", async () => {
    tagAc(AC(6));
    tagAc(AC(4));
    const withIssue = await legacyMemexWithAnIssue("s649-derive");
    const empty = await makeTestMemex("s649-empty");

    const result = await deriveMissingFeatureStates({ onlyMemexIds: [withIssue, empty] });

    expect(result.written).toBe(2);
    const state = await stateOf(withIssue);
    expect(state?.features.issues?.via).toBe("used");
    for (const off of ["drift", "qa-reports", "skills", "trails", "pulse", "insights"] as const) {
      expect(state?.features[off], off).toBeUndefined();
    }
    expect(await stateOf(empty)).toEqual({ features: {} });
  });

  it("never touches a Memex that already has a state, and a second run writes nothing", async () => {
    tagAc(AC(6));
    const memexId = await legacyMemexWithAnIssue("s649-twice");
    const managed = await makeTestMemex("s649-managed");
    await setFeatureEnabled(managed, "drift", true, REST);
    const managedBefore = await stateOf(managed);

    const first = await deriveMissingFeatureStates({ onlyMemexIds: [memexId, managed] });
    expect(first.written).toBe(1);
    const derived = await stateOf(memexId);
    expect(await stateOf(managed)).toEqual(managedBefore);

    const second = await deriveMissingFeatureStates({ onlyMemexIds: [memexId, managed] });
    expect(second).toEqual({ scanned: 0, written: 0, derived: [] });
    expect(await stateOf(memexId)).toEqual(derived);
  });

  it("reports what would come on in a dry run and writes nothing", async () => {
    tagAc(AC(6));
    const memexId = await legacyMemexWithAnIssue("s649-dry");
    const result = await deriveMissingFeatureStates({ dryRun: true, onlyMemexIds: [memexId] });
    expect(result).toEqual({ scanned: 1, written: 0, derived: [{ memexId, on: ["issues"] }] });
    expect(await stateOf(memexId)).toBeNull();
  });

  it("an admin turns a hidden feature back on afterwards", async () => {
    tagAc(AC(4));
    const memexId = await makeTestMemex("s649-back-on");
    await deriveMissingFeatureStates({ onlyMemexIds: [memexId] });
    expect((await stateOf(memexId))?.features.drift).toBeUndefined();
    await setFeatureEnabled(memexId, "drift", true, REST);
    expect((await stateOf(memexId))?.features.drift?.via).toBe("manual");
  });
});
