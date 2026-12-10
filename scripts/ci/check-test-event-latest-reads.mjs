// No read pulls a tenant's whole `test_event_latest` into Node (spec-676 ac-5).
//
//   node scripts/ci/check-test-event-latest-reads.mjs    # offline lane (`make check`)
//
// WHY. `test_event_latest` has one row per (criterion, test name), and nothing caps how
// many test names report to a criterion. On 2026-12-10 one tenant held 243,411 rows on
// 3,674 criteria; the Specs board read selected every one of them, filtered by `memex_id`
// alone, and bucketed them in Node at 100-190 MB of heap a read. The prod API crash-looped
// for 3 h 19 min. The read is now one row per criterion, reduced in Postgres. This check
// fails if the old shape comes back anywhere in the server:
//
//   a read of `test_event_latest` that returns PER-TEST rows (it selects
//   `test_identifier`, or every column) and is scoped by `memex_id` ONLY, or by nothing.
//
// A read scoped to named criteria (`subject_ref = …`, `= ANY(…)`, `LIKE …`) is allowed:
// it is bounded by tests per criterion, not by the tenant. So is any read that does not
// return test names (an aggregate per criterion, or the newest row).
//
// IT PROVES IT LOOKED [spec-548]. A scan that finds nothing passes whether the code is
// clean or the scan is blind, so every reader known today is listed in KNOWN_READERS by
// file and enclosing function, and the check FAILS when one of them is not found. A
// renamed table object, a moved function or a parser that stops matching turns the check
// red, not green. A reader that is not listed fails too, so the list stays the inventory.
//
// It reads the SYNTAX TREE for query-builder reads (`.from(testEventLatest)` with its
// `.select()`, `.where()` and joins), like check-lazy-sdks: a comment is not a node. Raw
// SQL in a template literal is read as text, statement by statement.
//
// TWIN-GUARD [per std-2]: `findTenantWideTestReads` is the whole check, exported so the
// `@memex/shared` vitest suite (offline, a required CI job) asserts the same thing.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// TypeScript is not a root dependency; @memex/shared carries it (see check-guard-skips).
const ts = createRequire(fileURLToPath(new URL("../../packages/shared/package.json", import.meta.url)))(
  "typescript",
);

const SRC = "packages/server/src";
const TABLE_OBJECT = "testEventLatest";
const TABLE_NAME = "test_event_latest";

/**
 * Every read of `test_event_latest` in non-test server source, as `file#function`.
 * `(raw)` marks a raw-SQL statement. Add a reader here in the PR that writes it; the
 * check names the entry to add.
 */
export const KNOWN_READERS = [
  // The board read this check exists for: one row per criterion (spec-676).
  `${SRC}/services/acs.ts#aggregateAcHealthForBriefs`,
  // One criterion, or a named list of criteria.
  `${SRC}/services/acs.ts#verificationStateOfAc`,
  `${SRC}/services/acs.ts#listAcsForBriefWithVerification`,
  `${SRC}/services/acs.ts#listTestMatrixForAc`,
  `${SRC}/services/acs.ts#listTestEventDigestForAc (raw)`,
  `${SRC}/services/acs.ts#auditCiEmissionForBrief`,
  `${SRC}/services/clause-coverage.ts#listClausesForStandardWithVerification`,
  `${SRC}/services/drift-inbox.ts#taggedTestsForPage`,
  `${SRC}/services/issues.ts#verifyingAcIsGreen`,
  // Aggregates per criterion, in SQL.
  `${SRC}/services/analytics.ts#acVerification (raw)`,
  `${SRC}/services/analytics.ts#rollupByRef (raw)`,
];

const SOURCE = /\.[cm]?tsx?$/;
const TEST = /\.(test|spec)\.[cm]?tsx?$|(^|\/)__(tests?|mocks)__\//;

function sources(root, dir, out = []) {
  for (const name of existsSync(join(root, dir)) ? readdirSync(join(root, dir)) : []) {
    const rel = `${dir}/${name}`;
    if (statSync(join(root, rel)).isDirectory()) sources(root, rel, out);
    else if (SOURCE.test(name) && !name.endsWith(".d.ts") && !TEST.test(rel)) out.push(rel);
  }
  return out;
}

/** The name of the function a node sits in, or `<module>`. */
function enclosingFunction(node) {
  for (let n = node.parent; n; n = n.parent) {
    if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && n.name) return n.name.getText();
    if (
      (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) &&
      n.parent &&
      ts.isVariableDeclaration(n.parent) &&
      ts.isIdentifier(n.parent.name)
    ) {
      return n.parent.name.text;
    }
  }
  return "<module>";
}

/** Every `testEventLatest.<column>` named anywhere under `node`. */
function tableColumns(node, out = new Set()) {
  if (
    ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === TABLE_OBJECT
  ) {
    out.add(node.name.text);
  }
  // A block body on purpose: forEachChild stops at the first truthy return.
  ts.forEachChild(node, (child) => {
    tableColumns(child, out);
  });
  return out;
}

const JOINS = new Set(["innerJoin", "leftJoin", "rightJoin", "fullJoin"]);

/**
 * One query-builder read, starting from its `.from(testEventLatest)` call: what it
 * selects and what narrows it. `select` is found below `from` in the chain; `where` and
 * the joins are found above it.
 */
