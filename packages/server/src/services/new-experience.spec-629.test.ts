import { afterEach, describe, expect, it, vi } from "vitest";
import { isInNewExperience, toUserExperience } from "./new-experience.js";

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
