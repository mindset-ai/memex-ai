// spec-585 t-4: the Memex server calls the Mindset agent host makes. Every call is
// tenant-scoped (std-2) and carries the user's own Memex session — the browser never
// holds the Mindset org key, and the session credential is never stored.
import { fetchWithRetry } from '../api/client';
import { fetchOnce, tenantBase } from '../api/http';
import type { MindsetAgentMode, OnboardingFacts, OnboardingStep } from '@memex/shared';

export interface MindsetUiConfig {
  status: 'on' | 'off';
  /** The Mindset host to load the SDK from (absent when off, or under the e2e fake). */
  host?: string;
  /** The e2e double: load the in-repo fake element, never the real bundle. */
  fake?: boolean;
  engines: Record<MindsetAgentMode, 'mindset' | 'legacy'>;
}

export interface AgentToolDefinition {
  /** Answered by the page through GET /read, never /execute (server mindset/host-reads.ts). */
  hostRead?: boolean;
  /** spec-643: drawn by the page into its action panel (server mindset/onboarding-panel-tools.ts). */
  panel?: boolean;
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

function base(override?: string): string {
  const b = override ?? tenantBase();
  if (!b) throw new Error('No Memex in the current URL');
  return b;
}

async function json<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `Request failed: ${res.status}`);
  return body;
}

export async function fetchMindsetConfig(tenant?: string): Promise<MindsetUiConfig> {
  return json(await fetchWithRetry(`${base(tenant)}/mindset/config`));
}

/** The agent-session body, unchanged — handed straight to `getSession`. A bare
 *  fetch, not fetchWithRetry: an agents-off 503 must surface at once, not after
 *  two retries. */
export async function fetchAgentSession(handle: string, tenant?: string): Promise<unknown> {
  const res = await fetchOnce(`${base(tenant)}/mindset/session?agent=${encodeURIComponent(handle)}`, {
    cache: 'no-store',
  });
  return json(res);
}

export async function fetchToolDefinitions(
  mode: MindsetAgentMode,
  opts: { reviewer?: boolean; tenant?: string } = {},
): Promise<AgentToolDefinition[]> {
  const q = new URLSearchParams({ mode, reviewer: String(opts.reviewer === true) });
  const body = await json<{ tools: AgentToolDefinition[] }>(
    await fetchWithRetry(`${base(opts.tenant)}/agent-tools/definitions?${q}`),
  );
  return body.tools;
}

export async function fetchAgentContext(
  mode: MindsetAgentMode,
  opts: { docId?: string | null; tenant?: string } = {},
): Promise<Record<string, string>> {
  const q = new URLSearchParams({ mode });
  if (opts.docId) q.set('docId', opts.docId);
  const body = await json<{ context: Record<string, string> }>(
    await fetchWithRetry(`${base(opts.tenant)}/agent-tools/context?${q}`),
  );
  return body.context;
}

/** Run one Memex tool call as the signed-in user. Every gate is re-derived on the
 *  server (dec-3); a refusal comes back as text the agent can read and adjust to. */
export async function executeAgentTool(
  mode: MindsetAgentMode,
  toolName: string,
  input: Record<string, unknown>,
  opts: { docId?: string | null; tenant?: string } = {},
): Promise<string> {
  const res = await fetchWithRetry(`${base(opts.tenant)}/agent-tools/execute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode, toolName, input, ...(opts.docId ? { docId: opts.docId } : {}) }),
  });
  const body = (await res.json().catch(() => ({}))) as { result?: string; error?: string };
  if (!res.ok) return `Error: ${body.error ?? `tool call failed (${res.status})`}`;
  return body.result ?? '';
}

/** A Memex-wide read the agent calls as a host-page tool (server mindset/host-reads.ts):
 *  the scaffold, the list of Standards, the open Issues. */
export async function hostRead(
  mode: MindsetAgentMode,
  tool: string,
  section: string | undefined,
  opts: { tenant?: string } = {},
): Promise<string> {
  const q = new URLSearchParams({ mode, tool, ...(section ? { section } : {}) });
  const res = await fetchWithRetry(`${base(opts.tenant)}/agent-tools/read?${q}`);
  const body = (await res.json().catch(() => ({}))) as { result?: string; error?: string };
  if (!res.ok) return `Error: ${body.error ?? `${tool} failed (${res.status})`}`;
  return body.result ?? '';
}

// ── The resume pointer (spec-585 t-5, dec-5) ─────────────────────────────────
// The signed-in user's own (agent, subject) → Mindset conversation id. Failures are
// swallowed by the host: losing a pointer costs a fresh thread, never the agent.

export async function fetchConversationPointer(handle: string, subject: string, tenant?: string): Promise<string | null> {
  const q = new URLSearchParams({ agent: handle, subject });
  const body = await json<{ conversationId: string | null }>(await fetchOnce(`${base(tenant)}/mindset/conversation?${q}`));
  return body.conversationId;
}

export async function saveConversationPointer(handle: string, subject: string, conversationId: string, tenant?: string): Promise<void> {
  await json(
    await fetchOnce(`${base(tenant)}/mindset/conversation`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent: handle, subject, conversationId }),
    }),
  );
}

export async function clearConversationPointer(handle: string, subject: string, tenant?: string): Promise<void> {
  const q = new URLSearchParams({ agent: handle, subject });
  await json(await fetchOnce(`${base(tenant)}/mindset/conversation?${q}`, { method: 'DELETE' }));
}

// ── Getting Started B (spec-643) ─────────────────────────────────────────────

/** A decision waiting on the person, as the action panel shows it. */
export interface WaitingDecision {
  ref: string;
  specRef: string;
  title: string;
  options: string[];
}

export interface OnboardingStateResponse {
  facts: OnboardingFacts;
  step: OnboardingStep;
  decisions: WaitingDecision[];
}

/** The next-step resolver's answer for the signed-in person in this Memex: the same answer
 *  the onboarding agent reads through its onboarding_state host read. */
export async function fetchOnboardingState(tenant?: string): Promise<OnboardingStateResponse> {
  return json(await fetchOnce(`${base(tenant)}/agent-tools/onboarding-state`, { cache: 'no-store' }));
}
