// doc-2 t-1: thin agent adapter over the canonical tool-specs catalogue.
//
// Source of truth for the shared 30 tools is `agent/tool-specs.ts`. This file
// owns:
//   - The 6 `render_*` UI tool definitions (no MCP analog — they pause the
//     loop and require a user click before resuming).
//   - The agent ctx: `verbose` from the call (as MCP), `resolveMemex` validates the entity
//     belongs to the bound memexId, `resolveMemex` returns the bound
//     memexId regardless of the `memex` arg.
//   - `getToolDefinitions()` / `getCreationToolDefinitions()` — Anthropic
//     tool definitions, derived from the specs by a hand-rolled zod →
//     JSON-Schema converter (see toJsonSchema below).
//   - `executeServerTool()` — dispatch by name to spec.handler with the
//     agent ctx.
//
// Per dec-4 of doc-14 the regression test in
// `__regression__/tools-coverage.regression.test.ts` enforces parity with
// the MCP surface. Keep this list and the spec catalogue in lockstep.

import { eq, and } from "drizzle-orm";
import { buildTenantUrl } from "../services/shared/tenant-url.js";
import { memexSlugsById } from "../mcp/refs.js";
import { z } from "zod";
import { db } from "../db/connection.js";
import {
  documents,
  decisions,
  tasks,
  docSections,
  docComments,
  memexes,
  namespaces,
} from "../db/schema.js";
import { ArchivedDocError, NotFoundError, ValidationError } from "../types/errors.js";
import { archivedDocIdentity, formatArchivedDocStub } from "../services/archived-docs.js";
import {
  toolSpecs,
  buildNudgeOrgBlocksGetter,
  memoisedCadenceKey,
  type ResolvedRef,
  type ToolCtx,
  type ToolSpec,
  type EntityKind,
} from "./tool-specs.js";
import { toolManifest, verbArgOf } from "@memex/shared";
import {
  anyOperationAllowed,
  operationAllowed,
  operationSet,
  toolNameSet,
} from "./handlers/tool-contract.js";
import { parseRef } from "../services/refs.js";
import { listMemberships } from "../services/users.js";
import { resolveRef as resolveCanonicalRef } from "../services/resolver.js";
import { emitInAppAgentActivity, conversationCadenceKey } from "../services/conversations.js";
import { runToolWithSpecTraffic } from "../services/spec-traffic.js";
import { deriveActivity } from "./derive-activity.js";

// ══════════════════════════════════════
// Anthropic tool-definition shape
// ══════════════════════════════════════

/** Anthropic Tool schema — matches @anthropic-ai/sdk Tool type. */
export interface Tool {
  name: string;
  description: string;
  input_schema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
  cache_control?: { type: string };
}

// ══════════════════════════════════════
// Zod → JSON Schema
// ══════════════════════════════════════
//
// Zod 4 ships `z.toJSONSchema()` — a faithful, in-tree converter that already
// handles the subset we use (z.string / z.number / z.boolean / z.literal /
// z.enum / z.array / z.object / z.union / .optional() / .nullable() /
// .describe() / .default()) and emits descriptions correctly.
//
// We don't pull in `zod-to-json-schema` (per the zero-dep rule on this repo —
// see project memory + CLAUDE.md) because we don't need to: the converter is
// part of the zod package we already depend on. The thin wrapper below
// post-processes the output into the exact `{type:'object', properties,
// required}` shape Anthropic's Tool definition expects, dropping zod's
// `$schema` / `additionalProperties` annotations that would otherwise leak
// through.

interface AnthropicInputSchema {
  type: "object";
  properties: Record<string, unknown>;
  required?: string[];
}

function buildToolFromSpec(spec: ToolSpec): Tool {
  // Wrap the raw shape in a ZodObject so toJSONSchema sees the right
  // optional/required computation at the top level.
  const objectSchema = z.object(spec.schema as Parameters<typeof z.object>[0]);
  // toJSONSchema returns a JSON-schema-shaped object; cast through unknown
  // because the public type is intentionally narrow.
  const raw = z.toJSONSchema(objectSchema) as unknown as {
    type?: string;
    properties?: Record<string, unknown>;
    required?: string[];
    additionalProperties?: boolean;
    $schema?: string;
  };
  const input_schema: AnthropicInputSchema = {
    type: "object",
    properties: stripJsonSchemaMetadata(raw.properties ?? {}),
  };
  if (raw.required && raw.required.length > 0) {
    input_schema.required = raw.required;
  }
  return { name: spec.name, description: spec.description, input_schema };
}

// Recursively drop zod-emitted JSON-schema-draft annotations Anthropic doesn't
// want (`$schema`, `additionalProperties`) so the tool definition is the
// minimal shape the SDK expects.
function stripJsonSchemaMetadata(node: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === "$schema" || k === "additionalProperties") continue;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      out[k] = stripJsonSchemaMetadata(v as Record<string, unknown>);
    } else if (Array.isArray(v)) {
      out[k] = v.map((entry) =>
        entry && typeof entry === "object" && !Array.isArray(entry)
          ? stripJsonSchemaMetadata(entry as Record<string, unknown>)
          : entry,
      );
    } else {
      out[k] = v;
    }
  }
  return out;
}

// ══════════════════════════════════════
// UI tools (forwarded to frontend) — agent-only
// ══════════════════════════════════════
// These pause the agent loop: the server emits a `tool_use` block, SSE
// closes, the user clicks the resulting widget, and a follow-up POST
// resumes the loop with a `tool_result`. They have no MCP analog.

