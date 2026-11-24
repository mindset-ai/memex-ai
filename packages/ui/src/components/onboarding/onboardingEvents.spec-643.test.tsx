// spec-643 (dec-2, ac-9): when the resolver's answer changes, the page sends the agent ONE
// line, as a page event; an unchanged answer sends nothing.
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { nextOnboardingStep, type OnboardingFacts } from '@memex/shared';
import { onboardingEventLine, useOnboardingEvents, type OnboardingSnapshot } from './onboardingEvents';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-643/acs/ac-${n}`;

const base: OnboardingFacts = { mcpConnected: false, mcpToolCalled: false, firstAgentResultAt: null, specs: [], hasTeammates: false };
const snap = (over: Partial<OnboardingFacts> = {}): OnboardingSnapshot => {
  const facts = { ...base, ...over };
  return { facts, step: nextOnboardingStep(facts) };
};
const spec = { ref: 'a/b/specs/spec-1', title: 'T', phase: 'specify' as const, waitingDecisionRefs: [], readyForNextPhase: false, acsPassing: 0, acsTotal: 0, hasQaReport: false };

describe('useOnboardingEvents', () => {
  it('sends exactly once per change in the answer, and nothing for an unchanged one', () => {
    tagAc(AC(9));
    const send = vi.fn();
    const { rerender } = renderHook(({ s }) => useOnboardingEvents(s, send, 'Cursor'), { initialProps: { s: snap() } });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![1]).toEqual({ from: 'page' });

    // A fresh object with the same answer: nothing.
    rerender({ s: snap() });
    rerender({ s: snap({ hasTeammates: true }) });
    expect(send).toHaveBeenCalledTimes(1);

    // Each real change: one line.
    const changes: Partial<OnboardingFacts>[] = [
      { agentChosen: 'cursor' },
      { agentChosen: 'cursor', mcpConnected: true },
      { agentChosen: 'cursor', mcpConnected: true, specs: [spec] },
      { agentChosen: 'cursor', mcpConnected: true, specs: [{ ...spec, waitingDecisionRefs: ['a/b/specs/spec-1/decisions/dec-1'] }] },
      { agentChosen: 'cursor', mcpConnected: true, specs: [{ ...spec, phase: 'build' }] },
      { agentChosen: 'cursor', mcpConnected: true, specs: [{ ...spec, phase: 'verify', readyForNextPhase: true }] },
    ];
    changes.forEach((c, i) => {
      rerender({ s: snap(c) });
      rerender({ s: snap(c) });
      expect(send).toHaveBeenCalledTimes(i + 2);
    });
  });

  it('waits for the agent: nothing is sent before send exists', () => {
    tagAc(AC(9));
    const send = vi.fn();
    const { rerender } = renderHook(({ fn }) => useOnboardingEvents(snap(), fn, null), {
      initialProps: { fn: null as null | typeof send },
    });
    rerender({ fn: send });
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('onboardingEventLine', () => {
  it('reads naturally: what happened, then the next step, marked as from the page', () => {
    tagAc(AC(9));
    tagAc(AC(4));
    const before = snap({ agentChosen: 'cursor' });
    const after = snap({ agentChosen: 'cursor', mcpConnected: true });
    expect(onboardingEventLine(before, after, 'Cursor')).toBe(
      '[Getting Started] Cursor just connected to Memex. Next: Choose what you want to do first.',
    );
    expect(onboardingEventLine(null, snap(), null)).toBe('[Getting Started] Getting Started opened. Next: Choose your coding agent.');
  });
});
