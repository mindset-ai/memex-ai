// Audit-style probes against the canonical tool catalogue.
//
// These aren't "happy path" coverage — they're targeted hypotheses about
// where contract drift between description text, runtime behaviour, and
// dependent surfaces is most likely to lurk. Pass = invariant codified;
// fail = real bug found.
//
// Probes:
//   1. Migration-map replacements all reference real tools.
//   2. MEMEX_AGENT_INSTRUCTIONS string references real tools (no stale docs
//      pointing at cut names).
//   3. Tool descriptions claiming a default value → spec applies that default.
//   4. Argument-coupling rules in tool descriptions are enforced at runtime.
//   5. zod enum tightness — invalid status values are rejected, not silently
//      stored.
//   6. search_standards.limit boundary — description / schema says max 50; the
//      schema must reject 100.
//   7. toolSpecs catalog count matches the file header comment.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/connection.js";
import {
  memexes,
  namespaces,
  documents,
  decisions,
  tasks,
  docSections,
  docComments,
  users,
  acs,
  issues,
  orgMemberships,
} from "../db/schema.js";
import { makeTestMemex } from "../services/test-helpers.js";
import { createDocDraft } from "../services/documents.js";
import { pauseSpec } from "../services/spec-pause.js";
import { createStandard, proposeStandardChange } from "../services/standards.js";
import { createClause } from "../services/clauses.js";
import { proposeAcSupersession } from "../services/ac-supersession.js";
import { createIssue } from "../services/issues.js";
import { addSection } from "../services/sections.js";
import { addComment } from "../services/comments.js";
import { getOrgIdForMemex } from "../services/memexes.js";
import { ValidationError } from "../types/errors.js";
import { toolSpecs, AGENT_ONLY_SERVER_TOOLS, type ToolCtx } from "./tool-specs.js";

// spec-360: agent-only server tools (propose_scaffold_change) are not part of
// the MCP catalogue these audits govern — they have no manifest entry, no
// shared `verbose` field, and no entity-ref output. Exclude them where the audit
// enforces MCP-catalogue conventions.
const mcpCatalogSpecs = toolSpecs.filter((s) => !AGENT_ONLY_SERVER_TOOLS.has(s.name));
import {
  getToolDefinitions,
  getCreationToolDefinitions,
  isUiTool,
  executeServerTool,
} from "./tools.js";
import { MIGRATION_MAP } from "../mcp/migration-map.js";
import { operationsOf, resolveRetiredCall, retiredToolNames, verbArgOf } from "@memex/shared";
import { tagAc } from "@memex-ai-ac/vitest";

const AC_ONE_HOP = "mindset-prod/memex-building-itself/specs/spec-511/acs/ac-12";
import { createMcpServer } from "../mcp/tools.js";

const cleanup = { memexes: [] as string[], docs: [] as string[], users: [] as string[] };

afterAll(async () => {
  if (cleanup.memexes.length) {
    await db.delete(docComments).where(inArray(docComments.memexId, cleanup.memexes)).catch(() => {});
  }
  if (cleanup.docs.length) {
    await db.delete(tasks).where(inArray(tasks.docId, cleanup.docs)).catch(() => {});
    await db.delete(decisions).where(inArray(decisions.docId, cleanup.docs)).catch(() => {});
    await db.delete(docSections).where(inArray(docSections.docId, cleanup.docs)).catch(() => {});
    await db.delete(documents).where(inArray(documents.id, cleanup.docs)).catch(() => {});
  }
  for (const id of cleanup.memexes) {
    await db.delete(memexes).where(eq(memexes.id, id)).catch(() => {});
  }
  for (const id of cleanup.users) {
    await db.delete(users).where(eq(users.id, id)).catch(() => {});
  }
});

async function makeUser(prefix: string): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({ email: `audit-${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@memex.ai` } as any)
    .returning();
  cleanup.users.push(u.id);
  return u.id;
}

function liveMcpToolNames(): Set<string> {
  const server = createMcpServer("00000000-0000-0000-0000-0000000000ff");
  return new Set(
    Object.keys(
      (server as unknown as { _registeredTools: Record<string, unknown> })._registeredTools,
    ),
  );
}

function liveAgentToolNames(): Set<string> {
  return new Set(getToolDefinitions().map((t) => t.name));
}

function specByName(name: string) {
  const spec = toolSpecs.find((s) => s.name === name);
  if (!spec) throw new Error(`Spec not found: ${name}`);
  return spec;
}

function ctxFor(memexId: string, userId: string): ToolCtx {
  return {
    userId,
    resolveMemexFromEntity: async () => memexId,
    resolveMemex: async () => memexId,
    resolveRef: async () => {
      throw new Error("resolveRef not stubbed in this test fixture");
    },
    workspaceUrl: async () => "https://test.example",
    verbose: false,
  };
}

// b-36 T-6: tests that need to call ref-accepting tools (single `ref` arg
// pointing into a real memex) build the ctx with a real resolver behind the
// `resolveRef` hook. Mirrors `buildAgentCtx` in agent/tools.ts.
async function slugsFor(memexId: string): Promise<{ namespace: string; memex: string }> {
  const m = await db.query.memexes.findFirst({ where: eq(memexes.id, memexId) });
  if (!m) throw new Error(`memex ${memexId} not found`);
  const ns = await db.query.namespaces.findFirst({
    where: eq(namespaces.id, m.namespaceId),
  });
  if (!ns) throw new Error(`namespace for memex ${memexId} not found`);
  return { namespace: ns.slug, memex: m.slug };
}

function ctxForWithResolver(memexId: string, userId: string): ToolCtx {
  return {
    userId,
    resolveMemexFromEntity: async () => memexId,
    resolveMemex: async () => memexId,
    resolveRef: async (ref: string) => {
      const { parseRef } = await import("../services/refs.js");
      const { resolveRef: resolveCanonicalRef } = await import("../services/resolver.js");
      const { ValidationError, NotFoundError } = await import("../types/errors.js");
      const parsed = parseRef(ref);
      if (!parsed.ok) throw new ValidationError(`Invalid ref "${ref}": ${parsed.reason}`);
      const result = await resolveCanonicalRef(parsed.ref);
      if ("redirected" in result) {
        throw new ValidationError(
          `Ref redirected: "${ref}" now lives at "${result.newRef}". Retry with the new ref.`,
        );
      }
      if ("notFound" in result) {
        throw new NotFoundError(`Ref "${ref}" not found (${result.reason})`);
      }
      // spec-521 dec-2: this harness mirrors the production resolver wrapper, so it
      // mirrors its archived-doc branch too. Unreachable here (no test in this file
      // archives a doc) — present so the ResolveResult union stays exhaustively narrowed.
      if ("archivedDoc" in result) {
        throw new NotFoundError(`Ref "${ref}" not found.`);
      }
      const entity = result.entity;
      const doc = "doc" in entity ? entity.doc : entity.row;
      if (doc.memexId !== memexId) {
        throw new NotFoundError(`Ref "${ref}" not found.`);
      }
      return {
        entity,
        memexId: doc.memexId,
        doc,
        slugs: { namespace: parsed.ref.namespace, memex: parsed.ref.memex },
      };
    },
    workspaceUrl: async () => "https://test.example",
    verbose: false,
  };
}

// ──────────────────────────────────────────────────────────────────────────
// Probe 1: migration-map replacements → real tools
// ──────────────────────────────────────────────────────────────────────────

// spec-511 t-9 (dec-4, ac-12): un-skipped. Every alias now dispatches to its
// replacement, so the replacement must be registered on the MCP server AND declare
// the alias's verb — in ONE hop, never through another retired name. A tombstone
// (`replacement: null`) has no destination: doc-24 removed its capability outright.
describe("audit: migration-map replacement tools all exist", () => {
  it("every alias resolves in one hop to a registered MCP tool and one of its verbs", () => {
    tagAc(AC_ONE_HOP);
    const mcp = liveMcpToolNames();
    const dangling: string[] = [];
    for (const [oldName, declared] of Object.entries(retiredToolNames)) {
      const { tool } = declared;
      if (tool === null) continue;
      // A renamed verb tool carries the caller's verb, so only the tool must be registered;
      // the shared operation-identity test pins the verbs it kept.
      if ("carriesVerb" in declared) {
        if (!mcp.has(tool)) dangling.push(`${oldName} → ${tool} (not registered)`);
        continue;
      }
      const { verb } = declared;
      if (tool in MIGRATION_MAP) dangling.push(`${oldName} → ${tool} (an alias)`);
      else if (!mcp.has(tool)) dangling.push(`${oldName} → ${tool} (not registered)`);
      else if (!operationsOf(tool).some((op) => op === `${tool}:${verb}`)) dangling.push(`${oldName} → ${tool} (no verb "${verb}")`);
    }
    expect(dangling, dangling.length === 0
      ? ""
      : `migration-map points at tools that don't exist anymore. ` +
        `When a replacement is renamed/cut, re-point it in @memex/shared retired-tool-names.ts:\n` +
        dangling.map((d) => `  - ${d}`).join("\n"),
    ).toEqual([]);
  });
});

// ──────────────────────────────────────────────────────────────────────────
// Probe 2: MEMEX_AGENT_INSTRUCTIONS references real tools
// ──────────────────────────────────────────────────────────────────────────
//
// The instructions string lives in mcp/tools.ts and is sent to MCP clients
// as the `instructions` field on McpServer construction. It mentions specific
// tool names — those must resolve, otherwise the instructions point at cut
// or renamed tools and the agent gets bad advice.