const uiTools: Tool[] = [
  {
    name: "render_action_buttons",
    description:
      "Present a group of action buttons for the user to choose from. Use when you need the user to pick between distinct actions.",
    input_schema: {
      type: "object" as const,
      properties: {
        buttons: {
          type: "array",
          items: {
            type: "object",
            properties: {
              label: { type: "string", description: "Button text" },
              action: { type: "string", description: "Action identifier returned on click" },
              variant: { type: "string", enum: ["primary", "secondary", "danger"], description: "Visual style" },
            },
            required: ["label", "action"],
          },
          description: "Buttons to display",
        },
      },
      required: ["buttons"],
    },
  },
  {
    name: "render_choices",
    description: "Present options as selectable cards for the user to choose from.",
    input_schema: {
      type: "object" as const,
      properties: {
        question: { type: "string", description: "The question being asked" },
        options: {
          type: "array",
          items: {
            type: "object",
            properties: {
              label: { type: "string", description: "Option label" },
              value: { type: "string", description: "Value returned on selection" },
              description: { type: "string", description: "Optional description" },
            },
            required: ["label", "value"],
          },
          description: "Options to choose from",
        },
      },
      required: ["question", "options"],
    },
  },
  {
    name: "render_confirmation",
    description: "Ask the user for yes/no confirmation before a destructive or significant action.",
    input_schema: {
      type: "object" as const,
      properties: {
        message: { type: "string", description: "What you're asking confirmation for" },
        confirmLabel: { type: "string", description: "Custom confirm button text" },
        cancelLabel: { type: "string", description: "Custom cancel button text" },
      },
      required: ["message"],
    },
  },
  {
    name: "render_progress",
    description: "Show a multi-step progress indicator for long-running operations. Display-only.",
    input_schema: {
      type: "object" as const,
      properties: {
        steps: {
          type: "array",
          items: {
            type: "object",
            properties: {
              label: { type: "string", description: "Step label" },
              status: { type: "string", enum: ["pending", "in_progress", "complete", "error"], description: "Step status" },
            },
            required: ["label", "status"],
          },
          description: "Steps to display",
        },
      },
      required: ["steps"],
    },
  },
  {
    name: "render_callout",
    description:
      "Display a friendly callout box with a heading and short body. Use to break up walls of text, set expectations, reassure, or flag something important in a warm way.",
    input_schema: {
      type: "object" as const,
      properties: {
        tone: { type: "string", enum: ["info", "success", "tip", "warning"], description: "Visual tone." },
        heading: { type: "string", description: "Short heading." },
        body: { type: "string", description: "One or two sentences of body text. Markdown supported." },
      },
      required: ["heading", "body"],
    },
  },
  {
    name: "render_steps",
    description:
      "Display a clean numbered-steps visual for a short process or plan (3-6 steps). A step may carry an ATOMIC copyable via `copy` — a single value (one command, one URL, one ready-to-paste prompt) that renders its own Copy button copying EXACTLY that value. Use copyable steps to sequence a handoff (e.g. connect command → Spec URL → paste-prompt) in ONE card, one copy per step — never bundle several things into a single copyable, and never put human-facing prose (a why/next explanation) behind a Copy. Display-only.",
    input_schema: {
      type: "object" as const,
      properties: {
        title: { type: "string", description: "Optional title shown above the steps." },
        steps: {
          type: "array",
          items: {
            type: "object",
            properties: {
              label: { type: "string", description: "Short step label." },
              detail: { type: "string", description: "Optional one-line detail." },
              copy: {
                type: "string",
                description:
                  "Optional: a SINGLE value the user copies from this step (a command, a URL, or a ready-to-paste prompt). Renders a Copy button that copies EXACTLY this value — nothing else. Keep it atomic: one thing per step, no bundled instructions, no reason/why prose.",
              },
              copyLabel: {
                type: "string",
                description:
                  "Optional label for this step's Copy button (default 'Copy'), e.g. 'Copy command', 'Copy URL', 'Copy prompt'. Only meaningful when `copy` is set.",
              },
            },
            required: ["label"],
          },
          description: "Ordered steps.",
        },
      },
      required: ["steps"],
    },
  },
  {
    // spec-389 t-2 (dec-4): the shared NAVIGATE render tool, generalised from
    // spec-360's scaffold-only render_navigate into ONE family member
    // every in-app agent uses. To SHOW the user the thing under discussion, move
    // the surface to it and highlight it instead of re-describing it. The
    // `surface` discriminant selects the target grammar: 'scaffold' uses the
    // phase/tool/transition/button dims (spec-360); 'standard' / 'spec' / 'issue'
    // carry a `ref` to the clause / section / issue to focus. Each surface
    // registers how it resolves + highlights its own target (UI side). Display-only.
    name: "render_navigate",
    description:
      "Navigate the on-screen surface to the thing under discussion and highlight it — PREFER this over re-describing what's already on the page. Set `surface` to where you are: 'scaffold' (a phase/gate/tool/button — use the dims below), 'standard' (a clause or section — pass its ref in `ref`), 'spec' (an item of the Spec — `ref` is its handle: a section s-N, a decision dec-N, an acceptance criterion ac-N, a task t-N or an issue issue-N), or 'issue' (an issue — `ref`). For the scaffold, provide the most specific target you can; omit all fields to show the always-applies (org-global) guidance. Display-only.",
    input_schema: {
      type: "object" as const,
      properties: {
        surface: {
          type: "string",
          enum: ["scaffold", "standard", "spec", "issue"],
          description: "Which surface to navigate. Defaults to 'scaffold' for backward compatibility.",
        },
        ref: {
          type: "string",
          description: "For surface 'standard' / 'spec' / 'issue': the handle/ref of the clause, Spec item, or issue to focus and highlight (e.g. a cl-N handle; for 'spec' an s-N, dec-N, ac-N, t-N or issue-N handle).",
        },
        phase: {
          type: "string",
          enum: ["draft", "specify", "build", "verify", "done"],
          description: "Scaffold surface only: a lifecycle phase to show. Combine with `tool` to show a specific tool's guidance within that phase.",
        },
        tool: {
          type: "string",
          description: "Scaffold surface only: a tool name (e.g. task) to show the tool-specific guidance for, within `phase`.",
        },
        transition: {
          type: "string",
          enum: ["specify", "build", "verify", "done"],
          description: "Scaffold surface only: a forward gate to show its readiness rubric (the gate INTO this phase).",
        },
        button: {
          type: "string",
          description: "Scaffold surface only: a Prompt Button id to show its composed prompt.",
        },
      },
      required: [],
    },
  },
  {
    // spec-389 t-2 (dec-4): the shared verbatim-QUOTE block, generalised from
    // spec-360's render_quote. Surface-agnostic — it carries text, not a
    // surface target — so every agent uses it INSTEAD of inline "…" when quoting
    // exact text (a Standard clause, a phase rubric, the prompting an agent
    // reads). The optional `copyable` flag adds a copy button; the dedicated
    // render_handoff tool (spec-389 t-4) is the preferred path for cross-agent
    // handoffs. Display-only.
    name: "render_quote",
    description:
      "Quote text verbatim in a distinct block, instead of inline quotation marks — for any exact text: a Standard's clause, a phase/gate rubric, a tool nudge, or the prompting an agent reads. Set `copyable: true` to add a copy button when the block is a ready-to-paste prompt. Display-only.",
    input_schema: {
      type: "object" as const,
      properties: {
        text: { type: "string", description: "The exact text, verbatim (no added quotation marks)." },
        source: {
          type: "string",
          description: "Optional short label, e.g. 'std-7 clause 2', 'build phase guidance', 'verify gate rubric'.",
        },
        copyable: {
          type: "boolean",
          description: "Set true when the block is a prompt the user should COPY and paste elsewhere — adds a copy button. Leave unset for a plain verbatim quote.",
        },
      },
      required: ["text"],
    },
  },
  {
    // spec-389 t-4 (dec-3): the shared HANDOFF render tool. When asked to do
    // something OUTSIDE its own function, an agent does not reach for a tool it
    // shouldn't have — it REFUSES and hands the user a copyable prompt to paste
    // into the right agent. One standardised render across every agent (the
    // canonical (fromMode, requestedDomain) → target map lives in the agents'
    // guidance prose in @memex/shared/scaffold-data.ts, std-15/23/34).
    // Display-only: it presents an explanation + a copy-to-clipboard prompt.
    name: "render_handoff",
    description:
      "Hand off a request that is OUTSIDE your function to the agent (or flow) that owns it — never reach for a tool you shouldn't have. Set `target` to where the work belongs ('standards agent' to create/edit a Standard; 'drift agent' to resolve drift / propose a Standard change; 'New Spec flow' when a Spec is needed; 'scaffold assistant' for org guidance; 'coding agent' to touch code), write the ready-to-paste `prompt`, and a one-line `reason` the user can read. Be honest about the boundary — do not pretend you can do it. Display-only.",
    input_schema: {
      type: "object" as const,
      properties: {
        target: {
          type: "string",
          description: "Where the work belongs, e.g. 'standards agent', 'drift agent', 'New Spec flow', 'scaffold assistant', 'coding agent'.",
        },
        prompt: { type: "string", description: "The full, ready-to-paste prompt the user should hand to the target agent/flow." },
        reason: {
          type: "string",
          description: "A one-line, honest explanation of why this is out of your scope and where it goes.",
        },
      },
      required: ["target", "prompt"],
    },
  },
];

