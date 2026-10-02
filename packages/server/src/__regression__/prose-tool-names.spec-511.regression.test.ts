// spec-511 t-2 (ac-4, ac-10): every tool name written in the prose an agent reads
// resolves to a tool that exists on the surface that prose reaches.
//
// Why: the tool surface is about to be renamed (spec-511 increment 3). Typed sets
// (t-1) catch names quoted in code; nothing caught names quoted in PROSE — the
// `Next: create_ac({…})` pointers, the phase-discipline blocks, the tool
// descriptions. A rename would leave them steering agents at tools that no longer
// exist, and every suite would stay green. When this was first run it found that
// already happening: build-phase guidance still sent agents to `list_symbols` /
// `get_symbol`, removed with the codebase tools by doc-24.
//
// THE CORPUS, in three parts — one walk per kind of source, none duplicated:
//   1. spec-551's `collectPortableSurface()` — every string that is SENT as data:
//      the scaffold module, the get_information topics, the live tool contracts.
//      This test is that walk's second consumer, as spec-551 designed (ac-10).
//   2. `agent/phases/**/*.md` — in-app prompt files read from disk.
//   3. Every string and template literal in non-test server source, extracted
//      from the AST so comments are never read. This is prose ASSEMBLED IN CODE
//      (footer pointers, handler result lines) that no data walk can reach. It
//      re-reads the tool descriptions part 1 already holds; that overlap is the
//      price of not maintaining a list of which modules build responses.
//
// A MENTION is a snake_case token that is backticked or call-shaped and either is
// a name from any era of the surface or starts with one of their verbs (and is not
// a tool argument name). The verb
// set comes from live AND retired names, so a mention of a tool renamed away still
// counts after the rename — the case this test exists for, proven below.
//
// WHICH NAMES RESOLVE depends on the surface the prose reaches: MCP responses
// (tool contracts of MCP tools, get_information topics, `mcp/` and `formatting/`
// code) may name manifest tools only; in-app prose may also name the in-app-only
// tools. Known gap: the scaffold module serves both surfaces and is checked
// against the in-app set, so a shared_nudge block naming an in-app-only tool is
// not caught here.

import { tagAc } from "@memex-ai-ac/vitest";
import { toolManifest } from "@memex/shared";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";
import { AGENT_ONLY_SERVER_TOOLS, toolSpecs } from "../agent/tool-specs.js";
import { collectPortableSurface } from "../db/portable-surface.js";
import { MIGRATION_MAP } from "../mcp/migration-map.js";

const AC_PROSE_NAMES = "mindset-prod/memex-building-itself/specs/spec-511/acs/ac-4";
const AC_SHARED_WALK = "mindset-prod/memex-building-itself/specs/spec-511/acs/ac-10";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");

type Surface = "mcp" | "in-app";
interface Prose {
  where: string;
  text: string;
  surface: Surface;
}

// Call-shaped or backticked tokens that are NOT tool names, each with the reason.
// Every entry must still occur in the corpus, so a fixed site retires its exemption.
const NOT_TOOLS: Record<string, string> = {
  set_config: "Postgres function called in db/connection.ts SQL",
  create_new: "a render_choices option value in the creation prompt",
};

// Source files left out of part 3, each with the reason and the way out.
const EXCLUDED_FILES: Record<string, string> = {
  "mcp/migration-map.ts":
    "retired-name map; 8 entries still name removed codebase tools. spec-511 t-9 re-points them and removes this exclusion",
  "mcp/codebase-formatters.ts":
    "no importer since doc-24 removed the codebase tools; slated for deletion (spec-511 issue)",
};

const MCP_CODE_DIRS = ["mcp/", "formatting/"];

// ── the names ────────────────────────────────────────────────────────────────

const liveMcp = new Set(toolManifest.map((e) => e.name));
const agentOnly = new Set(AGENT_ONLY_SERVER_TOOLS);
const retired = new Set(
  Object.entries(MIGRATION_MAP).flatMap(([oldName, entry]) => [oldName, entry.replacement]),
);

// Tool ARGUMENTS share the snake_case shape (`promote_to_spec: true`); read from the
// live schemas so a new argument never needs listing here.
const argumentNames = new Set(toolSpecs.flatMap((spec) => Object.keys(spec.schema ?? {})));

function verbOf(name: string): string {
  return name.replace(/^memex__/, "").split("_")[0];
}

interface Resolver {
  mcp: ReadonlySet<string>;
  inApp: ReadonlySet<string>;
  verbs: ReadonlySet<string>;
  everyName: ReadonlySet<string>;
}

function resolverFor(live: ReadonlySet<string>, retiredNames: ReadonlySet<string>): Resolver {
  const inApp = new Set([...live, ...agentOnly]);
  const everyName = new Set([...inApp, ...retiredNames]);
  return { mcp: live, inApp, verbs: new Set([...everyName].map(verbOf)), everyName };
}

// ── the mentions ─────────────────────────────────────────────────────────────

const TOKEN = /(?<![A-Za-z0-9_.])((?:memex__)?[a-z][a-z0-9]*(?:_[a-z0-9]+)+)/g;

