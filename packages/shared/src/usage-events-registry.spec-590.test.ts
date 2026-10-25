// spec-590 t-11 — the milestone adoption events (std-35). Four back-end outcomes are
// whitelisted bus names and five front-end interactions are registered for the UI tasks'
// track() calls; every one is mirrored in EVENT-STANDARD.md under its own section.
//
// The proof that each back-end name equals a REAL bus entity.action lives on the server
// (services/milestones/adoption-events.spec-590.integration.test.ts), where the bus types
// and the milestone service are reachable. This file pins the registry side.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  BACKEND_EVENT_NAMES,
  USAGE_EVENT_REGISTRY,
  getUsageEventDef,
  isFrontendEvent,
  type RegisteredEventName,
} from "./usage-events-registry.js";

const AC40 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-40";

const BACKEND: readonly RegisteredEventName[] = [
  "milestone.created",
  "milestone.started",
  "milestone.ranked",
  "milestone.archived",
];

const FRONTEND: readonly RegisteredEventName[] = [
  "settings.milestones_toggled",
  "milestone.prompt_copied",
  "milestone.spec_added",
  "milestone.order_drag",
  "milestones.rerank_drag",
];

// spec-591 t-15 added the sign-off events and spec-592 t-3 the pause events; their own
// files (usage-events-registry.spec-591.test.ts, .spec-592.test.ts) pin them. They are
// listed here only so the exact-set check below stays exact rather than becoming a subset check.
const LATER_SPECS: readonly RegisteredEventName[] = [
  "milestone.signed_off",
  "milestone.done",
  "milestone.reopened",
  "milestone.guide_opened",
  "milestone.ac_accepted",
  "milestone.leftover_settled",
  "milestone.paused",
  "milestone.unpaused",
];

const markdown = readFileSync(fileURLToPath(new URL("../EVENT-STANDARD.md", import.meta.url)), "utf8");

/** The bulleted event names under one `## ` heading of EVENT-STANDARD.md. */
function namesUnder(headingStart: string): Set<string> {
  const start = markdown.indexOf(`\n## ${headingStart}`);
  if (start < 0) throw new Error(`EVENT-STANDARD.md has no "## ${headingStart}" section`);
  const next = markdown.indexOf("\n## ", start + 1);
  const body = markdown.slice(start, next < 0 ? undefined : next);
  return new Set([...body.matchAll(/^-\s+`([a-z_]+\.[a-z_]+)`/gm)].map((m) => m[1]));
}

describe("spec-590 milestone adoption events (std-35)", () => {
  it("registers the four back-end outcomes on the bus whitelist", () => {
    tagAc(AC40);
    for (const name of BACKEND) {
      const def = getUsageEventDef(name);
      expect(def?.source, `${name} must be a back-end event`).toBe("backend");
      // Bus-delivered (the default), so the back-end sink mirrors it (std-35 cl-9).
      expect(def?.delivery ?? "bus").toBe("bus");
      expect(BACKEND_EVENT_NAMES).toContain(name);
    }
  });

  it("registers the five front-end interactions, none of them on the bus whitelist", () => {
    tagAc(AC40);
    for (const name of FRONTEND) {
      expect(isFrontendEvent(name), `${name} must be a front-end event`).toBe(true);
      expect(BACKEND_EVENT_NAMES).not.toContain(name);
    }
  });

  it("adds no other milestone event (the set is exactly the Spec's)", () => {
    tagAc(AC40);
    const milestoneNames = USAGE_EVENT_REGISTRY.map((e) => e.name).filter((n) =>
      /^(milestones?\.|settings\.milestones_)/.test(n),
    );
    expect(new Set(milestoneNames)).toEqual(new Set([...BACKEND, ...FRONTEND, ...LATER_SPECS]));
  });

  // Pins description wording only (a regex over prose), so it carries no AC tag.
  it("pins the description wording that names each event's props", () => {
    const desc = (name: RegisteredEventName) => getUsageEventDef(name)?.description ?? "";
    expect(desc("settings.milestones_toggled")).toMatch(/props\.on \(bool\)/);
    expect(desc("milestone.spec_added")).toMatch(/props\.via is search \| move_here/);
    expect(desc("milestone.created")).toMatch(/props\.joinedSpecCount/);
    expect(desc("milestone.ranked")).toMatch(/props\.from \/ props\.to/);
    for (const name of ["milestone.prompt_copied", "milestone.order_drag", "milestones.rerank_drag"] as const) {
      expect(desc(name)).toMatch(/No props/);
    }
  });

  it("mirrors every entry in EVENT-STANDARD.md under the matching section", () => {
    tagAc(AC40);
    const frontendDoc = namesUnder("Front-end events");
    const backendDoc = namesUnder("Back-end outcomes");
    for (const name of FRONTEND) expect(frontendDoc.has(name), `${name} in the front-end section`).toBe(true);
    for (const name of BACKEND) expect(backendDoc.has(name), `${name} in the back-end section`).toBe(true);
  });
});