describe("audit: McpServer instructions reference real tools", () => {
  it("every backtick-quoted tool name in the instructions resolves", () => {
    // Re-extract the instructions text by reading it from a freshly-built server.
    // We can't import the constant directly (it's not exported) but the McpServer
    // exposes it via construction; reading the source as a string is robust enough
    // here for an audit-level check.
    // Use a regex over the source file content.
    const fs = require("node:fs") as typeof import("node:fs");
    const path = require("node:path") as typeof import("node:path");
    const src = fs.readFileSync(
      path.resolve(__dirname, "../mcp/tools.ts"),
      "utf8",
    );
    const startIdx = src.indexOf("MEMEX_AGENT_INSTRUCTIONS = `");
    expect(startIdx).toBeGreaterThan(-1);
    const endIdx = src.indexOf("`;", startIdx);
    const instructions = src.slice(startIdx, endIdx);

    // Find every `tool_name(...)` or `tool_name` reference inside the
    // instructions. We're conservative: only call out names that look like
    // tool names (snake_case, no parens-stripping).
    const toolPattern = /`([a-z_][a-z0-9_]*)(?:\(|`)/g;
    const referenced = new Set<string>();
    let m: RegExpExecArray | null;
    while ((m = toolPattern.exec(instructions)) !== null) {
      const candidate = m[1];
      // Ignore obvious non-tool tokens.
      if (
        candidate === "draft" ||
        candidate === "specify" ||
        candidate === "build" ||
        candidate === "verify" ||
        candidate === "done" ||
        candidate === "paused" ||
        candidate === "archived" ||
        candidate === "complete" ||
        candidate === "memex" ||
        candidate === "question" ||
        candidate === "type"
      ) continue;
      referenced.add(candidate);
    }

    const all = new Set([...liveMcpToolNames(), ...liveAgentToolNames()]);
    const dangling = [...referenced].filter((name) => !all.has(name));
    expect(dangling, dangling.length === 0
      ? ""
      : `MEMEX_AGENT_INSTRUCTIONS references tool names that don't exist as registered tools. ` +
        `Either fix the instructions text or stop quoting these names with backticks:\n  - ${dangling.join("\n  - ")}`,
    ).toEqual([]);
  });
});

// ──────────────────────────────────────────────────────────────────────────
// Probe 3: tool description claims a default → spec applies it
// ──────────────────────────────────────────────────────────────────────────

describe("audit: declared defaults match runtime behaviour", () => {
  let memexId: string;
  let userId: string;

  beforeAll(async () => {
    memexId = await makeTestMemex("audit-defaults");
    cleanup.memexes.push(memexId);
    userId = await makeUser("defaults");
  });

  it("create_doc with no docType defaults to 'spec' (matches the description)", async () => {
    // The create_doc tool description says docType "Defaults to 'spec'".
    const spec = specByName("create_doc");
    const out = await spec.handler(
      { title: "Default-docType audit", purpose: "p" },
      ctxFor(memexId, userId),
    );
    // Find the doc that was created and confirm docType.
    const doc = await db.query.documents.findFirst({
      where: eq(documents.title, "Default-docType audit"),
    });
    expect(doc).toBeDefined();
    if (doc) cleanup.docs.push(doc.id);
    expect(doc!.docType, `terse output was: ${out}`).toBe("spec");
  });

  it("publish_spec with no status defaults to 'specify'", async () => {
    // The retired publish_spec's declared default ("Defaults to specify status")
    // now lives in its alias translation (spec-511 t-12, dec-9).
    const doc = await createDocDraft(memexId, "Publish-default audit", "p", "spec");
    cleanup.docs.push(doc.id);
    const slugs = await slugsFor(memexId);
    const call = resolveRetiredCall("publish_spec", {
      ref: `${slugs.namespace}/${slugs.memex}/specs/${doc.handle}`,
    });
    if (call?.kind !== "dispatch") throw new Error("publish_spec is not an alias");
    await specByName(call.tool).handler(call.arguments, ctxForWithResolver(memexId, userId));
    const fresh = await db.query.documents.findFirst({ where: eq(documents.id, doc.id) });
    expect(fresh!.status).toBe("specify");
  });
});

// ──────────────────────────────────────────────────────────────────────────
// Probe 4: argument-coupling rules are enforced
// ──────────────────────────────────────────────────────────────────────────

describe("audit: argument-coupling enforcement at handler level", () => {
  let memexId: string;
  let docId: string;
  let sectionId: string;
  const userId = "00000000-0000-0000-0000-0000000000c2";

  beforeAll(async () => {
    memexId = await makeTestMemex("audit-coupling");
    cleanup.memexes.push(memexId);
    const doc = await createDocDraft(memexId, "Coupling audit", "p", "spec");
    docId = doc.id;
    cleanup.docs.push(doc.id);
    const sec = await addSection(memexId, doc.id, "design", "x");
    sectionId = sec.id;
  });

  it("add_comment refuses zero targets", async () => {
    const spec = specByName("comment");
    await expect(
      spec.handler(
        { verb: "add", authorName: "tester", content: "zero-target attempt" },
        ctxFor(memexId, userId),
      ),
    ).rejects.toThrow(ValidationError);
  });

  it("add_comment refuses two targets", async () => {
    const spec = specByName("comment");
    await expect(
      spec.handler(
        {
          verb: "add",
          sectionId,
          decisionId: "00000000-0000-0000-0000-000000000aaa",
          authorName: "tester",
          content: "two-target attempt",
        },
        ctxFor(memexId, userId),
      ),
    ).rejects.toThrow(ValidationError);
  });

  it("list(of: comments) refuses zero of {sectionId,decisionId,taskId,docId}", async () => {
    const spec = specByName("list");
    await expect(
      spec.handler({ of: "comments" }, ctxFor(memexId, userId)),
    ).rejects.toThrow(ValidationError);
  });

  it("list(of: comments) refuses two of {sectionId,decisionId,taskId,docId}", async () => {
    const spec = specByName("list");
    await expect(
      spec.handler({ of: "comments", sectionId, docId }, ctxFor(memexId, userId)),
    ).rejects.toThrow(ValidationError);
  });

  // SKIP: doc-24 — code_search hidden; restore alongside the tool.
  it.skip("code_search with no phrase/phrases/keywords surfaces a warning or error", async () => {
    // No phrase, no phrases, no keywords — there's nothing to search. The
    // tool should refuse rather than silently return zero results, since the
    // user has no signal whether it was a "no matches" or "you forgot to
    // pass any of the inputs" outcome.
    const spec = specByName("code_search");
    let threw = false;
    let result = "";
    try {
      result = await spec.handler(
        { repoRef: "any" },
        ctxFor(memexId, userId),
      );
    } catch {
      threw = true;
    }
    if (!threw) {
      // If it didn't throw, the result must at least carry a warning that
      // names the missing inputs — silent zero-results would be a bug.
      expect(result.toLowerCase(), `code_search returned silently with no inputs: ${result}`)
        .toMatch(/warning|provide|require|empty|no (phrase|keyword)/i);
    }
    // Either branch is acceptable; the test fails only on silent success
    // with no signal.
  });
});

// ──────────────────────────────────────────────────────────────────────────
// Probe 5: zod enum tightness
// ──────────────────────────────────────────────────────────────────────────

describe("audit: zod enum tightness", () => {
  it("update_doc.status rejects values outside the declared enum", () => {
    const spec = specByName("spec");
    const obj = z.object(spec.schema);
    const bad = obj.safeParse({ verb: "update", ref: "x", status: "invented-status" });
    expect(bad.success, `spec accepted an unknown status string`).toBe(false);
    const badFrom = obj.safeParse({ verb: "update", ref: "x", status: "build", from: "invented" });
    expect(badFrom.success, `spec accepted an unknown from status`).toBe(false);
  });

  // spec-511 t-13: the shared enum is update's four targets; create's narrower
  // open/candidate is the handler's refusal (decision-tool.spec-511.integration).
  it("decision.status rejects values outside its four live statuses", () => {
    const spec = specByName("decision");
    const obj = z.object(spec.schema);
    const bad = obj.safeParse({
      verb: "create",
      ref: "x",
      title: "y",
      status: "deferred",
    });
    expect(bad.success).toBe(false);
  });

  it("assess_spec.mode rejects unknown modes", () => {
    const spec = specByName("assess_spec");
    const obj = z.object(spec.schema);
    const bad = obj.safeParse({ missionId: "x", mode: "freshness" });
    expect(bad.success).toBe(false);
  });
});

// ──────────────────────────────────────────────────────────────────────────
// Probe 6: search_memex.limit boundary (b-34 — was search_standards.limit
// pre-rename; same schema rule, applied to the new spec).
// ──────────────────────────────────────────────────────────────────────────

describe("audit: numeric bounds on schema fields", () => {
  it("search_memex.limit rejects values above the documented max (50)", () => {
    const spec = specByName("search_memex");
    const obj = z.object(spec.schema);
    const bad = obj.safeParse({ query: "x", limit: 100 });
    expect(bad.success, `search_memex accepted limit=100 — schema's max(50) constraint is missing or wrong`)
      .toBe(false);
  });

  it("search_memex.limit accepts values inside the band", () => {
    const spec = specByName("search_memex");
    const obj = z.object(spec.schema);
    expect(obj.safeParse({ query: "x", limit: 25 }).success).toBe(true);
  });
});

// ──────────────────────────────────────────────────────────────────────────
// Probe 7: catalog count consistency
// ──────────────────────────────────────────────────────────────────────────

