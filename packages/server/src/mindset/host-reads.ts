// spec-585: Memex-wide reads a scoped Mindset agent calls as host-page tools.
//
// The legacy engine injected each scoped agent's world into its system prompt on every
// turn: the scaffold grounding, the list of Standards, the open Issues. A Mindset agent
// gets per-turn facts only as situational awareness, which Mindset caps at 10,000
// characters of JSON — and when a map is over, the element refuses ALL of it, so the
// agent starts knowing nothing, not even its Memex. On prod's own Memex the Standards
// list was 9.8k and the open Issues 45k (2026-11-19, rolled back to legacy). A list
// grows with the Memex; it cannot ride a capped channel. So each is a read the agent
// calls when it needs it, answered here, fresh, as the signed-in user's Memex.
//
// Each read belongs to ONE mode: the definitions route offers it only there, and the
// read route refuses it for any other.
import { listStandards } from "../services/standards.js";
import { listMemexIssues } from "../services/issues-list.js";
import { readScaffold } from "./scaffold-read.js";
import { formatOnboardingState, readOnboardingState } from "./onboarding-state.js";
import type { AgentContextMode } from "./agent-context.js";

interface HostRead {
  mode: AgentContextMode;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown> };
  run(args: { memexId: string; memex: string; userId: string; section?: string }): Promise<string>;
}

export const HOST_READS: Readonly<Record<string, HostRead>> = {
  read_scaffold: {
    mode: "scaffold",
    description:
      "Read the scaffold — the guidance every agent in this Memex receives, as it composes now. With no `section`: the overview (target grammar, composition rules), the list of sections, and the org's current additions with the ids propose_scaffold_change takes to edit, disable or delete one. With `section` (a word from a section title, e.g. 'build', 'tool', 'gate', 'buttons'): that section's composed text in full. Read it before explaining what an agent reads, and quote it rather than paraphrasing from memory.",
    inputSchema: {
      type: "object",
      properties: {
        section: { type: "string", description: "A word from a section title; omit for the overview and the org's additions." },
      },
    },
    run: ({ memexId, section }) => readScaffold(memexId, section),
  },
  all_standards: {
    mode: "standards",
    description:
      "List every Standard in this Memex: handle, title, section count, open drift and the ref get_doc takes. Call it to answer what Standards exist, how many, or which one covers a topic by title — search_memex finds rules by topic and never lists them all. The list omits rule text: read a Standard with get_doc.",
    inputSchema: { type: "object", properties: {} },
    run: async ({ memexId, memex }) => formatStandards(memex, await listStandards(memexId)),
  },
  all_open_issues: {
    mode: "issues",
    description:
      "List every open Issue in this Memex, grouped by Spec with each Spec's phase, each Issue with the ref the issue verbs take. Call it to answer what is open, how many, or where — list(of: 'issues') takes ONE Spec's ref and search_issues finds by text, so neither gives the whole Memex. Read an Issue in full with get (view 'content') before changing it.",
    inputSchema: { type: "object", properties: {} },
    run: async ({ memexId, memex }) => formatOpenIssues(memex, await listMemexIssues(memexId, { scope: "all" })),
  },
  // spec-643: the one next-step resolver's answer for the signed-in person in this Memex.
  // A list that grows with their specs, so it is a read, never situational awareness.
  onboarding_state: {
    mode: "onboarding",
    description:
      "Read where the signed-in person is in getting started in this Memex and what they should do next: the stage, the next actions (most pressing first) with the install route, prompt button ids or spec and decision refs each one points at, and the facts behind them (connected, first result, their specs with phase, open decisions, ACs passing, QA report). Call it at the start of every turn and whenever the page tells you something changed. Relay the first action in your own words and show what it points at with the render tools; never invent a step it does not list.",
    inputSchema: { type: "object", properties: {} },
    run: async ({ memexId, memex, userId }) => formatOnboardingState(await readOnboardingState({ memexId, memex, userId })),
  },
};

/** The host reads a mode may call, as the definitions route serves them. `hostRead`
 *  tells the page to answer the call through GET /read, never /execute. */
export function hostReadDefinitions(mode: AgentContextMode) {
  return Object.entries(HOST_READS)
    .filter(([, r]) => r.mode === mode)
    .map(([name, r]) => ({ name, description: r.description, inputSchema: r.inputSchema, hostRead: true as const }));
}

/** Every open Issue, grouped by Spec, each with the full ref the issue verbs take. */
function formatOpenIssues(memex: string, rows: Awaited<ReturnType<typeof listMemexIssues>>): string {
  if (rows.length === 0) return "none — there are no open Issues in this Memex.";
  const bySpec = new Map<string, { title: string; phase: string; lines: string[] }>();
  for (const r of rows) {
    const g = bySpec.get(r.spec.handle) ?? { title: r.spec.title, phase: r.spec.status, lines: [] };
    g.lines.push(`- ${memex}/specs/${r.spec.handle}/issues/issue-${r.seq} [${r.type}] ${r.title}`);
    bySpec.set(r.spec.handle, g);
  }
  const head = `${rows.length} open across ${bySpec.size} Spec${bySpec.size === 1 ? "" : "s"}:`;
  const groups = [...bySpec].map(([handle, g]) => `${handle} "${g.title}" (${g.phase})\n${g.lines.join("\n")}`);
  return [head, ...groups].join("\n");
}

/** Every Standard, one line each, with the ref get_doc takes. */
function formatStandards(memex: string, rows: Awaited<ReturnType<typeof listStandards>>): string {
  if (rows.length === 0)
    return "none — this Memex has no Standards yet. Offer to start one from a rule the user describes; a from-scratch corpus (a review of the codebase) needs the coding agent — hand that off.";
  const lines = rows.map((s) => {
    const drift = s.driftCount > 0 ? `, ${s.driftCount} open drift` : "";
    return `- ${s.handle} "${s.title}" (${s.sectionCount} section${s.sectionCount === 1 ? "" : "s"}${drift}) · ref: ${memex}/standards/${s.handle}`;
  });
  return [`${rows.length} Standard${rows.length === 1 ? "" : "s"}:`, ...lines].join("\n");
}
