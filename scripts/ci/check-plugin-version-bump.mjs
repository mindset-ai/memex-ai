#!/usr/bin/env node
// Fail when a change to a published plugin doesn't raise that plugin's version.
//
// Why: Claude Code only updates an installed plugin when the version in its
// plugin.json changes. The plugins are published to the public marketplace repo
// (mindset-ai/memex-plugins) by .github/workflows/plugin-marketplace-sync.yml; if
// the files change but the version doesn't, external users never receive the
// change and nothing tells anyone.
//
// Two plugins are published:
//   memex-checkout  packages/cli/plugin/ (MCP, skills, checkout hooks)
//   memex           packages/cli/directory-plugin/, plus the .mcp.json and skills/
//                   it copies from packages/cli/plugin/ at build time, so a change
//                   to either of those needs BOTH versions raised.
//
// Usage: node scripts/ci/check-plugin-version-bump.mjs <base-ref>
//   e.g. origin/develop. Compares <base-ref>...HEAD (the PR's own changes).

import { execFileSync } from "node:child_process";

const PLUGINS = [
  {
    name: "memex-checkout",
    paths: ["packages/cli/plugin/"],
    manifest: "packages/cli/plugin/.claude-plugin/plugin.json",
  },
  {
    name: "memex",
    paths: ["packages/cli/directory-plugin/", "packages/cli/plugin/.mcp.json", "packages/cli/plugin/skills/"],
    manifest: "packages/cli/directory-plugin/.claude-plugin/plugin.json",
  },
];

const base = process.argv[2];
if (!base) {
  console.error("usage: check-plugin-version-bump.mjs <base-ref>");
  process.exit(2);
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
// For a lookup that may legitimately miss (a manifest absent at a ref), keep git quiet.
const gitQuiet = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

const mergeBase = git("merge-base", base, "HEAD").trim();

const parse = (v) => v.split(/[-+]/)[0].split(".").map(Number);
const greater = (a, b) => {
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return false;
};

let failed = false;

for (const plugin of PLUGINS) {
  const changed = git("diff", "--name-only", `${base}...HEAD`, "--", ...plugin.paths)
    .split("\n")
    .filter(Boolean);

  if (changed.length === 0) {
    console.log(`${plugin.name} plugin unchanged; no version bump needed.`);
    continue;
  }

  const versionAt = (ref) => {
    try {
      return JSON.parse(gitQuiet("show", `${ref}:${plugin.manifest}`)).version;
    } catch {
      return null; // no plugin.json at that ref (plugin is new, or not in this tree)
    }
  };

  const before = versionAt(mergeBase);
  const after = versionAt("HEAD");

  if (!after) {
    // A tree with no manifest for this plugin at HEAD and none before has nothing
    // to publish for it; a manifest that disappeared is an error.
    if (!before) {
      console.log(`${plugin.name} plugin not present; nothing to check.`);
      continue;
    }
    console.error(`::error file=${plugin.manifest}::${plugin.manifest} is missing or has no version.`);
    failed = true;
    continue;
  }

  if (before && !greater(after, before)) {
    console.error(
      `::error file=${plugin.manifest}::This PR changes the ${plugin.name} plugin but its version is still ${after} ` +
        `(was ${before}). Raise "version" in ${plugin.manifest}; Claude Code only delivers a plugin update when the ` +
        `version changes.\nChanged files:\n  ${changed.join("\n  ")}`,
    );
    failed = true;
    continue;
  }

  console.log(`${plugin.name} plugin changed and its version moved ${before ?? "(new)"} -> ${after}.`);
}

process.exit(failed ? 1 : 0);