describe("audit: catalog count consistency", () => {
  // SKIP: doc-24 — 10 tools commented out (7 codebase + 3 standards); count will not match 30 until tools are restored.
  it.skip("toolSpecs export length matches the count claimed in the file header", () => {
    // The file header in tool-specs.ts states "30 specs" (the shared surface).
    // Verify the export.
    expect(toolSpecs.length).toBe(30);
  });

  // spec-603 t-1: `milestone` joined — spec-590 dec-7 / ac-20, no in-app agent surface
  // for milestones (agent/tools.ts IN_APP_EXCLUDED_TOOLS).
  it("MCP-only tools is exactly {list_memexes, milestone}", () => {
    const mcp = liveMcpToolNames();
    const agent = liveAgentToolNames();
    const mcpOnly = [...mcp].filter((n) => !agent.has(n));
    expect(mcpOnly.sort()).toEqual(["list_memexes", "milestone"]);
  });

  it("agent-only UI tools are exactly the 9 render_* tools; agent-only server tools are the spec-360 scaffold tool", () => {
    const mcp = liveMcpToolNames();
    const agentTools = getToolDefinitions();
    const agentOnly = agentTools.filter((t) => !mcp.has(t.name) && isUiTool(t.name)).map((t) => t.name);
    const expected = [
      "render_action_buttons",
      "render_choices",
      "render_confirmation",
      "render_progress",
      "render_callout",
      "render_steps",
      // spec-389 t-2/t-4 (dec-4/dec-3): the shared render family — navigate +
      // verbatim quote + copyable handoff — generalised off the _scaffold prefix.
      "render_navigate",
      "render_quote",
      "render_handoff",
    ].sort();
    expect(agentOnly.sort()).toEqual(expected);
    // spec-360: the agent's only non-UI tool absent from MCP is the agent-only
    // scaffold authoring tool (propose_scaffold_change) — see AGENT_ONLY_SERVER_TOOLS.
    const agentNonUiOnly = agentTools
      .filter((t) => !mcp.has(t.name) && !isUiTool(t.name))
      .map((t) => t.name)
      .sort();
    expect(agentNonUiOnly).toEqual([...AGENT_ONLY_SERVER_TOOLS].sort());
  });
});

// ──────────────────────────────────────────────────────────────────────────
// Probe 8: tool description "Replaces X" claims match the migration map
// ──────────────────────────────────────────────────────────────────────────
//
// Many tool descriptions say "Replaces list_missions, list_standards" etc.
// Each such name must (a) be in MIGRATION_MAP (i.e. genuinely cut) and
// (b) currently absent from both registered surfaces (i.e. cut for real,
// not still half-active). A description that claims a replacement for a
// tool still in service is a lie.

describe("audit: 'Replaces X' description claims align with migration-map", () => {
  it("every name in a 'Replaces X, Y, Z' clause is in MIGRATION_MAP and absent from registries", () => {
    const liveAll = new Set([...liveMcpToolNames(), ...liveAgentToolNames()]);
    const issues: string[] = [];
    const replacesPattern = /[Rr]eplaces?\s+([a-z_][a-z0-9_,\s/]+)\./g;

    for (const spec of toolSpecs) {
      let m: RegExpExecArray | null;
      while ((m = replacesPattern.exec(spec.description)) !== null) {
        const claim = m[1];
        // Split on commas / whitespace / slashes; trim; drop empties.
        const names = claim
          .split(/[,\s/]+/)
          .map((s) => s.trim())
          .filter((s) => /^[a-z_][a-z0-9_]*$/.test(s));
        for (const name of names) {
          if (!(name in MIGRATION_MAP)) {
            issues.push(`${spec.name} claims to replace '${name}' but it's not in MIGRATION_MAP`);
          }
          if (liveAll.has(name)) {
            issues.push(`${spec.name} claims to replace '${name}' but '${name}' is still a live registered tool`);
          }
        }
      }
    }
    expect(issues, issues.length === 0
      ? ""
      : `tool descriptions reference tools they don't actually replace:\n  - ${issues.join("\n  - ")}`,
    ).toEqual([]);
  });
});

// ──────────────────────────────────────────────────────────────────────────
// Probe 9: backtick-quoted field names in tool descriptions match schema
// ──────────────────────────────────────────────────────────────────────────
//
// When a tool description says "pass `linkedTaskId`", that field must
// actually exist in the spec's schema. Drift here means LLM-readable docs
// point at fields the runtime can't accept.

describe("audit: field names referenced in descriptions exist in the schema", () => {
  // Words inside backticks that look like schema fields (camelCase or
  // snake_case identifiers, not tool names with parens). Filter against
  // a small allowlist of common false positives.
  const FALSE_POSITIVES = new Set([
    // Status enum values (claimed in descriptions, not schema fields)
    "draft", "specify", "build", "verify", "done", "open", "candidate",
    "resolved", "rejected", "deleted", "not_started", "in_progress", "complete", "discussion",
    "question", "drift", "plan_revision", "progress", "review",
    "task_notes", "default", "phase", "narrative", "comments",
    "consolidate", "endpoint",
    // Markdown formatting tokens (spec-138: the discord description lists
    // `code` among the Markdown styles Discord renders — not a schema field)
    "code",
    // Doc types
    "spec", "standard", "document", "execution_plan",
    // Other tool names referenced cross-tool (we test those separately)
    "list_docs", "get_doc", "create_doc",
    "decision", "create_decision", "resolve_decision", "update_decision", "delete_decision",
    "list_decisions",
    "task", "task_delete", "list_tasks",
    "section",
    // spec-416: clause-grain + creation + gate tool names cross-referenced in
    // create_standard's description (it tells the agent to flesh out the new
    // standard with clause(verb: 'add') / section(verb: 'add') and to gate through
    // render_confirmation) — tool names, not schema fields.
    "clause",
    "create_standard", "render_confirmation",
    "comment", "list_comments",
    "list_memexes", "search_memex",
    "assess_spec",
    "list_repos", "get_repo", "update_repo",
    "list_symbols", "get_symbol", "get_file", "code_search",
    "approve_candidate", "reject_candidate",
    // Comment-type helpers / aliases
    "cross_reference", "readiness_check", "approval", "issue", "deferred",
    // Issue status / type enum values + cross-referenced Issue tool names
    // (spec-112) — claimed in descriptions, not schema fields.
    "wont_fix", "converted", "bug", "todo",
    "list_issues", "get_issue", "search_issues", "kick_task_to_issue",
    "convert-to-task",
    // AC primitive vocabulary — VerificationState enum values and the
    // test_events table name; legitimately referenced in AC-related tool
    // descriptions (list_acs, get_ac, etc.) to teach the agent the
    // verification-state vocabulary.
    "test_events", "verified", "failing", "stale", "untested",
    // spec-127 / spec-358 test-event vocabulary + tool names referenced in
    // descriptions (test_identifier is a schema field on discontinue but a bare
    // domain term in get_test_matrix's description; the tool names cross-
    // reference each other).
    "test_identifier", "get_test_matrix", "discontinue_test_events", "ac_discontinue_events",
    // spec-511 t-13: the AC tools cross-reference each other.
    "ac", "ac_delete", "ac_supersession",
    // Other commonly-quoted miscellany
    "memex", "type", "true", "false", "null", "options", "now",
    "RRF", "FTS",
    // Decision-row column referenced in update_decision description for the
    // restore mode (b-97). Not a schema input field — it lives on the row.
    "previousStatus",
  ]);

  it("every backticked field reference in a description is in that tool's schema", () => {
    const fieldRefRe = /`([a-z_][a-zA-Z0-9_]*)`/g;
    const issues: string[] = [];

    for (const spec of toolSpecs) {
      const schemaFields = new Set(Object.keys(spec.schema));
      let m: RegExpExecArray | null;
      while ((m = fieldRefRe.exec(spec.description)) !== null) {
        const name = m[1];
        if (FALSE_POSITIVES.has(name)) continue;
        // If it looks like an identifier *and* isn't in the schema and
        // isn't a known tool name / status, it's a candidate drift.
        if (!schemaFields.has(name)) {
          issues.push(`${spec.name}: description references \`${name}\` but no schema field of that name`);
        }
      }
    }
    expect(issues, issues.length === 0
      ? ""
      : `tool descriptions point at fields that don't exist in the schema:\n  - ${issues.join("\n  - ")}`,
    ).toEqual([]);
  });
});

// ──────────────────────────────────────────────────────────────────────────
// Probe 10: getCreationToolDefinitions surface
// ──────────────────────────────────────────────────────────────────────────
//
// spec-230 t-1 (supersedes spec-5/dec-1): the creation phase NO LONGER limits
// the surface to {create_doc, add_section, search_memex}. To reach web ↔ MCP
// parity, the in-app creation agent now gets the full spec-authoring surface —
// sections, decisions, AND acceptance criteria — so a substantial input fleshes
// out into a rich, multi-section Spec instead of a thin Overview. The set is
// single-sourced from the @memex/shared manifest (std-16): manifest
// `group: 'planning'` OR `homePhase: 'specify'`, plus the read tools
// (search_memex, get_doc) and the render_* UI tools.
//
// The one hard exclusion that must NOT drift back in: build-phase task verbs
// (create_task / update_task / delete_task) — the creation agent authors a
// Spec's plan, it does not run the build. Exhaustive membership + manifest-
// derivation are pinned in tools.creation-parity.test.ts; this probe guards the
// load-bearing inclusions and the task-verb exclusion.

describe("audit: creation-phase surface reaches MCP spec-authoring parity", () => {
  it("getCreationToolDefinitions exposes section + decision + AC authoring, never build-phase task verbs", () => {
    const names = getCreationToolDefinitions().map((t) => t.name);
    // Spec-authoring surface present (sections, decisions, ACs).
    for (const t of [
      "create_doc",
      "section",
      "decision",
      "ac",
      "search_memex",
      "get_doc",
    ]) {
      expect(names).toContain(t);
    }
    // The render_confirmation mutation gate (and the rest of the render_* UI
    // family) ride along.
    expect(names).toContain("render_confirmation");
    // Build-phase task verbs stay OUT — the modal authors a plan, not a build.
    expect(names).not.toContain("task");
    expect(names).not.toContain("task_delete");
  });
});

// ──────────────────────────────────────────────────────────────────────────
// Probe 11: Spec-phase vocabulary agrees across tools
// ──────────────────────────────────────────────────────────────────────────
//
// `spec.status` (verb update) and `assess_spec.target` both gate forward Spec
// moves; `publish_spec.status` did too until spec-511 t-12 folded it into spec. If they ever disagree on the canonical
// phase vocabulary, an LLM-emitted call that worked on one tool fails on
// another with a confusing zod error.

