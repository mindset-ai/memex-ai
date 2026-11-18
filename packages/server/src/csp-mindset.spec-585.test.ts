// spec-585 t-4 (ac-15): nothing Memex serves may block the Mindset SDK.
//
// Memex serves no Content-Security-Policy today: the API's `secureHeaders()` is
// called with no `contentSecurityPolicy`, and the SPA is a static bucket. The day
// someone adds one, the in-app agents silently stop loading unless it admits the
// Mindset origin for scripts (the SDK bundle), connections (the run surface) and
// fonts (the element's own). This pins that.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";

const AC_15 = "mindset-prod/memex-building-itself/specs/spec-585/acs/ac-15";
const appTs = readFileSync(join(import.meta.dirname, "app.ts"), "utf8");
const indexHtml = readFileSync(join(import.meta.dirname, "..", "..", "ui", "index.html"), "utf8");

describe("a Content-Security-Policy never shuts the Mindset agents out", () => {
  it("the API's secureHeaders sets no CSP — or one that admits the Mindset host", () => {
    tagAc(AC_15);
    const calls = [...appTs.matchAll(/secureHeaders\(([^)]*)\)/g)].map((m) => m[1]);
    expect(calls.length).toBeGreaterThan(0);
    for (const args of calls) {
      if (!/contentSecurityPolicy/.test(args)) continue;
      for (const directive of ["scriptSrc", "connectSrc", "fontSrc"]) {
        expect(args, `${directive} must admit the Mindset host`).toMatch(new RegExp(`${directive}[^\\]]*MINDSET`));
      }
    }
  });

  it("the SPA shell carries no CSP meta tag that would block the SDK", () => {
    tagAc(AC_15);
    const meta = /<meta[^>]+http-equiv=["']Content-Security-Policy["'][^>]*>/i.exec(indexHtml);
    if (meta) expect(meta[0]).toMatch(/mindset/i);
  });
});
