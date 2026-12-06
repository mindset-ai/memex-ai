// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
// The `.ee` dirname is the license marker: tests for the Enterprise-only Slack integration.
//
// spec-616 t-9 (ac-10): the Slack SDK now loads at first use, so a failure to load it
// (missing from the image, a broken install, an interop change after a bump) happens
// at a call instead of at boot. Each call keeps its own contract:
//   - getSlackConnectionStatus's catch revokes the stored token, which is right only
//     when Slack rejected it, so a load failure must surface as an error instead;
//   - revokeOnSlack is best-effort by contract (its caller revokes locally whatever
//     happens on Slack's side), so it still returns false, and logs the error.
import { describe, expect, it, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";

const AC = "mindset-prod/memex-building-itself/specs/spec-616/acs/ac-10";

const findFirst = vi.fn(async () => ({
  ciphertext: new Uint8Array([1]),
  iv: new Uint8Array(),
  wrappedDek: new Uint8Array(),
  revokedAt: null,
}));
const dbUpdate = vi.fn();
const mutateFn = vi.fn();

vi.mock("../../../db/connection.js", () => ({
  db: { query: { userSlackTokens: { findFirst } }, update: dbUpdate },
}));
vi.mock("./crypto.js", () => ({ decryptToken: vi.fn(async () => "xoxp-fake-token"), encryptToken: vi.fn() }));
vi.mock("../../mutate.js", () => ({ mutate: (...args: unknown[]) => mutateFn(...args) }));
vi.mock("@slack/web-api", () => {
  throw new Error("cannot load @slack/web-api");
});

const { getSlackConnectionStatus, revokeOnSlack } = await import("./oauth.js");

describe("a Slack SDK that cannot load never reads as a rejected token", () => {
  it("getSlackConnectionStatus rejects and revokes nothing", async () => {
    tagAc(AC);
    await expect(getSlackConnectionStatus("user-1", null)).rejects.toThrow();
    expect(mutateFn).not.toHaveBeenCalled();
    expect(dbUpdate).not.toHaveBeenCalled();
  });

  it("revokeOnSlack stays best-effort: it returns false and logs the error", async () => {
    tagAc(AC);
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await revokeOnSlack("xoxp-fake-token")).toBe(false);
      expect(errorLog).toHaveBeenCalledWith(expect.stringContaining("[slack/revoke]"), expect.any(Error));
      expect(JSON.stringify(errorLog.mock.calls)).not.toContain("xoxp-fake-token");
    } finally {
      errorLog.mockRestore();
    }
  });
});