describe("audit: Spec-phase vocabulary is consistent across tools", () => {
  function enumValues(spec: ReturnType<typeof specByName>, field: string): string[] | null {
    // The spec.schema is a ZodRawShape — keys map to zod schemas. Pull the
    // enum values via the public API where available.
    const fieldSchema = spec.schema[field] as unknown;
    if (!fieldSchema) return null;
    const obj = z.object({ [field]: fieldSchema as z.ZodTypeAny });
    const json = z.toJSONSchema(obj) as unknown as {
      properties?: Record<string, { enum?: string[] }>;
    };
    return json.properties?.[field]?.enum ?? null;
  }

  it("assess_spec.target names the forward-phase set", () => {
    const assessTarget = enumValues(specByName("assess_spec"), "target");
    expect(assessTarget, "assess_spec.target enum is missing").not.toBeNull();
    // Forward phase vocabulary: specify / build / verify / done.
    const expected = ["specify", "build", "verify", "done"].sort();
    expect((assessTarget ?? []).sort()).toEqual(expected);
  });

  it("spec.status and spec.from accept every forward phase assess_spec targets", () => {
    const assessTarget = enumValues(specByName("assess_spec"), "target") ?? [];
    for (const field of ["status", "from"]) {
      const values = new Set(enumValues(specByName("spec"), field) ?? []);
      const missing = assessTarget.filter((s) => !values.has(s));
      expect(missing, `spec.${field} is missing: ${missing.join(", ")}`).toEqual([]);
    }
  });
});

// ──────────────────────────────────────────────────────────────────────────
// Probe A (doc-20 t-10, refreshed for b-36): terse output emits `ref:`,
// never a raw UUID.
// ──────────────────────────────────────────────────────────────────────────
//
// Pre-b-36 every terse mutation/list response had to include the affected
// entity's UUID. b-36 D-2/D-7/D-8 reversed that — refs are the public
// identifier; UUIDs at the tool boundary are a hard error. This probe now
// asserts the inverse: terse output contains a `ref:` line and no raw UUID.
//
// SKIP list rationale lives next to each entry. A tool legitimately belongs
// in SKIP only when its terse output names no affected entity (e.g.
// "No standards matched ...") or when the fixture would need an ingested
// repo + symbol graph that this suite doesn't seed.

/** A probe table that refuses a repeated key. `new Map([...])` keeps only the last
 *  entry for a key, so two probes under one tool name silently ran one (#807 review M1). */
function probeMap<T>(entries: Array<[string, T]>): Map<string, T> {
  const map = new Map<string, T>();
  for (const [key, value] of entries) {
    if (map.has(key)) throw new Error(`duplicate probe key "${key}": key one verb of a folded tool as "tool:verb"`);
    map.set(key, value);
  }
  return map;
}

const REF_PROBE_SKIP = new Map<string, string>([
  // SKIP: doc-24 — entries below reference tools commented out (codebase + standards). Restore alongside the tools.
  // ["search_standards", "no-match returns 'No standards matched ...' with no entity"],
  // ["code_search", "no-match returns 'No matches.'"],
  // ["get_file", "returns the file source as the payload, not entity confirmation"],
  // ["list_repos", "requires ingested repos; exercised in repo-ingestion suite"],
  // ["get_repo", "requires an ingested repo; exercised in repo-ingestion suite"],
  // ["list_symbols", "requires an ingested repo; exercised separately"],
  // ["get_symbol", "requires an ingested repo; exercised separately"],
  // ["update_repo", "returns admin ack on the domain alias, not a repo confirmation"],
  // assess_spec returns analysis text (rubric / freshness / comments
  // survey / consolidation stamp), not a per-entity confirmation in the
  // dec-1 sense. Tested separately via the verbose path and by the
  // per-mode pins.
  ["assess_spec", "returns analysis text keyed on handle, not a per-entity UUID confirmation"],
  // spec-340: the facets list verb is a discovery/read tool — output is the facet
  // vocabulary listing (key/name/description), not a per-entity `ref:` confirmation.
  ["facets", "discovery tool — facet vocabulary listing, no per-entity confirmation"],
  // search_memex (b-34) is a discovery tool, not entity-acting — its output is a
  // ranked hit list with canonical URL paths as headings (no `ref:` lines per
  // hit and no per-call entity confirmation). Audited in ref-emission.regression
  // SKIPS for the same reason.
  ["search_memex", "discovery tool — output is a ranked hit list (paths as headings), no per-entity confirmation"],
  // search_issues (spec-112) is a thin scoped wrapper over search_memex(kind:'issue')
  // — same ranked-hit-list output (paths as headings), no per-entity `ref:` confirmation.
  ["search_issues", "discovery tool — scoped search_memex wrapper; output is a ranked hit list (paths as headings), no per-entity confirmation"],
  // notify (spec-511 t-11: memex__send_slack_message + memex__send_discord_message) sends to an external system; terse output is
  // `sent: ts=... channel=...` — no memex entity ref. Requires a live Slack
  // token — cannot be exercised in the integration suite.
  ["notify", "external-action tool — output confirms delivery (ts/channel), not a memex entity ref; requires a live Slack token or Discord webhook"],
  // memex__send_discord_message (spec-138) is the same shape: delivery to an
  // external system via the org's webhook — no memex entity ref in the output,
  // and a live webhook URL would be required to exercise it here.
  // get_information returns prose (topic index or topic body), never an entity ref.
  ["get_information", "Read-only guidance tool — returns markdown prose, not a memex entity ref"],
  // get_prompt (spec-263) returns the composed handoff prompt (or a no-handoff
  // explanation) — prompt prose interpolated from slugs/handles, never a UUID.
  // Output asserted byte-for-byte in agent/get-prompt.spec-263.integration.
  // spec-511 t-15: get_prompt is get(view: prompt); skipped per operation.
  ["get:prompt", "Read-only prompt view — returns handoff prompt prose, not a memex entity ref; covered by get-prompt.spec-263.integration"],
  // provision_ac_emission (spec-234) returns a raw emission key + integration guidance
  // markdown, not a terse `ref:` entity confirmation. Exercised end-to-end in
  // agent/spec-234-provision-ac-emission.integration.
  ["provision_ac_emission", "returns an emission key + guidance markdown, not a memex entity ref; covered by spec-234-provision-ac-emission.integration"],
  // spec-418 t-4 tag-curation tools operate on the Memex's tag CATALOGUE, not a
  // doc-tree entity. Their terse output names the tag by its `scope::value` label
  // (formatTag), never a canonical `ref:`/UUID — tags carry no doc-tree ref handle.
  // Behaviour is exercised in agent/tags-curation-tools.spec-418.integration.
  ["tag", "catalogue tag has no doc-tree ref; output names the scope::value label, no UUID; covered by tags-curation-tools.spec-418.integration"],
  ["tag_delete", "catalogue tag has no doc-tree ref; output names the scope::value label, no UUID; covered by tags-curation-tools.spec-418.integration"],
  // spec-127 test-event tools all lead with the AC `ref:` and emit no UUID; that
  // ref-emission is asserted directly in mcp/test-event-tools.integration. A
  // dedicated probe here would need a throwaway AC + seeded test_events fixture.
  ["ac_discontinue_events", "emits the AC ref:; covered by mcp/test-event-tools.integration"],
  // export_doc (spec-100) returns a lossless full-document markdown export (every
  // comment thread expanded inline), not a per-entity confirmation — the terse
  // ref:/no-UUID invariant doesn't apply. Exercised in doc-export.integration.
  // spec-511 t-15: export_doc is get(view: export); skipped per operation.
  ["get:export", "lossless full-document markdown export, not a per-entity confirmation; covered by doc-export.integration"],
  // flag_drift / propose_standard_change are PROBED below (b-36 D-8): since the
  // ref-emission fix they return the canonical `ref:` of the drift/plan_revision
  // comment instead of raw section/comment UUIDs.
  // spec-300 Skills tools. list_skills is a discovery/list tool (its output is a
  // Skill listing keyed on canonical refs, not a per-entity confirmation), and
  // get_skill returns the SKILL.md body payload (like get_file), not an entity
  // confirmation. skill DOES lead with the Skill `ref:` and emits no UUID
  // — that ref-emission is asserted directly in mcp/skills-tools.integration.
  // spec-511 t-15 (dec-12): list_skills is list(of: skills); skipped per operation.
  ["list:skills", "discovery tool — Skill listing (refs as fields), no per-entity confirmation"],
  ["get_skill", "returns the SKILL.md body payload + file TOC, not an entity confirmation"],
  ["skill", "emits the Skill ref:; ref-emission + no-UUID asserted in mcp/skills-tools.integration"],
  ["skill_file", "emits the Skill ref:; ref-emission + no-UUID asserted in mcp/skills-tools.integration"],
  // spec-590 t-12: the milestone verbs and reads need Milestones switched on, org
  // members as owner and assignees, a bound tag and Specs carrying it. Each operation
  // runs through createMcpServer in mcp/milestones-tools.spec-590.integration, whose
  // expectOk asserts `ref:` and no UUID on every success; the same skip stands in
  // ref-emission.regression.
  ...(
    [
      "milestone:create",
      "milestone:update",
      "milestone:ac",
      "milestone:order",
      "milestone:rank",
      "milestone:archive",
      "list:milestones",
      "get:history",
    ] as const
  ).map((op): [string, string] => [op, "emits the milestone ref:; ref-emission + no-UUID asserted in mcp/milestones-tools.spec-590.integration"]),
  // spec-605 t-2: the same skip as ref-emission.regression's, for the same mixed-inbox fixture.
  ["list:drift", "emits a comment ref: per row; ref-emission + no-UUID asserted in mcp/drift-list.spec-605.integration"],
  // spec-592 t-6: the same skip as ref-emission.regression's, for the same started-milestone fixture.
  ["get:burnup", "emits the milestone ref:; ref-emission + no-UUID asserted in mcp/milestones-burnup.spec-592.integration"],
  // spec-592 t-5: pause / unpause need a started milestone with member Specs; their own MCP suite builds one.
  ["milestone:pause", "leads with the milestone ref:; ref-emission + no-UUID asserted in mcp/milestones-pause.spec-592.integration"],
  ["milestone:unpause", "leads with the milestone ref:; ref-emission + no-UUID asserted in mcp/milestones-pause.spec-592.integration"],
  ["milestone:reason", "leads with the milestone ref:; ref-emission + no-UUID asserted in mcp/milestones-reason.spec-593.integration"],
  // spec-608 t-5: remove-ac needs a milestone AC in Plan; its own MCP suite builds one and
  // asserts the leading AC ref: and no UUID (expectOk) on every reply.
  ["milestone:remove-ac", "leads with the milestone AC ref:; ref-emission + no-UUID asserted in mcp/milestones-remove-ac.spec-608.integration"],
  // spec-599 t-3: restore needs an archived milestone with its tag; its own MCP suite builds one.
  ["milestone:restore", "leads with the milestone ref:; ref-emission + no-UUID asserted in mcp/milestones-archive.spec-599.integration"],
  // spec-692 t-4: measure needs a milestone AC, and the measures view a measured Outcome with
  // counted events; their own suites build both and assert the ref: and no UUID.
  ["milestone:measure", "leads with the milestone AC ref:; ref-emission + no-UUID asserted in services/.ee/outcomes/measure.spec-692.integration"],
  ["get:measures", "emits each measured AC's ref:; ref-emission + no-UUID asserted in services/.ee/outcomes/outcome-view.spec-692.integration"],
]);

