// spec-599 t-2 (dec-4; ac-19) — the burn-up's Archived line and "Archived n days before
// target" tile, derived from the milestone's own history rows by the pure series builder.
// No column holds them: given the same rows, the same answer; add a `restored` row and they
// are gone. The database side (readBurnup reads the archived / restored rows) is pinned in
// archive-restore.spec-599.integration.

import { describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { buildBurnup, type BurnupEventRow, type BurnupInput } from "./burnup-series.js";

const AC19 = "mindset-prod/memex-building-itself/specs/spec-599/acs/ac-19";
const START = new Date("2026-10-01T09:00:00Z");

let id = 0;
function row(kind: BurnupEventRow["kind"], at: string, extra: Partial<BurnupEventRow> = {}): BurnupEventRow {
  id += 1;
  return {
    id: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
    kind,
    specId: null,
    specHandle: null,
    fromValue: null,
    toValue: null,
    reason: null,
    actorName: null,
    createdAt: new Date(at),
    ...extra,
  };
}

function input(events: BurnupEventRow[], targetDate = "2026-10-20", now = new Date("2026-11-02T12:00:00Z")): BurnupInput {
  return {
    milestone: {
      handle: "ms-4",
      stage: "in_progress",
      startedAt: START,
      targetDate,
      doneAt: null,
      originalPlan: { targetDate, specs: [{ id: "s1", handle: "spec-1" }], acs: [] },
    },
    specs: [{ id: "s1", handle: "spec-1", title: "One", status: "build", member: true, doneBeforeStart: false }],
    events,
    now,
  };
}

describe("spec-599: the burn-up's archive, derived on read", () => {
  it("an archived row gives the Archived line and tile, and the series stops there", () => {
    tagAc(AC19);
    const archived = row("archived", "2026-10-15T16:30:00Z", { actorName: "Owner One", reason: "Folded into ms-2" });
    const b = buildBurnup(input([archived]));
    expect(b.archived).toEqual({
      at: archived.createdAt,
      date: "2026-10-15",
      byName: "Owner One",
      reason: "Folded into ms-2",
      daysBeforeTarget: 5,
      targetText: "Archived 5 days before target",
    });
    expect(b.until).toEqual(archived.createdAt);
    expect(b.points.at(-1)?.date).toBe("2026-10-15");
  });

  it("words one day, the target date itself and after the target", () => {
    tagAc(AC19);
    expect(buildBurnup(input([row("archived", "2026-10-19T23:00:00Z")])).archived?.targetText).toBe("Archived 1 day before target");
    expect(buildBurnup(input([row("archived", "2026-10-20T08:00:00Z")])).archived?.targetText).toBe("Archived on its target date");
    const late = buildBurnup(input([row("archived", "2026-10-27T08:00:00Z")]));
    expect(late.archived).toMatchObject({ daysBeforeTarget: -7, targetText: "Archived 7 days after target" });
  });

  it("a restored row after it clears both; a later archive brings them back", () => {
    tagAc(AC19);
    const now = new Date("2026-11-02T12:00:00Z");
    const restored = buildBurnup(input([row("archived", "2026-10-10T10:00:00Z"), row("restored", "2026-10-12T10:00:00Z")]));
    expect(restored.archived).toBeNull();
    expect(restored.until).toEqual(now);
    const again = buildBurnup(
      input([row("archived", "2026-10-10T10:00:00Z"), row("restored", "2026-10-12T10:00:00Z"), row("archived", "2026-10-18T10:00:00Z")]),
    );
    expect(again.archived?.date).toBe("2026-10-18");
  });

  it("a live milestone with no archive has none", () => {
    tagAc(AC19);
    expect(buildBurnup(input([])).archived).toBeNull();
  });
});
