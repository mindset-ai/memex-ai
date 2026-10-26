// spec-592 t-3 — the milestone pause adoption events (std-35; s-3 § Pausing a milestone).
// Two back-end outcomes are whitelisted bus names (the pause service's own `milestone/*`
// actions), each mirrored in EVENT-STANDARD.md. Unlike the stage moves, their props carry
// no handle: a count of the Specs paused with it only, never the handle or the reason.
//
// The proof that each name equals a REAL bus entity.action, and that the stored props are
// only the count, lives on the server
// (services/milestones/adoption-events.spec-592.integration.test.ts). This file pins the
// registry side. No spec-592 AC names the adoption events, so these tests carry no AC tag;
// the registry parity suite is their CI gate too.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { BACKEND_EVENT_NAMES, getUsageEventDef, type RegisteredEventName } from "./usage-events-registry.js";

const BACKEND: readonly RegisteredEventName[] = ["milestone.paused", "milestone.unpaused"];

const markdown = readFileSync(fileURLToPath(new URL("../EVENT-STANDARD.md", import.meta.url)), "utf8");

/** The bulleted event names under one `## ` heading of EVENT-STANDARD.md. */
function namesUnder(headingStart: string): Set<string> {
  const start = markdown.indexOf(`\n## ${headingStart}`);
  if (start < 0) throw new Error(`EVENT-STANDARD.md has no "## ${headingStart}" section`);
  const next = markdown.indexOf("\n## ", start + 1);
  const body = markdown.slice(start, next < 0 ? undefined : next);
  return new Set([...body.matchAll(/^-\s+`([a-z_]+\.[a-z_]+)`/gm)].map((m) => m[1]));
}

describe("spec-592 milestone pause adoption events (std-35)", () => {
  it("registers both back-end outcomes on the bus whitelist", () => {
    for (const name of BACKEND) {
      const def = getUsageEventDef(name);
      expect(def?.source, `${name} must be a back-end event`).toBe("backend");
      expect(def?.delivery ?? "bus").toBe("bus");
      expect(BACKEND_EVENT_NAMES).toContain(name);
    }
  });

  it("names a count as the only prop, and says the handle and the reason are never sent", () => {
    for (const name of BACKEND) {
      const description = getUsageEventDef(name)?.description ?? "";
      expect(description).toMatch(/props\.specCount/);
      expect(description).toMatch(/Never the milestone's handle or the reason/);
      expect(description).not.toMatch(/props\.handle/);
    }
  });

  it("mirrors both in EVENT-STANDARD.md under the back-end outcomes", () => {
    const backendDoc = namesUnder("Back-end outcomes");
    for (const name of BACKEND) expect(backendDoc.has(name), name).toBe(true);
  });
});
