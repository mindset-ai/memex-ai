// spec-510 issue-9 / t-16 (ac-32): the two rollout flags are RETIRED, and stay
// retired — including the half that is easy to leave behind.
//
// ─────────────────────────────────────────────────────────────────────────────
// WHY THIS EXISTS. dec-6 made both flags temporary ("they come out together with
// the old in-memory Map"), and issue-9 named the trap in retiring them: deleting
// a flag while leaving what it guarded. Each half looks complete from the diff:
//
//   - the flag deleted, the process-local handoff Map left behind — a store that
//     nothing drives, and the exact store that over-delivered 2.672x across
//     instances (issue-3);
//   - one of the two deploy-wiring halves left behind (deploy-config.sh exports,
//     deploy.sh forwards) — spec-510 already shipped that class once, the other
//     way round (t-7).
//
// Retired once the cadence held in production: 12 days with both flags ON, zero
// handoff re-deliveries inside the TTL (618 before), pointer on 85–92% of the
// verbose reads that can carry it (spec-510 s-18). There is no live env flip any
// more — that was the trade, made on that evidence. And a revert is not a clean
// retreat: it restores code that reads the old vars, so it lands ON while they
// are still set and back on the Map (the 2.672x) once they are removed.
// ─────────────────────────────────────────────────────────────────────────────
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, relative } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";

const AC32 = "mindset-prod/memex-building-itself/specs/spec-510/acs/ac-32";

const REPO_ROOT = join(__dirname, "..", "..", "..", "..");
const THIS_FILE = relative(REPO_ROOT, __filename);

// Built from parts so this file does not match its own scan.
const RETIRED = [
  ["GUIDANCE", "CADENCE", "ENABLED"].join("_"),
  ["HANDOFF", "SHARED", "STORE", "ENABLED"].join("_"),
];

function filesMentioning(name: string): string[] {
  try {
    const out = execFileSync(
      "git",
      ["grep", "-l", "-F", name, "--", "packages", "scripts", ".github", ":!*.md"],
      { cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    return out.split("\n").filter((f) => f && f !== THIS_FILE);
  } catch (err) {
    // git grep exits 1 when nothing matches — the state this test wants.
    if ((err as { status?: number }).status === 1) return [];
    throw err;
  }
}

describe("spec-510 issue-9 — the rollout flags are retired, with nothing left behind", () => {
  it("neither flag name survives in code, deploy scripts, CI workflows or e2e config", () => {
    tagAc(AC32);
    for (const flag of RETIRED) {
      expect(
        filesMentioning(flag),
        `${flag} was retired by spec-510 issue-9, but these files still name it. A ` +
          `reader takes a named flag for a live switch: a passthrough in deploy-config.sh ` +
          `with no reader is "armed and is not" (dec-6), and a test that sets it now ` +
          `asserts nothing. Remove the reference.`,
      ).toEqual([]);
    }
  });

  it("the process-local handoff Map is gone, not orphaned", () => {
    tagAc(AC32);
    const src = readFileSync(
      join(REPO_ROOT, "packages", "server", "src", "services", "handoff-delivery.ts"),
      "utf8",
    );
    // The Map WAS the over-delivery (issue-3): one per Cloud Run instance. Kept
    // only as the retreat; with the retreat gone, a surviving Map is either dead
    // or — worse — quietly reachable again.
    expect(src).not.toMatch(/new Map\b/);
    expect(src).toContain("claimOnce(");
  });

  it("the claim always goes to the shared store — no env var decides it", async () => {
    tagAc(AC32);
    // The title is the claim, so assert the claim: neither module reads the
    // environment AT ALL. Checking the retired export names alone would stay
    // green under a renamed, unexported `process.env.SOMETHING_ELSE` branch
    // over a new module-level store — the same retreat under another name
    // (PR #788 review, M1, proven by mutation).
    for (const file of ["handoff-delivery.ts", "guidance-cadence.ts"]) {
      const src = readFileSync(join(REPO_ROOT, "packages", "server", "src", "services", file), "utf8");
      expect(src, `${file} reads process.env — no env var may decide this path`).not.toMatch(
        /process\.env/,
      );
    }
    const mod = await import("../services/handoff-delivery.js");
    const cadence = await import("../services/guidance-cadence.js");
    // The flag readers and their exported names are part of what is retired:
    // an exported reader is an invitation to re-branch on it.
    expect(Object.keys(mod)).not.toContain("handoffSharedStoreEnabled");
    expect(Object.keys(mod)).not.toContain("_clearHandoffDeliveries");
    expect(Object.keys(cadence)).not.toContain("guidanceCadenceEnabled");
    expect(Object.keys(cadence)).not.toContain("GUIDANCE_CADENCE_FLAG");
  });
});
