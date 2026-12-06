// spec-671: Memex core is relicensed from the SUL (n8n's fair-code licence) to the
// Functional Source License, FSL-1.1-ALv2 ("Fair Source"), licensor Mindset AI Ltd.
// `.ee.` / `.ee/` files stay under LICENSE_EE.md and never convert to Apache 2.0.
//
// A static guard over the licence artefacts and the prose that describes them, so a
// later edit cannot quietly reintroduce the old licence, the CLA promise, a stale
// contact address, or drift between the four LICENSE.md copies that ship in packages.
// Pure filesystem reads; no database.

import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { eeMarkedAmong } from "./licence-marker.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-671/acs";
const AC = (n: number) => `${SPEC}/ac-${n}`;

const REPO_ROOT = join(__dirname, "../../../..");
const read = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf8");

// Built by concatenation so this file does not itself match the scan below.
const OLD_LICENCE = "Sustainable" + " Use";

const LICENSE_COPIES = [
  "LICENSE.md",
  "packages/cli/LICENSE.md",
  "packages/ac-emit-vitest/LICENSE.md",
  "packages/db-schema/LICENSE.md",
];

const LICENCE_DOCS = ["README.md", "CONTRIBUTING.md", "CLAUDE.md", "DEVELOPMENT.md"];
const PROSE_DOCS = [...LICENCE_DOCS, "packages/ac-emit-vitest/README.md"];

const PUBLISHED_PACKAGES = ["packages/cli", "packages/ac-emit-vitest", "packages/db-schema"];
const PRIVATE_MANIFESTS = [
  "package.json",
  "packages/server/package.json",
  "packages/ui/package.json",
  "packages/shared/package.json",
  "packages/extractor/package.json",
];

