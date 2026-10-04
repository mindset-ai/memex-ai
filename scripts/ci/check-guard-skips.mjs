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
// them may carry a marker that disables a test. A listed file that no longer
// exists also fails: a renamed guard must be re-listed, not silently dropped.
//
// It reads the SYNTAX TREE, not the text. A text scan has to strip comments, and a
// comment stripper that does not understand string literals is fooled by the
// first `"/*"` inside a string — which is exactly how this script's first version
// missed an `it.skip` in mutate-coverage.static-scan (spec-511 #771 review), the
// same bug spec-347 fixed in that file's own stripper. On the tree a comment is
// not a node, and a marker written inside a string (as this script's own fixtures
// are) is not a call.
//
// TWIN-GUARD [per std-2]: `findGuardSkips` is the whole check, exported so the
// `@memex/shared` vitest suite (offline, a required CI job) asserts the same
// thing. `.husky/pre-push` does not run `make check`, and `make check` runs in no
// CI job, so a guard living only here would see neither a push nor a PR.

import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// TypeScript is not a root dependency; @memex/shared carries it (devDependency,
// pinned by the root override per std-24), and both lanes run after an install.
const ts = createRequire(fileURLToPath(new URL("../../packages/shared/package.json", import.meta.url)))(
  "typescript",
);

/** The guards that keep the tool surface honest, repo-relative. Add a guard
 *  here in the PR that creates it; a skipped guard is the failure this prevents. */
export const GUARD_FILES = [
  // The count: the one-sided ceiling (spec-511 dec-5, std-54).
  "packages/shared/src/tool-ceiling.spec-511.test.ts",
  // This check's own twin — the only lane CI runs. It must not be silenceable either.
  "packages/shared/src/guard-skips.spec-511.test.ts",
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
  // Tool names as a type, and every tool name written in prose (spec-511 t-1, t-2).
  "packages/shared/src/tool-name.spec-511.test.ts",
  "packages/server/src/__regression__/prose-tool-names.spec-511.regression.test.ts",
  // Operation identity: no tool mixes annotations, one name→operation map (spec-511 t-7).
  "packages/shared/src/operation-identity.spec-511.test.ts",
  "packages/server/src/__regression__/operation-identity.spec-511.regression.test.ts",
];

/** Test APIs whose modifiers can switch a test off. */
const TEST_ROOTS = new Set(["it", "test", "describe", "suite", "bench"]);
/** Modifiers that make a test read as green without running it: skip / todo /
 *  skipIf / runIf disable it, only disables every OTHER test, fails inverts it. */
const MODIFIERS = new Set(["skip", "todo", "only", "fails", "skipIf", "runIf"]);
const OPTION_KEYS = new Set(["skip", "todo", "only", "fails"]);
const X_ALIASES = new Set(["xit", "xtest", "xdescribe"]);

/** The identifier a `a.b.c(...)`-style chain starts from, through calls and members. */
function rootIdentifier(node) {
  let current = node;
  while (ts.isPropertyAccessExpression(current) || ts.isCallExpression(current)) {
    current = current.expression;
  }
  return ts.isIdentifier(current) ? current.text : undefined;
}

/** Every switch-off marker in one source file, as `{ line, marker }`. */
function markersIn(fileName, text) {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const found = [];
  const report = (node, marker) =>
    found.push({ line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, marker });

  const visit = (node) => {
    if (ts.isPropertyAccessExpression(node) && MODIFIERS.has(node.name.text)) {
      const root = rootIdentifier(node.expression);
      const isCallee = ts.isCallExpression(node.parent) && node.parent.expression === node;
      // `it.skip`, `test.concurrent.skip`, `describe.skipIf(…)`; and a runtime
      // `ctx.skip()` / `context.skip()` from any test-context parameter.
      if ((root && TEST_ROOTS.has(root)) || (node.name.text === "skip" && isCallee)) {
        report(node, node.getText(source));
      }
    }
    if (ts.isCallExpression(node)) {
      if (ts.isIdentifier(node.expression) && X_ALIASES.has(node.expression.text)) {
        report(node, `${node.expression.text}(`);
      }
      // `it('x', { skip: true }, fn)` — the options-object form.
      const root = rootIdentifier(node.expression);
      if (root && TEST_ROOTS.has(root)) {
        for (const arg of node.arguments) {
          if (!ts.isObjectLiteralExpression(arg)) continue;
          for (const prop of arg.properties) {
            const key = prop.name && ts.isIdentifier(prop.name) ? prop.name.text : undefined;
            const disabled =
              ts.isShorthandPropertyAssignment(prop) ||
              (ts.isPropertyAssignment(prop) && prop.initializer.kind !== ts.SyntaxKind.FalseKeyword);
            if (key && OPTION_KEYS.has(key) && disabled) report(prop, `{ ${key} }`);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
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
    for (const { line, marker } of markersIn(path, readFileSync(path, "utf8"))) {
      findings.push(`${file}:${line}: \`${marker}\` disables a tool-surface guard`);
    }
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
  console.log(`✓ ${GUARD_FILES.length} tool-surface guards carry no switch-off marker`);
}
