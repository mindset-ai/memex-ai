// spec-616 t-9 (ac-10): the Slack SDK now loads at first use, so a failure to load it
// (missing from the image, a broken install, an interop change after a bump) happens
// at a call instead of at boot. It must surface as an error. The catch blocks in
// oauth.ts mean "Slack rejected the token": an SDK that cannot load must never reach
// them, or getSlackConnectionStatus would revoke every caller's stored token.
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

describe("a Slack SDK that cannot load is an error, never a rejected token", () => {
  it("getSlackConnectionStatus rejects and revokes nothing", async () => {
    tagAc(AC);
    await expect(getSlackConnectionStatus("user-1", null)).rejects.toThrow();
    expect(mutateFn).not.toHaveBeenCalled();
    expect(dbUpdate).not.toHaveBeenCalled();
  });

  it("revokeOnSlack rejects instead of reporting that Slack said no", async () => {
    tagAc(AC);
    await expect(revokeOnSlack("xoxp-fake-token")).rejects.toThrow();
  });
});
