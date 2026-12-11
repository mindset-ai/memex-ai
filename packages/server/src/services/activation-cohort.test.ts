// spec-427 t-5 (ac-8) — the pure cohort ladder, reshaped by spec-693 dec-7: the connected
// email keys on "no first agent result" (tool calls no longer matter), and a person who
// copied the command and never connected gets the copied variant. Exactly one cohort, or none.
import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { classifyActivationCohort, type ActivationSignals } from "./activation-cohort.js";

const AC8 = "mindset-prod/memex-building-itself/specs/spec-427/acs/ac-8";
const AC693 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-693/acs/ac-${n}`;
const VERIFIED = new Date("2026-06-01T00:00:00Z");

const signals = (o: Partial<ActivationSignals>): ActivationSignals => ({
  emailVerifiedAt: null,
  mcpConnected: false,
  copiedCommand: false,
  hasFirstAgentResult: false,
  hasSpec: false,
  ...o,
});

describe("classifyActivationCohort", () => {
  it("connected with no first agent result → the connected email, Spec or not", () => {
    tagAc(AC693(16));
    expect(classifyActivationCohort(signals({ mcpConnected: true }))).toBe("connected_inactive");
    expect(classifyActivationCohort(signals({ mcpConnected: true, hasSpec: true }))).toBe("connected_inactive");
  });

  it("a first agent result ends both spec-693 emails", () => {
    tagAc(AC693(17));
    expect(classifyActivationCohort(signals({ mcpConnected: true, hasFirstAgentResult: true }))).toBeNull();
    expect(
      classifyActivationCohort(signals({ copiedCommand: true, hasFirstAgentResult: true, hasSpec: true })),
    ).toBeNull();
  });

  it("copied the command, never connected → the copied variant, in place of the early nudge", () => {
    tagAc(AC693(17));
    expect(classifyActivationCohort(signals({ copiedCommand: true, emailVerifiedAt: VERIFIED }))).toBe(
      "copied_not_connected",
    );
  });

  it("signed-in-but-dormant: verified signup, never connected, never copied → the early nudge", () => {
    tagAc(AC8);
    expect(classifyActivationCohort(signals({ emailVerifiedAt: VERIFIED }))).toBe("signed_in_dormant");
  });

  it("a created spec ends the early nudge", () => {
    tagAc(AC8);
    expect(classifyActivationCohort(signals({ emailVerifiedAt: VERIFIED, hasSpec: true }))).toBeNull();
  });

  it("an unverified, unconnected user qualifies for nothing", () => {
    tagAc(AC8);
    expect(classifyActivationCohort(signals({}))).toBeNull();
  });

  it("mutual exclusivity: connecting wins over having copied and being verified", () => {
    tagAc(AC8);
    expect(
      classifyActivationCohort(signals({ mcpConnected: true, copiedCommand: true, emailVerifiedAt: VERIFIED })),
    ).toBe("connected_inactive");
  });
});
