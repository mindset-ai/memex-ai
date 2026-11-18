// spec-389 t-1 (dec-1): the static, no-LLM intro cards — one per in-app agent
// mode, single-sourced here so every surface (spec, drift, standards, issues,
// scaffold) shows the SAME shaped intro instead of a money-costing opening LLM
// turn on load (ac-1/ac-5). The first real LLM call happens only when the user
// types. This is human-facing UI copy (not agent prompt prose), so it lives in
// the UI rather than the scaffold model.

/** The in-app agent modes that render in the shared ChatPanel shell. */
export type AgentChatMode = 'spec' | 'drift' | 'scaffold' | 'standards' | 'issues' | 'skills';

export { AGENT_INTROS, type AgentIntroContent } from '../../mindset/intros';
