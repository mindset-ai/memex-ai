// A comment that cites a file must point at a file that exists (spec-581).
//
//   node scripts/ci/check-comment-citations.mjs    # offline lane (`make check`)
//
// Why this exists: PR #740 shipped two comments citing test files that did not
// exist, and a reviewer relied on one of them to conclude a risk was covered.
// The coverage happened to be real under another name. A wrong citation pointing
// at real coverage misleads exactly as much as one pointing at none.
//
// What green means, and no more: every cited path EXISTS. Nothing here checks
// that the file says what the comment claims — say so wherever this passes.
//
// Rules (spec-581 dec-2, dec-3, dec-5):
// - only comments are read, through the TypeScript parser, so a path inside a
//   string or a regex literal is never mistaken for one;
// - a citation is a token ending in a listed extension; placeholders, URLs, bare
//   extensions, method calls, absolute / elided / build paths, `a.ts/b.ts` lists
//   and the declared external names are skipped;
// - it resolves through `.js`→`.ts`, the `@memex/<pkg>/` alias, the repo root,
//   the citing directory, the package root or `src/`, a path suffix, or (bare
//   basename) anywhere in the tree — a name matching several files is fine;
// - a target that exists only as `<name>.ORPHAN` is retired (std-15 cl-83);
// - `(retired)` / `(deleted)` right after a path records history on purpose,
//   and is itself checked: a marked path that still exists is a false marker.
//
// The allow-list (comment-citations.allow.json) is reasoned and shrink-only
// (dec-1): every entry needs a reason, and an entry that no longer matches a
// dangling citation fails as stale.
//
// TWIN-GUARD [per std-2]: `findDanglingCitations` is the whole check, exported so
// the `@memex/shared` vitest suite (offline, a required CI job) asserts it too.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";

// TypeScript is not a root dependency; @memex/shared carries it (devDependency,
// pinned by the root override per std-24), and both lanes run after an install.
const ts = createRequire(fileURLToPath(new URL("../../packages/shared/package.json", import.meta.url)))(
  "typescript",
);

export const ALLOW_LIST_FILE = "scripts/ci/comment-citations.allow.json";

/** Source files whose comments are scanned. */
const SCANNED = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const EXTENSIONS = "ts|tsx|mts|cts|js|jsx|mjs|cjs|md|sql|json|ya?ml|sh";
/** A path-shaped token ending in a listed extension. The lookbehind keeps it from
 *  starting mid-word, mid-path, or right after a placeholder character. */
const TOKEN = new RegExp(
  String.raw`(?<![\w@$./<>{}*~-])((?:\.{1,2}/)*[\w@.-]+(?:/[\w@.-]+)*\.(?:${EXTENSIONS}))(?![\w/-])`,
  "g",
);
const MARKER = /^`?\s*\((retired|deleted)\)/;

/** Names (or paths) that designate a file outside this repository: the user's
 *  machine, a customer checkout, a sibling repo. Keep it short — a name added
 *  here can never be checked again. Any `…SKILL.md` spelling is one of these. */
export const EXTERNAL_NAMES = new Set([
  "settings.json",
  "settings.local.json",
  "checkout.json",
  "claude_desktop_config.json",
  "CLAUDE.md",
  ".vscode/mcp.json",
  ".github/copilot-instructions.md",
]);
const EXTERNAL_PATTERN = /skill\.md$/i;
/** Libraries whose names read like a file. */
const LIBRARY_NAMES = /^(node|postgres|pixi|stripe|three|chart|d3|next|vue|express|socket\.io)\.js$/i;

/** Literal kinds whose text can contain `//` or `/*` without being a comment. */
const LITERAL_KINDS = new Set([
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.TemplateHead,
  ts.SyntaxKind.TemplateMiddle,
  ts.SyntaxKind.TemplateTail,
  ts.SyntaxKind.RegularExpressionLiteral,
  ts.SyntaxKind.JsxText,
]);

