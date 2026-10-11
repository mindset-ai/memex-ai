// spec-511 t-7 (dec-4): the name → (resource, verb) mapping has ONE home
// [per std-16]. A live tool's identity is its manifest entry (`resource`,
// `verbs`); a retired name's is its declaration in @memex/shared
// `retired-tool-names.ts`, pointing at a live (tool, verb). Anything else that
// maps tool names to operations is a second registry, and it drifts: spec-14's
// migration-map pointed eight names at tools doc-24 removed (t-9 made them tombstones).
//
// This scan reads every non-test source file in server, ui and shared, and
// fails on an object literal or a Map-entry array keyed by two or more retired
// names, an object mapping tool names to a `verb` / `resource` or to verb
// strings, and an array of rows pairing a tool name with a `verb` / `resource`.
// It reads literals only: a map assembled at runtime is out of its reach. Allow-lists
// keyed by LIVE names alone (MODE_TOOLS, STEER_BY_TOOL, …) are not operation
// maps and are typed by ToolName instead (t-1).
//
// ac-12's other two halves — every alias resolving in one hop to a live
// (tool, verb), and the un-skipped migration-map audit — are proven by t-9 in
// `agent/tool-specs.audit.integration.test.ts` and `mcp/migration-errors.integration.test.ts`.
import { retiredToolNames, toolManifest } from "@memex/shared";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { MIGRATION_MAP } from "../mcp/migration-map.js";

const AC_ONE_HOME = "mindset-prod/memex-building-itself/specs/spec-511/acs/ac-12";

const PACKAGES = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SCANNED = ["server/src", "ui/src", "shared/src"];
// The two legitimate homes: the manifest (live names → resource + verbs) and the
// retired-name declaration beside it.
const MANIFEST = "shared/src/tool-manifest.ts";
const DECLARATION = "shared/src/retired-tool-names.ts";
const HOMES: ReadonlySet<string> = new Set([MANIFEST, DECLARATION]);

const RETIRED: ReadonlySet<string> = new Set(Object.keys(retiredToolNames));
const TOOL_NAMES: ReadonlySet<string> = new Set([
  ...toolManifest.map((entry) => entry.name),
  ...RETIRED,
]);
const VERBS: ReadonlySet<string> = new Set(toolManifest.flatMap((entry) => Object.keys(entry.verbs)));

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

function hasOperationKey(value: ts.ObjectLiteralExpression): boolean {
  return value.properties.some((prop) => {
    const key = prop.name ? keyName(prop.name) : null;
    return key === "verb" || key === "resource";
  });
}

/** A value that names an operation: `{ verb, … }` / `{ resource, … }`, or a bare verb string. */
function mapsToOperation(value: ts.Node | undefined): boolean {
  if (!value) return false;
  if (ts.isObjectLiteralExpression(value)) return hasOperationKey(value);
  return ts.isStringLiteralLike(value) && VERBS.has(value.text);
}

/** A row like `{ from: "add_blocker", to: "update_task", verb: "update" }`. */
function isOperationRow(el: ts.Node): boolean {
  if (!ts.isObjectLiteralExpression(el) || !hasOperationKey(el)) return false;
  return el.properties.some(
    (prop) =>
      ts.isPropertyAssignment(prop) &&
      ts.isStringLiteralLike(prop.initializer) &&
      TOOL_NAMES.has(prop.initializer.text),
  );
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
      else if (
        keyed.length >= 2 &&
        keyed.some((prop) => ts.isObjectLiteralExpression(prop.initializer) && hasOperationKey(prop.initializer))
      ) {
        report(node, "object mapping tool names to a verb/resource");
      } else if (keyed.length >= 2 && keyed.every((prop) => mapsToOperation(prop.initializer))) {
        report(node, "object mapping tool names to verb strings");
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
      const rows = node.elements.filter(isOperationRow);
      if (rows.length >= 2) report(node, `rows mapping tool names to a verb/resource (${rows.length})`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe("the name → (resource, verb) mapping has one home (spec-511 t-7, dec-4)", () => {
  it("finds a second map: retired-name keys, Map entries, tool→verb objects or strings, and operation rows", () => {
    // The live-name lines (3, 5, 6, 8) use tools no fold retires; create_task and
    // update_task served here until spec-511 t-13 retired them.
    const fixture = [
      `const OLD = { add_draft_task: { tool: "create_task" }, update_task_status: { tool: "update_task" } };`,
      `const OLD_MAP = new Map([["add_blocker", "update_task"], ["remove_blocker", "update_task"]]);`,
      `const OPS = { ground_spec: { resource: "spec", verb: "ground" }, write_qa_report: { verb: "write-qa-report" } };`,
      `const ONE = { add_blocker: "fine — one name is a mention, not a map" };`,
      `const MODES = { ground_spec: true, write_qa_report: true }; // live-name allow-list, not an operation map`,
      `const VERB_OF = { ground_spec: "ground", write_qa_report: "write-qa-report" };`,
      `const ROWS = [{ from: "add_blocker", to: "update_task", verb: "update" }, { from: "remove_blocker", to: "update_task", verb: "update" }];`,
      `const LABELS = { ground_spec: "Ground a Spec", write_qa_report: "Write a QA report" }; // prose, not verbs`,
    ].join("\n");
    expect(secondMaps("fixture.ts", fixture)).toEqual([
      "fixture.ts:1: object keyed by retired tool names (2)",
      "fixture.ts:2: Map entries keyed by retired tool names (2)",
      "fixture.ts:3: object mapping tool names to a verb/resource",
      "fixture.ts:6: object mapping tool names to verb strings",
      "fixture.ts:7: rows mapping tool names to a verb/resource (2)",
    ]);
  });

  it("no source file outside the shared declaration maps tool names to operations", () => {
    tagAc(AC_ONE_HOME);
    const found = SCANNED.flatMap((dir) =>
      sourceFiles(join(PACKAGES, dir))
        .map((path) => relative(PACKAGES, path))
        .filter((file) => !HOMES.has(file))
        .flatMap((file) => secondMaps(file, readFileSync(join(PACKAGES, file), "utf8"))),
    );
    expect(found, `operations live only in ${MANIFEST} and ${DECLARATION}`).toEqual([]);
  });

  it("both homes are themselves seen by the scan — the exclusion is what lets them through", () => {
    const declaration = readFileSync(join(PACKAGES, DECLARATION), "utf8");
    expect(secondMaps(DECLARATION, declaration)).toEqual([
      expect.stringContaining(`object keyed by retired tool names (${RETIRED.size})`),
    ]);
    const manifest = readFileSync(join(PACKAGES, MANIFEST), "utf8");
    expect(secondMaps(MANIFEST, manifest)).toEqual([
      expect.stringContaining(`rows mapping tool names to a verb/resource (${toolManifest.length})`),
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