// ══════════════════════════════════════
// Exports
// ══════════════════════════════════════

// ══════════════════════════════════════
// spec-126 dec-3: reviewer capability allowance
// ══════════════════════════════════════
//
// The review overlay's enforcement (dec-3). FAIL-CLOSED: a reviewer may call any
// read-only tool (`readOnlyHint: true`) plus a short explicit allow-list of
// permitted mutations (comment / @mention / raise-Issue). EVERY other mutating
// tool is blocked — so a newly-added mutation is blocked by default, never
// silently exposed to reviewers. UI render tools are presentational (they never
// mutate) and always pass.
//
// This lives server-side because the readOnlyHint annotations do (tool-specs.ts);
// it extends spec-111's binary readOnly gate to a capability-scoped allowance
// rather than forking a parallel rail. [per std-16] the tool contract is single-
// sourced — this reads the same `toolSpecs` annotations, it does not restate them.
const REVIEWER_WRITE_ALLOWLIST = operationSet([
  "comment:add",
  "comment:resolve",
  // Raise an Issue (spec-112) — a reviewer's sanctioned way to flag a problem
  // (dec-3). The other issue verbs (update/resolve/convert) stay editor-only.
  "issue:register",
  // Slack + Discord messages — external actions, do not mutate the Spec. A
  // reviewer may ping a teammate or send a status update without editor rights.
  "notify:slack",
  "notify:discord",
  // @mention (spec-79) is NOT here — the tool isn't built, so we don't permit
  // (or advertise) it. Add it when spec-79 lands.
]);

/** dec-3: may a reviewer invoke this CALL? Read-only tools and the explicit
 *  write allow-list pass; everything else (mutations) is blocked. Unknown tool
 *  names fail closed. spec-511 t-8: the allow-list is checked per (tool, verb),
 *  so the folded `issue` tool (spec-511 t-12) cannot hand reviewers its other
 *  verbs. `input` is required — this is the /tools/execute gate, and a call
 *  without its arguments cannot be resolved to a verb. */
export function isToolAllowedForReviewer(
  name: string,
  input: Readonly<Record<string, unknown>>,
): boolean {
  if (isUiTool(name)) return true;
  const spec = toolSpecs.find((s) => s.name === name);
  if (!spec) return false; // unknown → fail closed
  if (spec.annotations.readOnlyHint) return true;
  return operationAllowed(REVIEWER_WRITE_ALLOWLIST, name, input);
}

/** spec-511 t-8: should a reviewer SEE this tool? The definition filter's
 *  question — true when any verb of it is allowed. Never an execution gate. */
function isToolVisibleToReviewer(name: string): boolean {
  if (isUiTool(name)) return true;
  const spec = toolSpecs.find((s) => s.name === name);
  if (!spec) return false;
  if (spec.annotations.readOnlyHint) return true;
  return anyOperationAllowed(REVIEWER_WRITE_ALLOWLIST, name);
}

/** spec-126 dec-3 (ac-15): is this tool safe for a NON-writer to execute? Only
 *  presentational UI tools and `readOnlyHint` reads/search are — every server
 *  mutation is not, regardless of the reviewer allow-list. This is the predicate
 *  the in-app `/tools/execute` write gate uses to enforce read-only for a viewer
 *  who cannot write the Memex (canWriteMemex === false): the readOnly check
 *  supersedes the role allow-list, so a non-member who defaults to `reviewer`
 *  gets ZERO writes (the allow-list only ever applies on TOP of write capability).
 *  Unknown tool names fail closed (treated as mutating). [per std-16] reads the
 *  same `toolSpecs` readOnlyHint annotations — it does not restate them. */
export function isReadOnlyTool(name: string): boolean {
  if (isUiTool(name)) return true;
  const spec = toolSpecs.find((s) => s.name === name);
  if (!spec) return false; // unknown → fail closed (treat as a mutation)
  return spec.annotations.readOnlyHint === true;
}

