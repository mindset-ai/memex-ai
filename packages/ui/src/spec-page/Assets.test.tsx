// spec-660 — the Assets list, mounted (std-45): what each kind renders, the states, no
// upload control (dec-4; spec-697 removed its attach copy prompt too), images only through <img> (an SVG
// never inlined), and nothing at all when the Spec has no assets.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';
import type { Asset } from '../api/assets';
import type { SpecViewModel } from '../spec-map/specViewModel';
import { SpecPageCtx, type SpecPageContext } from './pageContext';
import { AssetsList } from './Assets';

const SPEC = 'mindset-prod/memex-building-itself/specs/spec-660';
const AC = (n: number) => `${SPEC}/acs/ac-${n}`;

function asset(over: Partial<Asset>): Asset {
  return {
    id: `id-${over.seq ?? 1}`,
    handle: `asset-${over.seq ?? 1}`,
    seq: 1,
    kind: 'link',
    status: 'ready',
    title: 'Target layout',
    purpose: null,
    section: null,
    sectionId: null,
    url: null,
    host: null,
    mayNeedSignIn: false,
    text: null,
    contentType: null,
    size: null,
    readUrl: null,
    at: '2026-11-30T09:00:00.000Z',
    actorName: 'Agent',
    channel: 'mcp',
    ...over,
  };
}

const ASSETS: Asset[] = [
  asset({ seq: 1, kind: 'link', title: 'Target layout', purpose: 'the layout to match', url: 'https://www.figma.com/file/x', host: 'Figma', mayNeedSignIn: true, section: 's-2' }),
  asset({ seq: 2, kind: 'image', title: 'Bug screenshot', contentType: 'image/png', size: 2048, readUrl: 'https://storage.example/signed?x=1' }),
  asset({ seq: 3, kind: 'diagram', title: 'Flow', contentType: 'image/svg+xml', text: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect width="4" height="4"/></svg>' }),
  asset({ seq: 4, kind: 'image', title: 'Never sent', status: 'missing', contentType: 'image/png' }),
];

function ctx(): SpecPageContext {
  return {
    model: { doc: { id: 'doc', handle: 'spec-7', title: 'Saved filters' }, commentsByItemId: new Map(), assets: ASSETS, sections: [{ id: 'sec2', seq: 2, sectionType: 'design', title: 'Design & UX' }] } as unknown as SpecViewModel,
    activity: [],
    now: Date.now(),
    canWrite: true,
    authorName: 'Tester',
    agentConnected: true,
    composingOn: null,
    setComposingOn: vi.fn(),
    reload: vi.fn(),
    toast: vi.fn(),
    showManualCopy: vi.fn(),
    openDetails: new Set(),
    toggleDetails: vi.fn(),
    openItem: vi.fn(),
    handleOf: () => undefined,
    linkedCommentId: null,
    mentions: {},
  };
}

function mount(assets: Asset[], onExpired = vi.fn()) {
  return render(
    <SpecPageCtx.Provider value={ctx()}>
      <AssetsList assets={assets} onExpired={onExpired} />
    </SpecPageCtx.Provider>,
  );
}

describe('spec-660: the Assets list on the Spec page', () => {
  it('renders nothing when the Spec has no assets', () => {
    tagAc(AC(15));
    tagAc(AC(4));
    const { container } = mount([]);
    expect(container.innerHTML).toBe('');
  });

  it('lists every asset with its handle, kind, host, purpose and section link', () => {
    tagAc(AC(15));
    tagAc(AC(4));
    mount(ASSETS);
    const rows = screen.getAllByTestId('asset-row');
    expect(rows.map((r) => r.id)).toEqual(['asset-1', 'asset-2', 'asset-3', 'asset-4']);
    const link = within(rows[0]);
    expect(link.getByText('Target layout')).toBeTruthy();
    expect(rows[0].textContent).toContain('Figma');
    expect(rows[0].textContent).toContain('the layout to match');
    expect(rows[0].textContent).toContain('may need sign-in');
    const a = rows[0].querySelector('a[target="_blank"]') as HTMLAnchorElement;
    expect(a.href).toBe('https://www.figma.com/file/x');
    expect(a.rel).toContain('noopener');
    // The section link reads as the section's own title, falling back to its handle.
    expect(rows[0].querySelector('a[href="#s-2"]')?.textContent).toBe('Design & UX');
    expect(rows[3].textContent).toContain("Upload didn't arrive");
  });

  it('offers no upload control and no attach prompt (the page never changes the Spec)', () => {
    tagAc(AC(15));
    mount(ASSETS);
    // spec-697: the agent attaches unasked, so the list copies no prompt either.
    expect(screen.queryByTestId('copy-prompt')).toBeNull();
    expect(screen.queryByRole('button', { name: /Attach to spec-7/ })).toBeNull();
    expect(document.querySelector('input[type="file"]')).toBeNull();
  });

  it('shows images and SVG diagrams only through <img>, never inlined into the page', () => {
    tagAc(AC(18));
    mount(ASSETS);
    expect(document.querySelector('script')).toBeNull();
    expect(document.querySelectorAll('svg rect[width="4"]')).toHaveLength(0);
    const imgs = [...document.querySelectorAll('img')].map((i) => i.getAttribute('src') ?? '');
    expect(imgs).toContain('https://storage.example/signed?x=1');
    expect(imgs.some((src) => src.startsWith('data:image/svg+xml'))).toBe(true);
  });

  it('opens an image full size with "Open original", and re-reads once when its signed URL expires', () => {
    tagAc(AC(18));
    const onExpired = vi.fn();
    mount(ASSETS, onExpired);
    fireEvent.click(screen.getByRole('button', { name: 'Open Bug screenshot' }));
    const viewer = screen.getByTestId('asset-viewer');
    expect(within(viewer).getByRole('link', { name: 'Open original' }).getAttribute('href')).toBe('https://storage.example/signed?x=1');
    const thumb = screen.getAllByTestId('asset-row')[1].querySelector('img')!;
    fireEvent.error(thumb);
    fireEvent.error(thumb);
    expect(onExpired).toHaveBeenCalledTimes(1);
  });
});