function describeBuilderRead(fromCall) {
  let selectsEveryColumn = false;
  const selected = new Set();
  for (let n = fromCall.expression.expression; n; ) {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const method = n.expression.name.text;
      if (method === "select" || method === "selectDistinct" || method === "selectDistinctOn") {
        const fields = n.arguments[method === "selectDistinctOn" ? 1 : 0];
        if (fields) tableColumns(fields, selected);
        else selectsEveryColumn = true;
        break;
      }
      n = n.expression.expression;
    } else if (ts.isPropertyAccessExpression(n)) n = n.expression;
    else break;
  }

  const filters = new Set();
  let grouped = false;
  for (let n = fromCall; n.parent; ) {
    const access = n.parent;
    if (!ts.isPropertyAccessExpression(access) || access.expression !== n) break;
    const call = access.parent;
    if (!call || !ts.isCallExpression(call) || call.expression !== access) break;
    const method = access.name.text;
    if (method === "where" || JOINS.has(method)) for (const arg of call.arguments) tableColumns(arg, filters);
    if (method === "groupBy") grouped = true;
    n = call;
  }
  return { perTest: selectsEveryColumn || selected.has("testIdentifier"), filters, grouped };
}

/** Raw SQL statements that read the table, from one template literal's text. */
function rawReads(text) {
  const reads = [];
  const from = new RegExp(`\\b(from|join)\\s+${TABLE_NAME}\\b`, "gi");
  for (let m = from.exec(text); m; m = from.exec(text)) {
    const before = text.slice(0, m.index);
    if (/\bdelete\s*$/i.test(before)) continue; // DELETE FROM is a write
    // The statement this FROM belongs to: back to its SELECT, forward to the parenthesis
    // that closes it (a CTE or subquery) or to the end of the template.
    const selectAt = before.toLowerCase().lastIndexOf("select");
    let depth = 0;
    let end = text.length;
    for (let i = m.index; i < text.length; i++) {
      if (text[i] === "(") depth++;
      else if (text[i] === ")" && --depth < 0) {
        end = i;
        break;
      }
    }
    const selectList = selectAt >= 0 ? before.slice(selectAt) : "";
    const tail = text.slice(m.index, end);
    reads.push({
      perTest: /\btest_identifier\b/i.test(selectList) || /select\s+(\w+\.)?\*/i.test(selectList),
      scopedToCriteria: /\bsubject_ref\s*(=|like\b|in\b)/i.test(tail),
    });
  }
  return reads;
}

function readsIn(fileName, text) {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const found = [];
  const line = (node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "from" &&
      node.arguments.length === 1 &&
      ts.isIdentifier(node.arguments[0]) &&
      node.arguments[0].text === TABLE_OBJECT
    ) {
      const read = describeBuilderRead(node);
      const narrowing = [...read.filters].filter((column) => column !== "memexId");
      found.push({
        reader: enclosingFunction(node),
        line: line(node),
        tenantWidePerTest: read.perTest && narrowing.length === 0,
      });
    }
    if (ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) {
      for (const read of rawReads(node.getText(source))) {
        found.push({
          reader: `${enclosingFunction(node)} (raw)`,
          line: line(node),
          tenantWidePerTest: read.perTest && !read.scopedToCriteria,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/**
 * { scanned, readers, findings }: every read of `test_event_latest` in non-test server
 * source under `root`, and what is wrong with them. `known` is the inventory to hold the
 * tree to (KNOWN_READERS on the real tree; a fixture passes its own).
 */
export function findTenantWideTestReads(root, known = KNOWN_READERS) {
  const files = sources(root, SRC);
  const readers = [];
  const findings = [];
  for (const file of files) {
    const text = readFileSync(join(root, file), "utf8");
    if (!text.includes(TABLE_OBJECT) && !text.includes(TABLE_NAME)) continue;
    for (const read of readsIn(file, text)) {
      const id = `${file}#${read.reader}`;
      readers.push(id);
      if (read.tenantWidePerTest) {
        findings.push(
          `${file}:${read.line}: ${read.reader} reads per-test rows of ${TABLE_NAME} scoped by memex_id only (or not at all); ` +
            "reduce per criterion in SQL (GROUP BY subject_ref) or scope the read to named criteria",
        );
      }
      if (!known.includes(id)) {
        findings.push(
          `${file}:${read.line}: a read of ${TABLE_NAME} that is not in KNOWN_READERS; add "${id}" to scripts/ci/check-test-event-latest-reads.mjs`,
        );
      }
    }
  }
  for (const id of known) {
    if (!readers.includes(id)) {
      findings.push(
        `${id}: listed in KNOWN_READERS but not found. If it was renamed or removed, update the list; ` +
          "if it is still there, this scan has stopped seeing it and must be fixed before it can be trusted",
      );
    }
  }
  return { scanned: files.length, readers, findings };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..");
  const { scanned, readers, findings } = findTenantWideTestReads(root);
  if (findings.length > 0) {
    console.error(`✗ a ${TABLE_NAME} read is tenant-wide per test, or the inventory of readers is out of date (spec-676):`);
    for (const finding of findings) console.error(`  - ${finding}`);
    process.exit(1);
  }
  console.log(
    `✓ ${scanned} server source files scanned, ${readers.length} ${TABLE_NAME} reads found (all ${KNOWN_READERS.length} known readers), none tenant-wide per test`,
  );
}
