// Four SDKs load at first use, never statically (spec-616 dec-3 part A, ac-9).
//
//   node scripts/ci/check-lazy-sdks.mjs    # offline lane (`make check`)
//
// `openai`, `cohere-ai`, `@slack/web-api` and `@google-cloud/kms` are heavy to load
// and used by a handful of paths (embeddings, Slack, KMS token wrapping). Imported
// statically, they load in every test that reaches the importing file, and through
// the `mcp/tools.ts` hub that is most of the server suite. So non-test server source
// loads them with `await import()` where they are used, and keeps only `import type`
// at the top. This fails, naming the file and line, on a static value import,
// side-effect import or re-export of one of them or of any of its subpaths
// (`openai/resources` loads `openai`). Out of scope: a `createRequire(...)("openai")`
// call, which no server source uses.
//
// It reads the SYNTAX TREE, like check-guard-skips: `import type` and a dynamic
// `import()` are told apart from a value import without a regex guessing at them.
// A clause whose every binding is `type` is still flagged: under
// verbatimModuleSyntax it emits a bare `import "x"` that loads the module.
//
// TWIN-GUARD [per std-2]: `findStaticSdkImports` is the whole check, exported so the
// `@memex/shared` vitest suite (offline, a required CI job) asserts the same thing.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// TypeScript is not a root dependency; @memex/shared carries it (see check-guard-skips).
const ts = createRequire(fileURLToPath(new URL("../../packages/shared/package.json", import.meta.url)))(
  "typescript",
);

/** The SDKs that must load at first use. Add one here in the PR that makes it lazy. */
export const LAZY_SDKS = ["openai", "cohere-ai", "@slack/web-api", "@google-cloud/kms"];

const SRC = "packages/server/src";
const SOURCE = /\.[cm]?tsx?$/;
const TEST = /\.(test|spec)\.[cm]?tsx?$|(^|\/)__(tests|mocks)__\//;

function sources(root, dir, out = []) {
  for (const name of existsSync(join(root, dir)) ? readdirSync(join(root, dir)) : []) {
    const rel = `${dir}/${name}`;
    if (statSync(join(root, rel)).isDirectory()) sources(root, rel, out);
    else if (SOURCE.test(name) && !name.endsWith(".d.ts") && !TEST.test(rel)) out.push(rel);
  }
  return out;
}

/** Every static value import or re-export of a lazy SDK in one file, as `{ line, sdk }`. */
function staticImportsIn(fileName, text) {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const found = [];
  for (const statement of source.statements) {
    const isImport = ts.isImportDeclaration(statement);
    if (!isImport && !ts.isExportDeclaration(statement)) continue;
    const spec = statement.moduleSpecifier;
    if (!spec || !ts.isStringLiteral(spec)) continue;
    const sdk = LAZY_SDKS.find((name) => spec.text === name || spec.text.startsWith(`${name}/`));
    if (!sdk) continue;
    const typeOnly = isImport ? statement.importClause?.isTypeOnly === true : statement.isTypeOnly;
    if (typeOnly) continue;
    found.push({ line: source.getLineAndCharacterOfPosition(statement.getStart(source)).line + 1, sdk });
  }
  return found;
}

/** { scanned, findings }: every static import of a lazy SDK in non-test server source. */
export function findStaticSdkImports(root) {
  const files = sources(root, SRC);
  const findings = [];
  for (const file of files) {
    for (const { line, sdk } of staticImportsIn(file, readFileSync(join(root, file), "utf8"))) {
      findings.push(`${file}:${line}: static import of "${sdk}"; load it with \`await import("${sdk}")\` where it is used`);
    }
  }
  return { scanned: files.length, findings };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..");
  const { scanned, findings } = findStaticSdkImports(root);
  if (findings.length > 0) {
    console.error("✗ a lazy-loaded SDK is imported statically (spec-616 dec-3):");
    for (const finding of findings) console.error(`  - ${finding}`);
    console.error("Keep `import type` at the top and `await import()` at first use.");
    process.exit(1);
  }
  console.log(`✓ ${scanned} server source files scanned, ${LAZY_SDKS.length} SDKs load at first use`);
}