describe("audit: b-36 D-8 — every terse mutation/list response emits `ref:` and no raw UUID", () => {
  let memexId: string;
  let userId: string;
  let slugs: { namespace: string; memex: string };
  let docHandle: string;
  let sectionSeq: number;
  let deleteSectionSeq: number;
  let openDecisionSeq: number;
  let candidateDecisionSeq1: number;
  let candidateDecisionSeq2: number;
  let resolvedDecisionSeq: number;
  let deleteDecisionSeq: number;
  let taskSeq1: number;
  let taskSeq2: number;
  let commentSeq: number;
  // spec-605 t-6: the assign / unassign probes work on a comment of their own, assigned
  // to a member of the Memex (an assignee must be one).
  let assignCommentSeq: number;
  let assigneeId: string;
  let acSeqForGet: number;
  let acSeqForUpdate: number;
  let acSeqForDelete: number;
  let acSeqForLink: number;
  let openDecisionId: string;
  let acSeqForSupersede: number;
  let acSeqForApply: number;
  let acceptSupersessionRef: string;
  let rejectSupersessionRef: string;
  /** spec-566 t-7: the override probe needs a Spec that is actually BLOCKED, on
   *  its own doc so it cannot depend on which sibling probes have run. */
  let overrideGateDocHandle: string;
  /** spec-589 t-3: one Spec per pause verb, so no probe depends on another's order. */
  let pauseDocHandle: string;
  let unpauseDocHandle: string;
  let proceedDocHandle: string;
  let supersedePredHandle: string;
  let supersedeSuccHandle: string;
  // Issues (spec-112): one each for get/update/resolve probes.
  let issueSeqForGet: number;
  let issueSeqForUpdate: number;
  let issueSeqForResolve: number;
  // spec-112 t-6: an open issue for convert_issue_to_task, a task for kick.
  let issueSeqForConvert: number;
  let taskSeqForKick: number;
  let memexIdForUpdate: string;
  let slugsForUpdate: { namespace: string; memex: string };
  let docHandleForUpdate: string;
  // Standard fixtures (spec-143 dec-1): flag_drift + propose_standard_change
  // act on a standard SECTION (raw UUID input — no handle scheme), and emit a
  // `ref:` to the comment that lands under the standard's std-N handle.
  let driftSectionRef: string;
  let proposeSectionRef: string;
  let proposeClauseRef: string;
  // spec-530 t-4: accept_standard_change needs an OPEN proposal to apply. Authored in
  // beforeAll (not by the propose probe) so its comment seq is stable regardless of
  // which probes run or in what order.
  let acceptCommentRef: string;
  // spec-511 t-12: the clause verbs are probed on a section and a clause of their own.
  let clauseSectionRef: string;
  let clauseRef: string;

  beforeAll(async () => {
    memexId = await makeTestMemex("probe-ref");
    cleanup.memexes.push(memexId);
    slugs = await slugsFor(memexId);
    userId = await makeUser("probe-ref");
    // Spec in build (for create_task, list_tasks, etc.).
    const doc = await createDocDraft(memexId, "Probe Doc", "x", "spec");
    docHandle = doc.handle;
    cleanup.docs.push(doc.id);
    await db
      .update(documents)
      .set({ status: "build", statusChangedAt: new Date() })
      .where(eq(documents.id, doc.id));
    const sec = await addSection(memexId, doc.id, "design", "body");
    sectionSeq = sec.seq;
    // Dedicated throwaway section for the section:delete / section:restore probes (spec-107).
    // Created last so it holds the highest seq — deleting it resequences no
    // other section, keeping sectionSeq stable for the other section probes.
    const delSec = await addSection(memexId, doc.id, "to-delete", "body");
    deleteSectionSeq = delSec.seq;

    // Open decision for resolve_decision; resolved decision for
    // update_decision (reopen); two candidate decisions for approve /
    // reject (each consumes one).
    const [openDec] = await db
      .insert(decisions)
      .values({ memexId, docId: doc.id, seq: 100, title: "Open Q" } as never)
      .returning();
    openDecisionSeq = openDec.seq;
    openDecisionId = openDec.id;
    const [resolvedDec] = await db
      .insert(decisions)
      .values({
        memexId,
        docId: doc.id,
        seq: 101,
        title: "Resolved Q",
        status: "resolved",
        resolution: "answered",
      } as never)
      .returning();
    resolvedDecisionSeq = resolvedDec.seq;
    const [cand1] = await db
      .insert(decisions)
      .values({ memexId, docId: doc.id, seq: 102, title: "Cand Q1", status: "candidate" } as never)
      .returning();
    candidateDecisionSeq1 = cand1.seq;
    const [cand2] = await db
      .insert(decisions)
      .values({ memexId, docId: doc.id, seq: 103, title: "Cand Q2", status: "candidate" } as never)
      .returning();
    candidateDecisionSeq2 = cand2.seq;
    // Open decision dedicated to the delete_decision probe (b-97).
    const [delDec] = await db
      .insert(decisions)
      .values({ memexId, docId: doc.id, seq: 104, title: "To delete" } as never)
      .returning();
    deleteDecisionSeq = delDec.seq;

    // Two tasks: one for update_task, one for delete_task.
    const [t1] = await db
      .insert(tasks)
      .values({ memexId, docId: doc.id, seq: 100, title: "Probe T1", description: "x" } as never)
      .returning();
    taskSeq1 = t1.seq;
    const [t2] = await db
      .insert(tasks)
      .values({ memexId, docId: doc.id, seq: 101, title: "Probe T2", description: "x" } as never)
      .returning();
    taskSeq2 = t2.seq;

    // Comment for comment(verb: "resolve") + list(of: comments) (so it returns
    // at least one line).
    const c = await addComment(memexId, sec.id, "tester", "Probe comment", {
      type: "discussion",
    });
    commentSeq = c.seq;
    const toAssign = await addComment(memexId, sec.id, "tester", "Probe comment to assign", {
      type: "discussion",
    });
    assignCommentSeq = toAssign.seq;
    assigneeId = await makeUser("probe-assignee");
    const orgId = await getOrgIdForMemex(memexId);
    if (!orgId) throw new Error("fixture memex has no org");
    await db.insert(orgMemberships).values({ userId: assigneeId, orgId, role: "member" });

    // Four ACs for get/update/delete/link probes. Each test gets a fresh row
    // so the destructive cases don't break the read-only ones.
    const [ac1] = await db
      .insert(acs)
      .values({ memexId, briefId: doc.id, seq: 1, kind: "scope", statement: "probe get_ac" } as never)
      .returning();
    acSeqForGet = ac1.seq;
    const [ac2] = await db
      .insert(acs)
      .values({ memexId, briefId: doc.id, seq: 2, kind: "scope", statement: "probe update_ac" } as never)
      .returning();
    acSeqForUpdate = ac2.seq;
    const [ac3] = await db
      .insert(acs)
      .values({ memexId, briefId: doc.id, seq: 3, kind: "scope", statement: "probe delete_ac" } as never)
      .returning();
    acSeqForDelete = ac3.seq;
    const [ac4] = await db
      .insert(acs)
      .values({ memexId, briefId: doc.id, seq: 4, kind: "implementation", statement: "probe link_ac" } as never)
      .returning();
    acSeqForLink = ac4.seq;

    // spec-566 t-2 (ac-18): one criterion per supersession verb — propose refuses a
    // second proposal while one is open, and accept/reject each consume theirs.
    const [ac5] = await db
      .insert(acs)
      .values({ memexId, briefId: doc.id, seq: 5, kind: "implementation", statement: "probe propose supersession" } as never)
      .returning();
    acSeqForSupersede = ac5.seq;
    for (const [seq, statement] of [
      [6, "probe accept supersession"],
      [7, "probe reject supersession"],
    ] as const) {
      const [row] = await db
        .insert(acs)
        .values({ memexId, briefId: doc.id, seq, kind: "implementation", statement } as never)
        .returning();
      const proposal = await proposeAcSupersession({
        memexId,
        acId: row.id,
        decisionId: openDecisionId,
        proposedStatement: "Probe: superseding statement.",
        rationale: "probe supersession rationale",
      });
      const ref = `${slugs.namespace}/${slugs.memex}/specs/${docHandle}/comments/c-${proposal.comment.seq}`;
      if (seq === 6) acceptSupersessionRef = ref;
      else rejectSupersessionRef = ref;
    }
    // spec-657 dec-1: apply consumes its criterion too, so it gets its own.
    const [ac8] = await db
      .insert(acs)
      .values({ memexId, briefId: doc.id, seq: 8, kind: "implementation", statement: "probe apply supersession" } as never)
      .returning();
    acSeqForApply = ac8.seq;

    // spec-566 t-7: `spec(verb: "override")` REFUSES when nothing is blocked, so the
    // probe needs a Spec holding an unaccepted proposal — on its own doc,
    // because the proposals above are consumed by the accept/reject probes.
    const gateDoc = await createDocDraft(memexId, "Gate override audit", "p", "spec");
    cleanup.docs.push(gateDoc.id);
    overrideGateDocHandle = gateDoc.handle;

    // spec-589 t-3: `spec(verb: "pause" | "unpause" | "proceed")` each on its own Spec
    // (std-37). unpause and proceed act on a pause, so theirs start paused; proceed
    // REFUSES on a Spec that is not.
    const pauseDocs = await Promise.all(
      ["Pause audit", "Unpause audit", "Proceed audit"].map((t) => createDocDraft(memexId, t, "p", "spec")),
    );
    cleanup.docs.push(...pauseDocs.map((d) => d.id));
    [pauseDocHandle, unpauseDocHandle, proceedDocHandle] = pauseDocs.map((d) => d.handle);
    for (const d of pauseDocs.slice(1)) {
      await pauseSpec(memexId, d.id, "probe fixture pause", { actorUserId: userId, channel: "mcp" });
    }
    const [gateAc] = await db
      .insert(acs)
      .values({
        memexId,
        briefId: gateDoc.id,
        seq: 1,
        kind: "implementation",
        statement: "probe override done gate",
      } as never)
      .returning();
    const [gateDec] = await db
      .insert(decisions)
      .values({ memexId, docId: gateDoc.id, seq: 1, title: "Gate audit decision" } as never)
      .returning();
    await proposeAcSupersession({
      memexId,
      acId: gateAc.id,
      decisionId: gateDec.id,
      rationale: "probe gate rationale",
    });

    // spec-511 t-12: spec(verb: "supersede") needs a SECOND Spec ref and changes what
    // every later read of its subject returns (a supersession lead line). Its own pair
    // of docs, so no sibling probe on the shared fixture is perturbed (std-37). Until
    // the fold it was a skip for that reason; a folded tool is probed verb by verb.
    const supersedePred = await createDocDraft(memexId, "Superseded audit", "p", "spec");
    const supersedeSucc = await createDocDraft(memexId, "Successor audit", "p", "spec");
    cleanup.docs.push(supersedePred.id, supersedeSucc.id);
    supersedePredHandle = supersedePred.handle;
    supersedeSuccHandle = supersedeSucc.handle;

    // Three Issues on the build Spec for the get/update/resolve probes
    // (spec-112). createIssue mints `issue-N` independent of the ac/task/etc. seq
    // spaces, so we read each seq back rather than assuming a value.
    const iGet = await createIssue({ memexId, docId: doc.id, title: "Probe issue get", body: "x", type: "bug" });
    issueSeqForGet = iGet.seq;
    const iUpd = await createIssue({ memexId, docId: doc.id, title: "Probe issue update", body: "x", type: "bug" });
    issueSeqForUpdate = iUpd.seq;
    const iRes = await createIssue({ memexId, docId: doc.id, title: "Probe issue resolve", body: "x", type: "todo" });
    issueSeqForResolve = iRes.seq;
    // An open issue for the convert_issue_to_task probe (down-bridge → fresh Task ref).
    const iConv = await createIssue({ memexId, docId: doc.id, title: "Probe issue convert", body: "x", type: "bug" });
    issueSeqForConvert = iConv.seq;
    // A standalone task for the kick_task_to_issue probe (up-bridge → fresh Issue ref).
    const [tKick] = await db
      .insert(tasks)
      .values({ memexId, docId: doc.id, seq: 102, title: "Probe kick task", description: "x" } as never)
      .returning();
    taskSeqForKick = tKick.seq;

    // Separate memex for the spec:update probe — its memex-scoped doc.
    memexIdForUpdate = await makeTestMemex("probe-ref-upd");
    cleanup.memexes.push(memexIdForUpdate);
    slugsForUpdate = await slugsFor(memexIdForUpdate);
    const dUpd = await createDocDraft(memexIdForUpdate, "Update Doc", "x", "spec");
    docHandleForUpdate = dUpd.handle;
    cleanup.docs.push(dUpd.id);

    // Standard with two sections — one each for the flag_drift and
    // propose_standard_change probes (each posts a comment; isolating them
    // keeps the per-section comment seq deterministic). Created in the same
    // memex as the default probe ctx so resolveMemexFromEntity resolves.
    const std = await createStandard(memexId, {
      title: "Probe Standard",
      sections: [
        { sectionType: "rule-drift", content: "Original rule body for drift probe." },
        { sectionType: "rule-propose", content: "Original rule body for propose probe." },
        { sectionType: "rule-accept", content: "Original rule body for accept probe." },
        { sectionType: "rule-clause", content: "Original rule body for clause probes." },
      ],
    });
    cleanup.docs.push(std.id);
    // spec-143 ac-14: drift verbs take the canonical section ref, not a UUID.
    const stdBase = `${slugs.namespace}/${slugs.memex}/standards/${std.handle}`;
    driftSectionRef = `${stdBase}/sections/s-${std.sections.find((s) => s.sectionType === "rule-drift")!.seq}`;
    proposeSectionRef = `${stdBase}/sections/s-${std.sections.find((s) => s.sectionType === "rule-propose")!.seq}`;
    // spec-530 t-2: propose_standard_change targets a CLAUSE now, so the probe
    // standard needs one. flag_drift keeps the section grain.
    const probeClause = await createClause(
      memexId,
      std.sections.find((s) => s.sectionType === "rule-propose")!.id,
      "Original rule body for propose probe.",
    );
    proposeClauseRef = `${stdBase}/clauses/cl-${probeClause.seq}`;
    // spec-530 t-4: an open proposal on its own section, for the accept probe.
    const acceptClause = await createClause(
      memexId,
      std.sections.find((s) => s.sectionType === "rule-accept")!.id,
      "Probe: rule body to be accepted.",
    );
    const acceptProposal = await proposeStandardChange(
      memexId,
      [{ op: "edit", clauseId: acceptClause.id, after: "Probe: accepted rule body." }],
      "probe accept rationale",
    );
    acceptCommentRef = `${stdBase}/comments/c-${acceptProposal.comment.seq}`;
    const clauseSection = std.sections.find((s) => s.sectionType === "rule-clause")!;
    clauseSectionRef = `${stdBase}/sections/s-${clauseSection.seq}`;
    const sharedClause = await createClause(memexId, clauseSection.id, "Audit: clause probe body.");
    clauseRef = `${stdBase}/clauses/cl-${sharedClause.seq}`;
  });

  type ProbeCase = {
    input: () => Record<string, unknown>;
    memexId?: string;
  };

  function docRef(s: { namespace: string; memex: string }, h: string): string {
    return `${s.namespace}/${s.memex}/specs/${h}`;
  }
  function childRef(
    s: { namespace: string; memex: string },
    h: string,
    type: "sections" | "decisions" | "tasks" | "comments" | "acs" | "issues",
    seq: number,
  ): string {
    const p =
      type === "sections" ? "s" :
      type === "decisions" ? "dec" :
      type === "tasks" ? "t" :
      type === "comments" ? "c" :
      type === "issues" ? "issue" :
      "ac";
    return `${s.namespace}/${s.memex}/specs/${h}/${type}/${p}-${seq}`;
  }

  function casesAfterSetup(): Map<string, ProbeCase> {
    return probeMap<ProbeCase>([
      ["list_docs", { input: () => ({ memex: `${slugs.namespace}/${slugs.memex}` }) }],
      ["get_doc", { input: () => ({ ref: docRef(slugs, docHandle) }) }],
      [
        "create_doc",
        {
          input: () => ({
            memex: `${slugs.namespace}/${slugs.memex}`,
            title: "Probe Doc Inner",
            purpose: "probe body",
            docType: "spec",
          }),
        },
      ],
      [
        "spec:update",
        {
          input: () => ({
            verb: "update",
            ref: docRef(slugsForUpdate, docHandleForUpdate),
            title: "Renamed for probe",
          }),
          memexId: memexIdForUpdate,
        },
      ],
      [
        // spec-409: ground_spec returns "Spec ref: <canonical> marked code-grounded…"
        // — entity-acting (document/updated), emits ref + no raw UUID. codebase_present
        // is the dec-3 presence assertion the tool requires.
        "ground_spec",
        {
          input: () => ({ ref: docRef(slugs, docHandle), codebase_present: true }),
        },
      ],
      [
        // spec-535: set_sensitive returns "Spec ref: <canonical> …" on both
        // branches — entity-acting (document/updated), ref + no raw UUID.
        // Probed with `sensitive: false`: the fixture doc starts unflagged, so
        // clearing takes the full write path without leaving a warning block on
        // top of every later read of the shared fixture (std-37).
        "set_sensitive",
        {
          input: () => ({ ref: docRef(slugs, docHandle), sensitive: false }),
        },
      ],
      [
        "section:add",
        {
          input: () => ({
            verb: "add",
            ref: docRef(slugs, docHandle),
            sectionType: `probe-section-${Math.random().toString(36).slice(2, 8)}`,
            content: "body",
          }),
        },
      ],
      [
        // spec-260: appends a versioned qa_report section; the terse response
        // carries the new section's child ref.
        "write_qa_report",
        {
          input: () => ({
            ref: docRef(slugs, docHandle),
            content: "Probe QA report body.",
          }),
        },
      ],
      [
        "section:update",
        {
          input: () => ({
            verb: "update",
            ref: childRef(slugs, docHandle, "sections", sectionSeq),
            content: "new body for probe",
          }),
        },
      ],
      [
        // spec-503: literal find/replace on the shared section. Runs after
        // section:update set the body to "new body for probe"; the edit keeps
        // that text present so later probes are unperturbed.
        "section:edit",
        {
          input: () => ({
            verb: "edit",
            ref: childRef(slugs, docHandle, "sections", sectionSeq),
            oldText: "new body for probe",
            newText: "new body for probe (edited)",
          }),
        },
      ],
      [
        "section:retitle",
        {
          // Title-only retitle keeps seq/sectionType stable.
          input: () => ({
            verb: "retitle",
            ref: childRef(slugs, docHandle, "sections", sectionSeq),
            title: "Probe Retitled",
          }),
        },
      ],
      [
        "section:delete",
        {
          input: () => ({
            verb: "delete",
            ref: childRef(slugs, docHandle, "sections", deleteSectionSeq),
          }),
        },
      ],
      [
        // spec-511 t-12: runs after section:delete, so the throwaway section is deleted here.
        "section:restore",
        {
          input: () => ({
            verb: "restore",
            ref: childRef(slugs, docHandle, "sections", deleteSectionSeq),
          }),
        },
      ],
      [
        "decision:create",
        { input: () => ({ verb: "create", ref: docRef(slugs, docHandle), title: "Probe Q" }) },
      ],
      [
        "decision:update",
        {
          input: () => ({
            verb: "update",
            ref: childRef(slugs, docHandle, "decisions", resolvedDecisionSeq),
            status: "open",
          }),
        },
      ],
      [
        "decision:delete",
        {
          input: () => ({
            verb: "delete",
            ref: childRef(slugs, docHandle, "decisions", deleteDecisionSeq),
          }),
        },
      ],
      [
        "decision:resolve",
        {
          input: () => ({
            verb: "resolve",
            ref: childRef(slugs, docHandle, "decisions", openDecisionSeq),
            resolution: "Probe answer.",
          }),
        },
      ],
      [
        "decision:approve",
        {
          input: () => ({
            verb: "approve",
            ref: childRef(slugs, docHandle, "decisions", candidateDecisionSeq1),
          }),
        },
      ],
      [
        "decision:reject",
        {
          input: () => ({
            verb: "reject",
            ref: childRef(slugs, docHandle, "decisions", candidateDecisionSeq2),
            reason: "probe-reject",
          }),
        },
      ],
      // spec-511 t-15 (dec-12): list_tasks / list_acs / list_issues / list_comments are list(of).
      ["list:tasks", { input: () => ({ of: "tasks", ref: docRef(slugs, docHandle) }) }],
      [
        "task:create",
        {
          input: () => ({
            verb: "create",
            ref: docRef(slugs, docHandle),
            title: "Probe new task",
            description: "x",
          }),
        },
      ],
      [
        "task:update",
        {
          input: () => ({
            verb: "update",
            ref: childRef(slugs, docHandle, "tasks", taskSeq1),
            status: "in_progress",
          }),
        },
      ],
      [
        "task_delete",
        { input: () => ({ ref: childRef(slugs, docHandle, "tasks", taskSeq2) }) },
      ],
      [
        "comment:add",
        {
          input: () => ({
            verb: "add",
            ref: childRef(slugs, docHandle, "sections", sectionSeq),
            authorName: "probe",
            content: "probe comment body",
          }),
        },
      ],
      [
        "list:comments",
        { input: () => ({ of: "comments", ref: childRef(slugs, docHandle, "sections", sectionSeq) }) },
      ],
      [
        "comment:resolve",
        {
          input: () => ({
            verb: "resolve",
            ref: childRef(slugs, docHandle, "comments", commentSeq),
          }),
        },
      ],
      [
        "comment:assign",
        {
          input: () => ({
            verb: "assign",
            ref: childRef(slugs, docHandle, "comments", assignCommentSeq),
            user: assigneeId,
          }),
        },
      ],
      [
        "comment:unassign",
        {
          input: () => ({
            verb: "unassign",
            ref: childRef(slugs, docHandle, "comments", assignCommentSeq),
          }),
        },
      ],
      [
        "ac:create",
        {
          input: () => ({
            verb: "create",
            ref: docRef(slugs, docHandle),
            kind: "scope",
            statement: "probe create_ac",
          }),
        },
      ],
      [
        "list:acs",
        { input: () => ({ of: "acs", ref: docRef(slugs, docHandle) }) },
      ],
      // spec-511 t-15: get_ac / get_test_matrix are get(view: content | tests).
      [
        "get:content",
        { input: () => ({ view: "content", ref: childRef(slugs, docHandle, "acs", acSeqForGet) }) },
      ],
      [
        "get:tests",
        { input: () => ({ view: "tests", ref: childRef(slugs, docHandle, "acs", acSeqForGet) }) },
      ],
      [
        "ac:update",
        {
          input: () => ({
            verb: "update",
            ref: childRef(slugs, docHandle, "acs", acSeqForUpdate),
            statement: "probe update_ac (updated)",
          }),
        },
      ],
      [
        "ac_delete",
        { input: () => ({ ref: childRef(slugs, docHandle, "acs", acSeqForDelete) }) },
      ],
      [
        "ac:link",
        {
          input: () => ({
            verb: "link",
            ref: childRef(slugs, docHandle, "acs", acSeqForLink),
            decision_ref: childRef(slugs, docHandle, "decisions", openDecisionSeq),
          }),
        },
      ],
      // ── Issues (spec-112) ──
      [
        "issue:register",
        {
          input: () => ({
            verb: "register",
            spec_ref: docRef(slugs, docHandle),
            title: "Probe registered issue",
            body: "probe body",
            type: "bug",
          }),
        },
      ],
      ["list:issues", { input: () => ({ of: "issues", ref: docRef(slugs, docHandle) }) }],
      // spec-511 t-15: get_issue is get(view: content) on an Issue ref — the content probe
      // above reads an AC; the Issue read is asserted in get-tool.spec-511.integration.
      [
        "issue:update",
        {
          input: () => ({
            verb: "update",
            ref: childRef(slugs, docHandle, "issues", issueSeqForUpdate),
            severity: "high",
          }),
        },
      ],
      [
        "issue:resolve",
        {
          input: () => ({
            verb: "resolve",
            ref: childRef(slugs, docHandle, "issues", issueSeqForResolve),
            resolution: "wont_fix",
          }),
        },
      ],
      [
        "issue:convert-to-task",
        {
          input: () => ({
            verb: "convert-to-task",
            ref: childRef(slugs, docHandle, "issues", issueSeqForConvert),
          }),
        },
      ],
      [
        "kick_task_to_issue",
        {
          input: () => ({
            ref: childRef(slugs, docHandle, "tasks", taskSeqForKick),
            reason: "needs offline DNS change",
          }),
        },
      ],
      // ── Assignment + checkout (spec-118 / spec-371) — verbs of `spec` since spec-651
      // removed per-Spec roles and the `role` tool. Each echoes the Spec ref, no UUID.
      ["spec:assign", { input: () => ({ verb: "assign", ref: docRef(slugs, docHandle), user: userId }) }],
      ["spec:unassign", { input: () => ({ verb: "unassign", ref: docRef(slugs, docHandle), user: userId }) }],
      ["spec:claim", { input: () => ({ verb: "claim", ref: docRef(slugs, docHandle) }) }],
      ["spec:unclaim", { input: () => ({ verb: "unclaim", ref: docRef(slugs, docHandle) }) }],
      // ── Assets (spec-660) — attach echoes the new asset ref, detach the asset it removed.
      ["spec:attach", { input: () => ({ verb: "attach", ref: docRef(slugs, docHandle), title: "Probe link", url: "https://example.com/probe" }) }],
      ["spec:detach", { input: () => ({ verb: "detach", ref: `${docRef(slugs, docHandle)}/assets/asset-1` }) }],
      // ── Standards drift tools (spec-143 dec-1, ac-14) ──
      // Both take a canonical standard-section `ref` and emit a `ref:` to the
      // comment that lands under the standard's std-N handle.
      [
        "standard:flag-drift",
        {
          input: () => ({
            verb: "flag-drift",
            reason: "A one-line reason for the Inbox.",
            ref: driftSectionRef,
            observation: "Probe: the code no longer matches this rule.",
          }),
        },
      ],
      [
        "standard:propose-change",
        {
          input: () => ({
            verb: "propose-change",
            reason: "A one-line reason for the Inbox.",
            operations: [
              { op: "edit", ref: proposeClauseRef, body: "Probe: corrected rule body." },
            ],
            rationale: "probe rationale",
          }),
        },
      ],
      [
        "standard:accept-change",
        {
          input: () => ({ verb: "accept-change", ref: acceptCommentRef }),
        },
      ],
      // spec-669 dec-1: takes the Standard's own ref and echoes it back.
      [
        "standard:describe",
        {
          input: () => ({
            verb: "describe",
            ref: driftSectionRef.split("/sections/")[0],
            shortName: "Probe rule",
            plainSummary: "Probe: what this rule asks for, in one sentence.",
          }),
        },
      ],
      // ── Clause verbs (spec-511 t-12) ──
      // The shared clause is edited, then deleted and restored in that order, so it
      // ends live with its cl-N unchanged.
      ["clause:add", { input: () => ({ verb: "add", ref: clauseSectionRef, body: "Audit: added clause." }) }],
      ["clause:edit", { input: () => ({ verb: "edit", ref: clauseRef, body: "Audit: edited clause." }) }],
      ["clause:delete", { input: () => ({ verb: "delete", ref: clauseRef }) }],
      ["clause:restore", { input: () => ({ verb: "restore", ref: clauseRef }) }],
      // ── AC supersession (spec-566 t-2, ac-18) ──
      [
        "ac_supersession:propose",
        {
          input: () => ({
            verb: "propose",
            reason: "A one-line reason for the Inbox.",
            ref: childRef(slugs, docHandle, "acs", acSeqForSupersede),
            decision_ref: childRef(slugs, docHandle, "decisions", openDecisionSeq),
            proposed_statement: "Probe: proposed superseding statement.",
            rationale: "probe rationale",
          }),
        },
      ],
      ["ac_supersession:accept", { input: () => ({ verb: "accept", ref: acceptSupersessionRef }) }],
      ["ac_supersession:reject", { input: () => ({ verb: "reject", ref: rejectSupersessionRef }) }],
      [
        "ac_supersession:apply",
        {
          input: () => ({
            verb: "apply",
            ref: childRef(slugs, docHandle, "acs", acSeqForApply),
            decision_ref: childRef(slugs, docHandle, "decisions", openDecisionSeq),
            proposed_statement: "Probe: applied statement.",
          }),
        },
      ],
      // spec-455 t-5: spec(verb: place) — the probe Spec to the top of its own board.
      [
        "spec:place",
        {
          input: () => ({ verb: "place", ref: docRef(slugs, docHandle), top: true }),
        },
      ],
      // spec-511 t-12 (dec-8): spec(verb: supersede | override).
      [
        "spec:supersede",
        {
          input: () => ({
            verb: "supersede",
            ref: `${slugs.namespace}/${slugs.memex}/specs/${supersedePredHandle}`,
            supersededBy: `${slugs.namespace}/${slugs.memex}/specs/${supersedeSuccHandle}`,
          }),
        },
      ],
      [
        "spec:override",
        {
          input: () => ({
            verb: "override",
            ref: `${slugs.namespace}/${slugs.memex}/specs/${overrideGateDocHandle}`,
            reason: "probe override reason",
          }),
        },
      ],
      // spec-589 t-3: spec(verb: pause | unpause | proceed), each on its own Spec.
      [
        "spec:pause",
        { input: () => ({ verb: "pause", ref: docRef(slugs, pauseDocHandle), reason: "probe pause" }) },
      ],
      [
        "spec:unpause",
        { input: () => ({ verb: "unpause", ref: docRef(slugs, unpauseDocHandle), reason: "probe unpause" }) },
      ],
      [
        "spec:proceed",
        { input: () => ({ verb: "proceed", ref: docRef(slugs, proceedDocHandle), reason: "probe proceed" }) },
      ],
      // spec-664: spec(verb: draft | ready), a label beside the phase.
      ["spec:draft", { input: () => ({ verb: "draft", ref: docRef(slugs, pauseDocHandle) }) }],
      ["spec:ready", { input: () => ({ verb: "ready", ref: docRef(slugs, pauseDocHandle) }) }],
    ]);
  }

  it("REF_PROBE_SKIP entries reference real specs", () => {
    const names = new Set<string>(toolSpecs.map((s) => s.name));
    // A `tool:verb` entry is stale unless the tool declares that verb (spec-511 t-15).
    const stale = [...REF_PROBE_SKIP.keys()].filter((n) =>
      n.includes(":") ? !operationsOf(n.split(":")[0]).includes(n as never) : !names.has(n),
    );
    expect(stale, stale.length === 0 ? "" : `stale SKIP entries: ${stale.join(", ")}`).toEqual([]);
  });

  it("every non-skipped spec has a probe case registered (no silent gaps)", () => {
    const cases = casesAfterSetup();
    const missing: string[] = [];
    for (const spec of mcpCatalogSpecs) {
      if (REF_PROBE_SKIP.has(spec.name)) continue;
      // A probe key is a tool name, or `tool:verb` for one verb of a folded tool (spec-511).
      // A tool with several verbs needs a `tool:verb` probe for EACH of them: one probe
      // for the tool would leave its other verbs unexercised (#807 review M1).
      const verbKeys = operationsOf(spec.name);
      const keys = [...cases.keys()];
      if (verbKeys.length > 1) {
        // spec-511 t-15: one verb may be skipped on its own (`get:prompt`), with its reason.
        for (const key of verbKeys) if (!keys.includes(key) && !REF_PROBE_SKIP.has(key)) missing.push(key);
      } else if (!keys.some((key) => key.split(":")[0] === spec.name)) {
        missing.push(spec.name);
      }
    }
    expect(
      missing,
      missing.length === 0
        ? ""
        : `add either a case in casesAfterSetup() or a SKIP entry with justification for: ${missing.join(", ")}`,
    ).toEqual([]);
  });

  // b-36 D-2 / D-7 / D-8: terse outputs lead with `ref:` and carry no raw
  // UUID. The pre-b-36 inverse — "must contain a UUID" — flipped here.
  it("every probe-registered terse output carries `ref:` and no raw UUID", async () => {
    const cases = casesAfterSetup();
    const failures: string[] = [];
    for (const [name, c] of cases) {
      // A `tool:verb` key must exercise that verb: its input sends the verb the key
      // names, so a mislabelled probe cannot satisfy the per-verb completeness check.
      const [toolName, keyVerb] = name.split(":");
      if (keyVerb !== undefined && c.input()[verbArgOf(toolName)] !== keyVerb) {
        failures.push(`${name}: probe input sends ${verbArgOf(toolName)}=${JSON.stringify(c.input()[verbArgOf(toolName)])}, not "${keyVerb}"`);
        continue;
      }
      const spec = specByName(name.split(":")[0]);
      try {
        const ctx = ctxForWithResolver(c.memexId ?? memexId, userId);
        const out = await spec.handler(c.input(), ctx);
        if (UUID_RE.test(out)) {
          failures.push(`${name}: terse output still contains a raw UUID — ${JSON.stringify(out.slice(0, 200))}`);
        }
        if (!out.includes("ref:")) {
          failures.push(`${name}: terse output missing 'ref:' substring — ${JSON.stringify(out.slice(0, 200))}`);
        }
      } catch (err) {
        failures.push(`${name}: handler threw — ${(err as Error).message}`);
      }
    }
    expect(failures, failures.length === 0 ? "" : failures.join("\n")).toEqual([]);
  });
});

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