// spec-143: the focused server-tool subset the drift agent sees. The drift
// agent operates ACROSS this Memex's Standards, not on a single Spec, so it gets
// the verbs needed to understand AND handle drift — never the broad doc /
// decision / task / phase mutation surface:
//   - search_memex / get_doc — pull surrounding context + read a Standard's body.
//   - list(of: comments) — fetch a drift / proposal comment's exact ref (c-N) so the
//     agent can act on a specific item.
//   - standard(verb: "flag-drift") / standard(verb: "propose-change") — record a new finding / propose new
//     rule wording.
//   - section(verb: "update") — apply a rule change by editing the Standard's section
//     (resolves the section by its s-N ref, memex-scoped).
//   - comment(verb: "resolve") — resolve a drift / proposal comment (with
//     a resolution note for accept / reject / dismiss), addressed by its c-N ref.
//   - clause(verb: "add" | "edit" | "delete") (spec-175) — apply a rule change
//     at clause grain. Standards are clause-backed (spec-150 / spec-161), so
//     section(verb: "update") now hard-rejects on a Standard; these are the verbs that
//     actually let the drift agent edit rule text. The cl-N refs they need are
//     surfaced inline by get_doc.
// section(verb: "update") and comment(verb: "resolve") both resolve their target memex-scoped via
// the input ref (no bound docId needed). render_confirmation (a UI tool, always
// included below) gates EVERY mutation — the agent proposes before it writes.
const DRIFT_SERVER_TOOLS = operationSet([
  "standard:flag-drift",
  "standard:propose-change",
  // spec-530 t-4 (dec-4/ac-13): the apply verb. The drift agent is the surface a
  // user accepts a proposal FROM — the Drift Inbox has no action controls
  // (spec-143 dec-3), so this conversation is the only path. Presence here is the
  // definition filter; /tools/execute is the authoritative gate [per std-38].
  "standard:accept-change",
  // spec-566 t-2 (dec-1 option C): AC supersessions land in the SAME queue, so the
  // drift agent is the surface a user accepts one from — the Drift Inbox has no
  // action controls (spec-143 dec-3), which makes this conversation the only path,
  // exactly as it already is for standards proposals.
  "ac_supersession:accept",
  "ac_supersession:reject",
  "search_memex:search",
  "get_doc:get",
  // spec-583 t-15 (issue-6): read-only; it was then the one read that accepted an AC
  // ref (get_doc has answered AC, Issue and comment refs too since spec-625).
  "get:content",
  // …and the full tagged-test list behind the context's "+N more".
  "get:tests",
  "list:comments",
  // spec-605 t-2 (dec-1): the whole inbox, paged, through the same handler an MCP
  // client reads, so the agent's picture is never capped at the context's first page.
  "list:drift",
  "section:update",
  "comment:resolve",
  // spec-605 dec-5: the drift agent routes an item to the member who will solve it.
  "comment:assign",
  "comment:unassign",
  "clause:add",
  "clause:edit",
  "clause:delete",
]);

// spec-360 t-1/t-3 (dec-1/dec-2/dec-3): the SCAFFOLD assistant's focused server
// surface. `propose_scaffold_change` is the propose-then-confirm authoring tool
// — it WRITES NOTHING (it returns a structured proposal, ac-7) and enforces its
// own org-admin gate (ac-3). search_memex / get_doc let the assistant read
// supporting standards/specs when explaining. The actual write on approval goes
// through the existing admin-gated scaffold-additions routes, NOT a tool here.
const SCAFFOLD_SERVER_TOOLS = operationSet([
  "propose_scaffold_change",
  "search_memex:search",
  "get_doc:get",
]);

// spec-389 t-3 (dec-2): the STANDARDS agent's focused server surface. Like the
// drift agent it lives across this Memex's Standards corpus — but where drift
// HANDLES findings, the standards agent AUTHORS rules. It gets the read/grounding
// base plus the standard-authoring verbs: section structure (add/retitle/update),
// clause grain (add/edit/delete — Standards are clause-backed per spec-150/161),
// and the propose/flag governance verbs. It never reaches the doc / decision /
// task / issue mutation surface. render_confirmation (a UI tool) still gates
// every write.
const STANDARDS_SERVER_TOOLS = operationSet([
  "search_memex:search",
  "get_doc:get",
  "list:comments",
  // spec-416 dec-1: the dedicated standard-creation verb. Adding it here (and
  // ONLY here) lets the standards agent author a brand-new standard from
  // scratch. Because the tool carries no `docType` parameter, the standards
  // agent stays structurally unable to mint Specs / documents / execution-plans
  // — the spec-389 scope boundary holds by construction. create_doc is
  // deliberately NOT in this set.
  "create_standard",
  "section:add",
  "section:retitle",
  "section:update",
  "clause:add",
  "clause:edit",
  "clause:delete",
  "standard:propose-change",
  // spec-530 t-4 (dec-4/ac-13): both agents that handle Standards own the apply
  // verb — the standards agent authors rules, so it accepts corrections to them too.
  "standard:accept-change",
  "standard:flag-drift",
]);

// spec-389 t-3 (dec-2): the ISSUES agent's focused server surface. Its whole
// world is the Issues parking lot — register / triage / resolve, and promote a
// todo straight to a Task (issue:convert-to-task is the one task-touching verb it
// owns, by design). Read/grounding (search_memex / get_doc) lets it ground an
// issue in the surrounding Specs/Standards before acting. It never reaches the
// Spec-body / decision / standard-authoring surface.
const ISSUES_SERVER_TOOLS = operationSet([
  "search_memex:search",
  "get_doc:get",
  "issue:register",
  "list:issues",
  // spec-511 t-15: get_issue folded into get(view: content), which also reads a
  // document and an AC by ref. Read-only. Since spec-625, get_doc:get above reads AC,
  // Issue and comment refs as well, so this adds no read get_doc lacks.
  "get:content",
  "issue:update",
  "issue:resolve",
  "issue:convert-to-task",
  "search_issues:search",
]);

// spec-300 t-15 (dec-23): the SKILLS agent's focused server surface. Its world is
// this Memex's Skills — it drafts new ones from a description AND curates existing
// ones (create / edit / archive / restore, all through the ONE verbed skill
// write path the manual UI + MCP share). list(of: skills) / get_skill ground it in the
// catalogue; search_memex / get_doc give it the broad Memex-wide awareness every
// in-app agent has (std-38). It never reaches the doc / decision / task / standard
// mutation surface — for anything outside skill authoring it hands off
// (render_handoff, a UI tool always included). No new tool is introduced: all five
// already exist on the in-app surface.
const SKILLS_SERVER_TOOLS = operationSet([
  "list:skills",
  "get_skill:get",
  "skill:create",
  "skill:edit",
  "skill:delete",
  "skill:restore",
  "search_memex:search",
  "get_doc:get",
]);

// spec-643 (dec-3, std-38 cl-3): the ONBOARDING agent's server surface. It reads a Spec the
// person is being walked through (get_doc, search_memex) and answers a decision the person settles in the
// conversation (decision:resolve, proposed through render_confirmation first). Everything
// else it shows goes through host-page tools: the onboarding_state host read and the
// action-panel render tools (mindset/onboarding-panel-tools.ts). Inviting a teammate is the
// person's own action in the browser's invite dialog, which the panel opens — there is no
// invite tool to allow. Any other tool is refused at /execute.
const ONBOARDING_SERVER_TOOLS = operationSet([
  // std-38 cl-2: every in-app agent keeps Memex-wide grounding.
  "search_memex:search",
  "get_doc:get",
  "decision:resolve",
]);

