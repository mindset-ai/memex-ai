// spec-585 t-1 (ac-7): deploy wires the Mindset org key and its three env vars
// together or not at all.
//
// A deploy step's call site never runs in CI (see deploy-script-parity.test.ts), so
// this reads the real deploy.sh / deploy-config.sh statically. The failure it
// guards: wiring the key without the env vars (or the reverse) deploys a revision
// the server refuses to boot (readMindsetConfig's partial-set refusal, std-50).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";

const AC_7 = "mindset-prod/memex-building-itself/specs/spec-585/acs/ac-7";
const PKG_DIR = join(import.meta.dirname, "..");
const deploySh = readFileSync(join(PKG_DIR, "deploy.sh"), "utf8");
const deployConfig = readFileSync(join(PKG_DIR, "..", "..", "scripts", "deploy-config.sh"), "utf8");

/** The body of the `if … mindset-org-api-key …; then … fi` block. */
function mindsetBlock(): string {
  const start = deploySh.indexOf('MINDSET_ENV_VARS=""');
  expect(start, "deploy.sh declares MINDSET_ENV_VARS before the guard").toBeGreaterThan(-1);
  const end = deploySh.indexOf("\nfi\n", start);
  return deploySh.slice(start, end);
}

describe("deploy.sh — Mindset wiring is all-or-nothing", () => {
  it("wires MINDSET_ORG_API_KEY from the mindset-org-api-key secret, only inside the guarded block", () => {
    tagAc(AC_7);
    const block = mindsetBlock();
    expect(block).toContain("gcloud secrets describe mindset-org-api-key");
    expect(block).toContain('-n "${MINDSET_ENV:-}"');
    expect(block).toContain('SECRETS_WIRING+=",MINDSET_ORG_API_KEY=mindset-org-api-key:latest"');
    // Nowhere else: an unguarded wiring would break a project without the secret.
    expect(deploySh.split("MINDSET_ORG_API_KEY=mindset-org-api-key").length - 1).toBe(1);
  });

  it("sets the three env vars in the same branch as the key, and passes them to Cloud Run", () => {
    tagAc(AC_7);
    const block = mindsetBlock();
    const keyAt = block.indexOf("MINDSET_ORG_API_KEY=mindset-org-api-key");
    const varsAt = block.indexOf('MINDSET_ENV_VARS="|MINDSET_HOST=');
    const elseAt = block.indexOf("\nelse");
    expect(keyAt).toBeGreaterThan(-1);
    expect(varsAt).toBeGreaterThan(-1);
    // both before the else: the same branch
    expect(keyAt).toBeLessThan(elseAt);
    expect(varsAt).toBeLessThan(elseAt);
    for (const v of ["MINDSET_HOST=", "MINDSET_ORG=", "MINDSET_ENV="]) expect(block).toContain(v);
    expect(deploySh).toMatch(/--update-env-vars "[^"]*\$\{MINDSET_ENV_VARS\}/);
  });

  it("deploy-config.sh exports the per-env Mindset values for deploy.sh to read", () => {
    tagAc(AC_7);
    expect(deployConfig).toMatch(/for mindset_var in MINDSET_HOST MINDSET_ORG MINDSET_ENV/);
  });

  // spec-585 ac-17: MINDSET_LEGACY_MODES is the per-env rollback lever (routes/
  // mindset.ts agentEngines). Found 2026-11-18, the day int went live: it was read by the
  // server but wired by no deploy, so "flip it in the deploy config" changed nothing.
  // Set-vs-unset form, like DB_POOL_MAX: an env that never sets it deploys unchanged, and
  // setting it EMPTY clears a previous rollback (--update-env-vars merges, so dropping the
  // key would leave the old value live).
  it("passes the MINDSET_LEGACY_MODES rollback lever to Cloud Run when the env sets it", () => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-585/acs/ac-17");
    expect(deploySh).toMatch(
      /--update-env-vars "[^"]*\$\{MINDSET_LEGACY_MODES\+\|MINDSET_LEGACY_MODES=\$\{MINDSET_LEGACY_MODES\}\}/,
    );
    expect(deployConfig).toMatch(/for mindset_var in [^;]*\bMINDSET_LEGACY_MODES\b/);
  });
});
