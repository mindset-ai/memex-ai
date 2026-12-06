import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { StandardList } from './StandardList';
import type { DocSummary } from '../api/types';

// Echoes the current location so we can assert badge-click navigation.
function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="loc">{`${loc.pathname}${loc.search}`}</div>;
}

vi.mock('../hooks/useDocChangeStream', () => ({
  useDocChangeStream: () => {},
}));

// spec-669: the page also reads the discipline vocabulary; these tests have none.
vi.mock('../api/standards', () => ({
  fetchStandardDisciplines: () => Promise.resolve([]),
  searchStandards: () => Promise.resolve({ results: [] }),
}));
const fetchDocsMock = vi.fn();
vi.mock('../api/client', () => ({
  fetchDocs: (...args: unknown[]) => fetchDocsMock(...args),
}));

// spec-389 t-5: the page now docks the standards agent in a rail. These list
// tests don't exercise the chat, so stub the rail's ChatProvider-dependent
// pieces (they'd otherwise throw "useChat must be used within ChatProvider").
vi.mock('../components/ChatPanel', () => ({ ChatPanel: () => null }));
vi.mock('../components/chat/OpeningStandardsController', () => ({
  OpeningStandardsController: () => null,
}));

// PageHeader pulls AuthContext for the Org/Memex breadcrumb. Stub so we
// don't have to wire AuthProvider in every page test.
vi.mock('../components/PageHeader', () => ({
  PageHeader: ({
    title,
    actions,
  }: {
    title: string;
    actions?: React.ReactNode;
  }) => (
    <div>
      <h1>{title}</h1>
      {actions}
    </div>
  ),
}));

