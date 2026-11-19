// spec-585 (dec-4, std-11 cl-8): the per-turn context a Mindset agent receives as
// SITUATIONAL AWARENESS — derived server-side from the authenticated user, never
// trusted from the client.
//
// The legacy engine assembled these facts into its system prompt on every turn
// (system-prompt.ts / routes/llm.ts). A Mindset agent's prompt is static per
// published version, so the facts travel instead as `{ key: value }` strings the
// host page sets on the element. Document BODIES are deliberately absent: the agent
// pulls them with get_doc (std-11 cl-8). Values are context, not authority — every
// gate is still re-derived at /agent-tools/execute.
import type { OpeningTier } from "@memex/shared";
import { canWriteMemex } from "../mcp/auth.js";
import { resolveBoundDoc, resolveRole } from "../services/doc-members.js";
import { resolveIntegrationState } from "../agent/integration-state.js";
import { hasEverUsedMcp } from "../services/mcp-connection.js";
import { getPhaseHighWaterMark, type PhaseWatermark } from "../services/phase-watermark.js";
import { vocabForMemex } from "../services/facet-vocab.js";
import { listMemexIssues } from "../services/issues-list.js";
import { listStandards } from "../services/standards.js";

// spec-482 (t-5) — the signal→tier mapping (pure LOGIC; the tier PROSE lives in the
// agent definition). Gated by mcpConnected FIRST, then the phaseWatermark ordinal.
// Each tier teaches at most ONE phase past the user's high-water mark, so a phase
// already exited is never re-taught.
export function selectOpeningTier(mcpConnected: boolean, watermark: PhaseWatermark): OpeningTier {
  if (!mcpConnected) return "mcp_disconnected";
  switch (watermark) {
    case "none":
      return "teach_build";
    case "specify_build":
      return "teach_verify";
    case "build_verify":
      return "teach_done";
    case "verify_done":
      return "experienced";
  }
}

// spec-482 (dec-10) — the REAL, env-specific connect values for the disconnected
// opening tier, derived host-aware. `APP_BASE_URL` is the public host Cloud Run
// injects per env. The bare `npx -y memex-ai install` is prod; any other host passes
// `--api-base`. The Spec URL is `${base}/${docRef}` — the canonical ref IS the path
// (std-2 / std-10). The agent copies these verbatim, never paraphrases them.
export function deriveConnectMcp(docRef: string): { installCommand: string; mcpUrl: string; specUrl: string } {
  const base = process.env.APP_BASE_URL ?? "https://int.memex.ai";
  const apiBaseFlag = base === "https://memex.ai" ? "" : ` --api-base ${base}`;
  return {
    installCommand: `npx -y memex-ai install${apiBaseFlag}`,
    mcpUrl: `${base}/mcp`,
    specUrl: `${base}/${docRef}`,
  };
}

export type AgentContextMode = "spec" | "creation" | "drift" | "scaffold" | "standards" | "issues" | "skills";

/** The situational awareness for one agent, one user, one Memex (and, for the Spec
 *  agent, one bound Spec). Returns null when the bound Spec is not in this Memex. */
export async function buildAgentContext(opts: {
  memexId: string;
  /** `<namespace>/<memex>` as the user addresses it. */
  memex: string;
  userId: string;
  mode: AgentContextMode;
  docId?: string;
}): Promise<Record<string, string> | null> {
  const { memexId, memex, userId, mode, docId } = opts;
  const out: Record<string, string> = { memex };

  // Each lookup fails open to its least-privileged / least-experienced default, as
  // the legacy route did, so one hiccup never blanks the agent.
  const [canWrite, integrations] = await Promise.all([
    canWriteMemex(userId, memexId).catch(() => false),
    resolveIntegrationState(memexId, userId).catch(() => null),
  ]);
  out.readOnly = String(!canWrite);

  if (integrations) {
    out.slack = integrations.slackConnected ? "connected — notify(destination: slack) is ready" : "not connected — notify(destination: slack) will fail";
    out.discord = integrations.discordAmbiguous
      ? "configured in several orgs — notify(destination: discord) needs the memex parameter"
      : integrations.discordConnected
        ? `connected${integrations.discordChannelName ? ` (#${integrations.discordChannelName})` : ""} — notify(destination: discord) is ready`
        : "not connected — notify(destination: discord) will fail";
  }

  if (mode === "spec" && docId) {
    const bound = await resolveBoundDoc(memexId, docId);
    if (!bound) return null;
    const specRef = `${memex}/specs/${bound.handle}`;
    out.specRef = specRef;
    out.phase = bound.status;
    const [role, mcpConnected, watermark] = await Promise.all([
      resolveRole(memexId, docId, userId).catch(() => "reviewer" as const),
      hasEverUsedMcp(userId).catch(() => false),
      getPhaseHighWaterMark(userId).catch(() => "none" as const),
    ]);
    out.reviewer = String(role === "reviewer");
    out.mcpConnected = String(mcpConnected);
    out.openingTier = selectOpeningTier(mcpConnected, watermark);
    if (!mcpConnected) {
      const connect = deriveConnectMcp(specRef);
      out.connectInstallCommand = connect.installCommand;
      out.mcpUrl = connect.mcpUrl;
      out.specUrl = connect.specUrl;
    }
  }

  if (mode === "spec" || mode === "creation") {
    // decision create hard-requires a complete facet ballot (spec-423 dec-5); the
    // creation surface has no `facets` tool, so the vocabulary rides context.
    const vocab = await vocabForMemex(memexId).catch(() => []);
    // Each key WITH its rubric, as the legacy facet-ballot block gave it: a bare key list
    // left the agent guessing what a terse or custom facet means, so ballots validated
    // but were wrong (spec-585 QA audit).
    if (vocab.length > 0) out.facetVocabulary = vocab.map((f) => `- ${f.key} — ${f.description}`).join("\n");
  }

  if (mode === "standards") {
    // The standards agent's world is the whole corpus, and its mode has no read that
    // lists it: search_memex finds rules by topic, so "tell me about the standards" found
    // nothing and the agent told a Memex with thirteen Standards it had none. The legacy
    // context listed every Standard on each turn (buildStandardsContext); this is that list.
    const rows = await listStandards(memexId).catch(() => null);
    if (rows) out.standards = formatStandards(memex, rows);
  }

  if (mode === "issues") {
    // The issues agent works across the whole Memex, and no read lists that: list(of:
    // 'issues') takes one Spec's ref. The legacy context carried this list on every turn
    // (buildIssuesContext); without it the agent walked Specs one at a time, missed some
    // and reported a wrong count. A snapshot from when the panel opened: the agent
    // re-reads an Issue by ref before changing it.
    const rows = await listMemexIssues(memexId, { scope: "all" }).catch(() => null);
    if (rows) out.openIssues = formatOpenIssues(memex, rows);
  }

  return out;
}

/** Every open Issue, grouped by Spec, each with the full ref the issue verbs take. */
function formatOpenIssues(
  memex: string,
  rows: Awaited<ReturnType<typeof listMemexIssues>>,
): string {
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