// spec-389 t-3 (dec-2): the in-app agent modes. `spec` is the doc/Spec agent —
// the UNRESTRICTED surface, governed by phase + reviewer gates rather than a mode
// subset. Every other mode is scoped to a narrow server-tool subset below.
// spec-300 t-15 (dec-23): `skills` is the fifth scoped mode — the dedicated skills
// authoring / curation agent that lives on the Skills page.
export type AgentMode =
  | "spec"
  // spec-585 t-3: the New Spec agent. Before spec-585 the creation path ran with NO
  // mode at /tools/execute and was pinned only by its tool DEFINITIONS; a Mindset
  // page tool is model-callable by name, so the surface is now pinned at execution.
  | "creation"
  | "drift"
  | "scaffold"
  | "standards"
  | "issues"
  | "skills"
  // spec-643: the Getting Started B agent. It reads where the person is, answers a
  // decision behind render_confirmation, and draws shared UI into its page's action panel.
  | "onboarding";

// spec-389 t-3 (dec-2): ONE server-owned mode → allow-list map, generalising the
// per-mode booleans (DRIFT_/SCAFFOLD_SERVER_TOOLS) into a single auditable place.
// `spec` has no entry — it is the unrestricted surface (null below). Awareness is
// broad (every mode keeps search_memex/get_doc); authority is narrow (each mode
// writes only within its function). This is the source both getToolDefinitions
// (the definition filter) and /tools/execute (the authoritative gate) consult.
const MODE_TOOLS: Record<Exclude<AgentMode, "spec" | "creation">, ReadonlySet<string>> = {
  drift: DRIFT_SERVER_TOOLS,
  scaffold: SCAFFOLD_SERVER_TOOLS,
  standards: STANDARDS_SERVER_TOOLS,
  issues: ISSUES_SERVER_TOOLS,
  skills: SKILLS_SERVER_TOOLS,
  onboarding: ONBOARDING_SERVER_TOOLS,
};

/** All tool definitions for the Anthropic API. Last tool has cache_control.
 *  spec-126 dec-3: when `opts.reviewer` is set, blocked mutations are dropped so
 *  the model never sees them (definition filter); the /tools/execute route also
 *  gates execution as the authoritative server-side enforcement.
 *  spec-143 t-4 (dec-6): when `opts.mode === 'drift'` the server-tool surface is
 *  narrowed to the focused drift subset (DRIFT_SERVER_TOOLS); the UI tools —
 *  including render_confirmation, the mutation gate — are always included. */
export function getToolDefinitions(opts?: {
  reviewer?: boolean;
  mode?: AgentMode;
}): Tool[] {
  // spec-389 t-3 (dec-2): the scoped modes filter to their MODE_TOOLS subset;
  // `spec` (and an absent mode) is the unrestricted surface.
  if (opts?.mode === "creation") return getCreationToolDefinitions();
  const modeSet =
    opts?.mode && opts.mode !== "spec" ? MODE_TOOLS[opts.mode] : null;
  const serverTools = toolSpecs
    .filter((s) => isToolAvailableInApp(s.name))
    .filter((s) => (modeSet ? anyOperationAllowed(modeSet, s.name) : true))
    .filter((s) => !opts?.reviewer || isToolVisibleToReviewer(s.name))
    .map(buildToolFromSpec);
  const allTools = [...serverTools, ...uiTools];
  // Cache breakpoint 1: tool definitions (1h TTL).
  const last = allTools[allTools.length - 1];
  (last as Tool & { cache_control?: { type: string } }).cache_control = { type: "ephemeral" };
  return allTools;
}

/** spec-389 t-3 (dec-2): is `name` allowed to execute in `mode`? The single
 *  server-side gate predicate /tools/execute consults — `spec` (and an absent
 *  mode) is the unrestricted surface (governed by the write-capability and
 *  reviewer-role gates instead); every scoped mode is pinned to its MODE_TOOLS
 *  subset, so a scoped-mode call can't reach beyond its function. The scoped
 *  modes are memex-scoped via their input (not doc-scoped), so they run with
 *  docId null. UI tools never execute server-side, so they aren't listed here.
 *  Generalises the per-mode isDriftModeTool / isScaffoldModeTool checks. */
export function isToolAllowedInMode(
  mode: AgentMode | undefined,
  name: string,
): boolean {
  if (!mode || mode === "spec") return true;
  if (mode === "creation") return creationServerToolNames().has(name);
  return anyOperationAllowed(MODE_TOOLS[mode], name);
}

/** spec-511 t-8 (dec-6, ac-16): may this CALL run in `mode`? The authoritative
 *  /tools/execute gate. MODE_TOOLS lists (tool, verb) operations, so a verb
 *  outside the mode's function is refused even when another verb on the same
 *  tool is allowed. */
export function isOperationAllowedInMode(
  mode: AgentMode | undefined,
  name: string,
  input: Readonly<Record<string, unknown>>,
): boolean {
  if (!mode || mode === "spec") return true;
  // creationServerToolNames() already requires EVERY verb of a tool to be
  // specify-phase (spec-511 t-8), so tool-level membership is operation-level here —
  // minus the verbs spec-589 keeps off the creation surface (pause / unpause / proceed).
  if (mode === "creation") return creationServerToolNames().has(name) && isOperationAllowedInCreation(name, input);
  return operationAllowed(MODE_TOOLS[mode], name, input);
}

/** spec-143 t-4 (dec-6): is `name` part of the drift agent's allowed surface?
 *  Retained as a thin wrapper over the generalised MODE_TOOLS gate (spec-389
 *  t-3) for existing callers/tests. */
export function isDriftModeTool(name: string): boolean {
  return isToolAllowedInMode("drift", name);
}

/** spec-360 t-1 (dec-1): is `name` part of the scaffold assistant's allowed
 *  surface? Retained as a thin wrapper over the generalised MODE_TOOLS gate
 *  (spec-389 t-3) for existing callers/tests. */
export function isScaffoldModeTool(name: string): boolean {
  return isToolAllowedInMode("scaffold", name);
}

// spec-230 t-1 (ac-7): read tools the creation agent needs for orientation —
// search_memex (b-34 D-7: spot overlap before authoring a new Spec) and get_doc
// (read a related Spec / Standard body the Overview should honour). These are
// manifest `group: 'read'`, so they're added to the spec-authoring surface
// explicitly rather than via the planning/specify predicate below.
const CREATION_READ_TOOLS = toolNameSet(["search_memex", "get_doc"]);

