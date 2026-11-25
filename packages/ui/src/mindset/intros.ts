// spec-585: the static intro each in-app agent shows before the first message — one
// per mode, single-sourced here (moved from components/chat/agentIntros.ts, which
// re-exports it for the legacy shell). spec-389 t-1 (dec-1) made these no-LLM cards so
// loading a page never costs a model turn. On Mindset the element draws them as its
// `empty-state` text (introText), replacing its generic "Start a conversation with …"
// line. Human-facing UI copy, not agent prompt prose, so it lives in the UI.
import type { MindsetAgentMode } from '@memex/shared';

export interface AgentIntroContent {
  /** One-line statement of what this agent is for. */
  lead: string;
  /** A few concrete things the user can ask / do. */
  bullets: string[];
  /** The closing nudge to start. */
  footer?: string;
}

const START = 'Type a question below to start.';

// Each agent's awareness is broad (it can read the whole Memex) but its
// authority is narrow (it authors only within its own function) — the intros
// reflect that scoping so the user knows what each agent owns.
export const AGENT_INTROS: Record<MindsetAgentMode, AgentIntroContent> = {
  creation: {
    lead: 'Describe your Spec, or paste content to get started.',
    bullets: [
      'Paste a spec, a short note, or a doc dump and I’ll turn it into a Spec.',
      'Or describe what you have in mind in a sentence or two.',
      'I check the Memex for related work first, and confirm before I create anything.',
    ],
  },
  spec: {
    lead: 'I help you shape this Spec — its narrative, decisions, and acceptance criteria.',
    bullets: [
      'Ask me to explain or edit any section, decision, or AC on this Spec.',
      'Ask what the team has decided elsewhere — I search the whole Memex first.',
      'I work on this Spec only; for a Standard or a new Spec I’ll hand you a prompt for the right agent.',
    ],
    footer: START,
  },
  drift: {
    lead: 'I help you understand and handle drift between your Standards and the reality they describe.',
    bullets: [
      'Ask me to summarise the open drift, grouped by Standard.',
      'I can resolve an observation, or record / apply a proposed rule change.',
      'I work on Standards drift only — I propose every change before it’s written.',
    ],
    footer: START,
  },
  scaffold: {
    lead: 'I explain the prompting every agent in this Memex reads — and help admins shape it.',
    bullets: [
      'Ask what an agent reads at any phase, gate, tool, or button — I’ll jump the view to it.',
      'Ask why a piece of guidance exists, or where an org rule applies.',
      'Admins: ask me to add, edit, or remove your org’s guidance — I draft it for your approval.',
    ],
    footer: START,
  },
  standards: {
    lead: 'I help you explore, navigate, and author this Memex’s Standards.',
    bullets: [
      'Ask “which Standards govern auth?” or “what does std-7 mean?” — I search and explain.',
      'I can navigate you to a Standard’s clause and quote its exact text.',
      'I author Standards only; every edit is proposed for your confirmation first.',
    ],
    footer: START,
  },
  issues: {
    lead: 'I help you triage and manage the Issues parking lot across this Memex.',
    bullets: [
      'Ask me to summarise open Issues, or filter them by Spec or type.',
      'I can update, resolve, or promote a todo Issue straight to a Task.',
      'I manage Issues only; when something needs a Spec I’ll hand you a prompt for the New Spec flow.',
    ],
    footer: START,
  },
  // spec-300 t-15 (dec-23): the dedicated skills authoring / curation agent card.
  skills: {
    lead: 'I help you author and curate this Memex’s Skills — the reusable procedures your agents follow.',
    bullets: [
      'Describe a skill in plain language and I’ll draft a spec-compliant SKILL.md for your review.',
      'Ask me to edit, archive, or restore an existing skill — I propose every change before it’s written.',
      'I author Skills only; I never run one or touch code — for that I’ll hand you a prompt for the coding agent.',
    ],
    footer: START,
  },
  // spec-643: Getting Started B. The agent opens the conversation itself, so this shows only
  // for the moment before its first turn.
  onboarding: {
    lead: 'Welcome to Memex. Your coding agent does the work; I tell you what to paste into it and keep track of what happens.',
    bullets: [
      'I show each step beside this conversation, one at a time.',
      'I notice when your coding agent connects and when its work arrives, so you never have to tell me.',
    ],
  },
};

/** The intro as the element's plain-text empty state: the lead, then one line per bullet. */
export function introText(mode: MindsetAgentMode): string {
  const intro = AGENT_INTROS[mode];
  return [intro.lead, ...intro.bullets.map((b) => `• ${b}`)].join('\n');
}
