// spec-676 t-1 (dec-5) — container memory and V8 heap ceiling are declared together, once, and
// the deploy refuses a pair that does not fit.
//
// Three layers, each pinned where it can fail:
//   1. the rule (pure: src/deploy/heap-declaration.ts) — refuses an undeclared half and a
//      ceiling above 80% of its container, and accepts the values dec-5 resolved;
//   2. the declaration — scripts/deploy-config.sh holds the four values, and what it holds
//      passes the rule;
//   3. the wiring — deploy.sh's real pre-flight block, lifted and run, exits non-zero with a
//      message before the build when a value is missing, and the post-deploy smoke reads the
//      same declaration rather than a copy.
//
// Before this Spec the heap ceiling was declared nowhere. Layer 2's first test is the one that
// is red on that tree: there is nothing in deploy-config.sh for it to find.
//
// None of this reaches GCP. Whether the running instance really has the declared limit is the
// smoke's job (__smoke__/heap-limit.smoke.test.ts).

import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  HEAP_LIMIT_TOLERANCE_MB,
  MAX_HEAP_SHARE,
  checkHeapDeclarations,
  heapLimitMatches,
  parseHeapDeclarations,
} from "../deploy/heap-declaration.js";

const AC8 = "mindset-prod/memex-building-itself/specs/spec-676/acs/ac-8";
const AC9 = "mindset-prod/memex-building-itself/specs/spec-676/acs/ac-9";
const AC21 = "mindset-prod/memex-building-itself/specs/spec-676/acs/ac-21";

const REPO_ROOT = join(__dirname, "..", "..", "..", "..");
const SERVER_DIR = join(REPO_ROOT, "packages", "server");
const DEPLOY_SH = readFileSync(join(SERVER_DIR, "deploy.sh"), "utf-8");
const DEPLOY_CONFIG = readFileSync(join(REPO_ROOT, "scripts", "deploy-config.sh"), "utf-8");
const MAKEFILE = readFileSync(join(REPO_ROOT, "Makefile"), "utf-8");
const SMOKE_WITH_DB = readFileSync(join(SERVER_DIR, "scripts", "smoke-with-db.sh"), "utf-8");
const SMOKE_TEST = readFileSync(join(SERVER_DIR, "src", "__smoke__", "heap-limit.smoke.test.ts"), "utf-8");
const PACKAGE_JSON = JSON.parse(readFileSync(join(SERVER_DIR, "package.json"), "utf-8")) as {
  scripts: Record<string, string>;
};

function failuresFor(spec: string): string[] {
  return checkHeapDeclarations(parseHeapDeclarations(spec)).checks.flatMap((c) => c.failures);
}

/** The value deploy-config.sh assigns to `name` as a plain literal, or undefined. */
function declared(name: string): string | undefined {
  return new RegExp(`^${name}="([^"$]*)"$`, "m").exec(DEPLOY_CONFIG)?.[1];
}

// ── 1. The rule ───────────────────────────────────────────────────────────────

