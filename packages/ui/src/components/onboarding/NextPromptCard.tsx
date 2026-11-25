// spec-643: the one thing to do next, docked in the chat column under the conversation.
//
// Getting Started B moves a person on by giving them ONE short prompt for their coding
// agent at a time: copying it moves the work forward and teaches them what to ask. The
// prompt is a Scaffold node (std-23) chosen by the shared resolver; this card only draws it,
// with a single Copy button. While they are connecting, it carries the install command
// instead (from the shared install routes, spec-642), and it is absent when the step is not
// something to paste (choosing a goal in the panel, closing a spec on its page).
//
// Mindset's chat cannot host a copy control inline, so the page docks the card beside the
// conversation instead of the agent drawing it.

import { useEffect, useRef, useState } from 'react';
import { BASE_SCAFFOLD, toButtonPrompt, type OnboardingAction } from '@memex/shared';
import { installRoute } from '../AgentInstallPicker';
import type { AgentClientId } from '../../utils/mcpUrl';

const COPIED_MS = 4000;

export interface NextPrompt {
  /** What the card says above the text: "Your next prompt" or "Run this in your terminal". */
  kicker: string;
  /** The text the Copy button puts on the clipboard. */
  text: string;
  /** Where it goes, in plain words. */
  where: string;
  /** The Scaffold button id, when it is a prompt (for telemetry and the goal memory). */
  buttonId: string | null;
}

/** The card's content for the resolver's next action, or null when there is nothing to paste. */
export function nextPromptFor(
  action: OnboardingAction | undefined,
  opts: {
    clientId: AgentClientId;
    memexContext: Record<string, unknown>;
    specContext: (specRef: string) => Record<string, unknown> | null;
  },
): NextPrompt | null {
  if (!action) return null;
  const agent = installRoute(opts.clientId);
  const t = action.target;
  if (t.type === 'install_route') {
    // Only a command can be copied here; a one-click install lives in the panel.
    const primary = agent.primary;
    if (!primary || primary.action.kind !== 'copy') return null;
    return {
      kicker: agent.id === 'other' ? 'Add this server to your agent' : 'Run this in your terminal',
      text: primary.action.text,
      where: agent.steps.join(' '),
      buttonId: null,
    };
  }
  if (t.type !== 'prompt_button') return null;
  const context = (t.specRef && opts.specContext(t.specRef)) || opts.memexContext;
  const text = toButtonPrompt({ dataset: BASE_SCAFFOLD, buttonId: t.buttonId, context });
  if (!text || /\{[a-zA-Z]+\}/.test(text)) return null; // never offer a half-filled prompt
  return { kicker: 'Your next prompt', text, where: `Paste it into ${agent.label}.`, buttonId: t.buttonId };
}

export function NextPromptCard({ prompt, onCopied }: { prompt: NextPrompt; onCopied: (prompt: NextPrompt) => void }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  // A new prompt starts fresh.
  useEffect(() => setState('idle'), [prompt.text]);

  const copy = async () => {
    window.clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(prompt.text);
      setState('copied');
      onCopied(prompt);
    } catch {
      setState('failed');
    }
    timer.current = window.setTimeout(() => setState('idle'), COPIED_MS);
  };

  return (
    <section
      key={prompt.text}
      aria-label={prompt.kicker}
      data-testid="next-prompt-card"
      className="gsb-pop relative mx-3 mt-3 overflow-hidden rounded-xl border border-accent/40 bg-gradient-to-br from-accent/15 via-panel to-panel p-4 shadow-lg shadow-black/20"
    >
      <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-accent">
        <span aria-hidden="true">✦</span>
        {prompt.kicker}
      </div>
      <div className="mt-2 flex flex-col gap-3 sm:flex-row sm:items-center">
        <p
          data-testid="next-prompt-text"
          className="min-w-0 flex-1 rounded-lg border border-edge bg-page/60 px-3 py-2.5 font-mono text-sm leading-relaxed text-heading break-words"
        >
          {prompt.text}
        </p>
        <button
          type="button"
          onClick={() => void copy()}
          className={`flex flex-none items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors ${
            state === 'copied' ? 'bg-status-success-text/80' : 'bg-accent hover:bg-accent-hover'
          }`}
        >
          <span aria-hidden="true">{state === 'copied' ? '✓' : '⧉'}</span>
          <span aria-live="polite">{state === 'copied' ? 'Copied' : state === 'failed' ? 'Select and copy' : prompt.buttonId ? 'Copy prompt' : 'Copy command'}</span>
        </button>
      </div>
      <p className="mt-2 text-xs text-secondary">{state === 'copied' ? `Copied. ${prompt.where}` : prompt.where}</p>
    </section>
  );
}