// ──────────────────────────────────────────────────────────────────────────
// Probe B (doc-20 t-10): VERBOSE_FIELD identity
// ──────────────────────────────────────────────────────────────────────────

describe("audit: every spec.schema.verbose references the shared VERBOSE_FIELD (doc-20 t-10)", () => {
  it("VERBOSE_FIELD is present on every spec by identity", async () => {
    const { VERBOSE_FIELD } = await import("./tool-specs.js");
    const offenders: string[] = [];
    for (const spec of mcpCatalogSpecs) {
      const v = (spec.schema as Record<string, unknown>).verbose;
      if (v === undefined) {
        offenders.push(`${spec.name}: schema.verbose is missing`);
      } else if (v !== VERBOSE_FIELD) {
        offenders.push(`${spec.name}: schema.verbose is not the shared VERBOSE_FIELD instance`);
      }
    }
    expect(offenders, offenders.length === 0 ? "" : offenders.join("\n")).toEqual([]);
  });
});

// ──────────────────────────────────────────────────────────────────────────
// Probe C (doc-20 t-10): standard-form *Id descriptions
// ──────────────────────────────────────────────────────────────────────────
//
// Per dec-3, every `*Id` parameter accepts UUID or handle. The schema
// description should communicate that — the "UUID or `<prefix>-N` handle"
// shape. This probe catches description drift after dec-3 lands. Pure
// schema parameters that legitimately stay UUID-only (no handle scheme:
// section UUIDs, comment UUIDs, standard-section UUIDs) are exempt.

