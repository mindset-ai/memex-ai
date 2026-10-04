// spec-511 t-7 (dec-4): the name → (resource, verb) mapping has ONE home
// [per std-16]. A live tool's identity is its manifest entry (`resource`,
// `verbs`); a retired name's is its declaration in @memex/shared
// `retired-tool-names.ts`, pointing at a live (tool, verb). Anything else that
// maps tool names to operations is a second registry, and it drifts: spec-14's
// migration-map already points eight names at tools doc-24 removed.
//
// This scan reads every non-test source file in server, ui and shared, and
// fails on an object literal or a Map-entry array that is keyed by two or more
// retired names, or that maps tool names to a `verb` / `resource`. Allow-lists
// keyed by LIVE names alone (MODE_TOOLS, STEER_BY_TOOL, …) are not operation
// maps and are typed by ToolName instead (t-1).
//
// Not verified here (t-9): every retired destination resolving in one hop to a
// live (tool, verb), and the un-skipped migration-map audit. ac-12 is tagged
// there, once all three halves hold.
import { retiredToolNames, toolManifest } from "@memex/shared";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { MIGRATION_MAP } from "../mcp/migration-map.js";

const PACKAGES = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SCANNED = ["server/src", "ui/src", "shared/src"];
const DECLARATION = "shared/src/retired-tool-names.ts";

const RETIRED: ReadonlySet<string> = new Set(Object.keys(retiredToolNames));
const TOOL_NAMES: ReadonlySet<string> = new Set([
  ...toolManifest.map((entry) => entry.name),
  ...RETIRED,
]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === "node_modules" || name === "dist" ? [] : sourceFiles(path);
    }
    if (!/\.tsx?$/.test(name) || /\.d\.ts$/.test(name)) return [];
    return /\.(test|spec)\.tsx?$/.test(name) ? [] : [path];
  });
}

function keyName(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  return null;
}

function mapsToOperation(value: ts.Node | undefined): boolean {
  if (!value || !ts.isObjectLiteralExpression(value)) return false;
  return value.properties.some((prop) => {
    const key = prop.name ? keyName(prop.name) : null;
    return key === "verb" || key === "resource";
  });
}

/** Each place in `code` that declares a second name → operation map. */
function secondMaps(file: string, code: string): string[] {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const report = (node: ts.Node, what: string) => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    found.push(`${file}:${line + 1}: ${what}`);
  };
  const visit = (node: ts.Node) => {
    if (ts.isObjectLiteralExpression(node)) {
      const keyed = node.properties.filter(
        (prop): prop is ts.PropertyAssignment =>
          ts.isPropertyAssignment(prop) && TOOL_NAMES.has(keyName(prop.name) ?? ""),
      );
      const retired = keyed.filter((prop) => RETIRED.has(keyName(prop.name) ?? ""));
      if (retired.length >= 2) report(node, `object keyed by retired tool names (${retired.length})`);
      else if (keyed.length >= 2 && keyed.some((prop) => mapsToOperation(prop.initializer))) {
        report(node, "object mapping tool names to a verb/resource");
      }
    }
    if (ts.isArrayLiteralExpression(node)) {
      const retiredTuples = node.elements.filter(
        (el) =>
          ts.isArrayLiteralExpression(el) &&
          el.elements.length >= 2 &&
          ts.isStringLiteralLike(el.elements[0]) &&
          RETIRED.has(el.elements[0].text),
      );
      if (retiredTuples.length >= 2) report(node, `Map entries keyed by retired tool names (${retiredTuples.length})`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe("the name → (resource, verb) mapping has one home (spec-511 t-7, dec-4)", () => {
  it("finds a second map: retired names as object keys, as Map entries, and live names mapped to verbs", () => {
    const fixture = [
      `const OLD = { add_draft_task: { tool: "create_task" }, update_task_status: { tool: "update_task" } };`,
      `const OLD_MAP = new Map([["add_blocker", "update_task"], ["remove_blocker", "update_task"]]);`,
      `const OPS = { create_task: { resource: "task", verb: "create" }, update_task: { verb: "update" } };`,
      `const ONE = { add_blocker: "fine — one name is a mention, not a map" };`,
      `const MODES = { create_task: true, update_task: true }; // live-name allow-list, not an operation map`,
    ].join("\n");
    expect(secondMaps("fixture.ts", fixture)).toEqual([
      "fixture.ts:1: object keyed by retired tool names (2)",
      "fixture.ts:2: Map entries keyed by retired tool names (2)",
      "fixture.ts:3: object mapping tool names to a verb/resource",
    ]);
  });

  it("no source file outside the shared declaration maps tool names to operations", () => {
    const found = SCANNED.flatMap((dir) =>
      sourceFiles(join(PACKAGES, dir))
        .map((path) => relative(PACKAGES, path))
        .filter((file) => file !== DECLARATION)
        .flatMap((file) => secondMaps(file, readFileSync(join(PACKAGES, file), "utf8"))),
    );
    expect(found, `declare retired names only in ${DECLARATION}`).toEqual([]);
  });

  it("the shared declaration is itself seen by the scan — the exclusion is what lets it through", () => {
    const code = readFileSync(join(PACKAGES, DECLARATION), "utf8");
    expect(secondMaps(DECLARATION, code)).toEqual([
      expect.stringContaining(`object keyed by retired tool names (${RETIRED.size})`),
    ]);
  });

  it("migration-map's MIGRATION_MAP is a projection of the declaration, entry for entry", () => {
    expect(MIGRATION_MAP).toEqual(
      Object.fromEntries(
        Object.entries(retiredToolNames).map(([name, { tool, note }]) => [name, { replacement: tool, note }]),
      ),
    );
  });
});
