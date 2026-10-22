// spec-589 t-9 (dec-2, ac-11) — the paused banner, its place among the near-title
// banners, and the Pause… / Unpause… page actions.
//
// The banner is the SIGNAL and shows to every reader; only the controls are gated on
// write access (spec-596). The reason is shown IN FULL here — the card tooltip
// truncates, and this banner is where the whole reason lives ("Which date shows").

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { DocWithGraph } from '../api/types';

const access = vi.hoisted(() => ({ canWrite: true }));
vi.mock('../hooks/useMemexAccess', () => ({
  useMemexAccess: () => ({ canWrite: access.canWrite }),
}));

const api = vi.hoisted(() => ({
  pauseDoc: vi.fn(async () => undefined),
  unpauseDoc: vi.fn(async () => undefined),
}));
vi.mock('../api/client', () => ({ pauseDoc: api.pauseDoc, unpauseDoc: api.unpauseDoc }));

import { PausedBanner } from './PausedBanner';
import { BylinePause } from './BylinePause';
import { SpecTitleBanners } from './SpecTitleBanners';

const AC11 = 'mindset-prod/memex-building-itself/specs/spec-589/acs/ac-11';

const LONG_REASON = `Waiting on the platform team. ${'x'.repeat(240)} END`;

function bannerProps(extra: Partial<Parameters<typeof PausedBanner>[0]> = {}) {
  return {
    docId: 'doc-1',
    title: 'A Spec',
    pausedByName: 'Robin',
    pausedLatestAt: '2026-10-21T10:00:00Z',
    pauseReason: 'Waiting on the platform team',
    onChange: vi.fn(),
    ...extra,
  };
}

beforeEach(() => {
  access.canWrite = true;
  api.pauseDoc.mockClear();
  api.unpauseDoc.mockClear();
});

describe('PausedBanner (spec-589 t-9)', () => {
  it('ac-11: reads "Paused by {name} on {date}: {reason}" as an advisory status', () => {
    tagAc(AC11);
    render(<PausedBanner {...bannerProps()} />);
    const banner = screen.getByTestId('spec-paused-banner');
    expect(banner).toHaveAttribute('role', 'status');
    expect(banner.textContent).toContain('Paused by Robin on 21 Oct 2026: Waiting on the platform team');
    // The warning palette, like SensitiveBanner — the word "Paused" carries the meaning too.
    expect(banner.className).toContain('status-warning');
  });

  it('ac-11: shows the FULL reason, never truncated', () => {
    tagAc(AC11);
    render(<PausedBanner {...bannerProps({ pauseReason: LONG_REASON })} />);
    expect(screen.getByTestId('spec-paused-banner').textContent).toContain(LONG_REASON);
  });

  it('ac-11: an unattributed pause says no name was recorded rather than naming nobody', () => {
    tagAc(AC11);
    render(<PausedBanner {...bannerProps({ pausedByName: null })} />);
    expect(screen.getByTestId('spec-paused-banner').textContent).toContain(
      'Paused by (no name recorded) on 21 Oct 2026: Waiting on the platform team',
    );
  });

  it('ac-11: a writer gets Unpause…, which opens the reason dialog and refreshes the page on success', async () => {
    tagAc(AC11);
    const props = bannerProps();
    render(<PausedBanner {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Unpause…' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('Unpause Spec');
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Unblocked' } });
    fireEvent.click(screen.getByRole('button', { name: 'Unpause' }));
    await waitFor(() => expect(api.unpauseDoc).toHaveBeenCalledWith('doc-1', 'Unblocked'));
    await waitFor(() => expect(props.onChange).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('ac-11: a read-only reader sees the banner but no Unpause…', () => {
    tagAc(AC11);
    access.canWrite = false;
    render(<PausedBanner {...bannerProps()} />);
    expect(screen.getByTestId('spec-paused-banner')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Unpause…' })).toBeNull();
  });

  it('ac-11: names no MCP tool (std-34)', () => {
    tagAc(AC11);
    render(<PausedBanner {...bannerProps()} />);
    expect(screen.getByTestId('spec-paused-banner').textContent).not.toMatch(/\bspec\(|verb|MCP/);
  });
});

describe('BylinePause (spec-589 t-9)', () => {
  it('ac-11: a writer on an unpaused Spec gets Pause…, which opens the pause dialog and refreshes on success', async () => {
    tagAc(AC11);
    const onChange = vi.fn();
    render(<BylinePause docId="doc-1" title="A Spec" paused={false} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Pause…' }));
    expect(screen.getByRole('dialog').textContent).toContain('Agents will stop and ask before working on this Spec.');
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Reprioritised' } });
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(api.pauseDoc).toHaveBeenCalledWith('doc-1', 'Reprioritised'));
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
  });

  it('ac-11: offers nothing on a Spec that is already paused (Unpause… lives on the banner)', () => {
    tagAc(AC11);
    const { container } = render(<BylinePause docId="doc-1" title="A Spec" paused onChange={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('ac-11: offers nothing to a read-only reader', () => {
    tagAc(AC11);
    access.canWrite = false;
    const { container } = render(<BylinePause docId="doc-1" title="A Spec" paused={false} onChange={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('SpecTitleBanners — order (spec-589 t-9, c-15)', () => {
  function doc(extra: Partial<DocWithGraph> = {}): DocWithGraph {
    return {
      id: 'doc-1',
      handle: 'spec-7',
      title: 'A Spec',
      docType: 'spec',
      status: 'build',
      ...extra,
    } as unknown as DocWithGraph;
  }

  it('ac-11: stacks Sensitive, Superseded, Paused, Replaces when all four apply', () => {
    tagAc(AC11);
    render(
      <MemoryRouter>
        <SpecTitleBanners
          doc={doc({
            sensitive: true,
            sensitiveByName: 'Robin',
            supersededByHandle: 'spec-9',
            supersededAt: '2026-09-30T00:00:00Z',
            replacesHandles: ['spec-3'],
            pausedAt: '2026-10-20T09:00:00Z',
            pausedLatestAt: '2026-10-21T10:00:00Z',
            pausedByName: 'Robin',
            pauseReason: 'Waiting on the platform team',
          })}
          onChange={vi.fn()}
        />
      </MemoryRouter>,
    );
    const order = screen
      .getAllByRole('status')
      .map((el) => el.getAttribute('data-testid'));
    expect(order).toEqual([
      'sensitive-banner',
      'superseded-by-banner',
      'spec-paused-banner',
      'replaces-banner',
    ]);
  });

  it('ac-11: no paused banner on a Spec that is not paused', () => {
    tagAc(AC11);
    render(
      <MemoryRouter>
        <SpecTitleBanners doc={doc({ pausedAt: null })} />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId('spec-paused-banner')).toBeNull();
  });
});
