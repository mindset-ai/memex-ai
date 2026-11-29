// spec-658 ac-6 — the stale memex-checkout notice is advisory [per std-53] and cheap
// [per std-39]: a failed lookup or claim leaves the response exactly as it would
// have been, the original error OBJECT is logged, and a session pays for at most
// one hook-key read per process however many calls it makes.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";

const execute = vi.fn();
const claimOnce = vi.fn();
vi.mock("../db/connection.js", () => ({ db: { execute } }));
vi.mock("./session-claims.js", () => ({ claimOnce }));

const { stalePluginNoticeFor } = await import("./stale-plugin-notice.js");

const AC_6 = "mindset-prod/memex-building-itself/specs/spec-658/acs/ac-6";

let n = 0;
const session = () => `sess-${process.pid}-${++n}`;

describe("spec-658 stale-install notice: advisory and cheap (ac-6)", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    execute.mockReset();
    claimOnce.mockReset();
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => errorSpy.mockRestore());

  it("a failed hook-key read yields no notice and logs the original error object", async () => {
    tagAc(AC_6);
    const boom = new Error("pool timeout");
    execute.mockRejectedValueOnce(boom);
    await expect(stalePluginNoticeFor("u1", session())).resolves.toBeNull();
    expect(errorSpy).toHaveBeenCalledWith(expect.any(String), boom);
  });

  it("a failed session claim yields no notice and logs the original error object", async () => {
    tagAc(AC_6);
    const boom = new Error("claim store down");
    execute.mockResolvedValueOnce([{ "?column?": 1 }]);
    claimOnce.mockRejectedValueOnce(boom);
    await expect(stalePluginNoticeFor("u1", session())).resolves.toBeNull();
    expect(errorSpy).toHaveBeenCalledWith(expect.any(String), boom);
  });

  it("reads memex_hook_keys at most once per (session, user), whatever the outcome", async () => {
    tagAc(AC_6);
    const s = session();
    execute.mockResolvedValue([{ "?column?": 1 }]);
    claimOnce.mockResolvedValue(true);
    expect(await stalePluginNoticeFor("u1", s)).toMatch(/^Memex: /);
    expect(await stalePluginNoticeFor("u1", s)).toBeNull();
    expect(await stalePluginNoticeFor("u1", s)).toBeNull();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(claimOnce).toHaveBeenCalledTimes(1);
    expect(claimOnce).toHaveBeenCalledWith(s, "plugin-migrate:notice");
  });

  it("a caller with no stale key costs one read and no claim", async () => {
    tagAc(AC_6);
    const s = session();
    execute.mockResolvedValue([]);
    expect(await stalePluginNoticeFor("u2", s)).toBeNull();
    expect(await stalePluginNoticeFor("u2", s)).toBeNull();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(claimOnce).not.toHaveBeenCalled();
  });

  it("no session id → no read, no notice", async () => {
    tagAc(AC_6);
    expect(await stalePluginNoticeFor("u3", undefined)).toBeNull();
    expect(execute).not.toHaveBeenCalled();
  });
});