describe("spec-676 ac-8: the heap-declaration rule", () => {
  it("accepts dec-5's values, each at 75% of its container", () => {
    tagAc(AC8);
    const result = checkHeapDeclarations(parseHeapDeclarations("memex-api:2Gi:1536,memex-ingest:512Mi:384"));
    expect(result.ok).toBe(true);
    expect(result.checks).toEqual([
      { service: "memex-api", failures: [], memoryMb: 2048, heapMb: 1536, maxHeapMb: 1638 },
      { service: "memex-ingest", failures: [], memoryMb: 512, heapMb: 384, maxHeapMb: 409 },
    ]);
  });

  it("refuses the tree as it was before this Spec: 512Mi and no heap ceiling on either service", () => {
    tagAc(AC8);
    const result = checkHeapDeclarations(parseHeapDeclarations("memex-api:512Mi:,memex-ingest:512Mi:"));
    expect(result.ok).toBe(false);
    expect(result.checks.flatMap((c) => c.failures)).toEqual([
      "memex-api: heap ceiling is not declared (Node would size its own heap from the container)",
      "memex-ingest: heap ceiling is not declared (Node would size its own heap from the container)",
    ]);
  });

  it("refuses what the next deploy would have shipped: the by-hand 1,536 MB ceiling under 512Mi", () => {
    tagAc(AC8);
    expect(failuresFor("memex-api:512Mi:1536")).toEqual([
      "memex-api: heap ceiling 1536 MB is above 80% of its 512Mi container (512 MB; the most it may be is 409 MB)",
    ]);
  });

  it("refuses a ceiling equal to the container, and one only just inside it", () => {
    tagAc(AC8);
    expect(failuresFor("memex-api:2Gi:2048")).toHaveLength(1);
    expect(failuresFor("memex-api:2Gi:1900")).toHaveLength(1);
  });

  it("draws the line at 80%, inclusive", () => {
    tagAc(AC8);
    expect(MAX_HEAP_SHARE).toBe(0.8);
    expect(failuresFor("memex-ingest:512Mi:409")).toEqual([]);
    expect(failuresFor("memex-ingest:512Mi:410")).toHaveLength(1);
    expect(failuresFor("memex-api:1000Mi:800")).toEqual([]);
    expect(failuresFor("memex-api:1000Mi:801")).toHaveLength(1);
  });

  it("refuses an undeclared container memory as well as an undeclared ceiling", () => {
    tagAc(AC8);
    expect(failuresFor("memex-api::1536")).toEqual(["memex-api: container memory is not declared"]);
    expect(failuresFor("memex-api::")).toHaveLength(2);
    expect(failuresFor("memex-api: : ")).toHaveLength(2);
  });

  it.each([
    ["memex-api:2G:1536", /container memory '2G'/],
    ["memex-api:2048:1536", /container memory '2048'/],
    ["memex-api:0Gi:1536", /container memory '0Gi'/],
    ["memex-api:2Gi:1536m", /heap ceiling '1536m'/],
    ["memex-api:2Gi:0", /heap ceiling '0'/],
    ["memex-api:2Gi:-1", /heap ceiling '-1'/],
    ["memex-api:2Gi:1.5", /heap ceiling '1.5'/],
  ])("refuses a value it cannot read (%s) rather than guessing", (spec, message) => {
    tagAc(AC8);
    const failures = failuresFor(spec);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(message);
  });

  it("one bad service fails the whole deploy, and the good one is still reported", () => {
    tagAc(AC8);
    const result = checkHeapDeclarations(parseHeapDeclarations("memex-api:2Gi:1536,memex-ingest:512Mi:"));
    expect(result.ok).toBe(false);
    expect(result.checks[0].failures).toEqual([]);
    expect(result.checks[1].failures).toHaveLength(1);
  });

  it.each([undefined, "", "  ", "memex-api:2Gi", "memex-api", ":2Gi:1536", "memex-api:2Gi:1536:extra"])(
    "throws on input it cannot take apart (%s), so a dropped entry cannot pass by checking less",
    (bad) => {
      tagAc(AC8);
      expect(() => parseHeapDeclarations(bad)).toThrow(/HEAP_DECLARATIONS/);
    },
  );
});

// ── 2. The declaration ────────────────────────────────────────────────────────

