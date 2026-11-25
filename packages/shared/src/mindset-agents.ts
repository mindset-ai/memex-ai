// spec-585 (dec-4, std-11): the ONE list of Memex's in-app Mindset agents.
//
// Every place that names an agent derives from this list: the sync's agent
// definitions (`packages/mindset-agents`), the server session route's allow-list,
// and the UI's mode → handle map. A handle here that the sync does not define, or a
// surface that mounts a handle not listed here, is a wiring bug the parity tests
// catch (ac-24).

/** The in-app agent modes. `spec` is the Spec page / Spec map agent; `creation`
 *  is the New Spec flow; the rest are the scoped agents of std-38. */
export type MindsetAgentMode =
  | 'spec'
  | 'creation'
  | 'drift'
  | 'scaffold'
  | 'standards'
  | 'issues'
  | 'skills'
  // spec-643: Getting Started B, the agent-first onboarding route.
  | 'onboarding';

export interface MindsetAgentEntry {
  readonly mode: MindsetAgentMode;
  /** The Mindset agent handle, unique within the org's Environment. */
  readonly handle: string;
  /** Human name shown in the Mindset console. */
  readonly name: string;
}

export const MINDSET_AGENTS: readonly MindsetAgentEntry[] = [
  { mode: 'spec', handle: 'memex-spec', name: 'Memex Spec agent' },
  { mode: 'creation', handle: 'memex-creation', name: 'Memex New Spec agent' },
  { mode: 'drift', handle: 'memex-drift', name: 'Memex Drift agent' },
  { mode: 'scaffold', handle: 'memex-scaffold', name: 'Memex Scaffold assistant' },
  { mode: 'standards', handle: 'memex-standards', name: 'Memex Standards agent' },
  { mode: 'issues', handle: 'memex-issues', name: 'Memex Issues agent' },
  { mode: 'skills', handle: 'memex-skills', name: 'Memex Skills agent' },
  { mode: 'onboarding', handle: 'memex-onboarding', name: 'Memex Onboarding agent' },
];

/** The handle for a mode. Total over MindsetAgentMode. */
export function mindsetHandleForMode(mode: MindsetAgentMode): string {
  const entry = MINDSET_AGENTS.find((a) => a.mode === mode);
  if (!entry) throw new Error(`No Mindset agent for mode "${mode}"`);
  return entry.handle;
}

/** The entry for a handle, or undefined when the handle is not one of ours —
 *  the session route's allow-list check (ac-10). */
export function mindsetAgentByHandle(handle: string): MindsetAgentEntry | undefined {
  return MINDSET_AGENTS.find((a) => a.handle === handle);
}
