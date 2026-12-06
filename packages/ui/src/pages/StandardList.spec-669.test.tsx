// spec-669: the Standards page as a person meets it. Browse by discipline, plain-language
// cards, one quiet line on what is waiting, and a search that shows what the coding
// agent would be told for a piece of work (dec-9).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { StandardList } from './StandardList';
import type { DocSummary } from '../api/types';
import type {
  AgentPreviewResponse,
  AgentPreviewStandard,
  Discipline,
  StandardsSearchResult,
} from '../api/standards';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-669/acs/ac-${n}`;

vi.mock('../hooks/useDocChangeStream', () => ({ useDocChangeStream: () => {} }));
const fetchDocsMock = vi.fn();
vi.mock('../api/client', () => ({ fetchDocs: (...args: unknown[]) => fetchDocsMock(...args) }));
const disciplinesMock = vi.fn();
const searchMock = vi.fn();
const previewMock = vi.fn();
vi.mock('../api/standards', () => ({
  fetchStandardDisciplines: () => disciplinesMock(),
  searchStandards: (...args: unknown[]) => searchMock(...args),
  previewAgentStandards: (...args: unknown[]) => previewMock(...args),
}));
vi.mock('../components/ChatPanel', () => ({ ChatPanel: () => null }));
vi.mock('../components/chat/OpeningStandardsController', () => ({ OpeningStandardsController: () => null }));
vi.mock('../components/PageHeader', () => ({
  PageHeader: ({ title, actions }: { title: string; actions?: React.ReactNode }) => (
    <div>
      <h1>{title}</h1>
      {actions}
    </div>
  ),
}));
const sendMessageMock = vi.fn();
vi.mock('../components/ChatContext', async (original) => ({
  ...(await original<typeof import('../components/ChatContext')>()),
  useChat: () => ({ sendMessage: sendMessageMock }),
}));
const anonymousMock = vi.fn<() => object | null>(() => null);
vi.mock('../components/PublicMemexContext', async (original) => ({
  ...(await original<typeof import('../components/PublicMemexContext')>()),
  useAnonymousPublicMemex: () => anonymousMock(),
}));

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="loc">{`${loc.pathname}${loc.search}`}</div>;
}

let n = 0;
function standard(
  handle: string,
  disciplines: Array<[key: string, name: string, clauses: number]>,
  extra: Partial<DocSummary> = {},
): DocSummary {
  n += 1;
  return {
    id: `doc-${n}`,
    handle,
    title: `The formal rule of ${handle}`,
    docType: 'standard',
    status: 'approved',
    parentDocId: null,
    createdAt: '2026-01-01T00:00:00Z',
    statusChangedAt: '2026-01-01T00:00:00Z',
    sectionCount: 1,
    archivedAt: null,
    tags: [],
    disciplines: disciplines.map(([key, name, clauseCount]) => ({ key, name, clauseCount })),
    ...extra,
  };
}

const VOCABULARY: Discipline[] = [
  { key: 'security', name: 'Security', description: 'Who may see and change what. More guidance.' },
  { key: 'api-design', name: 'API design', description: 'The contract others call.' },
  { key: 'accessibility', name: 'Accessibility', description: 'Usable by everyone.' },
];

function result(handle: string, extra: Partial<StandardsSearchResult> = {}): StandardsSearchResult {
  return {
    handle,
    path: `/standards/${handle}`,
    title: `The formal rule of ${handle}`,
    shortName: `Short ${handle}`,
    plainSummary: `What ${handle} asks, plainly.`,
    driftCount: 0,
    proposedChangeCount: 0,
    clause: {
      handle: 'cl-3',
      ref: `acme/main/standards/${handle}/clauses/cl-3`,
      body: 'A delete endpoint returns 404 to a caller who cannot see the row.',
      highlights: [{ start: 2, end: 8 }],
      disciplines: [
        { key: 'security', name: 'Security' },
        { key: 'api-design', name: 'API design' },
      ],
    },
    ...extra,
  };
}

function mount(entry = '/') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <StandardList />
      <LocationProbe />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  anonymousMock.mockReturnValue(null);
  disciplinesMock.mockResolvedValue(VOCABULARY);
});

describe('spec-669: browse by discipline', () => {
  it('opens the picked discipline as its own view with only its Standards, and names the disciplines with none', async () => {
    tagAc(AC(2));
    fetchDocsMock.mockResolvedValue([
      standard('std-1', [['security', 'Security', 4]]),
      standard('std-2', [['security', 'Security', 1], ['api-design', 'API design', 3]]),
      standard('std-3', [['api-design', 'API design', 1]]),
    ]);
    mount();
    const handles = () =>
      screen.getAllByTestId('standard-card').map((c) => within(c).getByText(/^std-/).textContent);

    // Landing: the tiles, and no Standards until a discipline is picked.
    const tiles = await screen.findAllByTestId('discipline-tile');
    expect(tiles).toHaveLength(2);
    expect(screen.queryByTestId('standard-card')).not.toBeInTheDocument();

    // A discipline nobody has written a rule for is named, with a way to draft one.
    const uncovered = await screen.findByTestId('standards-uncovered');
    expect(uncovered).toHaveTextContent('No rules yet for Accessibility.');

    // Picking one opens it in place of the tiles, in the URL. Most-tagged Standard first.
    fireEvent.click(within(tiles[0]).getByRole('link'));
    expect(screen.getByTestId('loc').textContent).toContain('discipline=security');
    expect(screen.getByTestId('selected-discipline-name')).toHaveTextContent('Security');
    expect(handles()).toEqual(['std-1', 'std-2']);
    expect(screen.queryByTestId('discipline-tile')).not.toBeInTheDocument();

    // Back to the tiles, then the other discipline: std-2 sits under both.
    fireEvent.click(screen.getByTestId('standards-discipline-back'));
    fireEvent.click(within(screen.getAllByTestId('discipline-tile')[1]).getByRole('link'));
    expect(screen.getByTestId('selected-discipline-name')).toHaveTextContent('API design');
    expect(handles()).toEqual(['std-2', 'std-3']);

    fireEvent.click(screen.getByTestId('standards-discipline-back'));
    fireEvent.click(screen.getByTestId('standards-draft-with-agent'));
    expect(await screen.findByTestId('standards-assistant-panel')).toBeInTheDocument();
  });

  it('falls back to the tiles when the link names a discipline that does not exist', async () => {
    tagAc(AC(2));
    fetchDocsMock.mockResolvedValue([standard('std-1', [['security', 'Security', 1]])]);
    mount('/?discipline=nope');
    expect(await screen.findByTestId('discipline-tile')).toBeInTheDocument();
    expect(screen.queryByTestId('standard-card')).not.toBeInTheDocument();
  });

  it('offers an anonymous reader no way to draft with an agent they do not have', async () => {
    tagAc(AC(2));
    anonymousMock.mockReturnValue({});
    fetchDocsMock.mockResolvedValue([standard('std-1', [['security', 'Security', 1]])]);
    mount();
    expect(await screen.findByTestId('standards-uncovered')).toBeInTheDocument();
    expect(screen.queryByTestId('standards-draft-with-agent')).not.toBeInTheDocument();
  });

  it('shows every Standard as one list when none has a discipline', async () => {
    tagAc(AC(17));
    fetchDocsMock.mockResolvedValue([standard('std-1', []), standard('std-2', [])]);
    mount();
    expect(await screen.findAllByTestId('standard-card')).toHaveLength(2);
    expect(screen.queryByTestId('discipline-tile')).not.toBeInTheDocument();
  });

  it('still builds the tiles when the vocabulary read fails', async () => {
    tagAc(AC(2));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    disciplinesMock.mockRejectedValue(new Error('down'));
    fetchDocsMock.mockResolvedValue([standard('std-1', [['security', 'Security', 1]])]);
    mount('/?discipline=security');
    expect(await screen.findByTestId('selected-discipline-name')).toHaveTextContent('Security');
  });
});

describe('spec-669: a Standard in plain language', () => {
  it('shows the short name and the plain sentence, not the formal rule', async () => {
    tagAc(AC(3));
    fetchDocsMock.mockResolvedValue([
      standard('std-7', [['security', 'Security', 1]], {
        shortName: 'Hide what you may not see',
        plainSummary: 'A caller with no access is told the thing does not exist.',
      }),
    ]);
    mount('/?discipline=security');
    const card = await screen.findByTestId('standard-card');
    expect(within(card).getByTestId('standard-card-name')).toHaveTextContent('Hide what you may not see');
    expect(within(card).getByTestId('standard-card-summary')).toHaveTextContent(
      'A caller with no access is told the thing does not exist.',
    );
    expect(card).not.toHaveTextContent('The formal rule of std-7');
    expect(card).toHaveTextContent('std-7');
  });

  it('falls back to the title when there is no short name, and shows no sentence when there is none', async () => {
    tagAc(AC(7));
    tagAc(AC(3));
    fetchDocsMock.mockResolvedValue([standard('std-8', [['security', 'Security', 1]])]);
    mount('/?discipline=security');
    const card = await screen.findByTestId('standard-card');
    expect(within(card).getByTestId('standard-card-name')).toHaveTextContent('The formal rule of std-8');
    expect(within(card).queryByTestId('standard-card-summary')).not.toBeInTheDocument();
    // Still a link to the Standard.
    expect(card).toHaveAttribute('href', expect.stringContaining('/standards/std-8'));
  });
});

describe('spec-669: what is waiting', () => {
  const docs = () => [
    standard('std-1', [['security', 'Security', 2]], { driftCount: 2, proposedChangeCount: 1 }),
    standard('std-2', [['security', 'Security', 1]], { proposedChangeCount: 1 }),
    standard('std-3', [['security', 'Security', 1]]),
  ];

  it('gives each square one of two states with a name, and says the kind in words on the card', async () => {
    tagAc(AC(15));
    fetchDocsMock.mockResolvedValue(docs());
    mount();
    const squares = await screen.findAllByTestId('standard-square');
    // The badges are on the cards, inside the discipline.
    fireEvent.click(screen.getByRole('link', { name: /Security/ }));
    expect(squares.map((s) => s.getAttribute('data-state'))).toEqual(['waiting', 'waiting', 'holding']);
    expect(squares[0]).toHaveAccessibleName('std-1 The formal rule of std-1: drift or a rule change waiting');
    expect(squares[2]).toHaveAccessibleName('std-3 The formal rule of std-3: holding');
    // Shape as well as colour: the two states do not share a shape class.
    expect(squares[0].className).toContain('rounded-full');
    expect(squares[2].className).not.toContain('rounded-full');

    const badges = screen.getAllByTestId('standard-waiting-badge');
    expect(badges.map((b) => b.textContent)).toEqual(['2 drift · 1 rule change', '1 rule change']);
    // spec-669 ac-29: the place is called the Inbox.
    expect(badges[0].getAttribute('title')).toBe('2 drift · 1 rule change — open in the Inbox');
  });

  it('says it once, quietly, below the search, and links to the Drift Inbox', async () => {
    tagAc(AC(4));
    fetchDocsMock.mockResolvedValue(docs());
    mount();
    const line = await screen.findByTestId('standards-waiting-line');
    expect(line).toHaveTextContent('2 Standards need a decision: 2 drift reports, 2 rule changes');
    expect(line).toHaveAttribute('href', expect.stringContaining('/inbox?tab=drift'));
    // It comes after the search box in the page, not above it.
    const search = screen.getByTestId('standards-search');
    expect(search.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(screen.getByRole('link', { name: /Security/ }));
    fireEvent.click(screen.getAllByTestId('standard-waiting-badge')[1]);
    expect(screen.getByTestId('loc').textContent).toContain('/inbox?tab=drift&doc=std-2');
  });

  it('says nothing when nothing is waiting', async () => {
    tagAc(AC(4));
    fetchDocsMock.mockResolvedValue([standard('std-3', [['security', 'Security', 1]])]);
    mount();
    await screen.findByTestId('discipline-tile');
    expect(screen.queryByTestId('standards-waiting-line')).not.toBeInTheDocument();
  });
});

function given(handle: string, extra: Partial<AgentPreviewStandard> = {}): AgentPreviewStandard {
  return {
    handle,
    path: `acme/main/standards/${handle}`,
    title: `The formal rule of ${handle}`,
    shortName: `Short ${handle}`,
    plainSummary: `What ${handle} asks, plainly.`,
    driftCount: 0,
    proposedChangeCount: 0,
    disciplines: [
      { key: 'security', name: 'Security' },
      { key: 'api-design', name: 'API design' },
    ],
    inFull: true,
    sections: [
      {
        title: 'Rule',
        clauses: [
          { handle: 'cl-3', ref: `acme/main/standards/${handle}/clauses/cl-3` },
          { handle: 'cl-4', ref: `acme/main/standards/${handle}/clauses/cl-4` },
        ],
        content: 'A delete endpoint returns 404 to a caller who cannot see the row.',
        highlights: [{ start: 2, end: 8 }],
      },
    ],
    ...extra,
  };
}

const READOUT = '\n2 standards govern this work. The implicated sections are inlined below…\n▸ std-7 — "The formal rule of std-7"';

describe('spec-669 dec-9: what will my agent be told?', () => {
  // The agent's lookup, as the server shows it: two given in full, one only named.
  const preview: AgentPreviewResponse = {
    disciplines: [
      { key: 'security', name: 'Security', suggested: true, selected: true },
      { key: 'api-design', name: 'API design', suggested: false, selected: false },
      { key: 'accessibility', name: 'Accessibility', suggested: false, selected: false },
    ],
    rankerModel: 'keyless-density',
    standards: [
      given('std-7'),
      given('std-9', { disciplines: [], sections: [{ ...given('std-9').sections[0], highlights: [], clauses: [] }] }),
      given('std-12', { inFull: false, sections: [] }),
    ],
    readout: READOUT,
  };

  async function search(query = 'adding an endpoint that deletes something') {
    fetchDocsMock.mockResolvedValue([standard('std-7', [['security', 'Security', 1]])]);
    mount();
    await screen.findByTestId('discipline-tile');
    fireEvent.change(screen.getByTestId('standards-search'), { target: { value: query } });
    fireEvent.click(screen.getByTestId('standards-search-submit'));
    return screen.findByTestId('standards-search-results');
  }

  it('asks the question in the box, and checks on submit', async () => {
    tagAc(AC(1));
    fetchDocsMock.mockResolvedValue([standard('std-7', [['security', 'Security', 1]])]);
    mount();
    await screen.findByTestId('discipline-tile');
    expect(screen.getByRole('heading', { name: 'What will my agent be told?' })).toBeInTheDocument();
    expect(screen.getByTestId('standards-search-submit')).toHaveTextContent(/^Check$/);
    expect(screen.queryByText('Vector search')).not.toBeInTheDocument();
  });

  it('shows what the agent would be given, in its order: the full ones with their sections, the rest named', async () => {
    tagAc(AC(1));
    tagAc(AC(31));
    tagAc(AC(12));
    previewMock.mockResolvedValue(preview);
    await search();

    expect(previewMock).toHaveBeenCalledTimes(1);
    expect(previewMock.mock.calls[0][0]).toBe('adding an endpoint that deletes something');
    // No discipline chosen yet: the server suggests them.
    expect(previewMock.mock.calls[0][1]).toMatchObject({ facets: null });
    expect(screen.getByTestId('loc').textContent).toContain('q=adding');

    expect(screen.getByTestId('standards-search-headline')).toHaveTextContent('Your agent would be given 3 Standards');
    const full = screen.getAllByTestId('search-result');
    expect(full.map((r) => within(r).getByRole('heading', { level: 4 }).textContent)).toEqual(['Short std-7', 'Short std-9']);
    for (const r of full) {
      expect(r).toHaveTextContent('In full');
      expect(r).toHaveTextContent('Rule');
      expect(r).toHaveTextContent('A delete endpoint returns 404 to a caller who cannot see the row.');
    }
    // The clause refs the agent is told to cite.
    expect(full[0]).toHaveTextContent('cl-3');
    expect(full[0]).toHaveTextContent('cl-4');
    // The rest are named, with no text: the agent is only pointed to them.
    const named = screen.getAllByTestId('search-result-named');
    expect(named).toHaveLength(1);
    expect(named[0]).toHaveTextContent('Short std-12');
    expect(named[0]).toHaveTextContent('std-12');
    expect(named[0]).not.toHaveTextContent('A delete endpoint');
    // The browse sections give way to the results.
    expect(screen.queryByTestId('discipline-tile')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('standards-search-back'));
    expect(await screen.findByTestId('discipline-tile')).toBeInTheDocument();
  });

  it('returns to browsing when the search box is emptied', async () => {
    tagAc(AC(1));
    previewMock.mockResolvedValue(preview);
    await search();
    fireEvent.change(screen.getByTestId('standards-search'), { target: { value: '' } });
    expect(await screen.findByTestId('discipline-tile')).toBeInTheDocument();
    expect(screen.queryByTestId('standards-search-results')).not.toBeInTheDocument();
    expect(screen.getByTestId('loc').textContent).not.toContain('q=');
  });

  it('does not look anything up while a person is still typing', async () => {
    tagAc(AC(9));
    fetchDocsMock.mockResolvedValue([standard('std-7', [['security', 'Security', 1]])]);
    mount();
    await screen.findByTestId('discipline-tile');
    fireEvent.change(screen.getByTestId('standards-search'), { target: { value: 'adding an endpoint' } });
    expect(previewMock).not.toHaveBeenCalled();
    expect(searchMock).not.toHaveBeenCalled();
  });

  it('names, as chips, the chosen disciplines each Standard governs, and no "why it applies" line', async () => {
    tagAc(AC(11));
    previewMock.mockResolvedValue(preview);
    await search();
    const [tagged, untagged] = screen.getAllByTestId('search-result');
    expect(within(tagged).getAllByTestId('search-result-discipline').map((c) => c.textContent)).toEqual([
      'Security',
      'API design',
    ]);
    expect(within(untagged).queryAllByTestId('search-result-discipline')).toHaveLength(0);
    expect(screen.queryByText(/Applies because/)).not.toBeInTheDocument();
  });

  it('marks exactly the ranges the server sent, and nothing when it sent none', async () => {
    tagAc(AC(13));
    previewMock.mockResolvedValue(preview);
    await search();
    const [withWords, byMeaning] = screen.getAllByTestId('search-result');
    expect([...withWords.querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['delete']);
    expect(byMeaning.querySelectorAll('mark')).toHaveLength(0);
  });

  it('shows the suggested disciplines as chosen, and reruns with exactly the person\'s choice', async () => {
    tagAc(AC(35));
    previewMock.mockResolvedValue(preview);
    await search();
    const chips = screen.getAllByTestId('search-discipline-toggle');
    expect(chips.map((c) => c.textContent)).toEqual(['Security', 'API design', 'Accessibility']);
    expect(chips.map((c) => c.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false']);
    expect(screen.getByTestId('search-disciplines')).toHaveTextContent(/suggested from your words/i);

    previewMock.mockResolvedValue({
      ...preview,
      disciplines: preview.disciplines.map((d) => ({ ...d, suggested: false, selected: d.key !== 'accessibility' })),
    });
    fireEvent.click(chips[1]);
    await waitFor(() => expect(previewMock).toHaveBeenCalledTimes(2));
    expect(previewMock.mock.calls.at(-1)?.[1]).toMatchObject({ facets: ['security', 'api-design'] });
    expect(decodeURIComponent(screen.getByTestId('loc').textContent ?? '')).toContain('facets=security,api-design');

    // Turning every discipline off is a choice too: the lookup runs on the words alone.
    previewMock.mockResolvedValue({
      ...preview,
      disciplines: preview.disciplines.map((d) => ({ ...d, suggested: false, selected: d.key === 'security' })),
    });
    await waitFor(() =>
      expect(screen.getAllByTestId('search-discipline-toggle')[1]).toHaveAttribute('aria-pressed', 'true'),
    );
    fireEvent.click(screen.getAllByTestId('search-discipline-toggle')[1]);
    await waitFor(() => expect(previewMock).toHaveBeenCalledTimes(3));
    expect(previewMock.mock.calls.at(-1)?.[1]).toMatchObject({ facets: ['security'] });
  });

  it('a new search drops the earlier choice and is suggested afresh', async () => {
    tagAc(AC(35));
    previewMock.mockResolvedValue(preview);
    fetchDocsMock.mockResolvedValue([standard('std-7', [['security', 'Security', 1]])]);
    mount('/?q=first&facets=accessibility');
    await screen.findByTestId('standards-search-results');
    expect(previewMock.mock.calls[0][1]).toMatchObject({ facets: ['accessibility'] });
    fireEvent.change(screen.getByTestId('standards-search'), { target: { value: 'second' } });
    fireEvent.click(screen.getByTestId('standards-search-submit'));
    await screen.findByTestId('standards-search-results');
    expect(previewMock.mock.calls.at(-1)).toEqual(['second', expect.objectContaining({ facets: null })]);
    expect(screen.getByTestId('loc').textContent).not.toContain('facets=');
  });

  it('shows and copies exactly what the agent sees', async () => {
    tagAc(AC(36));
    const writeText = vi.fn(() => Promise.resolve());
    Object.assign(navigator, { clipboard: { writeText } });
    previewMock.mockResolvedValue(preview);
    await search();
    expect(screen.queryByTestId('search-readout')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Copy exactly what your agent sees' }));
    expect(writeText).toHaveBeenCalledWith(READOUT.trim());
    expect(screen.getByTestId('search-readout').textContent).toBe(READOUT.trim());
    expect(await screen.findByText('Copied')).toBeInTheDocument();
  });

  it('still shows the readout, and says so, when the browser refuses the clipboard', async () => {
    tagAc(AC(36));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    Object.assign(navigator, { clipboard: { writeText: vi.fn(() => Promise.reject(new Error('denied'))) } });
    previewMock.mockResolvedValue(preview);
    await search();
    fireEvent.click(screen.getByRole('button', { name: 'Copy exactly what your agent sees' }));
    expect(screen.getByTestId('search-readout').textContent).toBe(READOUT.trim());
    expect(await screen.findByText(/did not allow copying/)).toBeInTheDocument();
  });

  it('hands the search and its Standards to the Standards agent to ask about', async () => {
    tagAc(AC(10));
    tagAc(AC(19));
    tagAc(AC(36));
    previewMock.mockResolvedValue(preview);
    await search();
    // Nothing is sent until the person asks: the results stand on their own.
    expect(sendMessageMock).not.toHaveBeenCalled();
    expect(screen.queryByText(/Summarise/)).not.toBeInTheDocument();

    const ask = screen.getByTestId('standards-search-ask');
    expect(ask).toHaveTextContent('Ask about these rules');
    // The agent panel exists at desktop width only, and so does the way into it.
    expect(ask.parentElement?.className).toContain('hidden md:inline-flex');
    fireEvent.click(ask);
    expect(sendMessageMock).toHaveBeenCalledTimes(1);
    const sent = sendMessageMock.mock.calls[0][0] as string;
    expect(sent).toContain('adding an endpoint that deletes something');
    expect(sent).toContain('std-7 Short std-7');
    expect(sent).toContain('acme/main/standards/std-7/clauses/cl-3');
    expect(sent).toContain('std-9');
    expect(sent).toContain('std-12');
  });

  it('points a question to the Standards agent, and sends it there on request', async () => {
    tagAc(AC(36));
    previewMock.mockResolvedValue(preview);
    await search('Should a delete endpoint log the caller?');
    const nudge = screen.getByTestId('standards-search-question');
    expect(nudge).toHaveTextContent(/reads like a question/i);
    fireEvent.click(within(nudge).getByRole('button'));
    const sent = sendMessageMock.mock.calls[0][0] as string;
    expect(sent).toContain('Should a delete endpoint log the caller?');
  });

  it('shows no question line for a description of work', async () => {
    tagAc(AC(36));
    previewMock.mockResolvedValue(preview);
    await search();
    expect(screen.queryByTestId('standards-search-question')).not.toBeInTheDocument();
  });

  it('shows an anonymous reader the results, without the agent controls', async () => {
    tagAc(AC(10));
    tagAc(AC(19));
    anonymousMock.mockReturnValue({});
    previewMock.mockResolvedValue(preview);
    await search('Should a delete endpoint log the caller?');
    expect(screen.getAllByTestId('search-result')).toHaveLength(2);
    expect(screen.queryByTestId('standards-search-ask')).not.toBeInTheDocument();
    expect(screen.queryByTestId('standards-search-question')).not.toBeInTheDocument();
    // Copying needs no agent: it stays.
    expect(screen.getByRole('button', { name: 'Copy exactly what your agent sees' })).toBeInTheDocument();
  });

  it('says so when nothing comes back, and still offers the exact-text search', async () => {
    tagAc(AC(1));
    tagAc(AC(31));
    previewMock.mockResolvedValue({ ...preview, standards: [], readout: '' });
    await search('knitting');
    expect(screen.getByTestId('standards-search-headline')).toHaveTextContent('No Standards match this');
    expect(screen.queryByTestId('standards-search-ask')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy exactly what your agent sees' })).not.toBeInTheDocument();
    expect(screen.getByTestId('standards-search-exact')).toBeInTheDocument();
  });

  it('falls back to exact wording, quoting one clause per Standard', async () => {
    tagAc(AC(5));
    tagAc(AC(12));
    previewMock.mockResolvedValue(preview);
    await search();
    searchMock.mockResolvedValue({ results: [result('std-7')] });
    fireEvent.click(screen.getByTestId('standards-search-exact'));
    expect(await screen.findByText(/1 Standard uses the words/)).toBeInTheDocument();
    expect(searchMock.mock.calls.at(-1)?.[1]).toMatchObject({ exact: true });
    expect(screen.getByTestId('loc').textContent).toContain('exact=1');
    const [only] = screen.getAllByTestId('search-result');
    expect(only).toHaveTextContent('cl-3');
    expect(screen.queryByTestId('standards-search-exact')).not.toBeInTheDocument();
    expect(screen.queryByTestId('search-disciplines')).not.toBeInTheDocument();
  });

  it('says the lookup failed and retries on request', async () => {
    tagAc(AC(1));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    previewMock.mockRejectedValueOnce(new Error('boom'));
    fetchDocsMock.mockResolvedValue([standard('std-7', [['security', 'Security', 1]])]);
    mount('/?q=deleting');
    expect(await screen.findByTestId('standards-search-failed')).toHaveTextContent('The search did not complete.');
    previewMock.mockResolvedValue(preview);
    fireEvent.click(screen.getByTestId('standards-search-retry'));
    expect(await screen.findByTestId('standards-search-results')).toBeInTheDocument();
  });
});

// ac-33: every Standard once, from the link beside the browse heading.
describe('spec-669: every Standard once, from beside the discipline heading', () => {
  it('lists each Standard once, whatever its disciplines, and Back returns to the tiles', async () => {
    tagAc(AC(33));
    fetchDocsMock.mockResolvedValue([
      standard('std-7', [['security', 'Security', 2], ['api-design', 'API design', 1]]),
      standard('std-8', [['accessibility', 'Accessibility', 1]]),
      standard('std-9', []),
    ]);
    mount();
    await screen.findAllByTestId('discipline-tile');
    const all = screen.getByTestId('standards-all-link');
    expect(all).toHaveTextContent('All Standards');
    fireEvent.click(all);
    expect(screen.getByTestId('loc').textContent).toContain('discipline=all');
    expect(await screen.findByTestId('selected-discipline-name')).toHaveTextContent('All Standards');
    expect(screen.getAllByTestId('standard-card').map((c) => within(c).getByText(/^std-/).textContent)).toEqual([
      'std-7',
      'std-8',
      'std-9',
    ]);
    // No extra tile: the link is the way in.
    expect(screen.queryByText(/^All Standards$/, { selector: '[data-testid="discipline-tile"] *' })).toBeNull();
    fireEvent.click(screen.getByTestId('standards-discipline-back'));
    expect(await screen.findAllByTestId('discipline-tile')).not.toHaveLength(0);
  });
});

// ac-32 (dec-7): the card keeps attribution, and "unattributed" is on the Standard's page.
describe('spec-669: the card keeps attribution, not the "unattributed" marker', () => {
  it('shows chips and "Memex default" on cards, and no "unattributed"', async () => {
    tagAc(AC(32));
    fetchDocsMock.mockResolvedValue([
      standard('std-1', [['security', 'Security', 1]], { memexDefault: true }),
      standard('std-2', [['security', 'Security', 1]]),
      standard('std-3', [['security', 'Security', 1]], {
        tags: [{ id: 't-1', name: 'memex-ai', color: null, kind: 'repo' } as never],
      }),
    ]);
    mount('/?discipline=security');
    await screen.findAllByTestId('standard-card');
    expect(screen.getAllByTestId('standard-memex-default')).toHaveLength(1);
    expect(screen.getAllByTestId('tag-chip')).toHaveLength(1);
    expect(screen.queryByTestId('standard-unattributed')).not.toBeInTheDocument();
    expect(screen.queryByText('unattributed')).not.toBeInTheDocument();
  });
});
