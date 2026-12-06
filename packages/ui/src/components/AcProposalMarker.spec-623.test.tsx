// spec-623 t-2 (ac-3, ac-8) — an AC with an open supersession proposal says so, on
// the AC itself, and points to where the proposal is decided.
//
// Before: the only signal was a chip in the Verify lens that opened the map. A person
// told to "accept it" looked on the AC, found only "Mark as accepted" — which verifies
// the criterion by hand and leaves the proposal open — and no way to the decision.
//
// Mounted the way a reader meets it: the tabbed AC panel's row, and the map's detail
// panel (ItemActions), with and without the open-proposal flag.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { AcWithVerification } from '../api/acs';

const AC_3 = 'mindset-prod/memex-building-itself/specs/spec-623/acs/ac-3';
const AC_8 = 'mindset-prod/memex-building-itself/specs/spec-623/acs/ac-8';
const AC_669_24 = 'mindset-prod/memex-building-itself/specs/spec-669/acs/ac-24';

const api = vi.hoisted(() => ({
  fetchAcsForBrief: vi.fn(),
  fetchAcTestMatrix: vi.fn(async () => []),
  acceptAc: vi.fn(async () => {}),
  unacceptAc: vi.fn(async () => {}),
}));
vi.mock('../api/client', async (orig) => ({ ...(await orig<typeof import('../api/client')>()), ...api }));
vi.mock('./ChatContext', () => ({ useChat: () => ({ addContextChip: vi.fn(), sendMessage: vi.fn() }) }));

import { ItemActions } from '../spec-map/ItemActions';

function row(seq: number, supersessionProposed: boolean): AcWithVerification {
  return {
    ac: {
      id: `ac-${seq}`, memexId: 'm', briefId: 'd', seq, kind: 'scope', statement: `Statement ${seq}`,
      status: 'active', acceptedBy: null, acceptedAt: null,
      createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z',
    },
    canonicalRef: `acme/shop/specs/spec-7/acs/ac-${seq}`,
    tests: [],
    verificationState: 'untested',
    daysSinceLastRun: null,
    parents: [],
    supersessionProposed,
    openProposalCommentId: supersessionProposed ? `cmt-${seq}` : null,
  } as unknown as AcWithVerification;
}

beforeEach(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
  Object.values(api).forEach((f) => f.mockClear());
});

/** spec-645: the AC's actions in the Build view's detail drawer (the tabbed AC panel is
 *  gone), one per row, each in its own container keyed by the AC's id. */
async function panelWith(rows: AcWithVerification[], canWrite = true) {
  render(
    <MemoryRouter>
      {rows.map((r) => (
        <div key={r.ac.id} data-ac-id={r.ac.id}>
          <ItemActions target={{ kind: 'ac', row: r }} canWrite={canWrite} phase="build" onChanged={() => undefined} />
        </div>
      ))}
    </MemoryRouter>,
  );
}

const rowEl = (seq: number) => document.querySelector(`[data-ac-id="ac-${seq}"]`) as HTMLElement;

describe("the AC's actions", () => {
  it('marks only the AC holding an open proposal, linking to that item open in the Inbox', async () => {
    tagAc(AC_3);
    tagAc(AC_8);
    tagAc(AC_669_24);
    await panelWith([row(1, true), row(2, false)]);
    const marker = within(rowEl(1)).getByTestId('ac-proposal-marker');
    const link = within(marker).getByRole('link');
    // spec-669 ac-24: the Inbox's Drift tab with that criterion change open, in its words.
    expect(link.getAttribute('href')).toBe('/acme/shop/inbox?tab=drift&drift=cmt-1');
    expect(marker.textContent).toMatch(/1 criterion change/);
    expect(link.textContent).toBe('Open it in the Inbox');
    expect(marker.textContent).not.toMatch(/Drift Inbox|supersession/i);
    expect(within(rowEl(2)).queryByTestId('ac-proposal-marker')).toBeNull();
  });

  it('says that "Mark as accepted" does not decide the proposal', async () => {
    tagAc(AC_3);
    tagAc(AC_8);
    await panelWith([row(1, true)]);
    const marker = within(rowEl(1)).getByTestId('ac-proposal-marker');
    expect(marker.textContent).toMatch(/proposed/i);
    expect(marker.textContent).toMatch(/Mark as accepted/);
    expect(marker.textContent).toMatch(/does not decide/i);
  });

  it('is shown to a reader without write access too', async () => {
    tagAc(AC_8);
    await panelWith([row(1, true)], false);
    expect(within(rowEl(1)).getByTestId('ac-proposal-marker')).toBeTruthy();
    expect(screen.queryByTestId('ac-accept-button')).toBeNull();
  });

  it('names no MCP tool on screen [per std-34]', async () => {
    tagAc(AC_3);
    await panelWith([row(1, true)]);
    expect(within(rowEl(1)).getByTestId('ac-proposal-marker').textContent).not.toMatch(/ac_supersession|accept-change/);
  });
});

describe("the map's detail panel", () => {
  const show = (r: AcWithVerification, canWrite = true) =>
    render(
      <MemoryRouter>
        <ItemActions target={{ kind: 'ac', row: r }} canWrite={canWrite} phase="build" onChanged={() => {}} />
      </MemoryRouter>,
    );

  it('carries the same marker and link for an AC with an open proposal', () => {
    tagAc(AC_8);
    show(row(1, true));
    const link = within(screen.getByTestId('ac-proposal-marker')).getByRole('link');
    expect(link.getAttribute('href')).toBe('/acme/shop/inbox?tab=drift&drift=cmt-1');
  });

  it('renders no marker when no proposal is open', () => {
    tagAc(AC_8);
    show(row(1, false));
    expect(screen.queryByTestId('ac-proposal-marker')).toBeNull();
  });
});
