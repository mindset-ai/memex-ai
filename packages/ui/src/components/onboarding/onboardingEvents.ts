// spec-643 (dec-2): how Getting Started B tells its agent that something happened.
//
// A Mindset agent only takes a turn when a message arrives. The page watches the signals
// route A already uses (the agent connection, first-run state, spec and decision changes on
// the bus), asks the one next-step resolver again, and when its answer changes it updates
// situational awareness and sends ONE short line, so the agent moves on by itself. An
// unchanged answer sends nothing.
//
// The line goes out silently (`sendMessage(text, { silent: true })`): the agent receives it
// and nothing is drawn for it, because a raw machine line in the transcript read like an
// error. The agent's definition tells it to open its reply with one `show_callout` (Mindset's
// built-in inline callout) saying what happened, so the person still sees why it spoke. The
// line is written as the page speaking, and opens with a marker the definition recognises.

import { useEffect, useRef } from 'react';
import type { ExternalSendOptions } from '../ChatContext';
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
  return `${EVENT_MARKER} ${happened.join(' ')} ${nextLine(next)}`;
}

/** The resolver's first action, as the page reports it. */
function nextLine(snapshot: OnboardingSnapshot): string {
  const first = snapshot.step.actions[0];
  return first ? `Next: ${ONBOARDING_COPY.actions[first.label]}.` : 'Nothing needs the person right now.';
}

/** Where the last reported step is remembered, per Memex, so a reload does not re-announce it. */
export function reportedStepStorageKey(memex: string): string {
  return `memex:getting-started-b:reported-step:${memex}`;
}

function readReported(key: string | null): string | null {
  if (!key) return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeReported(key: string | null, value: string): void {
  if (!key) return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage unavailable: a reload may re-announce the step, nothing worse.
  }
}

/**
 * Sends one event line each time the resolver's answer changes, and never for an answer it
 * has already reported. `send` is null until the agent is ready.
 *
 * A NEW conversation hears the first answer as the page opening. A RESUMED conversation has
 * already heard what this browser last reported (remembered per Memex under `storageKey`), so
 * an unchanged answer sends nothing on reload, and a changed one is reported as news since
 * the person was last here.
 */
export function useOnboardingEvents(
  snapshot: OnboardingSnapshot | null,
  send: ((text: string, opts?: ExternalSendOptions) => void) | null,
  agentLabel: string | null,
  opts: {
    resumed?: boolean;
    storageKey?: string | null;
    /** True when the change came from something the agent itself just did (it already
     *  knows, and has said so): the answer is recorded as reported, and nothing is sent. */
    agentCaused?: () => boolean;
  } = {},
): void {
  const reported = useRef<OnboardingSnapshot | null>(null);
  const reportedKey = useRef<string | null | undefined>(undefined);
  const { resumed = false, storageKey = null, agentCaused } = opts;
  const agentCausedRef = useRef(agentCaused);
  agentCausedRef.current = agentCaused;
  useEffect(() => {
    if (!snapshot || !send) return;
    if (reportedKey.current === undefined) reportedKey.current = resumed ? readReported(storageKey) : null;
    const key = onboardingStepKey(snapshot.step);
    if (key === reportedKey.current) {
      reported.current = snapshot;
      return;
    }
    const previous = reported.current;
    reported.current = snapshot;
    reportedKey.current = key;
    writeReported(storageKey, key);
    if (previous && agentCausedRef.current?.()) return;
    const line =
      !previous && resumed
        ? `${EVENT_MARKER} The person came back to Getting Started. ${nextLine(snapshot)}`
        : onboardingEventLine(previous, snapshot, agentLabel);
    send(line, { silent: true });
  }, [snapshot, send, agentLabel, resumed, storageKey]);
}
