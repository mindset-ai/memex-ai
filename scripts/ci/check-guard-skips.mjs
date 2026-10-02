// The tool-surface guards cannot be switched off quietly (std-54 cl-8; spec-511 dec-5, ac-15).
//
//   node scripts/ci/check-guard-skips.mjs    # offline lane (`make check`)
//
// Why this exists: spec-14 shipped a tool-count guard (28–32). A reduction tripped
// its floor, someone wrote `it.skip` "until the tools are restored", and the MCP
// surface grew 21 → 75 while the suite stayed green. The guard was not deleted or
// argued with — it was silenced, and a skipped test reads exactly like a passing
// one in every summary anyone looks at.
//
// So every guard that keeps the tool surface honest is listed here, and none of
// them may carry a skip, todo or only marker. A listed file that no longer exists
// also fails: a renamed guard must be re-listed, not silently dropped.
//
// TWIN-GUARD [per std-2]: `findGuardSkips` is the whole check, exported so the
// `@memex/shared` vitest suite (offline, a required CI job) asserts the same
// thing. `.husky/pre-push` does not run `make check`, and `make check` runs in no
// CI job, so a guard living only here would see neither a push nor a PR.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The guards that keep the tool surface honest, repo-relative. Add a guard
 *  here in the PR that creates it; a skipped guard is the failure this prevents. */
export const GUARD_FILES = [
  // The count: the one-sided ceiling (spec-511 dec-5).
  "packages/shared/src/tool-ceiling.spec-511.test.ts",
  // Manifest shape + catalogue parity (b-67, std-16).
  "packages/shared/src/tool-manifest.test.ts",
  "packages/shared/src/tool-manifest.spec-503.test.ts",
  "packages/server/src/__regression__/tools-coverage.regression.test.ts",
  "packages/server/src/__regression__/tool-manifest-args.regression.test.ts",
  "packages/server/src/__regression__/tool-annotations.regression.test.ts",
  // Mutating-tool coverage derived from readOnlyHint (spec-156).
  "packages/server/src/__regression__/mutate-coverage.endpoint.regression.test.ts",
  "packages/server/src/__regression__/mutate-coverage.runtime.regression.test.ts",
  "packages/server/src/__regression__/mutate-coverage.service.regression.test.ts",
  "packages/server/src/__regression__/mutate-coverage.static-scan.regression.test.ts",
  // Tool names in the Init Prompt and the scaffold (std-16, std-15).
  "packages/ui/src/utils/initPrompt-manifest-parity.test.ts",
  "packages/shared/src/scaffold-data.test.ts",
  "packages/shared/src/scaffold-parity.regression.test.ts",
  "packages/server/src/__regression__/scaffold-drift-guard.regression.test.ts",
];

// `.skip`/`.todo` disable a test; `.only` disables every OTHER test in the file;
// `skipIf`/`runIf` disable one conditionally. All four read as green.
const MARKER = /\b(?:it|test|describe|suite)\.(?:skip|todo|only|skipIf|runIf)\b|\bx(?:it|test|describe)\s*\(/;

/** Remove comments so a sentence ABOUT a skip is not mistaken for one. */
function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " ")).replace(/\/\/[^\n]*/g, "");
}

/** Every marker or missing guard under `root`, as human-readable findings. */
export function findGuardSkips(root, files = GUARD_FILES) {
  const findings = [];
  for (const file of files) {
    const path = join(root, file);
    if (!existsSync(path)) {
      findings.push(`${file}: guard file is missing — re-list it under its new name in scripts/ci/check-guard-skips.mjs`);
      continue;
    }
    stripComments(readFileSync(path, "utf8"))
      .split("\n")
      .forEach((line, index) => {
        const hit = MARKER.exec(line);
        if (hit) findings.push(`${file}:${index + 1}: \`${hit[0]}\` disables a tool-surface guard`);
      });
  }
  return findings;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..");
  const findings = findGuardSkips(root);
  if (findings.length > 0) {
    console.error("✗ a tool-surface guard is switched off (std-54 cl-8):");
    for (const finding of findings) console.error(`  - ${finding}`);
    console.error("Fix the guard or the code it guards; never silence it.");
    process.exit(1);
  }
  console.log(`✓ ${GUARD_FILES.length} tool-surface guards carry no skip/todo/only marker`);
}
