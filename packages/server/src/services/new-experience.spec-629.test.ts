import { afterEach, describe, expect, it, vi } from "vitest";
import { gettingStartedFor, isInNewExperience, toUserExperience } from "./new-experience.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("toUserExperience", () => {
  it("keeps known values and reads everything else as an existing user", () => {
    expect(toUserExperience("new")).toBe("new");
    expect(toUserExperience("returning")).toBe("returning");
    expect(toUserExperience("invited")).toBe("invited");
    for (const value of [null, undefined, "", "existing", 1]) {
      expect(toUserExperience(value)).toBeNull();
    }
  });
});

describe("isInNewExperience", () => {
  it("is true only for new and returning users", () => {
    expect(isInNewExperience({ experience: "new" })).toBe(true);
    expect(isInNewExperience({ experience: "returning" })).toBe(true);
    expect(isInNewExperience({ experience: "invited" })).toBe(false);
    expect(isInNewExperience({ experience: null })).toBe(false);
    expect(isInNewExperience({})).toBe(false);
    expect(isInNewExperience({ experience: "unknown" })).toBe(false);
  });
});

// spec-634: an invited person's Getting Started goes once their agent has done something.
// New and returning users keep theirs until they hide it, whatever their agent does.
describe("gettingStartedFor", () => {
  it("gives new and returning users the full page, agent or not", () => {
    for (const experience of ["new", "returning"]) {
      expect(gettingStartedFor({ experience })).toBe("full");
      expect(gettingStartedFor({ experience }, true)).toBe("full");
    }
  });

  it("gives an invited person connect-first until their agent acts, then nothing", () => {
    expect(gettingStartedFor({ experience: "invited" })).toBe("connect");
    expect(gettingStartedFor({ experience: "invited" }, true)).toBeNull();
  });

  it("keeps a hidden choice hidden, and gives older accounts nothing", () => {
    const hiddenAt = new Date();
    expect(gettingStartedFor({ experience: "invited", gettingStartedHiddenAt: hiddenAt }, true)).toBe("hidden");
    expect(gettingStartedFor({ experience: "new", gettingStartedHiddenAt: hiddenAt })).toBe("hidden");
    expect(gettingStartedFor({ experience: null }, true)).toBeNull();
  });
});