function mentionsIn(text: string, resolver: Resolver): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(TOKEN)) {
    const token = match[1];
    const at = match.index ?? 0;
    const shaped = text[at - 1] === "`" || text[at + token.length] === "(";
    if (!shaped) continue;
    if (resolver.everyName.has(token)) found.push(token);
    else if (resolver.verbs.has(verbOf(token)) && !argumentNames.has(token)) found.push(token);
  }
  return found;
}

/** Every mention that does not resolve on the surface its prose reaches. */
function staleMentions(corpus: readonly Prose[], resolver: Resolver): string[] {
  const findings: string[] = [];
  for (const prose of corpus) {
    const allowed = prose.surface === "mcp" ? resolver.mcp : resolver.inApp;
    for (const token of mentionsIn(prose.text, resolver)) {
      if (allowed.has(token) || token in NOT_TOOLS) continue;
      findings.push(`${token} — ${prose.where} (${prose.surface})`);
    }
  }
  return findings;
}

// ── the corpus ───────────────────────────────────────────────────────────────

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return entry.startsWith("__") ? [] : sourceFiles(path);
    return entry.endsWith(".ts") && !/\.(test|spec)\.ts$/.test(entry) ? [path] : [];
  });
}

function literalsIn(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      out.push(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

async function collectProse(): Promise<Prose[]> {
  const sent: Prose[] = (await collectPortableSurface()).map((s) => {
    const tool = /^tool:([a-z_]+)/.exec(s.where)?.[1];
    const surface: Surface =
      s.where.startsWith("guidance:") || (tool !== undefined && !agentOnly.has(tool)) ? "mcp" : "in-app";
    return { ...s, surface };
  });

  const phasesDir = join(SRC, "agent", "phases");
  const phases: Prose[] = readdirSync(phasesDir, { recursive: true })
    .map(String)
    .filter((path) => path.endsWith(".md"))
    .map((path) => ({
      where: `phases:${path}`,
      text: readFileSync(join(phasesDir, path), "utf8"),
      surface: "in-app" as const,
    }));

  const code: Prose[] = sourceFiles(SRC)
    .map((file) => relative(SRC, file))
    .filter((path) => !(path in EXCLUDED_FILES))
    .flatMap((path) => {
      const surface: Surface = MCP_CODE_DIRS.some((dir) => path.startsWith(dir)) ? "mcp" : "in-app";
      return literalsIn(join(SRC, path)).map((text) => ({ where: `code:${path}`, text, surface }));
    });

  return [...sent, ...phases, ...code];
}

// ── the assertions ───────────────────────────────────────────────────────────

describe("tool names in prose resolve to live tools (spec-511 ac-4)", () => {
  let corpus: Prose[];
  const live = resolverFor(liveMcp, retired);

  beforeAll(async () => {
    corpus = await collectProse();
  });

  it("reads all three sources, and finds the mentions it is looking for", () => {
    tagAc(AC_SHARED_WALK);
    tagAc(AC_PROSE_NAMES);
    const sources = new Set(corpus.map((p) => p.where.split(":")[0]));
    expect([...sources].sort()).toEqual(["code", "guidance", "phases", "scaffold", "tool"]);

    // Positive control: a scan that extracts nothing passes vacuously.
    const mentions = corpus.flatMap((p) => mentionsIn(p.text, live));
    expect(mentions.length).toBeGreaterThan(300);
    expect(mentions).toContain("create_ac");
    expect(mentions).toContain("update_doc");
  });

  it("no prose names a tool that does not exist on the surface it reaches", () => {
    tagAc(AC_PROSE_NAMES);
    tagAc(AC_SHARED_WALK);
    expect(staleMentions(corpus, live)).toEqual([]);
  });

  it("a renamed tool's old name in prose fails — the rename case this test exists for", () => {
    tagAc(AC_PROSE_NAMES);
    const afterRename = resolverFor(
      new Set([...liveMcp].filter((name) => name !== "create_ac")),
      new Set([...retired, "create_ac"]),
    );

    const findings = staleMentions(corpus, afterRename);

    expect(findings.length).toBeGreaterThan(0);
    expect(findings.every((f) => f.startsWith("create_ac — "))).toBe(true);
  });

  it("flags a misspelt tool, and an in-app-only tool named in MCP prose", () => {
    tagAc(AC_PROSE_NAMES);
    const fixtures: Prose[] = [
      { where: "fixture:typo", text: "Next: `create_acc({ref})`.", surface: "mcp" },
      { where: "fixture:mcp", text: "Consider `create_standard` here.", surface: "mcp" },
      { where: "fixture:in-app", text: "Use `create_standard` to mint it.", surface: "in-app" },
      { where: "fixture:not-a-mention", text: "the parent_decision_ref argument", surface: "mcp" },
    ];

    expect(staleMentions(fixtures, live)).toEqual([
      "create_acc — fixture:typo (mcp)",
      "create_standard — fixture:mcp (mcp)",
    ]);
  });

  it("every exemption is still needed", () => {
    tagAc(AC_PROSE_NAMES);
    const mentioned = new Set(corpus.flatMap((p) => mentionsIn(p.text, live)));
    for (const token of Object.keys(NOT_TOOLS)) {
      expect(mentioned, `${token} no longer occurs — drop it from NOT_TOOLS`).toContain(token);
    }
    for (const path of Object.keys(EXCLUDED_FILES)) {
      expect(existsSync(join(SRC, path)), `${path} is gone — drop it from EXCLUDED_FILES`).toBe(true);
    }
  });
});
