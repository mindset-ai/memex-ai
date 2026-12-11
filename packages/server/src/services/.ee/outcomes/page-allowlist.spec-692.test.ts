// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-4 (ac-14) — the hidden Outcome page's allow-list: closed unless the deployment
// names a Memex, read live, and passed through the deploy to both services in set-vs-unset
// form (declared, never defaulted). The read's 404 for a Memex off the list is asserted in
// routes/.ee/outcomes/page-read.spec-692.integration.test.ts; the generic "every passthrough
// reaches Cloud Run" rule is spec-510-flag-passthrough's.

import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";
import { OUTCOME_PAGE_MEMEXES_ENV, outcomePageEnabledFor } from "./page-allowlist.js";

const AC_14 = "mindset-prod/memex-building-itself/specs/spec-692/acs/ac-14";
const PKG = join(import.meta.dirname, "..", "..", "..", "..");
const saved = process.env[OUTCOME_PAGE_MEMEXES_ENV];

const set = (value: string | undefined) => {
  if (value === undefined) delete process.env[OUTCOME_PAGE_MEMEXES_ENV];
  else process.env[OUTCOME_PAGE_MEMEXES_ENV] = value;
};
afterEach(() => set(saved));

describe("spec-692 t-4: the hidden page's allow-list (ac-14)", () => {
  it("is empty by default: unset, empty or blank opens no Memex", () => {
    tagAc(AC_14);
    for (const value of [undefined, "", "  ", " , "]) {
      set(value);
      expect(outcomePageEnabledFor("mindset-prod", "memex-building-itself"), String(value)).toBe(false);
    }
  });

  it("opens exactly the Memexes it names, trimmed and case-insensitive, or every one with *", () => {
    tagAc(AC_14);
    set(" Mindset-Prod/Memex-Building-Itself , other/one");
    expect(outcomePageEnabledFor("mindset-prod", "memex-building-itself")).toBe(true);
    expect(outcomePageEnabledFor("other", "one")).toBe(true);
    expect(outcomePageEnabledFor("other", "two")).toBe(false);
    // Never a prefix match, never a blank identity.
    expect(outcomePageEnabledFor("mindset-prod", "memex")).toBe(false);
    set("/");
    expect(outcomePageEnabledFor("", "")).toBe(false);
    set("*");
    expect(outcomePageEnabledFor("any", "memex")).toBe(true);
    expect(outcomePageEnabledFor("", "")).toBe(true);
  });

  it("is read live, with no restart", () => {
    set(undefined);
    expect(outcomePageEnabledFor("a", "b")).toBe(false);
    set("a/b");
    expect(outcomePageEnabledFor("a", "b")).toBe(true);
  });

  it("is passed through the deploy to both services in set-vs-unset form, never defaulted", () => {
    tagAc(AC_14);
    const config = readFileSync(join(PKG, "..", "..", "scripts", "deploy-config.sh"), "utf8");
    const deploy = readFileSync(join(PKG, "deploy.sh"), "utf8");
    expect(config).toMatch(/if \[ -n "\$\{OUTCOME_PAGE_MEMEXES\+set\}" \]; then\n\s+export OUTCOME_PAGE_MEMEXES/);
    expect(config).not.toMatch(/OUTCOME_PAGE_MEMEXES=["']?[^"'\s]/);
    const forwarded = deploy.split("${OUTCOME_PAGE_MEMEXES+|OUTCOME_PAGE_MEMEXES=${OUTCOME_PAGE_MEMEXES}}").length - 1;
    expect(forwarded).toBe(2);
  });
});