/** Every comment in one source file, as `{ pos, body }`. The parser only says
 *  where the literals are; a linear scan then takes every `//` and `/*` outside
 *  them. Walking trivia per node instead misses comments with no node after them
 *  (an empty body, after a trailing comma, `{/* … *\/}` in JSX), and walking every
 *  token (`getChildren`) is complete but costs ~3x the whole scan. */
function commentsIn(fileName, text) {
  const kind = /\.(tsx|jsx)$/.test(fileName) ? ts.ScriptKind.TSX : /\.(js|mjs|cjs)$/.test(fileName) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, false, kind);
  const literals = [];
  const visit = (node) => {
    if (LITERAL_KINDS.has(node.kind)) literals.push([ts.skipTrivia(text, node.pos), node.end]);
    ts.forEachChild(node, visit);
  };
  visit(source);
  literals.sort((a, b) => a[0] - b[0]);

  const comments = [];
  let next = 0;
  for (let i = 0; i < text.length; i++) {
    while (next < literals.length && literals[next][1] <= i) next++;
    if (next < literals.length && literals[next][0] <= i) {
      i = literals[next][1] - 1;
      continue;
    }
    if (text[i] !== "/") continue;
    if (text[i + 1] === "/") {
      const end = text.indexOf("\n", i);
      const stop = end === -1 ? text.length : end;
      comments.push({ pos: i, body: text.slice(i, stop) });
      i = stop;
    } else if (text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end === -1 ? text.length : end + 2;
      comments.push({ pos: i, body: text.slice(i, stop) });
      i = stop - 1;
    }
  }
  return comments;
}