const ID_PARAM_UUID_ONLY = new Set<string>([
  // Section / comment / standard-section UUIDs — no handle scheme today.
  "update_section.sectionId",
  "add_comment.sectionId",
  "list_comments.sectionId",
  "update_comment.commentId",
  // spec-143 ac-14: flag_drift / propose_standard_change no longer take a raw
  // section UUID — they take a canonical section `ref` resolved server-side
  // (resolveStandardSectionRef), so they are no longer listed here.
  // Cross-reference target id is opaque (depends on referenceType), not a
  // memex-scoped handle.
  "add_comment.referenceId",
  // Codebase-intelligence row IDs — symbol / file IDs are repo-scoped UUIDs
  // with no `<prefix>-N` handle scheme.
  "get_symbol.symbolId",
  "get_symbol.fileId",
  "get_file.fileId",
]);

describe("audit: every *Id schema field's description matches the dec-3 standard form (doc-20 t-10)", () => {
  it("each handle-accepting *Id description names the UUID-or-handle option", () => {
    const STANDARD_FORM_RE = /UUID or .*handle/i;
    const offenders: string[] = [];
    for (const spec of mcpCatalogSpecs) {
      const shape = spec.schema as Record<string, unknown>;
      for (const [fieldName, fieldSchema] of Object.entries(shape)) {
        if (!fieldName.endsWith("Id")) continue;
        const path = `${spec.name}.${fieldName}`;
        if (ID_PARAM_UUID_ONLY.has(path)) continue;
        const desc = ((fieldSchema as { description?: string })?.description ?? "")
          .toString();
        if (!STANDARD_FORM_RE.test(desc)) {
          offenders.push(`${path}: description "${desc}" missing the "UUID or <prefix>-N handle" form`);
        }
      }
    }
    expect(offenders, offenders.length === 0 ? "" : offenders.join("\n")).toEqual([]);
  });
});

// Suppress unused-import warning
void executeServerTool;
