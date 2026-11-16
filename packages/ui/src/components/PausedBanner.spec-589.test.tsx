// spec-589 t-9 (dec-2, ac-11) — the paused banner, its place among the near-title
// banners, and the Pause… / Unpause… page actions.
//
// The banner is the SIGNAL and shows to every reader; only the controls are gated on
// write access (spec-596). The reason is shown IN FULL here — the card tooltip
// truncates, and this banner is where the whole reason lives ("Which date shows").

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { toolManifest } from '@memex/shared';
import type { DocWithGraph } from '../api/types';

const access = vi.hoisted(() => ({ canWrite: true }));
vi.mock('../hooks/useMemexAccess', () => ({
  useMemexAccess: () => ({ canWrite: access.canWrite }),
}));

const api = vi.hoisted(() => ({
  pauseDoc: vi.fn(async (_id: string, _reason: string) => undefined),
  unpauseDoc: vi.fn(async (_id: string, _reason: string) => undefined),
}));
vi.mock('../api/client', () => ({ pauseDoc: api.pauseDoc, unpauseDoc: api.unpauseDoc }));

import { PausedBanner } from './PausedBanner';
import { BylinePause } from './BylinePause';
import { SpecTitleBanners } from './SpecTitleBanners';
import { PauseAnnouncer } from './pauseHandoff';

const AC11 = 'mindset-prod/memex-building-itself/specs/spec-589/acs/ac-11';

const LONG_REASON = `Waiting on the platform team. ${'x'.repeat(240)} END`;

// Each test uses its own doc id, so a focus hand-off one test leaves behind can never
// be picked up by the next.
let seq = 0;
const nextDocId = () => `doc-${++seq}`;

function bannerProps(extra: Partial<Parameters<typeof PausedBanner>[0]> = {}) {
  return {
    docId: nextDocId(),
    title: 'A Spec',
    pausedByName: 'Robin',
    pausedLatestAt: '2026-10-21T10:00:00Z',
    pausedAt: '2026-10-20T09:00:00Z',
    pauseReason: 'Waiting on the platform team',
    onChange: vi.fn(),
    ...extra,
  };
}

const wrap = (ui: ReactNode) => render(<MemoryRouter>{ui}</MemoryRouter>);

beforeEach(() => {
  access.canWrite = true;
  api.pauseDoc.mockReset();
  api.pauseDoc.mockResolvedValue(undefined);
  api.unpauseDoc.mockReset();
  api.unpauseDoc.mockResolvedValue(undefined);
});