/** Why a token is not a citation, or undefined when it is one. */
function skipReason(token, before, after) {
  if (/^[<>{}*]/.test(after) || /[<>{}*~]$/.test(before)) return "placeholder";
  if (/https?:\/\/\S*$/.test(before)) return "url";
  if (after.startsWith("(")) return "call";
  if (/^\.[\w.-]+$/.test(token) || token === "d.ts") return "bare-extension";
  if (LIBRARY_NAMES.test(token)) return "library";
  if (before.endsWith("/")) return "absolute";
  if (token.includes("...") || before.endsWith("...")) return "elided";
  if (/(^|\/)(node_modules|dist)\//.test(token)) return "build";
  const segments = token.split("/");
  const withExt = segments.filter((s) => new RegExp(String.raw`\.(?:${EXTENSIONS})$`).test(s));
  if (withExt.length > 1) return "alternation";
  if (EXTERNAL_NAMES.has(token) || EXTERNAL_NAMES.has(basename(token)) || EXTERNAL_PATTERN.test(token)) return "external";
  return undefined;
}

/** A lookup over the tracked file list, built once per scan. */
function indexFiles(files) {
  const tracked = new Set(files);
  const byBase = new Map();
  for (const file of files) {
    const base = basename(file);
    byBase.set(base, (byBase.get(base) ?? 0) + 1);
  }
  return { tracked, byBase, files };
}

/** The directories a relative citation in `file` may be written against. */
function bases(file) {
  const parts = file.split("/");
  const out = ["", posix.dirname(file)];
  if (parts[0] === "packages" && parts.length > 2) out.push(`packages/${parts[1]}`, `packages/${parts[1]}/src`);
  return out;
}

/** Does `cited` name a tracked file, by any accepted form? `suffix` is appended
 *  to every candidate, so the same search answers "is there an .ORPHAN of it". */
function resolves(index, file, cited, suffix = "") {
  const variants = [cited];
  if (/\.js$/.test(cited)) variants.push(cited.replace(/\.js$/, ".ts"), cited.replace(/\.js$/, ".tsx"));
  for (const variant of variants) {
    const path = variant.replace(/^@memex\/([\w-]+)\//, "packages/$1/src/") + suffix;
    if (!path.includes("/")) {
      if (index.byBase.has(path)) return true;
      continue;
    }
    for (const base of bases(file)) {
      if (index.tracked.has(posix.normalize(posix.join(base, path)))) return true;
    }
    const tail = `/${path.replace(/^(\.\.?\/)+/, "")}`;
    if (index.files.some((f) => f.endsWith(tail))) return true;
  }
  return false;
}

function lineOf(text, pos) {
  let line = 1;
  for (let i = 0; i < pos; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/** Every unresolved citation under `root`, plus the number of citations checked.
 *  `files` is the tracked-file list (scanned set AND resolution universe); it
 *  defaults to `git ls-files`. `allowList` defaults to ALLOW_LIST_FILE. */
export function findDanglingCitations(root, { files, allowList } = {}) {
  const tracked = files ?? execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean);
  const allow = allowList ?? loadAllowList(root);
  const index = indexFiles(tracked);
  const findings = [];
  const unresolved = [];
  let checked = 0;

  for (const file of tracked) {
    if (!SCANNED.test(file) || /(^|\/)(node_modules|dist)\//.test(file)) continue;
    const text = readFileSync(join(root, file), "utf8");
    for (const { pos, body } of commentsIn(file, text)) {
      for (const match of body.matchAll(TOKEN)) {
        const cited = match[1];
        const before = body.slice(0, match.index);
        const after = body.slice(match.index + cited.length);
        if (skipReason(cited, before, after)) continue;
        checked++;
        const at = `${file}:${lineOf(text, pos + match.index)}`;
        const live = resolves(index, file, cited);
        const marker = MARKER.exec(after)?.[1];
        if (marker) {
          if (live) findings.push(`${at}: \`${cited}\` is marked (${marker}) but exists — drop the marker, or cite what it meant`);
          continue;
        }
        if (live) continue;
        if (resolves(index, file, cited, ".ORPHAN")) {
          unresolved.push({ file, cited, message: `${at}: \`${cited}\` cites a retired (.ORPHAN) file — retarget the citation, or mark it \`(retired)\`` });
        } else {
          unresolved.push({ file, cited, message: `${at}: \`${cited}\` is dangling — no tracked file by that path` });
        }
      }
    }
  }

  const used = new Set();
  for (const entry of unresolved) {
    const i = allow.findIndex((a) => a.file === entry.file && a.cited === entry.cited);
    if (i === -1) findings.push(entry.message);
    else used.add(i);
  }
  allow.forEach((entry, i) => {
    const name = `${entry.file} → ${entry.cited}`;
    if (typeof entry.reason !== "string" || entry.reason.trim() === "") {
      findings.push(`${ALLOW_LIST_FILE}: allow-list entry ${name} has no reason — state why it cannot be fixed`);
    }
    if (!used.has(i)) {
      findings.push(`${ALLOW_LIST_FILE}: allow-list entry ${name} is stale — it no longer matches a dangling citation; delete it`);
    }
  });

  if (checked === 0) findings.push("no citations found — the scan checked nothing, so it cannot report a pass");
  return { findings, checked };
}

function loadAllowList(root) {
  const path = join(root, ALLOW_LIST_FILE);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : [];
}

/** The human-readable report for a scan result. */
export function summarize({ findings, checked }) {
  if (findings.length === 0) {
    return `✓ ${checked} citations in comments resolve to a file that exists. This checks existence only — nothing checks that a file says what the comment claims.`;
  }
  return [
    "✗ comments cite files that do not exist (spec-581):",
    ...findings.map((f) => `  - ${f}`),
    "Fix each one: cite the file it meant; or, when the mention is history on purpose, write `(retired)` or `(deleted)` right after the path;",
    `or, only when neither applies, add an allow-list entry with a reason to ${ALLOW_LIST_FILE}.`,
  ].join("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const result = findDanglingCitations(root);
  const report = summarize(result);
  if (result.findings.length > 0) {
    console.error(report);
    process.exit(1);
  }
  console.log(report);
}
