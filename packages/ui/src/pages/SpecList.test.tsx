import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { SpecList } from './SpecList';
import type { DocSummary } from '../api/types';
import type { SessionPayload } from '../api/client';
import { tagAc } from '@memex-ai-ac/vitest';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-118/acs/ac-${n}`;

// Surfaces the current location.search so URL-reflection assertions can read it.
function LocationDisplay() {
  const loc = useLocation();
  return <div data-testid="location-search">{loc.search}</div>;
}

// `useDocChangeStream` opens a real EventSource — stub so the test stays
// hermetic. The test only cares that the specs render once.
vi.mock('../hooks/useDocChangeStream', () => ({
  useDocChangeStream: () => {},
}));

const fetchDocsMock = vi.fn();
vi.mock('../api/client', () => ({
  fetchDocs: (...args: unknown[]) => fetchDocsMock(...args),
  updateDocStatus: vi.fn(),
  archiveDoc: vi.fn(),
}));

// NewSpecModal pulls in heavy chat plumbing — stub so the test stays focused
// on the list rendering behavior. The stub records the props SpecList passes so
// spec-482 can assert the board opts into land-on-Spec (openOnCreate).
const { newSpecModalProps } = vi.hoisted(() => ({
  newSpecModalProps: { value: null as Record<string, unknown> | null },
}));
vi.mock('../components/NewSpecModal', () => ({
  NewSpecModal: (props: Record<string, unknown>) => {
    newSpecModalProps.value = props;
    return null;
  },
}));

vi.mock('../components/ShareModal', () => ({
  ShareModal: () => null,
}));

vi.mock('../components/RenameSpecDialog', () => ({
  RenameSpecDialog: () => null,
}));

vi.mock('../components/MoveSpecDialog', () => ({
  MoveSpecDialog: () => null,
}));

// AuthContext is consulted to decide whether to render CreateOrgBanner and (via
// useIsFeatureHidden) whether the pause feature is hidden. `mockSession` is a
// mutable holder so individual tests can drive the session's `hiddenFeatures`
// without re-mocking the module; it defaults to null (no session → nothing
// hidden), matching the original behaviour every existing test relies on.
// `vi.mock` is hoisted, so the holder is declared inside `vi.hoisted` and reset
// per-test in `beforeEach`.
const { mockSession } = vi.hoisted(() => ({
  mockSession: { value: null as SessionPayload | null },
}));
vi.mock('../components/AuthContext', () => ({
  useAuth: () => ({ session: mockSession.value }),
}));

// useMemexAccess gates the per-card SpecMenu (which hosts the Pause/Unpause
// item) behind write access. It normally derives `canWrite` from the tenant URL
// in window.location, which jsdom pins to "/" — so the menu would never render
// here. A mutable holder lets the spec-147 menu test grant write access without
// disturbing the other suites (default false === today's anonymous behaviour).
const { mockCanWrite } = vi.hoisted(() => ({ mockCanWrite: { value: false } }));
vi.mock('../hooks/useMemexAccess', () => ({
  useMemexAccess: () => ({
    isAuthenticated: false,
    membership: null,
    canWrite: mockCanWrite.value,
    isReadOnly: !mockCanWrite.value,
    isVisitedReadOnly: false,
  }),
}));

// CreateOrgBanner is hidden by the showPersonalBanner guard in these tests
// (session=null), but the stub keeps the import edge clean.
vi.mock('../components/CreateOrgBanner', () => ({
  CreateOrgBanner: () => null,
}));

function spec(overrides: Partial<DocSummary> = {}): DocSummary {
  return {
    id: 's-1',
    handle: 'doc-1',
    title: 'Untitled spec',
    docType: 'spec',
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
  // Default to no session, i.e. today's behaviour.
  mockSession.value = null;
  // Default read-only → matches the pre-existing anonymous-session suites.
  mockCanWrite.value = false;
});

describe('SpecList', () => {
  it('queries the server with type=spec', async () => {
    fetchDocsMock.mockResolvedValueOnce([]);

    render(
      <MemoryRouter>
        <SpecList />
      </MemoryRouter>
    );

    await waitFor(() => {
      // SpecList opts into the acHealth roll-up (b-66), the assignees roll-up
      // (spec-118 ac-18), AND the tags roll-up (spec-136 t-4) via the include
      // flags so the board renders the per-Spec health accent, assignee avatars,
      // and tag chips in one round-trip.
      expect(fetchDocsMock).toHaveBeenCalledWith('spec', {
        include: ['acHealth', 'assignees', 'tags'],
      });
    });
  });

  // User-reported: with the Done column expanded the board overflowed the
  // viewport and clipped — no way to scroll right. The board row must scroll
  // horizontally, and columns need a floor width (flex min-width:auto would
  // otherwise let card content dictate an unshrinkable minimum).
  it('the board scrolls horizontally and columns carry a min width', async () => {
    fetchDocsMock.mockResolvedValueOnce([]);

    render(
      <MemoryRouter>
        <SpecList />
      </MemoryRouter>
    );

    const board = await screen.findByTestId('kanban-board');
    expect(board.className).toContain('overflow-x-auto');
    // Every expanded column (the ACTIVE_COLUMNS) carries the min-width floor.
    const draftColumn = screen.getByText('Draft').closest('div[class*="rounded-lg"]');
    expect(draftColumn?.className).toContain('min-w-56');
  });

  it('renders spec titles in the appropriate kanban column', async () => {
    fetchDocsMock.mockResolvedValueOnce([
      spec({
        id: 's-1',
        title: 'Auth migration',
        handle: 'doc-1',
        status: 'draft',
      }),
      spec({
        id: 's-2',
        title: 'Deploy SaaS edition',
        handle: 'doc-2',
        status: 'review',
      }),
    ]);

    render(
      <MemoryRouter>
        <SpecList />
      </MemoryRouter>
    );

    expect(await screen.findByText('Auth migration')).toBeInTheDocument();
    expect(screen.getByText('Deploy SaaS edition')).toBeInTheDocument();
  });

  it('shows "Promoted from <parent>" lineage when parentDocId is set', async () => {
    fetchDocsMock.mockResolvedValueOnce([
      spec({ id: 's-1', title: 'Parent spec', handle: 'doc-1' }),
      spec({
        id: 's-2',
        title: 'Child spec',
        handle: 'doc-2',
        parentDocId: 's-1',
      }),
    ]);

    render(
      <MemoryRouter>
        <SpecList />
      </MemoryRouter>
    );

    await screen.findByText('Child spec');

    const parentLabel = screen.getByTestId('spec-parent');
    expect(parentLabel).toHaveTextContent('Promoted from Parent spec');
  });

  it('falls back to the parent UUID when the parent is not in the same list', async () => {
    fetchDocsMock.mockResolvedValueOnce([
      spec({
        id: 's-2',
        title: 'Lone child',
        handle: 'doc-2',
        parentDocId: 'orphan-uuid',
      }),
    ]);

    render(
      <MemoryRouter>
        <SpecList />
      </MemoryRouter>
    );

    const parentLabel = await screen.findByTestId('spec-parent');
    expect(parentLabel).toHaveTextContent('Promoted from orphan-uuid');
  });

  // doc-12 t-13 / spec-409: archived + code-grounded filtering. Archived specs
  // never render here; the "Code-grounded only" toggle (spec-409 ac-15) narrows
  // the board to grounded specs.
  describe('archived + code-grounded filtering', () => {
    it('excludes archived specs by default', async () => {
      fetchDocsMock.mockResolvedValueOnce([
        spec({ id: 's-1', title: 'Active spec', handle: 'doc-1' }),
        spec({
          id: 's-3',
          title: 'Archived spec',
          handle: 'doc-3',
          archivedAt: '2026-05-01T00:00:00Z',
        }),
      ]);

      render(
        <MemoryRouter>
          <SpecList />
        </MemoryRouter>
      );

      expect(await screen.findByText('Active spec')).toBeInTheDocument();
      expect(screen.queryByText('Archived spec')).not.toBeInTheDocument();
    });

    it('ac-15: "Code-grounded only" toggle narrows the board to grounded specs', async () => {
      tagAc('mindset-prod/memex-building-itself/specs/spec-409/acs/ac-15');
      const user = userEvent.setup();
      fetchDocsMock.mockResolvedValue([
        spec({ id: 's-1', title: 'Grounded spec', handle: 'doc-1', groundedInCode: true }),
        spec({ id: 's-2', title: 'Ungrounded spec', handle: 'doc-2', groundedInCode: false }),
      ]);

      render(
        <MemoryRouter>
          <SpecList />
        </MemoryRouter>
      );

      // Both visible by default.
      expect(await screen.findByText('Grounded spec')).toBeInTheDocument();
      expect(screen.getByText('Ungrounded spec')).toBeInTheDocument();

      // Flip the filter: only the grounded spec remains.
      await user.click(screen.getByTestId('grounded-only-filter'));
      expect(screen.getByText('Grounded spec')).toBeInTheDocument();
      expect(screen.queryByText('Ungrounded spec')).not.toBeInTheDocument();
    });
  });
});

describe('SpecList assignees + filter (spec-118)', () => {
  const alice = { userId: 'u1', name: 'Alice', email: 'alice@x.com' };
  const bob = { userId: 'u2', name: 'Bob', email: 'bob@x.com' };

  it('renders assignee avatar(s) on the card and an Unassigned state otherwise (ac-18)', async () => {
    tagAc(AC(18));
    fetchDocsMock.mockResolvedValueOnce([
      spec({ id: 's-1', title: 'Assigned spec', handle: 'doc-1', assignees: [alice] }),
      spec({ id: 's-2', title: 'Lonely spec', handle: 'doc-2' }),
    ]);

    render(
      <MemoryRouter>
        <SpecList />
      </MemoryRouter>,
    );

    await screen.findByText('Assigned spec');
    // The assigned card shows the assignee avatar cluster + the single assignee's name.
    const cluster = screen.getByTestId('spec-assignees');
    expect(cluster).toBeInTheDocument();
    expect(within(cluster).getByText('Alice')).toBeInTheDocument();
    // The unassigned card shows the explicit Unassigned state.
    expect(screen.getByTestId('spec-unassigned')).toBeInTheDocument();
  });

  it('a URL ?assignee=<userId> filters the board to that person (ac-19)', async () => {
    tagAc(AC(19));
    fetchDocsMock.mockResolvedValueOnce([
      spec({ id: 's-1', title: 'Alice work', handle: 'doc-1', assignees: [alice] }),
      spec({ id: 's-2', title: 'Bob work', handle: 'doc-2', assignees: [bob] }),
    ]);

    render(
      <MemoryRouter initialEntries={['/?assignee=u1']}>
        <SpecList />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Alice work')).toBeInTheDocument();
    expect(screen.queryByText('Bob work')).not.toBeInTheDocument();
  });

  it('exposes an assignee filter with All / Assigned to me / per-person options, reflected in the URL (ac-19)', async () => {
    tagAc(AC(19));
    const user = userEvent.setup();
    // Persistent (not -Once): selecting an assignee re-renders and can trigger a
    // second loadDocs; a one-shot mock would resolve undefined on the 2nd call
    // and crash in `.then`. Return the same set for every call.
    fetchDocsMock.mockResolvedValue([
      spec({ id: 's-1', title: 'Alice work', handle: 'doc-1', assignees: [alice] }),
      spec({ id: 's-2', title: 'Bob work', handle: 'doc-2', assignees: [bob] }),
    ]);

    render(
      <MemoryRouter>
        <SpecList />
        <LocationDisplay />
      </MemoryRouter>,
    );

    await screen.findByText('Alice work');
    const select = screen.getByLabelText('Filter by assignee') as HTMLSelectElement;
    // Options: All, Assigned to me, and each assigned person.
    const optionLabels = Array.from(select.options).map((o) => o.textContent);
    expect(optionLabels).toEqual(expect.arrayContaining(['All', 'Assigned to me', 'Alice', 'Bob']));

    // Selecting a person reflects into the URL and filters the board.
    await user.selectOptions(select, 'u2');
    expect(screen.getByTestId('location-search').textContent).toContain('assignee=u2');
    expect(screen.getByText('Bob work')).toBeInTheDocument();
    expect(screen.queryByText('Alice work')).not.toBeInTheDocument();
  });
});

// spec-447 — the assignee filter must survive the round-trip into a spec and
// back. The filter lives in the URL (spec-118 ac-19), but the "← All specs"
// header link navigates to a BARE /specs (resolveNavTo drops the query string),
// so returning that way lost the filter. The fix mirrors the active value into
// a per-tenant sessionStorage key and restores it on mount when the URL carries
// no ?assignee. These tests render at a real tenant path so the router-aware
// tenant key resolves (parseTenantFromPathname needs /<ns>/<mx>/…).
describe('SpecList assignee filter persistence (spec-447)', () => {
  const AC447 = (n: number) =>
    `mindset-prod/memex-building-itself/specs/spec-447/acs/ac-${n}`;
  const alice = { userId: 'u1', name: 'Alice', email: 'alice@x.com' };
  const bob = { userId: 'u2', name: 'Bob', email: 'bob@x.com' };
  const TENANT = '/myorg/mymemex/specs';
  const KEY = 'specboard:assignee:myorg/mymemex';

  const twoSpecs = () => [
    spec({ id: 's-1', title: 'Alice work', handle: 'doc-1', assignees: [alice] }),
    spec({ id: 's-2', title: 'Bob work', handle: 'doc-2', assignees: [bob] }),
  ];

  beforeEach(() => {
    sessionStorage.clear();
  });

  it('mirrors the selected assignee into per-tenant sessionStorage, and clears it on "All" (ac-5)', async () => {
    tagAc(AC447(5));
    const user = userEvent.setup();
    fetchDocsMock.mockResolvedValue(twoSpecs());

    render(
      <MemoryRouter initialEntries={[TENANT]}>
        <SpecList />
      </MemoryRouter>,
    );

    await screen.findByText('Alice work');
    const select = screen.getByLabelText('Filter by assignee') as HTMLSelectElement;

    // Selecting a person persists that value under the per-tenant key.
    await user.selectOptions(select, 'u2');
    expect(sessionStorage.getItem(KEY)).toBe('u2');

    // A deliberate "All" clears the remembered value (so it is not re-applied).
    await user.selectOptions(select, 'all');
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('restores a remembered filter on mount when the URL has no ?assignee, writing it back into the URL (ac-6, ac-2)', async () => {
    tagAc(AC447(6));
    tagAc(AC447(2));
    // Simulate "I filtered earlier this session" — the round-trip that the
    // "← All specs" bare-/specs link produces.
    sessionStorage.setItem(KEY, 'u2');
    fetchDocsMock.mockResolvedValue(twoSpecs());

    render(
      <MemoryRouter initialEntries={[TENANT]}>
        <SpecList />
        <LocationDisplay />
      </MemoryRouter>,
    );

    // The remembered filter is restored: board narrows to Bob and the filter is
    // reflected back into the URL (spec-118 ac-19 preserved — still shareable).
    await waitFor(() => {
      expect(screen.getByTestId('location-search').textContent).toContain('assignee=u2');
    });
    expect(screen.getByText('Bob work')).toBeInTheDocument();
    expect(screen.queryByText('Alice work')).not.toBeInTheDocument();
  });

  it('respects a deliberate clear — after selecting "All" the filter is not re-applied (ac-3)', async () => {
    tagAc(AC447(3));
    const user = userEvent.setup();
    sessionStorage.setItem(KEY, 'u2');
    fetchDocsMock.mockResolvedValue(twoSpecs());

    render(
      <MemoryRouter initialEntries={[TENANT]}>
        <SpecList />
        <LocationDisplay />
      </MemoryRouter>,
    );

    // Mount restores the remembered u2 filter.
    await waitFor(() => {
      expect(screen.getByTestId('location-search').textContent).toContain('assignee=u2');
    });

    // The user deliberately clears it.
    const select = screen.getByLabelText('Filter by assignee') as HTMLSelectElement;
    await user.selectOptions(select, 'all');

    // Storage is cleared and the board shows everything again — the cleared
    // state is honoured, not overridden by the previously-remembered value.
    expect(sessionStorage.getItem(KEY)).toBeNull();
    await waitFor(() => {
      expect(screen.getByText('Alice work')).toBeInTheDocument();
    });
    expect(screen.getByText('Bob work')).toBeInTheDocument();
    expect(screen.getByTestId('location-search').textContent).not.toContain('assignee=');
  });

  it('does not leak a remembered filter across Memexes — a value stored under one tenant never applies to another (ac-4)', async () => {
    tagAc(AC447(4));
    // A filter remembered on a DIFFERENT Memex's board.
    sessionStorage.setItem('specboard:assignee:otherorg/othermemex', 'u2');
    fetchDocsMock.mockResolvedValue(twoSpecs());

    render(
      <MemoryRouter initialEntries={[TENANT]}>
        <SpecList />
        <LocationDisplay />
      </MemoryRouter>,
    );

    // This Memex's board opens unfiltered — the other tenant's key is never read.
    await screen.findByText('Alice work');
    expect(screen.getByText('Bob work')).toBeInTheDocument();
    expect(screen.getByTestId('location-search').textContent).not.toContain('assignee=');
  });

  it('the URL is the source of truth — an explicit ?assignee wins for the view without poisoning the remembered default (ac-6)', async () => {
    tagAc(AC447(6));
    // Storage remembers u1, but the URL explicitly asks for u2 (a shared link
    // or the browser-back path). The URL must win for THIS view...
    sessionStorage.setItem(KEY, 'u1');
    fetchDocsMock.mockResolvedValue(twoSpecs());

    render(
      <MemoryRouter initialEntries={[`${TENANT}?assignee=u2`]}>
        <SpecList />
        <LocationDisplay />
      </MemoryRouter>,
    );

    await screen.findByText('Bob work');
    expect(screen.queryByText('Alice work')).not.toBeInTheDocument();
    // ...but a URL-supplied value is NOT promoted to the remembered default:
    // opening someone else's shared ?assignee=u2 link must not overwrite the
    // user's own remembered u1, or that stranger's filter would silently become
    // the sticky default on every later bare /specs visit. Only a filter the
    // user actively selects (setAssigneeFilter) updates storage.
    await waitFor(() => {
      expect(screen.getByTestId('location-search').textContent).toContain('assignee=u2');
    });
    expect(sessionStorage.getItem(KEY)).toBe('u1');
  });

  it('surfaces an active assignee filter in the UI and shows the "Clear filters" control only when a filter is set (ac-8)', async () => {
    tagAc(AC447(8));
    const user = userEvent.setup();
    fetchDocsMock.mockResolvedValue(twoSpecs());

    render(
      <MemoryRouter initialEntries={[TENANT]}>
        <SpecList />
      </MemoryRouter>,
    );

    await screen.findByText('Alice work');
    const select = screen.getByLabelText('Filter by assignee') as HTMLSelectElement;

    // Unfiltered: the control reads as inactive and there is no clear affordance
    // (its absence is itself the "nothing is filtered" signal).
    expect(select.getAttribute('data-active')).toBe('false');
    expect(screen.queryByTestId('clear-all-filters')).not.toBeInTheDocument();

    // Applying a filter flips the control to its active (accented) state and
    // reveals the "Clear filters" button — the board can no longer look
    // unfiltered while a persisted filter is in force.
    await user.selectOptions(select, 'u2');
    expect(select.getAttribute('data-active')).toBe('true');
    expect(screen.getByTestId('clear-all-filters')).toBeInTheDocument();
  });

  it('"Clear filters" resets every board filter (assignee + tags + grounded) in one action (ac-7)', async () => {
    tagAc(AC447(7));
    const user = userEvent.setup();
    // Neither spec is code-grounded, so ?grounded=1 hides both — the board
    // starts fully narrowed by three simultaneously-active filters.
    fetchDocsMock.mockResolvedValue(twoSpecs());

    render(
      <MemoryRouter initialEntries={[`${TENANT}?assignee=u2&grounded=1&tags=priority::high`]}>
        <SpecList />
        <LocationDisplay />
      </MemoryRouter>,
    );

    // Wait for the load to settle: with grounded=1 hiding both specs, assert the
    // clear control is present (proves filters are recognised as active).
    await waitFor(() => {
      expect(screen.getByTestId('clear-all-filters')).toBeInTheDocument();
    });

    await user.click(screen.getByTestId('clear-all-filters'));

    // All three URL-reflected filters are gone and the full board is restored.
    await waitFor(() => {
      expect(screen.getByText('Alice work')).toBeInTheDocument();
    });
    expect(screen.getByText('Bob work')).toBeInTheDocument();
    const search = screen.getByTestId('location-search').textContent ?? '';
    expect(search).not.toContain('assignee=');
    expect(search).not.toContain('grounded=');
    expect(search).not.toContain('tags=');
    expect(screen.queryByTestId('clear-all-filters')).not.toBeInTheDocument();
  });
});

// Placate the unused-import linter if `act` ends up unused in some refactors.
void act;

// spec-164 dec-1 / ac-13 — list views route phase names through the shared
// display-name layer: the kanban planning column reads "Specify", never "Plan".
describe('SpecList — phase display names (spec-164)', () => {
  const AC_DISPLAY = 'mindset-prod/memex-building-itself/specs/spec-164/acs/ac-13';

  it('the planning kanban column is headed "Specify" (no "Plan" heading remains)', async () => {
    tagAc(AC_DISPLAY);
    fetchDocsMock.mockResolvedValueOnce([
      spec({ id: 's-1', title: 'Auth migration', handle: 'doc-1', status: 'specify' }),
    ]);

    render(
      <MemoryRouter>
        <SpecList />
      </MemoryRouter>
    );

    expect(await screen.findByText('Auth migration')).toBeInTheDocument();
    expect(screen.getByText('Specify')).toBeInTheDocument();
    expect(screen.queryByText('Plan')).not.toBeInTheDocument();
  });
});

// spec-482 (dec-4, ac-24): the board modal — shared by the ?new=1 onboarding
// deep-link and the "+ New Spec" button — must opt into land-on-Spec so a new
// user lands directly on the created Spec instead of the manual "Open Spec /
// Close" completion footer. The navigation itself lives in NewSpecModal (covered
// by spec-470's hero-path tests); here we assert SpecList wires openOnCreate.
describe('SpecList — land on created Spec (spec-482)', () => {
  const AC_LANDING = 'mindset-prod/memex-building-itself/specs/spec-482/acs/ac-24';

  it('the ?new=1 onboarding entry passes openOnCreate so creation lands on the Spec', async () => {
    tagAc(AC_LANDING);
    // ac-3 (scope): landing directly on the created Spec — openOnCreate is the
    // mechanism; the e2e journey (t-10) is the end-to-end proof.
    tagAc('mindset-prod/memex-building-itself/specs/spec-482/acs/ac-3');
    // The onboarding entry is a WRITER's path (spec-596 t-5 gates it on canWrite).
    mockCanWrite.value = true;
    newSpecModalProps.value = null;
    fetchDocsMock.mockResolvedValue([]);

    render(
      <MemoryRouter initialEntries={['/ns/mx/specs?new=1']}>
        <SpecList />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(newSpecModalProps.value?.openOnCreate).toBe(true);
    });
  });

  it('spec-596: ?new=1 does not open the create modal for a read-only viewer (ac-6)', async () => {
    tagAc('mindset-prod/memex-building-itself/specs/spec-596/acs/ac-6');
    mockCanWrite.value = false;
    newSpecModalProps.value = null;
    fetchDocsMock.mockResolvedValue([]);

    render(
      <MemoryRouter initialEntries={['/ns/mx/specs?new=1']}>
        <SpecList />
      </MemoryRouter>
    );

    await waitFor(() => expect(fetchDocsMock).toHaveBeenCalled());
    expect(newSpecModalProps.value?.open ?? false).toBe(false);
  });

  it('the board "+ New Spec" entry does NOT auto-land (spec-230 flow preserved)', async () => {
    tagAc(AC_LANDING);
    newSpecModalProps.value = null;
    fetchDocsMock.mockResolvedValue([]);

    render(
      <MemoryRouter initialEntries={['/ns/mx/specs']}>
        <SpecList />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(newSpecModalProps.value).not.toBeNull();
    });
    // No ?new=1 → landOnCreate stays false → the manual "Open Spec" footer path.
    expect(newSpecModalProps.value?.openOnCreate).toBeFalsy();
  });
});