function standard(overrides: Partial<DocSummary> = {}): DocSummary {
  return {
    id: 'b-1',
    handle: 'std-100',
    title: 'Untitled standard',
    docType: 'standard',
    status: 'draft',
    parentDocId: null,
    createdAt: '2025-01-01T00:00:00Z',
    statusChangedAt: '2025-01-01T00:00:00Z',
    sectionCount: 0,
    archivedAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

describe('StandardList', () => {
  it('queries the server-side aggregate (driftCount inline) in one round-trip', async () => {
    fetchDocsMock.mockResolvedValueOnce([]);

    render(
      <MemoryRouter>
        <StandardList />
      </MemoryRouter>
    );

    await screen.findByText(/No standards yet/i);
    // spec-544 dec-5 added `tags` to the SAME include, so attribution rides this
    // request rather than a second one. The property this test guards is the
    // round-trip count, not the exact token list — and it still holds.
    expect(fetchDocsMock).toHaveBeenCalledWith('standard', {
      include: ['driftCount', 'tags', 'disciplines'],
    });
    // Critically: only ONE call. Confirms the N+1 fan-out is gone.
    expect(fetchDocsMock).toHaveBeenCalledTimes(1);
  });

  it('renders the empty state when no standards exist', async () => {
    fetchDocsMock.mockResolvedValueOnce([]);

    render(
      <MemoryRouter>
        <StandardList />
      </MemoryRouter>
    );

    expect(await screen.findByText(/No standards yet/i)).toBeInTheDocument();
  });

  // spec-649: one layout. Even a stored "map" preference from before the toggle went
  // renders the list, with no list/map control anywhere on the page.
  it('renders the list only, with no list/map toggle', async () => {
    tagAc('mindset-prod/memex-building-itself/specs/spec-649/acs/ac-5');
    tagAc('mindset-prod/memex-building-itself/specs/spec-649/acs/ac-14');
    localStorage.setItem('memex:standards-view:default', 'map');
    fetchDocsMock.mockResolvedValueOnce([standard({ title: 'Caching rules' })]);

    render(
      <MemoryRouter>
        <StandardList />
      </MemoryRouter>
    );

    expect(await screen.findByTestId('standard-card')).toBeInTheDocument();
    expect(screen.queryByTestId('standards-view-toggle')).not.toBeInTheDocument();
    expect(screen.queryByTestId('semantic-toggle')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^map$/i })).not.toBeInTheDocument();
  });

  it('renders standard titles with their handles', async () => {
    fetchDocsMock.mockResolvedValueOnce([
      standard({ id: 'b-1', title: 'Caching rules', handle: 'std-100' }),
    ]);

    render(
      <MemoryRouter>
        <StandardList />
      </MemoryRouter>
    );

    expect(await screen.findByText('Caching rules')).toBeInTheDocument();
    expect(screen.getByText('std-100')).toBeInTheDocument();
  });

  it('does NOT render a drift badge when driftCount is 0 or omitted', async () => {
    fetchDocsMock.mockResolvedValueOnce([
      standard({ id: 'b-1', title: 'Calm standard', driftCount: 0 }),
    ]);

    render(
      <MemoryRouter>
        <StandardList />
      </MemoryRouter>
    );

    await screen.findByText('Calm standard');
    expect(screen.queryByTestId('standard-drift-count')).not.toBeInTheDocument();
  });

  it('renders the drift count badge from the inline aggregate', async () => {
    fetchDocsMock.mockResolvedValueOnce([
      standard({ id: 'b-1', title: 'Drifty standard', driftCount: 2 }),
    ]);

    render(
      <MemoryRouter>
        <StandardList />
      </MemoryRouter>
    );

    const badge = await screen.findByTestId('standard-drift-count');
    expect(badge).toHaveTextContent('2 drift');
  });

  // spec-669: the box no longer filters as you type. It asks a question on submit,
  // and a handle goes straight to that Standard.
  it('typing in the search box leaves the list alone; submitting a handle opens that Standard', async () => {
    fetchDocsMock.mockResolvedValueOnce([
      standard({ id: 'b-1', title: 'Caching rules', handle: 'std-100' }),
      standard({ id: 'b-2', title: 'Routing', handle: 'std-101' }),
    ]);

    render(
      <MemoryRouter initialEntries={['/']}>
        <StandardList />
        <LocationProbe />
      </MemoryRouter>
    );

    await screen.findByText('Caching rules');
    fireEvent.change(screen.getByTestId('standards-search'), { target: { value: 'STD-101' } });
    expect(screen.getByText('Caching rules')).toBeInTheDocument();
    expect(screen.getByText('Routing')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('standards-search-submit'));
    expect(screen.getByTestId('loc').textContent).toContain('/standards/std-101');
  });

  it('drift badge deep-links into the Inbox Drift tab filtered to this standard (b-63, spec-669 ac-24)', async () => {
    fetchDocsMock.mockResolvedValueOnce([
      standard({ id: 'b-1', title: 'Drifty standard', handle: 'std-100', driftCount: 2 }),
    ]);

    render(
      <MemoryRouter initialEntries={['/']}>
        <StandardList />
        <LocationProbe />
      </MemoryRouter>
    );

    const badge = await screen.findByTestId('standard-drift-count');
    fireEvent.click(badge);

    const loc = screen.getByTestId('loc').textContent ?? '';
    expect(loc).toContain('/inbox?tab=drift');
    expect(loc).toContain('doc=std-100');
  });

});

// spec-648 (ac-1): the standards agent is closed on arrival; the header's Ask opens it.
describe('StandardList — the standards agent opens on demand (spec-648)', () => {
  it('arrives without the agent rail and the Ask button opens it beside the list', async () => {
    tagAc('mindset-prod/memex-building-itself/specs/spec-648/acs/ac-1');
    fetchDocsMock.mockResolvedValueOnce([]);
    render(
      <MemoryRouter>
        <StandardList />
      </MemoryRouter>,
    );
    const ask = await screen.findByTestId('ask-agent-button');
    expect(screen.queryByTestId('standards-assistant-panel')).not.toBeInTheDocument();
    fireEvent.click(ask);
    expect(await screen.findByTestId('standards-assistant-panel')).toBeInTheDocument();
  });
});
