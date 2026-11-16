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
// a tool argument name). The verb set comes from every name ever shipped
// (EVER_SHIPPED) and the retired map, so a mention of a tool renamed away still
// counts after the rename — the case this test exists for, proven below.
//
// WHICH NAMES RESOLVE depends on the surface the prose reaches: MCP responses
// (tool contracts of MCP tools, get_information topics, and `mcp/`, `formatting/`
// and `agent/handlers/` code — handler replies are what an MCP caller receives)
// may name manifest tools only; in-app prose may also name the in-app-only
// tools. Known gap: the scaffold module serves both surfaces and is checked
// against the in-app set, so a shared_nudge block naming an in-app-only tool is
// not caught here.

import { tagAc } from "@memex-ai-ac/vitest";
import { operationsOf, toolManifest, verbArgOf } from "@memex/shared";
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
  // spec-511 t-13: task_delete made `task` a tool prefix, so this backticked table name
  // now reads as a candidate.
  task_satisfies_ac: "the task ↔ AC link table, named in the decisions-need-acs guidance",
  // spec-511 t-13: ac_delete / ac_supersession made `ac` a tool prefix, so these
  // backticked table and column names now read as candidates.
  ac_parent_links: "the AC ↔ parent link table, named in the decisions-need-acs guidance and the scaffold",
  ac_uid: "the AC's stable id field, named in the ac-emission guidance",
  ac_set: "a SQL CTE name in services/acs.ts",
};

// Source files left out of part 3, each with the reason and the way out.
const EXCLUDED_FILES: Record<string, string> = {
  "mcp/codebase-formatters.ts":
    "no importer since doc-24 removed the codebase tools; slated for deletion (spec-511 issue)",
};

const MCP_CODE_DIRS = ["mcp/", "formatting/", "agent/handlers/"];

// ── the names ────────────────────────────────────────────────────────────────

// EVERY tool name this surface has ever shipped. Append-only: a name stays here
// after its tool is renamed or removed, so prose naming it is still recognised as
// a tool mention — and flagged. MIGRATION_MAP alone is not enough: doc-24 removed
// the codebase tools without map entries for most of them, and a rename PR that
// forgot its map entry would otherwise make the old name invisible to this test
// (#773 review: `code_search` passed for exactly that reason). The last test below
// fails when a live tool is missing from this list.
const EVER_SHIPPED: readonly string[] = [
  "ac",
  "ac_delete",
  "ac_discontinue_events",
  "ac_supersession",
  "accept_ac_supersession",
  "accept_standard_change",
  "add_clause",
  "add_comment",
  "add_section",
  "approve_candidate",
  "assess_spec",
  "assign_spec",
  "claim_spec",
  "clause",
  "comment",
  "convert_issue_to_task",
  "create_ac",
  "create_decision",
  "create_doc",
  "create_standard",
  "create_tag",
  "create_task",
  "decision",
  "delete_ac",
  "delete_clause",
  "delete_decision",
  "delete_section",
  "delete_tag",
  "delete_task",
  "discontinue_test_events",
  "edit_clause",
  "edit_section",
  "export_doc",
  "facets",
  "flag_drift",
  "get_ac",
  "get",
  "get_doc",
  "get_information",
  "get_issue",
  "get_prompt",
  "get_skill",
  "get_spec_roles",
  "get_test_matrix",
  "ground_spec",
  "issue",
  "kick_task_to_issue",
  "link_ac_to_decision",
  "list",
  "list_acs",
  "list_comments",
  "list_docs",
  "list_issues",
  "list_memexes",
  "list_skills",
  "list_tasks",
  "memex__send_discord_message",
  "memex__send_slack_message",
  "notify",
  "override_done_gate",
  "propose_ac_supersession",
  "propose_scaffold_change",
  "propose_standard_change",
  "provision_ac_emission",
  "publish_spec",
  "register_issue",
  "reject_ac_supersession",
  "reject_candidate",
  "rename_tag",
  "resolve_decision",
  "resolve_issue",
  "retitle_section",
  "role",
  "search_issues",
  "search_memex",
  "section",
  "set_sensitive",
  "set_spec_role",
  "skill",
  "skill_file",
  "spec",
  "standard",
  "supersede_spec",
  "tag",
  "tag_delete",
  "task",
  "task_delete",
  "unassign_spec",
  "unclaim_spec",
  "update_ac",
  "update_comment",
  "update_decision",
  "update_doc",
  "update_issue",
  "update_section",
  "update_skill",
  "update_task",
  "write_qa_report",
  // Removed by doc-24 (codebase intelligence + standards search), no map entry.
  "list_repos",
  "get_repo",
  "update_repo",
  "list_symbols",
  "get_symbol",
  "get_file",
  "code_search",
  "search_standards",
  // Added by spec-590 t-12 (the milestone write tool, TOOL_CEILING 36 → 37).
  "milestone",
];