describe('PausedBanner (spec-589 t-9)', () => {
  it('ac-11: reads "Paused by {name} on {date}: {reason}" as an advisory status, the action outside it', () => {
    tagAc(AC11);
    wrap(<PausedBanner {...bannerProps()} />);
    const banner = screen.getByTestId('spec-paused-banner');
    const status = within(banner).getByRole('status');
    expect(status.textContent).toContain('Paused by Robin on 21 Oct 2026: Waiting on the platform team');
    // The button is a sibling: a live region announcing a control's label is noise.
    expect(within(status).queryByRole('button')).toBeNull();
    expect(within(banner).getByRole('button', { name: 'Unpause…' })).toBeInTheDocument();
    // The warning palette, like SensitiveBanner — the word "Paused" carries the meaning too.
    expect(banner.className).toContain('status-warning');
  });

  it('ac-11: shows the FULL reason, never truncated', () => {
    tagAc(AC11);
    wrap(<PausedBanner {...bannerProps({ pauseReason: LONG_REASON })} />);
    expect(screen.getByTestId('spec-paused-banner').textContent).toContain(LONG_REASON);
  });

  it('ac-11: an unattributed pause says no name was recorded, as the agent header does', () => {
    tagAc(AC11);
    wrap(<PausedBanner {...bannerProps({ pausedByName: null })} />);
    expect(screen.getByTestId('spec-paused-banner').textContent).toContain(
      'Paused on 21 Oct 2026 (no name recorded): Waiting on the platform team',
    );
  });

  it('ac-11: a writer gets Unpause…, which opens the reason dialog and refreshes the page on success', async () => {
    tagAc(AC11);
    const props = bannerProps();
    wrap(<PausedBanner {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Unpause…' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('Unpause Spec');
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Unblocked' } });
    fireEvent.click(screen.getByRole('button', { name: 'Unpause' }));
    await waitFor(() => expect(api.unpauseDoc).toHaveBeenCalledWith(props.docId, 'Unblocked'));
    await waitFor(() => expect(props.onChange).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('ac-11: a read-only reader sees the banner but no Unpause…', () => {
    tagAc(AC11);
    access.canWrite = false;
    wrap(<PausedBanner {...bannerProps()} />);
    expect(screen.getByTestId('spec-paused-banner')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Unpause…' })).toBeNull();
  });
});

describe('BylinePause (spec-589 t-9)', () => {
  it('ac-11: a writer gets Pause…, which opens the pause dialog and refreshes on success', async () => {
    tagAc(AC11);
    const onChange = vi.fn();
    const docId = nextDocId();
    wrap(<BylinePause docId={docId} title="A Spec" onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Pause…' }));
    expect(screen.getByRole('dialog').textContent).toContain('Agents will stop and ask before working on this Spec.');
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Reprioritised' } });
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(api.pauseDoc).toHaveBeenCalledWith(docId, 'Reprioritised'));
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
  });

  it('ac-11: a failed pause keeps the dialog open and does not refresh the page', async () => {
    tagAc(AC11);
    api.pauseDoc.mockRejectedValue(new Error('Restore it first'));
    const onChange = vi.fn();
    wrap(<BylinePause docId={nextDocId()} title="A Spec" onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Pause…' }));
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Reprioritised' } });
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Restore it first');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('ac-11: offers nothing to a read-only reader', () => {
    tagAc(AC11);
    access.canWrite = false;
    const { container } = wrap(<BylinePause docId={nextDocId()} title="A Spec" onChange={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('ac-11: Cancel hands focus back to Pause…', () => {
    tagAc(AC11);
    wrap(<BylinePause docId={nextDocId()} title="A Spec" onChange={vi.fn()} />);
    const trigger = screen.getByRole('button', { name: 'Pause…' });
    trigger.focus();
    fireEvent.click(trigger);
    expect(document.activeElement).toBe(screen.getByLabelText('Reason'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(document.activeElement).toBe(trigger);
  });
});

describe('the hand-off after an act (spec-589 t-9, a11y)', () => {
  it('ac-11: a pause is announced, and the banner that replaces Pause… takes focus on its Unpause…', async () => {
    tagAc(AC11);
    const docId = nextDocId();
    const props = bannerProps({ docId });
    const { rerender } = wrap(
      <>
        <PauseAnnouncer docId={docId} />
        <BylinePause docId={docId} title="A Spec" onChange={vi.fn()} />
      </>,
    );
    const announcer = screen.getByTestId('spec-pause-announcer');
    expect(announcer).toHaveAttribute('aria-live', 'polite');
    expect(announcer.textContent).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Pause…' }));
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Reprioritised' } });
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(announcer.textContent).toBe('Spec paused'));
    // The page refetches: the byline control goes, the banner arrives.
    rerender(
      <MemoryRouter>
        <PauseAnnouncer docId={docId} />
        <PausedBanner {...props} />
      </MemoryRouter>,
    );
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Unpause…' }));
  });

  it('ac-11: an unpause is announced, and the Pause… that replaces the banner takes focus', async () => {
    tagAc(AC11);
    const docId = nextDocId();
    const props = bannerProps({ docId });
    const { rerender } = wrap(
      <>
        <PauseAnnouncer docId={docId} />
        <PausedBanner {...props} />
      </>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Unpause…' }));
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Unblocked' } });
    fireEvent.click(screen.getByRole('button', { name: 'Unpause' }));
    await waitFor(() => expect(screen.getByTestId('spec-pause-announcer').textContent).toBe('Spec unpaused'));
    rerender(
      <MemoryRouter>
        <PauseAnnouncer docId={docId} />
        <BylinePause docId={docId} title="A Spec" onChange={vi.fn()} />
      </MemoryRouter>,
    );
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Pause…' }));
  });

  it('ac-11: a banner on a plain page load takes no focus', () => {
    tagAc(AC11);
    wrap(<PausedBanner {...bannerProps()} />);
    expect(document.activeElement).toBe(document.body);
  });
});

describe('std-34: the pause copy names no MCP tool', () => {
  it('ac-11: banner, byline and dialog copy carry no tool name or tool-call form', () => {
    tagAc(AC11);
    wrap(
      <>
        <PausedBanner {...bannerProps()} />
        <BylinePause docId={nextDocId()} title="A Spec" onChange={vi.fn()} />
      </>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Pause…' }));
    const copy = [
      document.body.textContent ?? '',
      ...Array.from(document.body.querySelectorAll('[title],[placeholder],[aria-label]')).flatMap((el) =>
        ['title', 'placeholder', 'aria-label'].map((a) => el.getAttribute(a) ?? ''),
      ),
    ].join('\n');
    expect(toolManifest.length).toBeGreaterThan(0);
    for (const { name } of toolManifest) {
      // A snake_case tool name is never ordinary prose; a one-word name ("spec",
      // "task") is, so for those only the call form is refused.
      if (name.includes('_')) expect(copy).not.toContain(name);
      expect(copy).not.toMatch(new RegExp(`\\b${name}\\s*\\(`));
    }
    expect(copy).not.toMatch(/\bMCP\b/);
  });
});

describe('SpecTitleBanners — order (spec-589 t-9, c-15)', () => {
  function doc(extra: Partial<DocWithGraph> = {}): DocWithGraph {
    return {
      id: nextDocId(),
      handle: 'spec-7',
      title: 'A Spec',
      docType: 'spec',
      status: 'build',
      ...extra,
    } as unknown as DocWithGraph;
  }

  it('ac-11: stacks Sensitive, Superseded, Paused, Replaces when all four apply', () => {
    tagAc(AC11);
    const { container } = wrap(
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
      />,
    );
    const order = Array.from(container.querySelectorAll('[data-testid$="-banner"]')).map((el) =>
      el.getAttribute('data-testid'),
    );
    expect(order).toEqual(['sensitive-banner', 'superseded-by-banner', 'spec-paused-banner', 'replaces-banner']);
  });

  it('ac-11: no paused banner on a Spec that is not paused', () => {
    tagAc(AC11);
    wrap(<SpecTitleBanners doc={doc({ pausedAt: null })} />);
    expect(screen.queryByTestId('spec-paused-banner')).toBeNull();
  });
});
