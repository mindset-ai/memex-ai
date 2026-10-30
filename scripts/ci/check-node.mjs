// The running Node major must be the one `.nvmrc` declares (spec-613 t-1, ac-2).
//
//   node scripts/ci/check-node.mjs    # prerequisite of `make dev` / `test` / `e2e*`
//
// Why this exists: memex-ai ran Node 22 in CI and prod, but nothing in the repo
// said so, and the default nvm alias moved to 24 for a sibling repo. Every local
// run since then executed on a different major than CI, and a local-green /
// CI-red split read as a flake. A wrong major now stops the target before it runs.
//
// It compares the MAJOR only: `.nvmrc` pins an exact release for CI and
// `nvm use`, but a developer on another patch of the same major is not drifting,
// and a check that broke on every nvm patch bump would be bypassed within a week.
//
// Not in `make check`: that lane is offline static analysis of the tree, and the
// Node a developer happens to run is not a property of the tree. CI reads the
// version from `.nvmrc` directly (`node-version-file`), guarded by check-node-pins.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The major of a `24.20.0` / `v24.20.0` string, or null when it is not one. */
export function majorOf(version) {
  const match = /^v?(\d+)\.\d+\.\d+$/.exec(version.trim());
  return match ? Number(match[1]) : null;
}

/** Null when `processVersion` runs the major `nvmrc` declares, else what to tell the developer. */
export function nodeMajorMismatch(nvmrc, processVersion) {
  const expected = nvmrc.trim();
  const expectedMajor = majorOf(expected);
  if (expectedMajor === null) {
    return `✗ .nvmrc must hold an exact release (e.g. 24.20.0), found "${expected}"`;
  }
  if (majorOf(processVersion) === expectedMajor) return null;
  return [
    `✗ Node ${processVersion} is running; memex-ai runs Node ${expectedMajor} (.nvmrc: ${expected}).`,
    `  Switch with: nvm install && nvm use   (reads .nvmrc)`,
  ].join("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const nvmrc = readFileSync(new URL("../../.nvmrc", import.meta.url), "utf8");
  const message = nodeMajorMismatch(nvmrc, process.version);
  if (message) {
    console.error(message);
    process.exit(1);
  }
}
