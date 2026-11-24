// spec-643 (dec-2): how Getting Started B tells its agent that something happened.
//
// A Mindset agent only takes a turn when a message arrives. The page watches the signals
// route A already uses (the agent connection, first-run state, spec and decision changes on
// the bus), asks the one next-step resolver again, and when its answer changes it updates
// situational awareness and sends ONE short line, so the agent moves on by itself. An
// unchanged answer sends nothing.
//
// The line goes out with `send(text, { from: 'page' })`: Mindset draws it as a page event,
// apart from the person's own messages (mindset-four element-surface, part `page-event`). It
// can also send silently (`sendMessage(text, { silent: true })`), but a visible, plainly
// labelled report keeps the conversation honest about why the agent spoke. The line is
// written as the page speaking, and opens with a marker the agent's definition recognises.

import { useEffect, useRef } from 'react';
import { ONBOARDING_COPY, onboardingStepKey, type OnboardingFacts, type OnboardingStep } from '@memex/shared';

export const EVENT_MARKER = '[Getting Started]';

export interface OnboardingSnapshot {
  facts: OnboardingFacts;
  step: OnboardingStep;
}

const connectedOf = (f: OnboardingFacts) => f.mcpConnected || f.mcpToolCalled;

/** What changed between two answers, in plain words, then the next step. */
export function onboardingEventLine(
  previous: OnboardingSnapshot | null,
  next: OnboardingSnapshot,
  agentLabel: string | null,
): string {
  const happened: string[] = [];
  if (!previous) {
    happened.push('Getting Started opened.');
  } else {
    const p = previous.facts;
    const n = next.facts;
    if (!connectedOf(p) && connectedOf(n)) happened.push(`${agentLabel ?? 'The coding agent'} just connected to Memex.`);
    if (p.agentChosen !== n.agentChosen && n.agentChosen) happened.push(`${agentLabel ?? n.agentChosen} was chosen as the coding agent.`);
    if (p.goalChosen !== n.goalChosen && n.goalChosen) happened.push('A starting prompt was copied.');
    if (!p.firstAgentResultAt && n.firstAgentResultAt) happened.push('The first result from the coding agent arrived.');
    if (n.specs.length > p.specs.length) happened.push('A new spec arrived.');
    const phases = new Map(p.specs.map((s) => [s.ref, s.phase]));
    for (const s of n.specs) {
      const was = phases.get(s.ref);
      if (was && was !== s.phase) happened.push(`${s.ref.split('/').pop()} moved to ${s.phase}.`);
    }
    if (happened.length === 0) happened.push('Something changed in this Memex.');
  }
  const first = next.step.actions[0];
  const nextLine = first ? `Next: ${ONBOARDING_COPY.actions[first.label]}.` : 'Nothing needs the person right now.';
  return `${EVENT_MARKER} ${happened.join(' ')} ${nextLine}`;
}

/**
 * Sends one event line each time the resolver's answer changes, and never for an answer it
 * has already reported. `send` is null until the agent is ready; the first answer it sees is
 * reported as the page opening.
 */
export function useOnboardingEvents(
  snapshot: OnboardingSnapshot | null,
  send: ((text: string, opts?: { from?: 'page' }) => void) | null,
  agentLabel: string | null,
): void {
  const reported = useRef<OnboardingSnapshot | null>(null);
  useEffect(() => {
    if (!snapshot || !send) return;
    const previous = reported.current;
    if (previous && onboardingStepKey(previous.step) === onboardingStepKey(snapshot.step)) return;
    reported.current = snapshot;
    send(onboardingEventLine(previous, snapshot, agentLabel), { from: 'page' });
  }, [snapshot, send, agentLabel]);
}