// spec-590 (dec-7, ac-20): tools that no in-app agent is offered or may run,
// whatever its mode — MCP keeps them. `milestone` is a planning tool (its group
// says so, for the Init Prompt's heading), yet spec-590 adds no in-app agent
// surface for milestones. spec-590 applied this to the creation surface only;
// spec-603 t-1 (spec-590 issue-12) extends it to every in-app definition and to
// /llm/tools/execute. Pinned in tools.creation-surface.spec-590.test.ts and
// tools.in-app-surface.spec-603.test.ts.
const IN_APP_EXCLUDED_TOOLS = toolNameSet(["milestone"]);

/** spec-603 t-1: may an in-app agent run this tool at all? False for a tool in
 *  IN_APP_EXCLUDED_TOOLS, on every path (bound Spec agent, scoped modes, creation).
 *  /llm/tools/execute consults it so a hand-crafted call cannot run what the
 *  definitions never offer. */
export function isToolAvailableInApp(name: string): boolean {
  return !IN_APP_EXCLUDED_TOOLS.has(name);
}

// spec-589 t-3 (review MEDIUM-1): single VERBS kept off the creation surface while
// the rest of their tool stays on it. The creation agent authors one new Spec;
// pausing an existing one, ending someone's pause or carrying on past it is not
// that job. Enforced twice: the definition's verb enum leaves them out (never
// offered), and /llm/tools/execute refuses them on the creation path (never run).
// The bound in-app Spec agent and MCP keep all three.
// Pinned in tools.creation-pause.spec-589.test.ts and operation-gates.spec-511.test.ts.
const CREATION_EXCLUDED_OPERATIONS = operationSet(["spec:pause", "spec:unpause", "spec:proceed"]);

/** spec-589 t-3: may the CREATION path run this call? False only for an operation
 *  in CREATION_EXCLUDED_OPERATIONS. This is the verb-level exclusion, not the whole
 *  creation surface: /llm/tools/execute cannot tell the creation agent from the
 *  doc-less /chat fallback (both send no docId and no mode), so it refuses only what
 *  neither may do. A call with no verb, or an undeclared one, is left to the handler. */
export function isOperationAllowedInCreation(name: string, input: Readonly<Record<string, unknown>>): boolean {
  return !operationAllowed(CREATION_EXCLUDED_OPERATIONS, name, input);
}

/** The tool's definition with its excluded verbs dropped from the verb enum, as a
 *  NEW object (the shared definition is left alone). Unchanged when none apply. */
function withoutCreationExcludedVerbs(tool: Tool): Tool {
  const verbArg = verbArgOf(tool.name);
  const properties = tool.input_schema.properties as Record<string, { enum?: unknown[] }> | undefined;
  const verbs = properties?.[verbArg]?.enum;
  if (!properties || !verbs) return tool;
  const kept = verbs.filter((v) => !CREATION_EXCLUDED_OPERATIONS.has(`${tool.name}:${String(v)}`));
  if (kept.length === verbs.length) return tool;
  return {
    ...tool,
    input_schema: {
      ...tool.input_schema,
      properties: { ...properties, [verbArg]: { ...properties[verbArg], enum: kept } },
    },
  };
}

/** spec-230 t-1 (ac-7): the set of server-tool NAMES the in-app creation path
 *  exposes, derived from the @memex/shared manifest (std-16) so it can never
 *  drift back to a hand-maintained list. Parity with the MCP coding agent's
 *  spec-authoring surface = every tool whose manifest `group` is 'planning'
 *  (sections / decisions / doc lifecycle) OR with a verb whose `homePhase` is 'specify'
 *  (decision + AC authoring — this pulls ac(verb: "create") / ac(verb: "update") / ac_delete /
 *  ac(verb: "link") out of the 'build' group), plus the read tools above.
 *  Build-phase task verbs (task create / update, task_delete — group
 *  'build', homePhase 'build') are correctly excluded: the creation agent
 *  authors a Spec's plan, it does not run the build. IN_APP_EXCLUDED_TOOLS
 *  names the tools kept off regardless of group (spec-590: `milestone`). */
function creationServerToolNames(): Set<string> {
  const names = new Set<string>();
  for (const entry of toolManifest) {
    if (!isToolAvailableInApp(entry.name)) continue;
    if (
      entry.group === "planning" ||
      // spec-511 t-8: EVERY verb, not any — the creation path runs with no mode
      // and no bound doc, so nothing else gates its execution. A fold that adds
      // an off-phase verb to a 'specify' tool drops it from this surface rather
      // than smuggling the verb in (pinned in operation-gates.spec-511.test.ts).
      Object.values(entry.verbs).every((verb) => verb.homePhase === "specify") ||
      CREATION_READ_TOOLS.has(entry.name)
    ) {
      names.add(entry.name);
    }
  }
  return names;
}

/** Tool definitions for the document creation phase. spec-230 t-1: widened from
 *  the old Overview-only 3-tool surface (create_doc + add_section + search_memex)
 *  to the full MCP spec-authoring surface so a substantial input fleshes out
 *  into a rich, multi-section Spec — body sections, decisions, AND acceptance
 *  criteria — matching what the same input produces through the Memex MCP. The
 *  set is single-sourced from the manifest (std-16); render_* UI tools (incl.
 *  the render_confirmation mutation gate) always ride along. */
export function getCreationToolDefinitions(): Tool[] {
  const allowed = creationServerToolNames();
  const serverTools = toolSpecs
    .filter((s) => allowed.has(s.name))
    .map(buildToolFromSpec)
    .map(withoutCreationExcludedVerbs);
  const allTools: Tool[] = [...serverTools, ...uiTools];
  const last = allTools[allTools.length - 1];
  (last as Tool & { cache_control?: { type: string } }).cache_control = { type: "ephemeral" };
  return allTools;
}

const UI_TOOLS = new Set([
  "render_action_buttons",
  "render_choices",
  "render_confirmation",
  "render_progress",
  "render_callout",
  "render_steps",
  // spec-389 t-2 (dec-4) / t-4 (dec-3): the shared render-tool family
  // (generalised off the _scaffold prefix) — navigate + verbatim quote +
  // copyable handoff, used by every in-app agent.
  "render_navigate",
  "render_quote",
  "render_handoff",
]);

/** Returns true if the tool should be forwarded to the frontend instead of executed server-side. */
export function isUiTool(name: string): boolean {
  return UI_TOOLS.has(name);
}

// ══════════════════════════════════════
// Agent ctx: bound-account, terse-output
// ══════════════════════════════════════

