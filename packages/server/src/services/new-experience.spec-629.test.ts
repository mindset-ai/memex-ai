import { afterEach, describe, expect, it, vi } from "vitest";
import { isInNewExperience, isNewExperienceEnabled, toUserExperience } from "./new-experience.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("isNewExperienceEnabled", () => {
  it("is on only for 1 or true", () => {
    for (const value of ["1", "true"]) {
      vi.stubEnv("NEW_EXPERIENCE_ENABLED", value);
      expect(isNewExperienceEnabled(), value).toBe(true);
    }
  });

  it("is off when unset, empty or anything else", () => {
    vi.stubEnv("NEW_EXPERIENCE_ENABLED", undefined);
    expect(isNewExperienceEnabled()).toBe(false);
    for (const value of ["", "0", "false", "TRUE", "yes", "on", " 1"]) {
      vi.stubEnv("NEW_EXPERIENCE_ENABLED", value);
      expect(isNewExperienceEnabled(), JSON.stringify(value)).toBe(false);
    }
  });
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
  it("is true only for new and returning users while the switch is on", () => {
    vi.stubEnv("NEW_EXPERIENCE_ENABLED", "1");
    expect(isInNewExperience({ experience: "new" })).toBe(true);
    expect(isInNewExperience({ experience: "returning" })).toBe(true);
    expect(isInNewExperience({ experience: "invited" })).toBe(false);
    expect(isInNewExperience({ experience: null })).toBe(false);
    expect(isInNewExperience({})).toBe(false);
    expect(isInNewExperience({ experience: "unknown" })).toBe(false);
  });

  it("is false for everyone while the switch is off", () => {
    vi.stubEnv("NEW_EXPERIENCE_ENABLED", "0");
    for (const experience of ["new", "returning", "invited", null]) {
      expect(isInNewExperience({ experience })).toBe(false);
    }
  });
});
