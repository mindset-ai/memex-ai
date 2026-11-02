// spec-608 t-6 — the stage bar as navigation (dec-3) with a legible second line (dec-5).
//
//   ac-10  every reached stage (index ≤ current) is a button that changes the viewed stage;
//          later stages are disabled; nothing calls a stage-move route; the current stage
//          keeps aria-current="step" whichever stage is viewed.
//   ac-12  names at 13px, the second line at 11px with no opacity reduction: "Current
//          stage" under the current segment, "Viewing" under a viewed stage that isn't it.
//   ac-8   (scope) the bar shows the current stage, opens any reached one and never moves
//          the milestone.
//   ac-7   (scope) every stage label is readable.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MilestoneStage } from '../../../api/milestones';

// No stage-move route may be reached from the bar: every write in the milestone client is
// a spy that fails the test if it is called.
const writes = vi.hoisted(() => ({
  startMilestone: vi.fn(),
  changeMilestoneStage: vi.fn(),
  updateMilestone: vi.fn(),
}));
vi.mock('../../../api/milestones', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/milestones')>()),
  ...writes,
}));
const fetchSpy = vi.hoisted(() => vi.fn());

import { MilestoneStageBar } from './MilestoneStageBar';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-608/acs/ac-${n}`;

const LABELS = ['Plan', 'In progress', 'Sign off', 'Done'];
const KEYS: readonly MilestoneStage[] = ['plan', 'in_progress', 'sign_off', 'done'];

function renderBar(stage: MilestoneStage, viewed: MilestoneStage = stage) {
  const onView = vi.fn();
  render(<MilestoneStageBar stage={stage} viewed={viewed} onView={onView} />);
  const bar = screen.getByTestId('milestone-stage-bar');
  const steps = within(bar).getAllByRole('tab');
  return { onView, bar, steps };
}

function step(steps: HTMLElement[], label: string): HTMLElement {
  const found = steps.find((s) => within(s).getByTestId('milestone-stage-name').textContent === label);
  if (!found) throw new Error(`no stage ${label}`);
  return found;
}

beforeEach(() => {
  for (const fn of Object.values(writes)) fn.mockReset();
  fetchSpy.mockReset();
  vi.stubGlobal('fetch', fetchSpy);
});

describe('spec-608 — the stage bar opens the stages a milestone has reached (ac-10, ac-8)', () => {
  it.each([
    ['plan', ['Plan']],
    ['in_progress', ['Plan', 'In progress']],
    ['sign_off', ['Plan', 'In progress', 'Sign off']],
    ['done', ['Plan', 'In progress', 'Sign off', 'Done']],
  ] as const)('at %s, the reached stages are enabled and the later ones disabled', (stage, reached) => {
    tagAc(AC(10));
    tagAc(AC(8));
    const { bar, steps } = renderBar(stage);
    expect(screen.getByRole('tablist', { name: 'Milestone stage' })).toBe(bar);
    expect(steps.map((s) => within(s).getByTestId('milestone-stage-name').textContent)).toEqual(LABELS);
    for (const label of LABELS) {
      const s = step(steps, label);
      if ((reached as readonly string[]).includes(label)) expect(s).toBeEnabled();
      else {
        expect(s).toBeDisabled();
        expect(s.className).toContain('cursor-not-allowed');
        expect(s.className).toContain('text-muted');
      }
    }
  });

  it('clicking a reached stage asks to view it, and never calls a stage-move route or the network', async () => {
    tagAc(AC(10));
    tagAc(AC(8));
    const user = userEvent.setup();
    const { onView, steps } = renderBar('sign_off');
    await user.click(step(steps, 'Plan'));
    expect(onView).toHaveBeenLastCalledWith('plan');
    await user.click(step(steps, 'In progress'));
    expect(onView).toHaveBeenLastCalledWith('in_progress');
    for (const fn of Object.values(writes)) expect(fn).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a later stage cannot be opened', async () => {
    tagAc(AC(10));
    const user = userEvent.setup();
    const { onView, steps } = renderBar('in_progress');
    await user.click(step(steps, 'Sign off'));
    await user.click(step(steps, 'Done'));
    expect(onView).not.toHaveBeenCalled();
  });

  it('arrow keys move between the reached stages only', async () => {
    tagAc(AC(10));
    const user = userEvent.setup();
    const { onView, steps } = renderBar('in_progress');
    step(steps, 'In progress').focus();
    await user.keyboard('{ArrowRight}');
    expect(onView).not.toHaveBeenCalled();
    await user.keyboard('{ArrowLeft}');
    expect(onView).toHaveBeenLastCalledWith('plan');
    expect(step(steps, 'Plan')).toHaveFocus();
  });

  it.each([
    ['in_progress', 'plan'],
    ['sign_off', 'in_progress'],
    ['done', 'plan'],
  ] as const)('at %s viewing %s, aria-current="step" stays on the current stage', (stage, viewed) => {
    tagAc(AC(10));
    const { steps } = renderBar(stage, viewed);
    const current = steps.filter((s) => s.getAttribute('aria-current') === 'step');
    expect(current).toHaveLength(1);
    expect(current[0]).toBe(steps[KEYS.indexOf(stage)]);
    const selected = steps.filter((s) => s.getAttribute('aria-selected') === 'true');
    expect(selected).toHaveLength(1);
    expect(selected[0]).toBe(steps[KEYS.indexOf(viewed)]);
  });
});

describe('spec-608 — a legible second line (ac-12)', () => {
  it('names are 13px; the current stage reads "Current stage" at 11px, on the accent, at full opacity', () => {
    tagAc(AC(12));
    const { steps } = renderBar('in_progress');
    for (const s of steps) {
      expect(s.className).toContain('text-[13px]');
      expect(s.className).not.toMatch(/opacity-/);
    }
    const current = step(steps, 'In progress');
    expect(current.className).toContain('bg-accent');
    expect(current.className).toContain('text-on-accent');
    const line = within(current).getByText('Current stage');
    expect(line.className).toContain('text-[11px]');
    expect(line.className).not.toMatch(/opacity/);
    expect(within(step(steps, 'Plan')).queryByText('Current stage')).toBeNull();
    expect(screen.queryByText('Viewing')).toBeNull();
  });

  it('a viewed stage that is not current gets an accent underline and "Viewing" at 11px', () => {
    tagAc(AC(12));
    const { steps } = renderBar('done', 'plan');
    const plan = step(steps, 'Plan');
    expect(plan).toHaveAttribute('data-viewing', 'true');
    // The accent token layer (std-49), never the raw channel.
    expect(plan.className).toContain('shadow-[inset_0_-2px_0_var(--color-accent)]');
    expect(plan.className).not.toContain('--ch-');
    expect(plan.className).not.toContain('bg-accent');
    const line = within(plan).getByText('Viewing');
    expect(line.className).toContain('text-[11px]');
    expect(line.className).not.toMatch(/opacity/);
    // The current stage still reads "Current stage", and is the only filled one.
    expect(within(step(steps, 'Done')).getByText('Current stage')).toBeInTheDocument();
    expect(steps.filter((s) => s.className.includes('bg-accent '))).toHaveLength(1);
    expect(screen.getAllByText('Viewing')).toHaveLength(1);
  });

  it('keeps the slanted segments, with no /alpha on the baked overlay token', () => {
    tagAc(AC(12));
    const { steps } = renderBar('sign_off');
    for (const s of steps) {
      expect(s.className).toContain('clip-path:polygon');
      expect(s.className).not.toMatch(/bg-overlay\//);
    }
  });

  it('every tab controls the one stage panel', () => {
    tagAc(AC(10));
    const { steps } = renderBar('done');
    for (const s of steps) expect(s).toHaveAttribute('aria-controls', 'milestone-stage-panel');
  });
});
