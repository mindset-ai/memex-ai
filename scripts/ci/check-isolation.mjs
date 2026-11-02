// Per-file module isolation stays on in every vitest project (spec-616 dec-3, ac-11).
//
//   node scripts/ci/check-isolation.mjs    # offline lane (`make check`)
//
// Turning isolation off is the cheapest speed-up vitest offers, and the one that lets
// a mock, a stubbed global or a module-level singleton leak from one test file into
// the next (std-37). dec-3 keeps it on, so this fails, naming the file and line,
// whenever a vitest config sets `isolate: false` or a command passes `--no-isolate`
// (or `--isolate=false`). It scans what can change how vitest runs: every vitest
// config, every package.json, the Makefile, the workflows, the git hooks and the CI
// scripts. A text scan is enough here: a commented-out `isolate: false` is reported
// too, which errs on the closed side.
//
// TWIN-GUARD [per std-2]: `findIsolationOff` is the whole check, exported so the
// `@memex/shared` vitest suite (offline, a required CI job) asserts the same thing.
// `make check` runs in no CI job, so a guard living only here would see no PR.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const SELF = "scripts/ci/check-isolation.mjs";
const OFF = [
  { pattern: /\bisolate["']?\s*:\s*false\b/, what: "`isolate: false`" },
  { pattern: /--no-isolate\b|--isolate(?:=|\s+)false\b/, what: "`--no-isolate`" },
];
const VITEST_CONFIG = /^(vitest|vite)(\.[\w-]+)*\.config\.[cm]?[jt]s$|^vitest\.workspace\.[cm]?[jt]s$/;

const list = (dir) => (existsSync(dir) ? readdirSync(dir) : []);
const isFile = (path) => existsSync(path) && statSync(path).isFile();

/** Every file that can change how vitest runs, repo-relative. */
function candidates(root) {
  const files = ["Makefile", "package.json"];
  for (const name of list(root)) if (VITEST_CONFIG.test(name)) files.push(name);
  for (const pkg of list(join(root, "packages"))) {
    for (const name of list(join(root, "packages", pkg))) {
      if (name === "package.json" || name === "Makefile" || VITEST_CONFIG.test(name)) files.push(`packages/${pkg}/${name}`);
    }
  }
  for (const name of list(join(root, ".github/workflows"))) files.push(`.github/workflows/${name}`);
  for (const name of list(join(root, ".husky"))) files.push(`.husky/${name}`);
  const walk = (dir) => {
    for (const name of list(join(root, dir))) {
      const rel = `${dir}/${name}`;
      if (statSync(join(root, rel)).isDirectory()) walk(rel);
      else if (/\.([cm]?js|sh)$/.test(name) && rel !== SELF) files.push(rel);
    }
  };
  walk("scripts");
  return files.filter((f) => isFile(join(root, f)));
}

/** { files, scanned, findings }: every place under `root` that turns isolation off. */
export function findIsolationOff(root) {
  const files = candidates(root);
  const findings = [];
  for (const file of files) {
    readFileSync(join(root, file), "utf8")
      .split("\n")
      .forEach((line, i) => {
        for (const { pattern, what } of OFF) {
          if (pattern.test(line)) findings.push(`${file}:${i + 1}: ${what} turns per-file isolation off`);
        }
      });
  }
  return { files, scanned: files.length, findings };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = relative(process.cwd(), join(fileURLToPath(new URL(".", import.meta.url)), "..", "..")) || ".";
  const { scanned, findings } = findIsolationOff(root);
  if (findings.length > 0) {
    console.error("✗ vitest isolation is turned off (spec-616 dec-3):");
    for (const finding of findings) console.error(`  - ${finding}`);
    console.error("Keep isolation on; fix the leak between test files instead.");
    process.exit(1);
  }
  console.log(`✓ ${scanned} files scanned, per-file isolation stays on`);
}
