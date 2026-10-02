import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';
import type { AcWithVerification } from '../api/acs';
import type { Decision } from '../api/types';
import type { SpecViewModel } from './specViewModel';
vi.mock('../components/ChatContext', () => ({ useChat: () => ({ addContextChip: vi.fn() }) }));
import { BuildMap } from './BuildMap';

// spec-578 t-15 (ac-47) — the Detail panel shows a decision's full content, as the tabbed
// DecisionPanel does: context, options with trade-offs (the chosen one marked), the
// resolution, the ACs it spawned with their state, and its facet pills.
const AC47 = 'mindset-prod/memex-building-itself/specs/spec-578/acs/ac-47';

const options = [
  { label: 'Redis', trade_offs: 'Fast, but *extra* infrastructure.' },
  { label: 'In-memory', trade_offs: 'Simple, lost on restart.\n\n- no extra service\n- cold on deploy' },
];
const dec = (id: string, seq: number, status: Decision['status'], extra: Partial<Decision> = {}) =>
  ({
    id, seq, status, title: `Decision ${seq}`, options, chosenOptionIndex: null, resolution: null,
    context: `Why we **need** a cache, ${id}.`, facetKeys: ['performance'], createdAt: '2026-09-01T00:00:00Z', resolvedAt: null,
    ...extra,
  }) as unknown as Decision;
const spawned = {
  ac: { id: 'a1', seq: 1, status: 'active', statement: 'Reads stay under 50ms' },
  verificationState: 'verified', tests: [{}], parents: [{ kind: 'decision', id: 'd2' }], supersession: null,
} as unknown as AcWithVerification;

function model(): SpecViewModel {
  return {
    doc: { id: 'doc', handle: 'spec-7', status: 'build', gateOverrides: 0, reopens: 0 } as unknown as SpecViewModel['doc'],
    sections: [], qaReports: [],
    decisions: [
      dec('d1', 1, 'open'),
      dec('d2', 2, 'resolved', { chosenOptionIndex: 1, resolution: 'Go **in-memory** for v1.', resolvedAt: '2026-09-05T00:00:00Z' }),
      dec('d3', 3, 'candidate'),
    ],
    acs: [spawned], tasks: [], issues: [],
    links: [{ kind: 'decision-ac', from: 'd2', to: 'a1' }],
    commentsByItemId: new Map(),
  };
}

const open = (handle: string, canEdit = false) => {
  render(<BuildMap model={model()} canEdit={canEdit} canWrite={canEdit} />);
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${handle}\\b`) }));
  return screen.getByRole('region', { name: handle });
};

describe('spec-578 ac-47: a decision opened in Detail shows its full content', () => {
  it('an open decision, to a reviewer: context (markdown), every option with its trade-offs, facet pills', () => {
    tagAc(AC47);
    const detail = open('dec-1');
    const context = within(detail).getByTestId('decision-context');
    expect(context).toHaveTextContent('Why we need a cache, d1.');
    expect(within(context).getByText('need').tagName).toBe('STRONG');
    const opts = within(detail).getAllByTestId('decision-option');
    expect(opts.map((o) => o.textContent)).toEqual([
      expect.stringMatching(/Redis.*Fast, but extra infrastructure\./),
      expect.stringMatching(/In-memory.*Simple, lost on restart\./),
    ]);
    // A trade-off's list reads as a list: its markdown styled with bullets (item-md).
    const list = within(opts[1]).getByRole('list');
    expect(list.closest('.item-md')).not.toBeNull();
    expect(within(detail).getByTestId('facet-pill')).toHaveTextContent('performance');
  });

  it('a resolved decision: the resolution, the chosen option marked, and the ACs it spawned with their state', () => {
    tagAc(AC47);
    const detail = open('dec-2');
    const resolution = within(detail).getByTestId('decision-resolution');
    expect(resolution).toHaveTextContent('Go in-memory for v1.');
    const opts = within(detail).getAllByTestId('decision-option');
    expect(opts[1]).toHaveAttribute('data-chosen', 'true');
    expect(opts[0]).not.toHaveAttribute('data-chosen');
    expect(within(detail).getByRole('button', { name: /ac-1/ })).toBeInTheDocument();
    expect(detail).toHaveTextContent(/1 verified/);
  });

  it('a candidate decision reads its context and options too (view-only on the web)', () => {
    tagAc(AC47);
    const detail = open('dec-3', true);
    expect(within(detail).getByTestId('decision-context')).toHaveTextContent('Why we need a cache, d3.');
    expect(within(detail).getAllByTestId('decision-option')).toHaveLength(2);
    expect(within(detail).queryAllByRole('radio')).toHaveLength(0);
  });

  it('an editor picks among the options with their trade-offs, each shown once', () => {
    tagAc(AC47);
    const detail = open('dec-1', true);
    expect(within(detail).getAllByRole('radio')).toHaveLength(2);
    expect(within(detail).getByRole('list').closest('.item-md')).not.toBeNull();
    expect(within(detail).getAllByText(/Simple, lost on restart\./)).toHaveLength(1);
    expect(within(detail).getAllByText('Redis')).toHaveLength(1);
  });

  it('a spawned AC opens on the map', () => {
    tagAc(AC47);
    const detail = open('dec-2');
    fireEvent.click(within(detail).getByRole('button', { name: /ac-1/ }));
    expect(screen.getByRole('region', { name: 'ac-1' })).toBeInTheDocument();
  });
});
