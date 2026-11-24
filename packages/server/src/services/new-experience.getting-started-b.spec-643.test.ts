// spec-643 (dec-4, ac-2 / ac-12): the Getting Started B prototype switch is on for local dev,
// settable for int, and never on for prod whatever the variable says.
import { describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { isGettingStartedBEnabled } from "./new-experience.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-643/acs/ac-${n}`;

describe("isGettingStartedBEnabled", () => {
  it("is on by default for local dev, off by default for a production build", () => {
    tagAc(AC(12));
    expect(isGettingStartedBEnabled({ NODE_ENV: "development", APP_BASE_URL: "http://localhost:5173" })).toBe(true);
    expect(isGettingStartedBEnabled({ NODE_ENV: "production", APP_BASE_URL: "https://int.memex.ai" })).toBe(false);
  });

  it("GETTING_STARTED_B turns it on for int, or off anywhere", () => {
    tagAc(AC(12));
    tagAc(AC(2));
    expect(isGettingStartedBEnabled({ NODE_ENV: "production", APP_BASE_URL: "https://int.memex.ai", GETTING_STARTED_B: "1" })).toBe(true);
    expect(isGettingStartedBEnabled({ NODE_ENV: "development", GETTING_STARTED_B: "0" })).toBe(false);
  });

  it("is never on for prod, whatever the variable says", () => {
    tagAc(AC(2));
    for (const env of [
      { NODE_ENV: "production", APP_BASE_URL: "https://memex.ai", GETTING_STARTED_B: "1" },
      { NODE_ENV: "development", MEMEX_ENV: "prod", GETTING_STARTED_B: "true" },
    ]) {
      expect(isGettingStartedBEnabled(env)).toBe(false);
    }
  });
});
