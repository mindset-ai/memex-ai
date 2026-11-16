// spec-591 t-15 — the sign-off adoption events (std-35; s-3 § Adoption events). Three
// back-end outcomes are whitelisted bus names (the stage machine's own `milestone/*`
// actions), and three front-end intents are registered for the sign-off UI's track()
// calls; every one is mirrored in EVENT-STANDARD.md under its own section.
//
// The proof that each back-end name equals a REAL bus entity.action lives on the server
// (services/milestones/adoption-events.spec-591.integration.test.ts), where the stage
// machine and the back-end sink are reachable. This file pins the registry side. It also
// owns the exact set of milestone events across spec-590 and spec-591, so a third Spec
// that adds one has to say so here.
//
// No spec-591 AC names the adoption events (s-3 lists them under Architecture), so these
// tests carry no AC tag; the registry parity suite (usage-events-standard.test.ts) is
// their CI gate as well.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  BACKEND_EVENT_NAMES,
  USAGE_EVENT_REGISTRY,
  getUsageEventDef,
  isFrontendEvent,
  type RegisteredEventName,
} from "./usage-events-registry.js";

const BACKEND: readonly RegisteredEventName[] = ["milestone.signed_off", "milestone.done", "milestone.reopened"];

const FRONTEND: readonly RegisteredEventName[] = [
  "milestone.guide_opened",
  "milestone.ac_accepted",
  "milestone.leftover_settled",
];

// spec-590's milestone events (its own file pins them; restated here for the exact set).
const SPEC_590: readonly RegisteredEventName[] = [
  "milestone.created",
  "milestone.started",
  "milestone.ranked",
  "milestone.archived",
  "settings.milestones_toggled",
  "milestone.prompt_copied",
  "milestone.spec_added",
  "milestone.order_drag",
  "milestones.rerank_drag",
];

// spec-592 t-3's pause outcomes (its own file, usage-events-registry.spec-592.test.ts, pins
// them), restated here for the exact set.
const SPEC_592: readonly RegisteredEventName[] = ["milestone.paused", "milestone.unpaused"];

const markdown = readFileSync(fileURLToPath(new URL("../EVENT-STANDARD.md", import.meta.url)), "utf8");

/** The bulleted event names under one `## ` heading of EVENT-STANDARD.md. */
function namesUnder(headingStart: string): Set<string> {
  const start = markdown.indexOf(`\n## ${headingStart}`);
  if (start < 0) throw new Error(`EVENT-STANDARD.md has no "## ${headingStart}" section`);
  const next = markdown.indexOf("\n## ", start + 1);
  const body = markdown.slice(start, next < 0 ? undefined : next);
  return new Set([...body.matchAll(/^-\s+`([a-z_]+\.[a-z_]+)`/gm)].map((m) => m[1]));
}

const desc = (name: string) => getUsageEventDef(name)?.description ?? "";

describe("spec-591 sign-off adoption events (std-35)", () => {
  it("registers the three back-end outcomes on the bus whitelist", () => {
    for (const name of BACKEND) {
      const def = getUsageEventDef(name);
      expect(def?.source, `${name} must be a back-end event`).toBe("backend");
      // Bus-delivered (the default), so the back-end sink mirrors it (std-35 cl-9).
      expect(def?.delivery ?? "bus").toBe("bus");
      expect(BACKEND_EVENT_NAMES).toContain(name);
    }
  });

  it("registers the three front-end intents, none of them on the bus whitelist", () => {
    for (const name of FRONTEND) {
      expect(isFrontendEvent(name), `${name} must be a front-end event`).toBe(true);
      expect(BACKEND_EVENT_NAMES).not.toContain(name);
    }
  });

  it("the milestone events are exactly spec-590's, spec-591's and spec-592's", () => {
    const milestoneNames = USAGE_EVENT_REGISTRY.map((e) => e.name).filter((n) =>
      /^(milestones?\.|settings\.milestones_)/.test(n),
    );
    expect(new Set(milestoneNames)).toEqual(new Set([...SPEC_590, ...BACKEND, ...FRONTEND, ...SPEC_592]));
    // No accidental duplicate entry hiding behind the Set.
    expect(milestoneNames.length).toBe(SPEC_590.length + BACKEND.length + FRONTEND.length + SPEC_592.length);
  });

  it("names each front-end intent's props, enums and bools only (s-3)", () => {
    expect(desc("milestone.guide_opened")).toMatch(/props\.stage is plan \| in_progress \| sign_off \| done/);
    expect(desc("milestone.ac_accepted")).toMatch(/props\.with_exception \(bool\)/);
    expect(desc("milestone.leftover_settled")).toMatch(/props\.kind is wont_do \| move \| wont_fix \| task \| spec/);
  });

  it("names each back-end outcome's props: the ms-N handle and the stage keys", () => {
    for (const name of BACKEND) {
      expect(desc(name)).toMatch(/props\.handle \(ms-N\)/);
      expect(desc(name)).toMatch(/props\.from \/ props\.to/);
    }
  });

  it("mirrors every entry in EVENT-STANDARD.md under the matching section", () => {
    const frontendDoc = namesUnder("Front-end events");
    const backendDoc = namesUnder("Back-end outcomes");
    for (const name of FRONTEND) expect(frontendDoc.has(name), `${name} in the front-end section`).toBe(true);
    for (const name of BACKEND) expect(backendDoc.has(name), `${name} in the back-end section`).toBe(true);
  });
});