/**
 * Look up the account that owns a given entity. Mirrors the lookup logic in
 * `mcp/auth.ts:resolveMemexFromEntity` but skips the membership check
 * because the agent path has already authenticated the account upstream
 * (`requireMemexId(c)` in routes/llm.ts). The bound-account-equality
 * assertion is the defence-in-depth hop.
 */
async function lookupEntityMemex(kind: EntityKind, id: string): Promise<string | undefined> {
  switch (kind) {
    case "doc": {
      const row = await db.query.documents.findFirst({
        where: eq(documents.id, id),
        columns: { memexId: true },
      });
      return row?.memexId;
    }
    case "section": {
      const row = await db
        .select({ memexId: documents.memexId })
        .from(docSections)
        .innerJoin(documents, eq(docSections.docId, documents.id))
        .where(eq(docSections.id, id))
        .limit(1);
      return row[0]?.memexId;
    }
    case "decision": {
      const row = await db.query.decisions.findFirst({
        where: eq(decisions.id, id),
        columns: { memexId: true },
      });
      return row?.memexId;
    }
    case "task": {
      const row = await db.query.tasks.findFirst({
        where: eq(tasks.id, id),
        columns: { memexId: true },
      });
      return row?.memexId;
    }
    case "comment": {
      const row = await db.query.docComments.findFirst({
        where: eq(docComments.id, id),
        columns: { memexId: true },
      });
      return row?.memexId;
    }
  }
}

function buildAgentCtx(
  memexId: string,
  userId: string,
  toolName: string,
  currentDocId?: string,
  userName?: string,
  verbose = false,
): ToolCtx {
  return {
    userId,
    userName,
    // spec-156 ac-19: this is the React in-app agent surface. Threaded into
    // any handler that derives a mutate() channel from ctx (spec(verb: update)'s tag
    // writes) so Pulse attributes agent-driven activity correctly.
    channel: "in_app_agent",
    // spec-510 t-10 (ac-22): this surface's cadence key. `sessionId` above is
    // deliberately still unset — it is the MCP dispatch layer's id and this is
    // not that surface. The thread identity here is the conversation, resolved
    // LAZILY: it is a DB read, and most in-app tool calls never reach a Spec
    // footer. Undefined for an unbound chat or before the conversation row
    // exists (the first call of every conversation), which the seat reads as
    // "emit guidance in full".
    // MEMOISED (spec-510 t-13): the key is resolved twice per response — at the
    // seat to decide suppression, at the choke point to record what the response
    // cost — and on this surface resolving means a database read.
    cadenceKey: memoisedCadenceKey(() => conversationCadenceKey(currentDocId, userId)),
    // Validates the resolved entity actually belongs to the bound memex.
    // Throws NotFoundError on a miss or a cross-tenant reference — looks
    // identical to the entity not existing, which is the right answer for
    // a UUID the user doesn't own.
    resolveMemexFromEntity: async (kind, id) => {
      const owned = await lookupEntityMemex(kind, id);
      if (!owned) {
        throw new NotFoundError(`${kind} ${id} not found.`);
      }
      if (owned !== memexId) {
        throw new NotFoundError(`${kind} ${id} not found.`);
      }
      return memexId;
    },
    // The agent loop is already memex-scoped via the route — ignore any
    // `memex` arg the LLM happens to pass and use the bound memex.
    resolveMemex: async () => memexId,
    // spec-300 dec-25: the in-app agent is single-tenant, so its cross-Memex
    // skills union is degenerate — exactly the one Memex the chat is scoped to.
    // Filtering the caller's memberships to the bound memex resolves its ns/mx
    // ref + display name from the same authoritative source the MCP surface uses.
    listAccessibleMemexes: async () =>
      (await listMemberships(userId))
        .filter((m) => m.memexId === memexId)
        .map((m) => ({
          memexId: m.memexId,
          ref: `${m.slug}/${m.memexSlug}`,
          memexName: m.memexName,
        })),
    // b-36 T-6: resolve a canonical ref and verify it lives inside the
    // bound memex. The agent loop has already authenticated the user; this
    // check is defence-in-depth against the LLM passing a ref to another
    // tenant's content.
    resolveRef: (ref: string) => resolveRefForAgent(ref, memexId),
    // spec-585: the Mindset agents get no document injected into their prompt, so
    // they read it with get_doc({ verbose: true }) as an MCP client does. Both the
    // flag and the URL the verbose shape renders now match the MCP surface
    // (mcp/tools.ts); before, the flag was dropped and every Spec read came back
    // as the header line and the footer.
    workspaceUrl: async (id: string) => {
      const slugs = await memexSlugsById(id);
      return slugs ? buildTenantUrl(slugs) : "";
    },
    verbose,
    // Bound by the in-app chat route when the conversation is anchored to a
    // specific doc; undefined during the creation phase. Used by
    // `search_memex` to exclude self-hits by default.
    currentDocId,
    // b-68 t-8 / ac-29: thread the dispatching tool name + lazy Org-block
    // fetcher into the ctx so the spec phase footer (composed by
    // `toNudge` inside `formatBriefGuidance`) picks up per-tool Org
    // additions and merges them with base `BASE_SCAFFOLD` blocks. Identical
    // wiring lives on the MCP surface (`mcp/tools.ts`) — both produce the
    // same nudge text for the same (tool, phase) pair.
    toolName,
    getOrgBlocksForNudge: buildNudgeOrgBlocksGetter(() => memexId),
  };
}

// The bound Memex's `<namespace>/<memex>` path (lowercase, as parseRef yields).
async function boundMemexPath(memexId: string): Promise<string | null> {
  const [row] = await db
    .select({ ns: namespaces.slug, mx: memexes.slug })
    .from(memexes)
    .innerJoin(namespaces, eq(memexes.namespaceId, namespaces.id))
    .where(eq(memexes.id, memexId))
    .limit(1);
  return row ? `${row.ns}/${row.mx}`.toLowerCase() : null;
}

