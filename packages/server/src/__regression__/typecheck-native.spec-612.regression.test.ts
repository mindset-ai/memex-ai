// spec-612 — `make typecheck` runs on TypeScript 7 (native); everything that emits stays on 6.0.3.
//
// Two compilers live in the workspace on purpose (dec-1):
//   - TS 7 (the root `typescript-native` alias) — the type CHECKER behind `make typecheck`
//     and the pre-push hook: same-tree 161s → 46s.
//   - TS 6.0.3 (the root `pnpm.overrides` pin) — every package build/prepare/typecheck
//     script, CI's `build` job, and the spec-511 guards that `import ts from "typescript"`.
//     TS7 ships no stable compiler API, and the published packages keep their emitter.
//
// The split fails silently in both directions: a bare `tsc` in the recipe resolves to
// whichever compiler PATH finds first, and an alias leaking into a package would move a
// published package's emit to TS7 with every check still green. This file pins both
// halves, and pins that the faster checker reports what the old one did.

import { describe, it, expect } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { tagAc } from "@memex-ai-ac/vitest";

const REPO_ROOT = join(__dirname, "..", "..", "..", "..");
const ROOT_PKG = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
const MAKEFILE = readFileSync(join(REPO_ROOT, "Makefile"), "utf8");
const TS7_BIN = join(REPO_ROOT, "node_modules", "typescript-native", "bin", "tsc");
const AC = "mindset-prod/memex-building-itself/specs/spec-612/acs";

function typecheckRecipe(): string[] {
  const lines = MAKEFILE.split("\n");
  const start = lines.findIndex((l) => /^typecheck:/.test(l));
  const recipe: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith("\t")) break;
    recipe.push(line.trim());
  }
  return recipe;
}

function ts6BinFrom(dir: string): { bin: string; version: string } {
  const pkgJson = createRequire(join(dir, "package.json")).resolve("typescript/package.json");
  const version = JSON.parse(readFileSync(pkgJson, "utf8")).version as string;
  return { bin: join(dirname(pkgJson), "bin", "tsc"), version };
}

// `file(line,col): error TSnnnn` → `line:TSnnnn`. Column is dropped: TS7 anchors an
// unused-import diagnostic on the name rather than the line start (cosmetic, observed).
function diagnostics(bin: string, project: string): string[] {
  const run = spawnSync(process.execPath, [bin, "-p", project], { encoding: "utf8" });
  return [...run.stdout.matchAll(/\((\d+),\d+\): error (TS\d+)/g)].map((m) => `${m[1]}:${m[2]}`).sort();
}

describe("spec-612 — TypeScript 7 checks, TypeScript 6 emits", () => {
  it("make typecheck calls the exact-pinned TS7 alias by path (ac-5)", () => {
    tagAc(`${AC}/ac-5`);

    expect(ROOT_PKG.devDependencies?.["typescript-native"]).toMatch(/^npm:typescript@7\.\d+\.\d+$/);
    expect(existsSync(TS7_BIN), `run pnpm install — ${TS7_BIN} is missing`).toBe(true);

    const recipe = typecheckRecipe();
    expect(recipe).toHaveLength(2); // denominator: we found both halves
    for (const line of recipe) {
      expect(line, "a bare `tsc` resolves to whichever compiler PATH finds first").toContain(
        "node_modules/typescript-native/bin/tsc",
      );
    }
    expect(recipe.find((l) => l.includes("@memex/server"))).toMatch(/tsc --noEmit$/);
    expect(recipe.find((l) => l.includes("@memex/ui"))).toMatch(/tsc -b$/);
  });

  it("every package that calls tsc resolves the 6.0.3 override, never the TS7 alias (ac-6, ac-3)", () => {
    tagAc(`${AC}/ac-6`);
    tagAc(`${AC}/ac-3`);

    const pinned = ROOT_PKG.pnpm?.overrides?.typescript as string;
    expect(pinned).toMatch(/^6\./);
    expect(JSON.stringify(ROOT_PKG.scripts)).not.toContain("typescript-native");

    const callers = readdirSync(join(REPO_ROOT, "packages"))
      .map((name) => join(REPO_ROOT, "packages", name))
      .filter((dir) => existsSync(join(dir, "package.json")))
      .filter((dir) => {
        const scripts = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).scripts ?? {};
        return Object.values(scripts).some((s) => /\btsc\b/.test(String(s)));
      });
    expect(callers.length).toBeGreaterThanOrEqual(5); // server, ui, shared, ac-emit-vitest, db-schema, extractor

    for (const dir of callers) {
      expect(ts6BinFrom(dir).version, `${dir} would type-check/emit with the wrong compiler`).toBe(pinned);
    }
  });

  it("TS7 reports the same diagnostics as TS6 on planted errors (ac-2)", () => {
    tagAc(`${AC}/ac-2`);

    const dir = mkdtempSync(join(tmpdir(), "spec-612-parity-"));
    try {
      const base = JSON.parse(
        readFileSync(join(REPO_ROOT, "tsconfig.base.json"), "utf8").replace(/^\s*\/\/.*$/gm, ""),
      );
      writeFileSync(
        join(dir, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: { ...base.compilerOptions, noEmit: true, noUnusedLocals: true, noUnusedParameters: true },
          files: ["broken.ts"],
        }),
      );
      writeFileSync(
        join(dir, "broken.ts"),
        [
          "const notANumber: number = 'x';",
          "function untyped(x) { return x; }",
          "function unusedParam(a: string, b: number) { return a; }",
          "const maybe: { a?: { b: number } } = {};",
          "const deref: number = maybe.a.b;",
          "const frozen = { k: 1 } as const; frozen.k = 2;",
          "type T = { s: string }; const extra: T = { s: 'x', extra: 1 };",
          "unusedParam('a');",
          "const neverRead = 1;",
          "export { notANumber, untyped, deref, extra };",
        ].join("\n"),
      );
      const project = join(dir, "tsconfig.json");

      const ts6 = diagnostics(ts6BinFrom(join(REPO_ROOT, "packages", "server")).bin, project);
      const ts7 = diagnostics(TS7_BIN, project);

      expect(ts6.length).toBeGreaterThanOrEqual(7); // red-capable: the fixture really is broken
      expect(ts7).toEqual(ts6);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