const liveMcp = new Set(toolManifest.map((e) => e.name));
const agentOnly = new Set(AGENT_ONLY_SERVER_TOOLS);
const retired = new Set(
  Object.entries(MIGRATION_MAP).flatMap(([oldName, { replacement }]) => (replacement ? [oldName, replacement] : [oldName])),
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
  const everyName = new Set([...inApp, ...retiredNames, ...EVER_SHIPPED]);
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

// spec-511 t-15: a verb-dispatched call names its operation by VALUE —
// `list(of: "acs")`, `get({ ref, view: 'tests' })`, `task(verb: "update")` — which the
// snake_case scan above cannot see (`list` and `get` have no underscore). A call whose
// tool reads its verb from that argument must name a verb the tool declares.
const CALL = /(?<![A-Za-z0-9_.])([a-z][a-z0-9_]*)\(([^()]{0,160})\)/g;
const ARG = /\b([a-zA-Z_]+):\s*["']?([a-z][a-z_-]*)/g;

function verbCallsIn(text: string): { tool: string; verb: string }[] {
  const found: { tool: string; verb: string }[] = [];
  for (const [, tool, args] of text.matchAll(CALL)) {
    if (!liveMcp.has(tool) && !agentOnly.has(tool)) continue;
    if (operationsOf(tool).length < 2) continue;
    // Every `key: value` pair in the call, so the verb is found wherever it sits.
    for (const [, key, verb] of args.matchAll(ARG)) {
      if (key === verbArgOf(tool)) found.push({ tool, verb });
    }
  }
  return found;
}

function staleVerbCalls(corpus: readonly Prose[]): string[] {
  return corpus.flatMap((prose) =>
    verbCallsIn(prose.text)
      .filter(({ tool, verb }) => !operationsOf(tool).includes(`${tool}:${verb}` as never))
      .map(({ tool, verb }) => `${tool}(${verbArgOf(tool)}: ${verb}) — ${prose.where} (${prose.surface})`),
  );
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
    // A template's parts are read one by one below, so a call with an interpolation
    // between its parens (`get({ ref: "${acRef}", view: 'tests' })`) would never be
    // whole in one string. Also push the template joined, each hole a paren-free
    // placeholder, so the verb-call check can read it (#835 review M1).
    if (ts.isTemplateExpression(node)) {
      out.push(node.head.text + node.templateSpans.map((span) => `…${span.literal.text}`).join(""));
    }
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
    // Was > 300; spec-511 t-15's list fold turned ~30 snake_case mentions into
    // verb-shaped calls (`list(of: "acs")`), which the verb-call check below reads.
    expect(mentions.length).toBeGreaterThan(250);
    expect(mentions).toContain("search_memex");
    expect(mentions).toContain("get_doc");
  });

  it("no prose names a tool that does not exist on the surface it reaches", () => {
    tagAc(AC_PROSE_NAMES);
    tagAc(AC_SHARED_WALK);
    expect(staleMentions(corpus, live)).toEqual([]);
  });

  it("every verb-dispatched call in prose names a verb its tool declares (spec-511 t-15)", () => {
    tagAc(AC_PROSE_NAMES);
    // Positive control: the scan reads the calls the list and get folds wrote.
    const calls = corpus.flatMap((p) => verbCallsIn(p.text)).map(({ tool, verb }) => `${tool}:${verb}`);
    expect(calls).toContain("list:acs");
    expect(calls).toContain("get:prompt");
    // Calls with an interpolation between their parens are read too (#835 review M1).
    expect(calls).toContain("get:tests");
    expect(staleVerbCalls(corpus)).toEqual([]);
    // And it fails on a verb no tool declares.
    const fixtures: Prose[] = [
      { where: "fixture:bad-of", text: 'Call `list(of: "decisions")` first.', surface: "mcp" },
      { where: "fixture:good-of", text: "Call `list({ of: 'tasks', ref })` first.", surface: "mcp" },
      // The verb need not be the first argument.
      { where: "fixture:bad-of-late", text: "Call `list({ ref: 'ns/mx/specs/spec-1', of: 'decisions' })`.", surface: "mcp" },
    ];
    expect(staleVerbCalls(fixtures)).toEqual([
      "list(of: decisions) — fixture:bad-of (mcp)",
      "list(of: decisions) — fixture:bad-of-late (mcp)",
    ]);
  });

  it("the UI init prompts name only verbs their tools declare (#835 review L1)", () => {
    tagAc(AC_PROSE_NAMES);
    // The copy-prompt buttons' init prompts are assembled in the UI package, outside
    // the server corpus above. Only the verb-call check runs on them: their snake_case
    // tool names are a separate, older surface this guard does not yet cover.
    const ui = join(SRC, "..", "..", "ui", "src", "utils");
    const prompts: Prose[] = ["specInitPrompt.ts", "taskInitPrompt.ts"].flatMap((file) =>
      literalsIn(join(ui, file)).map((text) => ({ where: `ui:${file}`, text, surface: "mcp" as const })),
    );
    const calls = prompts.flatMap((p) => verbCallsIn(p.text)).map(({ tool, verb }) => `${tool}:${verb}`);
    expect(calls).toContain("list:tasks");
    expect(calls).toContain("list:comments");
    expect(staleVerbCalls(prompts)).toEqual([]);
  });

  it("a renamed tool's old name in prose fails — the rename case this test exists for", () => {
    tagAc(AC_PROSE_NAMES);
    const afterRename = resolverFor(
      new Set([...liveMcp].filter((name) => name !== "search_memex")),
      new Set([...retired, "search_memex"]),
    );

    const findings = staleMentions(corpus, afterRename);

    expect(findings.length).toBeGreaterThan(0);
    expect(findings.every((f) => f.startsWith("search_memex — "))).toBe(true);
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

  it("every live tool is recorded in EVER_SHIPPED, so its name outlives a rename", () => {
    tagAc(AC_PROSE_NAMES);
    const missing = [...liveMcp, ...agentOnly].filter((name) => !EVER_SHIPPED.includes(name));
    expect(missing, "append new tools to EVER_SHIPPED — never remove an entry").toEqual([]);
  });

  it("EVER_SHIPPED is append-only: it never shrinks below its recorded size", () => {
    tagAc(AC_PROSE_NAMES);
    // A rename PR tidying an old name out would make it invisible here. Raise this
    // floor when you append; lowering it is the deletion this guards against.
    const RECORDED_SIZE = 96;
    expect(new Set(EVER_SHIPPED).size, "EVER_SHIPPED lost an entry, or holds a duplicate").toBe(EVER_SHIPPED.length);
    expect(EVER_SHIPPED.length).toBeGreaterThanOrEqual(RECORDED_SIZE);
  });

  it("a removed tool with no MIGRATION_MAP entry is still caught", () => {
    tagAc(AC_PROSE_NAMES);
    const fixtures: Prose[] = [{ where: "fixture:doc-24", text: "Search with `code_search`.", surface: "mcp" }];
    expect(staleMentions(fixtures, live)).toEqual(["code_search — fixture:doc-24 (mcp)"]);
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
