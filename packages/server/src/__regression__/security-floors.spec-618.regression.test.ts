// spec-618 dec-2 — every high/critical advisory left on develop at 8a863fcc had a fix
// in the SAME major as the installed version, so each one is cleared by a floor in the
// root `pnpm.overrides`, scoped to that major (`"<pkg>@^<major>": ">=<fixed> <next major>"`).
//
// What this pins, offline: the floors are present, none of them can move a package
// across a major, and the lockfile actually resolves at or above each floor. It does
// NOT run `pnpm audit` — that needs the network and reds on advisories published after
// the merge, which belongs to the next sweep, not to this PR's CI.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";
import { describe, expect, it } from "vitest";

const REPO_ROOT = join(__dirname, "..", "..", "..", "..");
const OVERRIDES: Record<string, string> = JSON.parse(
  readFileSync(join(REPO_ROOT, "package.json"), "utf8"),
).pnpm.overrides;
const LOCKFILE = readFileSync(join(REPO_ROOT, "pnpm-lock.yaml"), "utf8");
const AC = "mindset-prod/memex-building-itself/specs/spec-618/acs";

// The packages dec-2 floored (pnpm audit, 2026-11-02).
const FLOORED = [
  "@grpc/grpc-js",
  // "@xmldom/xmldom" retired by spec-650 dec-5: removing pixi.js removed its only
  // dependant, so nothing installs it and there is no copy for a floor to protect.
  "axios",
  // "body-parser" retired by spec-663 dec-1: it arrived only through the v1 MCP SDK
  // (@modelcontextprotocol/sdk's HTTP stack), which the server no longer installs.
  "brace-expansion",
  // "fast-uri" retired by spec-663 dec-1: it arrived only through the v1 MCP SDK
  // (@modelcontextprotocol/sdk's HTTP stack), which the server no longer installs.
  "follow-redirects",
  // "ip-address" retired by spec-663 dec-1: it arrived only through the v1 MCP SDK
  // (@modelcontextprotocol/sdk's HTTP stack), which the server no longer installs.
  "js-yaml",
  "nanoid",
  "postcss",
  "source-map-js",
  "undici",
];

type Version = [number, number, number];
const parse = (v: string): Version => v.split(".").map(Number) as Version;
const compare = (a: Version, b: Version) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** `"axios@^1": ">=1.20.0 <2"` → { pkg, major: "^1", floor, ceiling }. */
function floorFor(pkg: string) {
  const key = Object.keys(OVERRIDES).find((k) => k.startsWith(`${pkg}@^`));
  if (!key) return undefined;
  const match = /^>=(\d+\.\d+\.\d+) <(\d+(?:\.\d+)?)$/.exec(OVERRIDES[key]);
  return { key, selector: key.slice(pkg.length + 2), value: OVERRIDES[key], match };
}

function resolvedVersions(pkg: string): string[] {
  const escaped = pkg.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  const re = new RegExp(`^  '?${escaped}@(\\d+\\.\\d+\\.\\d+)'?:`, "gm");
  return [...new Set([...LOCKFILE.matchAll(re)].map((m) => m[1]))];
}

describe("spec-618 — security floors stay inside their major (dec-2)", () => {
  it.each(FLOORED)("%s has a major-scoped floor", (pkg) => {
    tagAc(`${AC}/ac-10`);
    const floor = floorFor(pkg);
    expect(floor, `no "${pkg}@^<major>" override`).toBeDefined();
    expect(floor!.match, `${floor!.key}: "${floor!.value}" is not ">=x.y.z <next"`).not.toBeNull();
    const [, fixed, ceiling] = floor!.match!;
    // The selector's major, the floor's major and the ceiling all name one line:
    // ^1 → >=1.y.z <2 ; ^0.8 → >=0.8.z <0.9.
    const selector = floor!.selector;
    expect(fixed.startsWith(`${selector}.`), `${floor!.key}: floor ${fixed} outside ${selector}`).toBe(true);
    const parts = selector.split(".").map(Number);
    parts[parts.length - 1] += 1;
    expect(ceiling, `${floor!.key}: ceiling must stop the next major`).toBe(parts.join("."));
  });

  it.each(FLOORED)("%s resolves at or above its floor in the lockfile", (pkg) => {
    tagAc(`${AC}/ac-10`);
    tagAc(`${AC}/ac-4`);
    const floor = floorFor(pkg);
    const fixed = parse(floor!.match![1]);
    const versions = resolvedVersions(pkg);
    expect(versions.length, `${pkg} not in the lockfile`).toBeGreaterThan(0);
    for (const v of versions.filter((x) => x.startsWith(`${floor!.selector}.`))) {
      expect(compare(parse(v), fixed) >= 0, `${pkg}@${v} below floor ${floor!.match![1]}`).toBe(true);
    }
  });
});
