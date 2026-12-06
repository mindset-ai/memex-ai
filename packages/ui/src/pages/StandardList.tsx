import { useEffect, useState, useCallback, useMemo, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { fetchDocs } from '../api/client';
import { fetchStandardDisciplines, type Discipline } from '../api/standards';
import { type DocSummary } from '../api/types';
import { useListChangeStream } from '../hooks/useListChangeStream';
import { tenantPath } from '../utils/tenantUrl';
import { useStandardNavigation } from './useStandardNavigation';
import { PageHeader } from '../components/PageHeader';
import { useFirstRun } from '../components/features/useFirstRun';
import { useAnonymousPublicMemex } from '../components/PublicMemexContext';
import { TagChip } from '../components/TagChip';
import { ChatPanel } from '../components/ChatPanel';
import { ResizableChatRail } from '../components/chat/ResizableChatRail';
import { OpeningStandardsController } from '../components/chat/OpeningStandardsController';
import { AskButton } from '../components/chat/AskButton';
import { useAgentPanel } from '../components/chat/agentPanel';
import { PromptButton } from '../components/PromptButton';
import { Button } from '../components/ui';
import {
  groupByDiscipline,
  isWaiting,
  listInWords,
  waitingSummary,
  waitingWords,
  type DisciplineTile,
} from './standards/disciplineGroups';
import { StandardsSearchResults } from './standards/StandardsSearchResults';

/**
 * The Standards page (spec-669): understand first, drift last.
 *
 * Top to bottom: what will my agent be told (the agent's own lookup, previewed — dec-9),
 * then browse by discipline. Picking a discipline opens its Standards as plain-language cards. What is waiting on
 * the Standards is one quiet line beside the browse heading, not a banner.
 *
 * Submitting the search puts the query in the URL (`?q=`, and `?facets=` once a person
 * chooses the disciplines), and the results screen (StandardsSearchResults) takes the
 * place of the browse sections.
 *
 * Two reads, neither growing with the number of Standards: the document list (with the
 * waiting counts and each Standard's disciplines riding it as opt-in tokens) and the
 * discipline vocabulary. The vocabulary is not essential — every Standard carries the
 * names of its own disciplines — so its failure costs only the descriptions.
 */

// Example prompts under the search box. They describe kinds of work, never a
// particular codebase, so they read true in any Memex.
const EXAMPLE_SEARCHES = [
  'Adding an API endpoint that deletes something',
  'Storing a secret',
  'Building a new screen',
  'Shipping a release',
];

const HANDLE_QUERY = /^std-\d+$/i;
/** The `?discipline=` value that lists every Standard once (no vocabulary key is "all"). */
const ALL_STANDARDS = 'all';

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export function StandardList() {
  const navigate = useNavigate();
  const firstRun = useFirstRun();
  const [searchParams, setSearchParams] = useSearchParams();
  const submittedQuery = (searchParams.get('q') ?? '').trim();
  const exact = searchParams.get('exact') === '1';
  // Absent: the server suggests the disciplines. Present (even empty): exactly these.
  const facetsParam = searchParams.get('facets');
  const facets = useMemo(
    () => (facetsParam === null ? null : facetsParam.split(',').filter(Boolean)),
    [facetsParam],
  );

  const [docs, setDocs] = useState<DocSummary[]>([]);
  const [vocabulary, setVocabulary] = useState<Discipline[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState(submittedQuery);
  // An anonymous reader of a public Memex has no in-app agent to hand anything to.
  const signedIn = useAnonymousPublicMemex() === null;
  const standardsAgent = useAgentPanel('standards');
  // The Standards agent's "show you where" from the list opens the Standard it names.
  useStandardNavigation(undefined, false);

  const loadStandards = useCallback(() => {
    // One request: the waiting counts, the repo attribution and each Standard's
    // disciplines are all opt-in tokens on the same list route.
    fetchDocs('standard', { include: ['driftCount', 'tags', 'disciplines'] })
      .then((data) => {
        setDocs(data);
        setError(null);
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    loadStandards();
  }, [loadStandards]);

  useEffect(() => {
    let live = true;
    fetchStandardDisciplines()
      .then((data) => {
        if (live) setVocabulary(data);
      })
      // Tiles are still built from the names each Standard carries.
      .catch((err) => console.warn('[standards] the discipline vocabulary did not load', err));
    return () => {
      live = false;
    };
  }, []);

  // Keep the counts live as drift is flagged — the same change stream as the Specs board.
  useListChangeStream(loadStandards);

  // The box follows the URL (back/forward, an example prompt, the exact-text link).
  useEffect(() => {
    setDraft(submittedQuery);
  }, [submittedQuery]);

  const { tiles, uncovered } = useMemo(() => groupByDiscipline(docs, vocabulary), [docs, vocabulary]);
  const waiting = useMemo(() => waitingSummary(docs), [docs]);
  // Picking a discipline opens it as its own view, in the URL (`?discipline=`), the
  // same way a search takes over the page: Back returns to the tiles and the link can
  // be shared. An unknown key falls back to the tiles.
  const disciplineKey = searchParams.get('discipline');
  // `?discipline=all` lists every Standard once, from the link beside the browse heading.
  const selected: DisciplineTile | null =
    disciplineKey === ALL_STANDARDS
      ? { key: ALL_STANDARDS, name: 'All Standards', about: '', standards: docs }
      : (tiles.find((t) => t.key === disciplineKey) ?? null);

  const runSearch = useCallback(
    (text: string, opts: { exact?: boolean } = {}) => {
      const query = text.trim();
      if (!query) {
        setSearchParams({});
        return;
      }
      // A handle is a destination, not a question: go straight to that Standard.
      const named = HANDLE_QUERY.test(query) ? docs.find((d) => d.handle.toLowerCase() === query.toLowerCase()) : null;
      if (named) {
        navigate(tenantPath(`/standards/${named.handle}`));
        return;
      }
      // A new search starts from suggested disciplines again.
      setSearchParams(opts.exact ? { q: query, exact: '1' } : { q: query });
    },
    [docs, navigate, setSearchParams],
  );

  const chooseFacets = useCallback(
    (keys: string[]) => setSearchParams({ q: submittedQuery, facets: keys.join(',') }),
    [setSearchParams, submittedQuery],
  );

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    runSearch(draft);
  };

  if (error && docs.length === 0) {
    return (
      <div className="px-6 py-8">
        <div className="bg-status-danger-bg border border-status-danger-border rounded-lg p-4 text-status-danger-text">
          Failed to load standards: {error}
        </div>
      </div>
    );
  }

  const disciplineCount = tiles.filter((t) => t.standards.some((s) => (s.disciplines ?? []).length > 0)).length;

  return (
    // spec-389 t-5 (dec-2): the Standards surface docks the standards agent in the
    // shared resizable rail on the left, mirroring the scaffold surface.
    <div className="flex h-full min-h-0">
      <OpeningStandardsController />
      <ResizableChatRail
        agent="standards"
        storageKey="standards-chat-width"
        testId="standards-assistant-panel"
        handleTestId="standards-chat-resize"
      >
        <ChatPanel />
      </ResizableChatRail>
      <div className="flex-1 min-w-0 h-full flex flex-col px-6 py-6">
        <PageHeader
          title="Standards"
          info="standards"
          actions={
            // spec-648: the agent opens on demand, from the end of the header.
            <AskButton agent="standards" />
          }
        />

        <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-6 pr-1">
          {!loading && docs.length > 0 && (
            <p className="text-sm text-secondary" data-testid="standards-summary">
              The rules this codebase holds itself to. {plural(docs.length, 'Standard', 'Standards')}
              {disciplineCount > 0 && <> across {plural(disciplineCount, 'discipline', 'disciplines')}</>}.
            </p>
          )}

          {firstRun.active && (
            <p className="text-sm text-secondary" data-testid="standards-first-run-note">
              Your coding agent follows these Standards while it works, and can add the ones your
              codebase already uses.{' '}
              <Link to={tenantPath('/home')} className="font-medium text-accent hover:underline">
                Go to Getting Started
              </Link>
            </p>
          )}

          <section
            aria-labelledby="standards-ask-heading"
            className="flex flex-col gap-3 rounded-lg border border-edge-subtle bg-panel p-5"
          >
            <h2 id="standards-ask-heading" className="text-lg font-semibold text-heading">
              What will my agent be told?
            </h2>
            <form onSubmit={onSubmit} className="flex flex-col gap-2 sm:flex-row" role="search">
              <input
                type="search"
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value);
                  // Emptying the box (by hand, or the field's own clear button) ends the
                  // search and returns to browsing; there is nothing left to show results for.
                  if (e.target.value === '' && submittedQuery) setSearchParams({});
                }}
                placeholder="Describe the work in your own words…"
                aria-label="Describe the work"
                maxLength={500}
                className="flex-1 min-w-0 rounded-lg border border-edge bg-transparent px-4 py-2.5 text-sm text-primary placeholder:text-muted focus:outline-hidden focus:border-edge-strong"
                data-testid="standards-search"
              />
              <Button type="submit" data-testid="standards-search-submit" className="flex-none">
                Check
              </Button>
            </form>
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
              <span>Try</span>
              {EXAMPLE_SEARCHES.map((example) => (
                <button
                  key={example}
                  type="button"
                  onClick={() => runSearch(example)}
                  className="rounded-full border border-edge px-3 py-1 text-secondary hover:border-edge-strong hover:text-primary"
                  data-testid="standards-search-example"
                >
                  {example}
                </button>
              ))}
            </div>
            <p className="text-xs text-muted">
              Runs the lookup your coding agent runs when it starts a task, and shows the Standards it
              would be given. A handle like <span className="font-mono">std-27</span> goes straight to
              that Standard.
            </p>
          </section>

          {submittedQuery ? (
            <StandardsSearchResults
              query={submittedQuery}
              exact={exact}
              facets={facets}
              standardCount={docs.length}
              signedIn={signedIn}
              onSearch={runSearch}
              onFacets={chooseFacets}
              onClear={() => setSearchParams({})}
            />
          ) : loading ? (
            <div
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3"
              aria-busy="true"
              aria-label="Loading Standards"
              data-testid="standards-loading"
            >
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="h-24 rounded-md border border-edge-subtle bg-panel animate-pulse" />
              ))}
            </div>
          ) : docs.length === 0 ? (
            <div className="border border-edge-subtle rounded-lg p-8 text-center bg-surface/40">
              <p className="text-sm text-secondary mb-1">No standards yet.</p>
              <p className="text-xs text-muted">
                Standards are living rule documents the agent maintains —
                sections of rules, conventions, and invariants that cite the
                decisions justifying them. The agent flags drift when those
                decisions resolve, so the rules stay honest over time.
              </p>
              {/* spec-438 dec-1 (ac-4/ac-7): the cold-start bootstrap doorbell.
                  Copy-to-clipboard handoff to the developer's coding agent — the
                  kickoff prose lives in the Scaffold node `bootstrap-standards`,
                  never inlined here (std-23/std-15). */}
              <div className="mt-4 flex justify-center" data-testid="standards-bootstrap-cta">
                <PromptButton
                  buttonId="bootstrap-standards"
                  context={{}}
                  variant="agent"
                  linkText="Bootstrap standards from your codebase"
                  sentence=" — copy this prompt into your coding agent to read the code and capture the rules your team already follows."
                  sentenceLabel="Bootstrap standards from your codebase — copy this prompt into your coding agent to capture the rules your team already follows"
                />
              </div>
            </div>
          ) : selected ? (
            <section className="flex flex-col gap-3" data-testid="standards-cards-section">
              <button
                type="button"
                onClick={() => setSearchParams({})}
                className="self-start text-sm text-secondary hover:text-primary hover:underline"
                data-testid="standards-discipline-back"
              >
                ← All disciplines
              </button>
              <div className="flex flex-col gap-1 border-b border-edge-subtle pb-3">
                <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                  <h2 className="text-lg font-semibold text-heading" data-testid="selected-discipline-name">
                    {selected.name}
                  </h2>
                  <span className="text-sm text-muted">{plural(selected.standards.length, 'Standard', 'Standards')}</span>
                  <span className="flex-1" />
                  <WaitingLine waiting={waitingSummary(selected.standards)} />
                </div>
                {selected.about && <p className="text-sm text-secondary">{selected.about}</p>}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {selected.standards.map((d) => (
                  <StandardCard key={d.id} doc={d} />
                ))}
              </div>
            </section>
          ) : tiles.length > 0 ? (
            <section aria-labelledby="standards-browse-heading" className="flex flex-col gap-3">
              <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                <h2 id="standards-browse-heading" className="text-base font-semibold text-heading">
                  Or browse by discipline
                </h2>
                <Link
                  to={`?discipline=${ALL_STANDARDS}`}
                  className="text-sm text-accent hover:underline"
                  data-testid="standards-all-link"
                >
                  All Standards
                </Link>
                <span className="flex-1" />
                <WaitingLine waiting={waiting} />
              </div>
              <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3" data-testid="discipline-tiles">
                {tiles.map((tile) => (
                  <li key={tile.key}>
                    <DisciplineTileCard tile={tile} />
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted" data-testid="standards-squares-legend">
                Each square is one Standard: a filled square is holding, a ringed one has drift or a rule
                change waiting.
                {uncovered.length > 0 && (
                  <span data-testid="standards-uncovered">
                    {' '}
                    No rules yet for {listInWords(uncovered.map((d) => d.name))}.
                    {signedIn && (
                      <>
                        {' '}
                        {/* The agent rail is desktop-only, so its way in hides with it. */}
                        <button
                          type="button"
                          onClick={() => standardsAgent.setOpen(true)}
                          className="hidden md:inline font-medium text-accent hover:underline"
                          data-testid="standards-draft-with-agent"
                        >
                          Draft one with the Standards agent
                        </button>
                      </>
                    )}
                  </span>
                )}
              </p>
            </section>
          ) : (
            // No Standard has a discipline yet: one list, and the quiet line sits here.
            <section className="flex flex-col gap-3" data-testid="standards-cards-section">
              <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                <h2 className="text-base font-semibold text-heading">All Standards</h2>
                <span className="flex-1" />
                <WaitingLine waiting={waiting} />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {docs.map((d) => (
                  <StandardCard key={d.id} doc={d} />
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

/** The one quiet line on what is waiting, linking to the Inbox's Drift tab. Renders nothing
 *  when nothing is waiting. */
function WaitingLine({ waiting }: { waiting: { standards: number; drift: number; proposed: number } }) {
  if (waiting.standards === 0) return null;
  const kinds = [
    waiting.drift > 0 ? plural(waiting.drift, 'drift report', 'drift reports') : null,
    waiting.proposed > 0 ? plural(waiting.proposed, 'rule change', 'rule changes') : null,
  ].filter(Boolean);
  return (
    <Link
      to={tenantPath('/inbox?tab=drift')}
      className="text-xs text-status-danger-text hover:underline"
      data-testid="standards-waiting-line"
    >
      {plural(waiting.standards, 'Standard needs', 'Standards need')} a decision: {kinds.join(', ')}
    </Link>
  );
}

/**
 * One Standard as a square. Two states only, told apart by shape as well as colour
 * (dec-4): holding is filled, something waiting is a ring. Which of drift or a proposed
 * change is waiting is said in words on the card, not here.
 */
function StandardSquare({ doc }: { doc: DocSummary }) {
  const waiting = isWaiting(doc);
  const name = doc.shortName ?? doc.title;
  return (
    <li
      role="img"
      aria-label={`${doc.handle} ${name}: ${waiting ? 'drift or a rule change waiting' : 'holding'}`}
      data-testid="standard-square"
      data-state={waiting ? 'waiting' : 'holding'}
      className={
        waiting
          ? 'h-2.5 w-2.5 rounded-full border-2 border-status-danger-text bg-transparent'
          : 'h-2.5 w-2.5 rounded-[3px] bg-status-success-text'
      }
    />
  );
}

function DisciplineTileCard({ tile }: { tile: DisciplineTile }) {
  return (
    <div
      className="relative flex h-full min-h-24 flex-col gap-2 rounded-lg border border-edge-subtle bg-panel p-3 transition-colors hover:border-edge hover:bg-card-hover"
      data-testid="discipline-tile"
    >
      {/* The link's hit area is stretched over the whole tile (after:inset-0); the
          squares sit outside it so each keeps its own accessible name, and let clicks
          fall through to the link. */}
      <Link
        to={`?discipline=${encodeURIComponent(tile.key)}`}
        className="flex flex-col gap-1 text-left after:absolute after:inset-0 after:rounded-lg focus:outline-hidden focus-visible:after:ring-2 focus-visible:after:ring-accent"
      >
        <span className="flex w-full items-baseline gap-2">
          <span className="text-sm font-semibold text-heading">{tile.name}</span>
          <span className="flex-1" />
          <span className="font-mono text-base text-heading">
            {tile.standards.length}
            <span className="sr-only"> {tile.standards.length === 1 ? 'Standard' : 'Standards'}</span>
          </span>
        </span>
        {tile.about && <span className="text-xs leading-snug text-secondary line-clamp-2">{tile.about}</span>}
      </Link>
      <ul className="pointer-events-none mt-auto flex flex-wrap gap-1" aria-label={`Standards in ${tile.name}`}>
        {tile.standards.map((doc) => (
          <StandardSquare key={doc.id} doc={doc} />
        ))}
      </ul>
    </div>
  );
}

/**
 * One Standard as a card: its short name, one plain-language sentence, its handle, and
 * a badge only when something is waiting. A Standard with no short name shows its
 * title; one with no sentence shows none (dec-1). The whole card opens the Standard.
 */
function StandardCard({ doc }: { doc: DocSummary }) {
  const navigate = useNavigate();
  const drift = doc.driftCount ?? 0;
  const proposed = doc.proposedChangeCount ?? 0;
  const toInbox = () => navigate(tenantPath(`/inbox?tab=drift&doc=${encodeURIComponent(doc.handle)}`));
  return (
    <Link
      to={tenantPath(`/standards/${doc.handle}`)}
      className="flex flex-col gap-2 border rounded-md p-4 transition-all bg-panel border-edge-subtle hover:border-edge hover:bg-card-hover"
      data-testid="standard-card"
    >
      <div className="flex items-start justify-between gap-2">
        <h3
          className="text-sm font-semibold text-heading leading-snug"
          // The formal rule is one hover away without being the card's headline.
          title={doc.shortName ? doc.title : undefined}
          data-testid="standard-card-name"
        >
          {doc.shortName ?? doc.title}
        </h3>
        {(drift > 0 || proposed > 0) && (
          <span
            role="link"
            tabIndex={0}
            onClick={(e) => {
              // The card itself is a <Link>; stop it firing and jump to the Drift
              // Inbox filtered to this Standard (b-63).
              e.preventDefault();
              e.stopPropagation();
              toInbox();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                e.stopPropagation();
                toInbox();
              }
            }}
            className="flex-none cursor-pointer text-xs font-medium px-2 py-0.5 rounded-full bg-status-danger-bg text-status-danger-text border border-status-danger-border hover:opacity-90"
            data-testid="standard-waiting-badge"
            title={`${waitingWords(drift, proposed)} — open in the Inbox`}
          >
            {drift > 0 && <span data-testid="standard-drift-count">{drift} drift</span>}
            {drift > 0 && proposed > 0 && ' · '}
            {proposed > 0 && <span data-testid="standard-proposed-count">{waitingWords(0, proposed)}</span>}
          </span>
        )}
      </div>
      {doc.plainSummary && (
        <p className="text-sm leading-relaxed text-secondary" data-testid="standard-card-summary">
          {doc.plainSummary}
        </p>
      )}
      <div className="mt-auto flex items-center gap-2 text-xs text-muted flex-wrap">
        <span className="font-mono">{doc.handle}</span>
        {/*
          spec-544 dec-5 — repo attribution, READ-ONLY. `TagChip` without `onRemove`
          renders no × on purpose: writing attribution lives MCP-side, and std-34 cl-5
          forbids a control whose input this surface would silently drop.

          It decides which repo's CLAUDE.md lists this Standard, and under fail-open a
          Standard with none binds every repo, so "nobody has classified this" keeps
          its own visible state (spec-544 ac-21) rather than reading as blank.

          ASSUMPTION worth knowing: today a Standard's only tags ARE its attribution,
          so "no tags" means "unattributed". If a non-attribution tag ever lands on a
          Standard, the marker below stops being accurate and needs a real filter.
        */}
        {/* spec-669 dec-7: "unattributed" is said on the Standard's own page, not here. */}
        {(doc.tags ?? []).length > 0 ? (
          (doc.tags ?? []).map((t) => <TagChip key={t.id} tag={t} />)
        ) : doc.memexDefault ? (
          // spec-634: a Standard Memex seeded says where it came from.
          <span
            data-testid="standard-memex-default"
            className="italic opacity-60"
            title="Seeded by Memex when this Memex was created. Edit or delete it like any Standard; until it is attributed to a repo it applies to every repo."
          >
            Memex default
          </span>
        ) : null}
      </div>
    </Link>
  );
}