describe("spec-676 ac-8 / ac-21: scripts/deploy-config.sh declares both pairs, once", () => {
  it("what it declares passes the rule (red before this Spec: nothing was declared)", () => {
    tagAc(AC8);
    const spec =
      `memex-api:${declared("API_MEMORY") ?? ""}:${declared("API_HEAP_MB") ?? ""},` +
      `memex-ingest:${declared("INGEST_MEMORY") ?? ""}:${declared("INGEST_HEAP_MB") ?? ""}`;
    expect(failuresFor(spec)).toEqual([]);
  });

  it.each([
    ["API_MEMORY", "2Gi"],
    ["API_HEAP_MB", "1536"],
    ["INGEST_MEMORY", "512Mi"],
    ["INGEST_HEAP_MB", "384"],
  ])("%s is %s: a plain assignment no env or secret can override, assigned once, exported", (key, value) => {
    tagAc(AC21);
    expect(declared(key)).toBe(value);
    // Exactly one assignment anywhere in the file, and not the `${VAR:-default}` form.
    expect(DEPLOY_CONFIG.match(new RegExp(`^\\s*${key}=`, "gm"))).toHaveLength(1);
    const exportLine = DEPLOY_CONFIG.split("\n").find((l) => l.startsWith("export API_MEMORY "));
    expect(exportLine?.split(/\s+/)).toContain(key);
  });

  it("deploy.sh carries no memory or heap literal of its own", () => {
    tagAc(AC21);
    const code = DEPLOY_SH.split("\n").filter((l) => !l.trimStart().startsWith("#")).join("\n");
    expect(code).not.toMatch(/--memory[ =]+["']?[0-9]/);
    expect(code).not.toMatch(/max-old-space-size=[0-9]/);
    expect(code.match(/--memory "\$\{API_MEMORY\}"/g)).toHaveLength(1);
    expect(code.match(/--memory "\$\{INGEST_MEMORY\}"/g)).toHaveLength(1);
    expect(code.match(/\|NODE_OPTIONS=--max-old-space-size=\$\{API_HEAP_MB\}/g)).toHaveLength(1);
    expect(code.match(/\|NODE_OPTIONS=--max-old-space-size=\$\{INGEST_HEAP_MB\}/g)).toHaveLength(1);
  });
});

// ── 3. The wiring ─────────────────────────────────────────────────────────────

/** deploy.sh's real pre-flight block, run from packages/server exactly as the deploy runs it. */
function runPreflight(vars: string): { status: number | null; output: string } {
  const start = DEPLOY_SH.indexOf("# ── spec-676 t-1: heap-declaration pre-flight");
  const end = DEPLOY_SH.indexOf("# ── Step 1: Local build check");
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const dir = mkdtempSync(join(tmpdir(), "spec676-pre-"));
  try {
    const script = join(dir, "pre.sh");
    writeFileSync(
      script,
      `set -euo pipefail\nSERVICE=memex-api\nINGEST_SERVICE=memex-ingest\n${vars}\n${DEPLOY_SH.slice(start, end)}\necho REACHED_BUILD\n`,
    );
    const res = spawnSync("bash", [script], { encoding: "utf-8", cwd: SERVER_DIR });
    return { status: res.status, output: `${res.stdout}\n${res.stderr}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("spec-676 ac-8: deploy.sh refuses before the build", () => {
  const OK = "API_MEMORY=2Gi\nAPI_HEAP_MB=1536\nINGEST_MEMORY=512Mi\nINGEST_HEAP_MB=384";

  it("the pre-flight sits ahead of Step 1 and calls a script that exists", () => {
    tagAc(AC8);
    const guardAt = DEPLOY_SH.indexOf("pnpm run deploy:verify-heap");
    expect(guardAt).toBeGreaterThan(-1);
    expect(guardAt).toBeLessThan(DEPLOY_SH.indexOf("pnpm run build"));
    expect(guardAt).toBeLessThan(DEPLOY_SH.indexOf('gcloud run deploy "${SERVICE}"'));
    expect(PACKAGE_JSON.scripts["deploy:verify-heap"]).toBe("tsx scripts/verify-heap-declaration.ts");
  });

  it("passes the declared values through and carries on", () => {
    tagAc(AC8);
    const res = runPreflight(OK);
    expect(res.status, res.output).toBe(0);
    expect(res.output).toContain("memex-api: heap ceiling 1536 MB in a 2048 MB container");
    expect(res.output).toContain("memex-ingest: heap ceiling 384 MB in a 512 MB container");
    expect(res.output).toContain("REACHED_BUILD");
  }, 60_000);

  it.each([
    ["memex-api's heap ceiling is undeclared", OK.replace("API_HEAP_MB=1536\n", ""), /memex-api: heap ceiling is not declared/],
    ["memex-ingest's heap ceiling is undeclared", OK.replace("\nINGEST_HEAP_MB=384", ""), /memex-ingest: heap ceiling is not declared/],
    ["memex-api's memory is undeclared", OK.replace("API_MEMORY=2Gi\n", ""), /memex-api: container memory is not declared/],
    ["the ceiling does not fit the container", OK.replace("API_MEMORY=2Gi", "API_MEMORY=512Mi"), /memex-api: heap ceiling 1536 MB is above 80%/],
  ])("exits non-zero, saying why, when %s", (_name, vars, message) => {
    tagAc(AC8);
    const res = runPreflight(vars);
    expect(res.status, res.output).not.toBe(0);
    expect(res.output).toMatch(message);
    expect(res.output).toContain("heap declaration refused");
    expect(res.output).not.toContain("REACHED_BUILD");
  }, 60_000);
});

describe("spec-676 ac-9: the smoke compares against the SAME declaration", () => {
  it("accepts the limits measured for the declared ceilings, in the service image and on a laptop", () => {
    tagAc(AC9);
    expect(HEAP_LIMIT_TOLERANCE_MB).toBe(256);
    expect(heapLimitMatches(1632, 1536)).toBe(true); // node:24.22.2-alpine, container 2g
    expect(heapLimitMatches(387, 384)).toBe(true); // node:24.22.2-alpine, container 512m
    expect(heapLimitMatches(1728, 1536)).toBe(true); // macOS arm64, no container limit
    expect(heapLimitMatches(576, 384)).toBe(true);
    expect(heapLimitMatches(1536, 1536)).toBe(true);
  });

  it("rejects an instance running without the declaration, or with another one", () => {
    tagAc(AC9);
    expect(heapLimitMatches(259, 1536)).toBe(false); // 512Mi, undeclared: 2026-12-10 before the fix
    expect(heapLimitMatches(1120, 1536)).toBe(false); // 2Gi, undeclared
    expect(heapLimitMatches(1535, 1536)).toBe(false); // below the declaration is never a match
    expect(heapLimitMatches(1632, 384)).toBe(false); // memex-api's limit is not memex-ingest's
    expect(heapLimitMatches(387, 1536)).toBe(false);
    expect(heapLimitMatches(1536 + HEAP_LIMIT_TOLERANCE_MB + 1, 1536)).toBe(false);
    expect(heapLimitMatches(2144, 1536)).toBe(false); // a 2,048 MB ceiling in the service image
  });

  it("the declaration reaches the smoke from deploy-config.sh, and the smoke holds no copy", () => {
    tagAc(AC9);
    // `make smoke-<env>` sources deploy-config.sh in the shell that starts vitest; the file
    // exports the values itself, so they arrive whether or not the caller uses `set -a`.
    for (const env of ["int", "prod"]) {
      const from = MAKEFILE.indexOf(`smoke-${env}:`);
      const target = MAKEFILE.slice(from, MAKEFILE.indexOf("pnpm --filter @memex/server smoke", from));
      expect(target).toContain(`ENV=${env} . scripts/deploy-config.sh`);
    }
    expect(SMOKE_WITH_DB).toContain('source "${REPO_ROOT}/scripts/deploy-config.sh"');
    expect(DEPLOY_CONFIG).toMatch(/^export API_MEMORY API_HEAP_MB INGEST_MEMORY INGEST_HEAP_MB$/m);
    expect(SMOKE_TEST).toContain("process.env.API_HEAP_MB");
    expect(SMOKE_TEST).toContain("process.env.INGEST_HEAP_MB");
    const code = SMOKE_TEST.split("\n").filter((l) => !l.trimStart().startsWith("//")).join("\n");
    expect(code).not.toMatch(/1536|384/);
  });
});