describe("spec-671: core is FSL-1.1-ALv2 (Fair Source)", () => {
  it("ac-7/ac-1: every LICENSE.md copy is identical and carries the canonical FSL-1.1-ALv2 terms", () => {
    tagAc(AC(7));
    tagAc(AC(1));
    const root = read("LICENSE.md");
    for (const copy of LICENSE_COPIES) {
      expect(read(copy), `${copy} must match the root LICENSE.md byte for byte`).toBe(root);
    }
    for (const phrase of [
      "## Functional Source License, Version 1.1, ALv2 Future License",
      "FSL-1.1-ALv2",
      "Copyright 2025-present Mindset AI Ltd",
      "A Permitted Purpose is any purpose other than a Competing Use.",
      "### Grant of Future License",
      "under\nthe Apache License, Version 2.0 that is effective on the second anniversary of\nthe date we make the Software available.",
    ]) {
      expect(root, `LICENSE.md is missing: ${phrase}`).toContain(phrase);
    }
    expect(root).not.toContain(OLD_LICENCE);
    expect(root).not.toMatch(/\$\{(year|licensor name)\}/);
  });

  it("ac-1: no tracked file still names the old licence", () => {
    tagAc(AC(1));
    // standards.manifest.json is generated from the std-25 text in Memex; it refreshes
    // once the spec-671 proposal to std-25 is accepted, so it is the one exception.
    let offenders: string[] = [];
    try {
      offenders = execFileSync("git", ["grep", "-l", "-I", "-F", OLD_LICENCE], { cwd: REPO_ROOT, encoding: "utf8" })
        .split("\n")
        .filter((f) => f && f !== "standards.manifest.json");
    } catch (err) {
      // git grep exits 1 when nothing matches, which is the passing case.
      if ((err as { status?: number }).status !== 1) throw err;
    }
    expect(offenders, `still naming the old licence: ${offenders.join(", ")}`).toEqual([]);
  });

  it("ac-9/ac-2: .ee files stay under LICENSE_EE.md, which never converts", () => {
    tagAc(AC(9));
    tagAc(AC(2));
    const header = read("LICENSE.md").split("## Functional Source License")[0];
    expect(header).toContain('".ee." in their filename or ".ee" in their dirname are NOT licensed under');
    expect(header).toContain("not covered by its Grant of Future License");
    expect(header).toContain('"LICENSE_EE.md"');

    const ee = read("LICENSE_EE.md");
    expect(ee).toContain("not licensed under the Functional Source License (FSL-1.1-ALv2)");
    expect(ee).toContain("they never convert to the Apache\nLicense, Version 2.0.");
    expect(read("packages/cli/LICENSE_EE.md")).toBe(ee);
  });

  it("ac-11: the header keeps the main-only and third-party rules", () => {
    tagAc(AC(11));
    const header = read("LICENSE.md").split("## Functional Source License")[0];
    expect(header).toContain('Content of branches other than the main branch (i.e. "main") are not licensed.');
    expect(header).toContain(
      "All third party components incorporated into the Memex Software are licensed under the original license",
    );
  });

  it("ac-8/ac-3: the prose says Fair Source and FSL, never fair-code or open source", () => {
    tagAc(AC(8));
    tagAc(AC(3));
    for (const doc of PROSE_DOCS) {
      const text = read(doc);
      expect(text, `${doc} should say Fair Source`).toContain("Fair Source");
      expect(text, `${doc} should name FSL-1.1-ALv2`).toContain("FSL-1.1-ALv2");
      expect(text).not.toContain(OLD_LICENCE);
      expect(text).not.toContain("faircode.io");

      const fairCodeLines = text
        .split("\n")
        .filter((l) => /fair-code/i.test(l))
        // CLAUDE.md's standards index row quotes std-25's title, refreshed with the standard.
        .filter((l) => !(doc === "CLAUDE.md" && l.startsWith("| std-25 |")));
      expect(fairCodeLines, `${doc} still says fair-code`).toEqual([]);

      // "Open source" is only true of a release after two years (Apache 2.0).
      const openSourceLines = text
        .split("\n")
        .filter((l) => /open[ -]source/i.test(l))
        .filter((l) => !/Apache 2\.0|two years/.test(l));
      expect(openSourceLines, `${doc} calls Memex open source`).toEqual([]);
    }
  });

  it("ac-10/ac-3: DCO for core, no CLA, no external .ee contributions, support@memex.ai", () => {
    tagAc(AC(10));
    tagAc(AC(3));
    for (const doc of LICENCE_DOCS) {
      const text = read(doc);
      expect(text, `${doc} still promises a CLA`).not.toMatch(/\bCLA\b|Contributor License Agreement/);
      expect(text, `${doc} should give support@memex.ai`).toContain("support@memex.ai");
      expect(text).not.toContain("hello@memex.ai");
      expect(text).not.toContain("support@mindset.ai");
    }
    const contributing = read("CONTRIBUTING.md");
    expect(contributing).toContain("git commit -s");
    expect(contributing).toContain("Developer Certificate of Origin");
    expect(contributing).toContain("We don't accept external contributions to `.ee` files.");
  });

  it("ac-12/ac-4: published packages declare FSL-1.1-ALv2 and ship the licence", () => {
    tagAc(AC(12));
    tagAc(AC(4));
    for (const pkg of PUBLISHED_PACKAGES) {
      const manifest = JSON.parse(read(`${pkg}/package.json`));
      expect(manifest.license, `${pkg} license`).toBe("FSL-1.1-ALv2");
      expect(manifest.files, `${pkg} files`).toContain("LICENSE.md");
      expect(existsSync(join(REPO_ROOT, pkg, "LICENSE.md"))).toBe(true);
    }
    expect(JSON.parse(read("packages/cli/package.json")).files).toContain("LICENSE_EE.md");
    for (const m of PRIVATE_MANIFESTS) {
      expect(JSON.parse(read(m)).license, `${m} license`).toBe("SEE LICENSE IN LICENSE.md");
    }
  });

  it("ac-13: nothing this Spec touched carries an EE marker", () => {
    tagAc(AC(13));
    const touched = [
      ...LICENSE_COPIES,
      "LICENSE_EE.md",
      "packages/cli/LICENSE_EE.md",
      ...PROSE_DOCS,
      ...PUBLISHED_PACKAGES.map((p) => `${p}/package.json`),
      "packages/server/src/__regression__/licence-marker.ts",
      "packages/server/src/__regression__/spec-500-fair-code.static-scan.regression.test.ts",
      "packages/server/src/__regression__/spec-544-fair-code-boundary.regression.test.ts",
      "packages/server/src/__regression__/spec-545-fair-code.static-scan.regression.test.ts",
      "packages/server/src/__regression__/spec-550-fair-code.static-scan.regression.test.ts",
      "packages/server/src/__regression__/fsl-relicence.spec-671.regression.test.ts",
    ];
    const missing = touched.filter((f) => !existsSync(join(REPO_ROOT, f)));
    expect(missing, `moved or renamed: ${missing.join(", ")}`).toEqual([]);
    expect(eeMarkedAmong(touched)).toEqual([]);
  });
});
