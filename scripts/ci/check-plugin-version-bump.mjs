#!/usr/bin/env node
// Fail when a change to the memex-checkout plugin doesn't raise its version.
//
// Why: Claude Code only updates an installed plugin when the version in its
// plugin.json changes. The plugin is published to the public marketplace repo
// (mindset-ai/memex-plugins) by .github/workflows/plugin-marketplace-sync.yml; if
// the files change but the version doesn't, external users never receive the
// change and nothing tells anyone.
//
// Usage: node scripts/ci/check-plugin-version-bump.mjs <base-ref>
//   e.g. origin/develop. Compares <base-ref>...HEAD (the PR's own changes).

import { execFileSync } from "node:child_process";

const PLUGIN_DIR = "packages/cli/plugin/";
const MANIFEST = `${PLUGIN_DIR}.claude-plugin/plugin.json`;

const base = process.argv[2];
if (!base) {
  console.error("usage: check-plugin-version-bump.mjs <base-ref>");
  process.exit(2);
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8" });

const changed = git("diff", "--name-only", `${base}...HEAD`, "--", PLUGIN_DIR)
  .split("\n")
  .filter(Boolean);

if (changed.length === 0) {
  console.log("memex-checkout plugin unchanged; no version bump needed.");
  process.exit(0);
}

const versionAt = (ref) => {
  try {
    return JSON.parse(git("show", `${ref}:${MANIFEST}`)).version;
  } catch {
    return null; // no plugin.json at that ref (plugin is new)
  }
};

const mergeBase = git("merge-base", base, "HEAD").trim();
const before = versionAt(mergeBase);
const after = versionAt("HEAD");

const parse = (v) => v.split(/[-+]/)[0].split(".").map(Number);
const greater = (a, b) => {
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return false;
};

if (!after) {
  console.error(`::error file=${MANIFEST}::${MANIFEST} is missing or has no version.`);
  process.exit(1);
}

if (before && !greater(after, before)) {
  console.error(
    `::error file=${MANIFEST}::This PR changes the memex-checkout plugin but its version is still ${after} ` +
      `(was ${before}). Raise "version" in ${MANIFEST}; Claude Code only delivers a plugin update when the ` +
      `version changes.\nChanged files:\n  ${changed.join("\n  ")}`,
  );
  process.exit(1);
}

console.log(`memex-checkout plugin changed and its version moved ${before ?? "(new)"} -> ${after}.`);