async function resolveRefForAgent(
  ref: string,
  boundMemexId: string,
): Promise<ResolvedRef> {
  const parsed = parseRef(ref);
  if (!parsed.ok) {
    throw new ValidationError(`Invalid ref "${ref}": ${parsed.reason}`);
  }
  // spec-596 t-6 (std-7): the resolver takes no caller identity, so its not-found
  // reason and redirect targets describe OTHER Memexes too. Outside the bound
  // Memex every answer is the same not-found; only a redirect INTO the bound
  // Memex (its own rename) is told.
  const bound = await boundMemexPath(boundMemexId);
  const inBound = (ns: string, mx: string) => `${ns}/${mx}` === bound;
  const outside = new NotFoundError(`Ref "${ref}" not found.`);
  const result = await resolveCanonicalRef(parsed.ref);
  if ("redirected" in result) {
    const target = parseRef(result.newRef);
    if (!target.ok || !inBound(target.ref.namespace, target.ref.memex)) throw outside;
    throw new ValidationError(
      `Ref redirected: "${ref}" now lives at "${result.newRef}". Retry with the new ref.`,
    );
  }
  if (!inBound(parsed.ref.namespace, parsed.ref.memex)) throw outside;
  if ("notFound" in result) {
    throw new NotFoundError(`Ref "${ref}" not found (${result.reason})`);
  }
  // The archived-doc stub is rendered LAST, below every authorization guard — see
  // the ordering note before the `archivedDoc` branch. Both the tenancy and demo
  // guards must therefore be able to inspect the doc for an archived result too,
  // which carries its row directly instead of a ResolvedEntity.
  const guardDoc = "archivedDoc" in result
    ? result.doc
    : "doc" in result.entity
      ? result.entity.doc
      : result.entity.row;
  if (guardDoc.memexId !== boundMemexId) {
    throw new NotFoundError(`Ref "${ref}" not found.`);
  }
  // spec-178 t-11 / dec-11 (ac-38): the in-app agents (the server Anthropic-SDK
  // agent per std-11, AND the React/LangGraph agent — which executes every
  // server tool through this same resolver via /tools/execute → executeServerTool)
  // must not read or act on a handhold demo spec. All doc-targeting agent tools
  // resolve their ref here, so a single not-found guard makes a demo spec inert to
  // the whole agent surface. The bound current-doc context path (buildDocumentContext
  // → getDoc) is intentionally untouched: that's the doc the user explicitly opened,
  // analogous to the board's getDoc, and is out of scope for this exclusion.
  if (guardDoc.isDemo) {
    throw new NotFoundError(`Ref "${ref}" not found.`);
  }
  // spec-521 dec-2 (ac-1, ac-2, ac-3) — the DOC ref of an archived document. Serve
  // the stub, never the content. Inherited from the canonical resolver rather than
  // guarded here (dec-1), so this branch is response-rendering only: the decision
  // that an archived doc is off-limits was already made upstream, for both surfaces
  // at once. A doc-level WRITE lands here too and gets the same sentence, which is
  // the correct answer — it names the Spec as archived so the agent stops instead of
  // retrying (§5.3).
  //
  // ORDERING IS LOAD-BEARING: this sits BELOW the bound-memex check above, and must
  // stay there. `resolveCanonicalRef` resolves purely from the caller-supplied ref
  // string (namespace slug + memex slug + handle, `services/resolver.ts`) and takes
  // no caller identity, so an agent bound to Memex A can name a doc in Memex B. The
  // stub emits real content — title, archiving actor, and the free-text reason — so
  // rendering it above the tenancy guard would leak another tenant's data to any
  // caller who can guess a slug and a sequential `spec-N` handle. An archived doc
  // outside the bound Memex must be plain not-found, exactly as a live one is.
  if ("archivedDoc" in result) {
    throw new ArchivedDocError(formatArchivedDocStub(result.doc, ref), undefined, archivedDocIdentity(result.doc));
  }
  return {
    entity: result.entity,
    memexId: guardDoc.memexId,
    doc: guardDoc,
    slugs: { namespace: parsed.ref.namespace, memex: parsed.ref.memex },
  };
}

// ══════════════════════════════════════
// Pulse (b-60 t-6): read/call activity derivation
// ══════════════════════════════════════
//
// The pure `deriveActivity` mapping now lives in `agent/derive-activity.ts` so
// the MCP handler wrap (`mcp/tools.ts`, spec-156 ac-15) shares the exact same
// tool→activity mapping. The only per-surface difference is the emitted event
// `channel` (`in_app_agent` here, `mcp` there).
//
// `currentDocId` is the bound doc UUID (event `docId` for doc-scoped reads).

/** Execute a server-side tool and return a formatted result string.
 *  `currentDocId` is the doc the in-app chat is bound to (optional); it's
 *  threaded into the ctx so tools like `search_memex` can default-exclude
 *  the agent's own document from results. */
export async function executeServerTool(
  memexId: string,
  name: string,
  rawInput: Record<string, unknown>,
  userId: string,
  currentDocId?: string,
  userName?: string,
): Promise<string> {
  const spec = toolSpecs.find((s) => s.name === name);
  if (!spec) throw new Error(`Unknown server tool: ${name}`);
  // spec-511 issue-5: validate against the tool's own schema before the handler
  // runs, the check MCP's SDK makes before dispatch. Loose, as MCP registers it
  // (spec-499 dec-1), and the handler gets the PARSED input so zod defaults
  // apply on both surfaces alike.
  const parsed = await z.looseObject(spec.schema).safeParseAsync(rawInput);
  if (!parsed.success) {
    throw new ValidationError(`Invalid arguments for tool ${name}: ${z.prettifyError(parsed.error)}`);
  }
  const input: Record<string, unknown> = parsed.data;
  const ctx = buildAgentCtx(memexId, userId, name, currentDocId, userName, input.verbose === true);

  // Pulse (b-60 t-6): emit a read/call activity for non-mutating tools. Fully
  // advisory — deriveActivity is pure and emitInAppAgentActivity never throws
  // or blocks (it detaches the conversation-id lookup + bus emit). Wrapped in a
  // try so a derivation bug can never break a tool turn.
  try {
    const activity = deriveActivity(spec, name, input);
    if (activity) {
      const docScoped = activity.docScoped !== false;
      emitInAppAgentActivity({
        memexId,
        docId: docScoped ? currentDocId : undefined,
        userId,
        action: activity.action,
        entity: activity.entity,
        narrative: activity.narrative,
        payload: activity.payload,
      });
    }
  } catch {
    // No-op — emission must never affect the agent turn.
  }

  // spec-189: handler execution goes through the channel-neutral traffic
  // seam — after a SUCCESSFUL call, the Spec the call resolved to may
  // auto-advance phase and auto-assign the caller (see
  // services/spec-traffic.ts). Identical wiring on the MCP surface
  // (mcp/tools.ts) per dec-5; ctx.channel ('in_app_agent' here) is what
  // distinguishes the surfaces.
  return runToolWithSpecTraffic(spec, input, ctx);
}

// Avoid unused-import warning — `and` is kept around because the lookup
// helpers may grow into compound where-clauses; keeping the import close
// to where it'd be used.
void and;
