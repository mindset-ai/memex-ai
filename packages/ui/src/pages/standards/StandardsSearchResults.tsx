import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  previewAgentStandards,
  searchStandards,
  type AgentPreviewResponse,
  type AgentPreviewStandard,
  type StandardsSearchResponse,
} from '../../api/standards';
import { tenantPath } from '../../utils/tenantUrl';
import { useChat } from '../../components/ChatContext';
import { Button } from '../../components/ui';
import { waitingWords } from './disciplineGroups';

/**
 * The Standards search results (spec-669 dec-9): what the coding agent would be told for
 * a piece of work. The server runs the agent's own lookup with the person's words and a
 * set of disciplines, and this shows its result in the agent's order: the Standards the
 * agent is given in full, with the sections and clause refs it is given, and the ones it
 * is only pointed to, by name.
 *
 * The disciplines are suggested from the words; a person can turn any on or off, and the
 * choice rides the URL (`?facets=`), so the lookup reruns with exactly it.
 *
 * The page writes no summary of its own (dec-2). A person can copy the readout exactly
 * as the agent receives it, or ask the docked Standards agent about these rules; asking
 * needs the in-app agent, so it is offered only to a signed-in person at desktop width.
 *
 * The exact-wording fallback quotes the one clause of each Standard that contains the
 * phrase.
 */

export interface StandardsSearchResultsProps {
  query: string;
  /** Search the wording of every Standard for the literal phrase. */
  exact: boolean;
  /** The disciplines a person chose; null lets the server suggest them. */
  facets: string[] | null;
  /** How many Standards the Memex has, for the exact-text link. */
  standardCount: number;
  signedIn: boolean;
  onSearch: (query: string, opts?: { exact?: boolean }) => void;
  onFacets: (keys: string[]) => void;
  onClear: () => void;
}

type State =
  | { status: 'loading' }
  | { status: 'failed'; message: string }
  | { status: 'exact'; results: StandardsSearchResponse }
  | { status: 'agent'; preview: AgentPreviewResponse };

type Ranges = ReadonlyArray<{ start: number; end: number }>;

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// Words that open a question rather than describe a piece of work.
const QUESTION_OPENERS =
  /^(what|which|why|how|when|where|who|should|shall|can|could|may|must|do|does|did|is|are|am|was|were|will|would|has|have)\b/i;

/** A search phrased as a question, which the Standards agent answers better than a lookup. */
function looksLikeQuestion(query: string): boolean {
  const q = query.trim();
  return q.endsWith('?') || QUESTION_OPENERS.test(q);
}

/** The text with the server's ranges marked. */
function Quote({ body, highlights }: { body: string; highlights: Ranges }) {
  const parts: ReactNode[] = [];
  let at = 0;
  highlights.forEach((h, i) => {
    if (h.start < at || h.end > body.length) return;
    if (h.start > at) parts.push(body.slice(at, h.start));
    parts.push(
      <mark key={i} className="rounded-sm bg-status-warning-bg px-0.5 text-inherit">
        {body.slice(h.start, h.end)}
      </mark>,
    );
    at = h.end;
  });
  if (at < body.length) parts.push(body.slice(at));
  return <>{parts}</>;
}

function WaitingBadge({ handle, drift, proposed }: { handle: string; drift: number; proposed: number }) {
  const words = waitingWords(drift, proposed);
  if (!words) return null;
  return (
    <Link
      to={tenantPath(`/inbox?tab=drift&doc=${encodeURIComponent(handle)}`)}
      className="flex-none text-xs font-medium px-2 py-0.5 rounded-full bg-status-danger-bg text-status-danger-text border border-status-danger-border hover:opacity-90"
      data-testid="search-result-waiting"
    >
      {words}
    </Link>
  );
}

function ReadLink({ handle, name }: { handle: string; name: string }) {
  return (
    <Link
      to={tenantPath(`/standards/${handle}`)}
      className="text-sm font-medium text-accent hover:underline"
      aria-label={`Read the Standard ${handle} ${name}`}
    >
      Read the Standard
    </Link>
  );
}

function DisciplineChips({ disciplines }: { disciplines: AgentPreviewStandard['disciplines'] }) {
  return (
    <>
      {disciplines.map((d) => (
        <span
          key={d.key}
          className="rounded-full border border-edge px-2 py-0.5 text-xs text-secondary"
          data-testid="search-result-discipline"
        >
          {d.name}
        </span>
      ))}
    </>
  );
}

/** The hand-off to the Standards agent: the search and what the agent's lookup returned,
 *  so the agent answers about what is on screen and not a lookup of its own. */
function askMessage(query: string, standards: readonly AgentPreviewStandard[], question: boolean): string {
  const lines = standards.map((s) => {
    const name = `${s.handle} ${s.shortName ?? s.title}`;
    if (!s.inFull) return `- ${name} (named only)`;
    const refs = s.sections.flatMap((sec) => sec.clauses.map((c) => c.ref));
    const where = s.sections.map((sec) => `§ ${sec.title}`).join(', ');
    return `- ${name}, in full: ${where}${refs.length ? ` (${refs.join(', ')})` : ''}`;
  });
  const opening = question ? `My question: ${query}` : `I am working on this: ${query}`;
  const ask = question
    ? 'Answer my question from these rules.'
    : 'What do these rules ask of this work? I may have follow-up questions.';
  return `${opening}\n\nMy coding agent would be given these Standards for it:\n${lines.join('\n')}\n\n${ask}`;
}

function DisciplinePicker({
  preview,
  suggesting,
  onFacets,
}: {
  preview: AgentPreviewResponse;
  suggesting: boolean;
  onFacets: (keys: string[]) => void;
}) {
  if (preview.disciplines.length === 0) return null;
  const selected = preview.disciplines.filter((d) => d.selected).map((d) => d.key);
  const toggle = (key: string) =>
    onFacets(
      preview.disciplines
        .filter((d) => (d.key === key ? !d.selected : d.selected))
        .map((d) => d.key),
    );
  return (
    <div className="flex flex-col gap-2" data-testid="search-disciplines">
      <p className="text-xs text-muted">
        {suggesting
          ? 'Disciplines suggested from your words. Your agent names the ones its work touches; turn any on or off.'
          : selected.length === 0
            ? 'No disciplines chosen: only your words find Standards.'
            : 'The disciplines your agent would name for this work. Turn any on or off.'}
      </p>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Disciplines">
        {preview.disciplines.map((d) => (
          <button
            key={d.key}
            type="button"
            aria-pressed={d.selected}
            onClick={() => toggle(d.key)}
            className={
              d.selected
                ? 'rounded-full border border-accent bg-accent/10 px-3 py-1 text-xs font-medium text-accent'
                : 'rounded-full border border-edge px-3 py-1 text-xs text-secondary hover:border-edge-strong hover:text-primary'
            }
            data-testid="search-discipline-toggle"
          >
            {d.name}
          </button>
        ))}
      </div>
    </div>
  );
}

function Readout({ text }: { text: string }) {
  const [shown, setShown] = useState(false);
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  const exact = text.trim();
  const onCopy = () => {
    // Shown either way, so a person whose browser refuses the clipboard can select it.
    setShown(true);
    if (!navigator.clipboard) {
      setCopy('failed');
      return;
    }
    navigator.clipboard
      .writeText(exact)
      .then(() => setCopy('copied'))
      .catch((err: unknown) => {
        console.warn('[standards] copying the readout failed', err);
        setCopy('failed');
      });
  };
  return (
    <>
      <Button variant="secondary" onClick={onCopy} data-testid="standards-search-copy">
        {copy === 'copied' ? 'Copied' : 'Copy exactly what your agent sees'}
      </Button>
      {copy === 'failed' && (
        <span className="text-xs text-muted" role="status">
          Your browser did not allow copying. Select the text below instead.
        </span>
      )}
      {shown && (
        <pre
          className="basis-full max-h-80 overflow-auto rounded-md border border-edge-subtle bg-panel p-3 text-xs leading-relaxed text-secondary whitespace-pre-wrap"
          data-testid="search-readout"
        >
          {exact}
        </pre>
      )}
    </>
  );
}

export function StandardsSearchResults({
  query,
  exact,
  facets,
  standardCount,
  signedIn,
  onSearch,
  onFacets,
  onClear,
}: StandardsSearchResultsProps) {
  const [state, setState] = useState<State>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const { sendMessage } = useChat();
  const facetsKey = facets === null ? null : facets.join(',');

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: 'loading' });
    const run: Promise<State> = exact
      ? searchStandards(query, { exact: true, signal: controller.signal }).then((results) => ({
          status: 'exact' as const,
          results,
        }))
      : previewAgentStandards(query, {
          facets: facetsKey === null ? null : facetsKey.split(',').filter(Boolean),
          signal: controller.signal,
        }).then((preview) => ({ status: 'agent' as const, preview }));
    run
      .then((next) => setState(next))
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        console.warn('[standards] the search failed', err);
        setState({ status: 'failed', message: err instanceof Error ? err.message : 'The search did not complete.' });
      });
    return () => controller.abort();
  }, [query, exact, facetsKey, attempt]);

  const ask = useCallback(
    (standards: readonly AgentPreviewStandard[], question: boolean) =>
      sendMessage(askMessage(query, standards, question)),
    [query, sendMessage],
  );

  const back = (
    <button
      type="button"
      onClick={onClear}
      className="self-start text-sm text-secondary hover:text-primary hover:underline"
      data-testid="standards-search-back"
    >
      ← All Standards
    </button>
  );

  if (state.status === 'loading') {
    return (
      <section className="flex flex-col gap-3" aria-busy="true" data-testid="standards-search-loading">
        {back}
        <p className="text-sm text-secondary" role="status">
          {exact ? 'Searching the wording…' : 'Running the lookup your agent runs…'}
        </p>
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-24 rounded-md border border-edge-subtle bg-panel animate-pulse" />
        ))}
      </section>
    );
  }

  if (state.status === 'failed') {
    return (
      <section className="flex flex-col gap-3" data-testid="standards-search-failed">
        {back}
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-status-danger-border bg-status-danger-bg p-4 text-sm text-status-danger-text"
        >
          <span className="flex-1">The search did not complete. Your Standards are unchanged.</span>
          <Button variant="secondary" onClick={() => setAttempt((n) => n + 1)} data-testid="standards-search-retry">
            Try again
          </Button>
        </div>
      </section>
    );
  }

  const exactLink = !exact && (
    <p className="text-sm text-secondary">
      Looking for exact wording instead?{' '}
      <button
        type="button"
        onClick={() => onSearch(query, { exact: true })}
        className="font-medium text-accent hover:underline"
        data-testid="standards-search-exact"
      >
        Search the text of {standardCount === 1 ? 'the one Standard' : `all ${standardCount} Standards`} for “{query}”
      </button>
    </p>
  );

  if (state.status === 'exact') {
    const { results } = state.results;
    return (
      <section className="flex flex-col gap-5" aria-live="polite" data-testid="standards-search-results">
        {back}
        <h2 className="text-lg font-semibold text-heading" data-testid="standards-search-headline">
          {results.length === 0
            ? `No Standard uses the words “${query}”`
            : `${count(results.length, 'Standard uses', 'Standards use')} the words “${query}”`}
        </h2>
        {results.length > 0 && (
          <div className="flex flex-col gap-3">
            {results.map((r) => (
              <article
                key={r.handle}
                className="flex flex-col gap-2 rounded-lg border border-edge-subtle bg-panel p-4"
                data-testid="search-result"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <h4 className="text-sm font-semibold text-heading">{r.shortName ?? r.title}</h4>
                  <span className="font-mono text-xs text-muted">{r.handle}</span>
                  <DisciplineChips disciplines={r.clause.disciplines} />
                  <span className="flex-1" />
                  <WaitingBadge handle={r.handle} drift={r.driftCount} proposed={r.proposedChangeCount} />
                  <ReadLink handle={r.handle} name={r.shortName ?? r.title} />
                </div>
                <blockquote className="border-l-2 border-edge pl-3 text-sm leading-relaxed text-primary whitespace-pre-line">
                  <span className="mr-2 font-mono text-xs text-muted">{r.clause.handle}</span>
                  <Quote body={r.clause.body} highlights={r.clause.highlights} />
                </blockquote>
              </article>
            ))}
          </div>
        )}
      </section>
    );
  }

  const { preview } = state;
  const standards = preview.standards;
  const full = standards.filter((s) => s.inFull);
  const named = standards.filter((s) => !s.inFull);
  const question = looksLikeQuestion(query);

  return (
    <section className="flex flex-col gap-5" aria-live="polite" data-testid="standards-search-results">
      {back}
      <DisciplinePicker preview={preview} suggesting={facets === null} onFacets={onFacets} />

      {question && signedIn && (
        <p
          className="hidden md:flex flex-wrap items-center gap-2 text-sm text-secondary"
          data-testid="standards-search-question"
        >
          This reads like a question. The Standards agent answers questions; this shows what your coding
          agent would be given.
          <Button variant="agent" onClick={() => ask(standards, true)}>
            Ask the Standards agent
          </Button>
        </p>
      )}

      <div className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold text-heading" data-testid="standards-search-headline">
          {standards.length === 0
            ? 'No Standards match this'
            : `Your agent would be given ${count(standards.length, 'Standard', 'Standards')}`}
        </h2>
        {standards.length > 0 && (
          <p className="text-sm text-secondary">
            The lookup your coding agent runs when it starts a task for this work, in its order.
            {full.length > 0 && named.length > 0 && (
              <> It is given the first {count(full.length, 'in full', 'in full')} and pointed to the rest.</>
            )}
          </p>
        )}
        {standards.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            {signedIn && (
              // The agent panel is desktop-only, so the way into it hides with it.
              <span className="hidden md:inline-flex">
                <Button variant="agent" onClick={() => ask(standards, false)} data-testid="standards-search-ask">
                  Ask about these rules
                </Button>
              </span>
            )}
            <Readout key={preview.readout} text={preview.readout} />
          </div>
        )}
      </div>

      {full.length > 0 && (
        <div className="flex flex-col gap-3">
          {full.map((s) => (
            <article
              key={s.handle}
              className="flex flex-col gap-3 rounded-lg border border-edge-subtle bg-panel p-4"
              data-testid="search-result"
            >
              <div className="flex flex-wrap items-center gap-2">
                <h4 className="text-sm font-semibold text-heading">{s.shortName ?? s.title}</h4>
                <span className="font-mono text-xs text-muted">{s.handle}</span>
                <span
                  className="rounded-full bg-accent/10 px-2 py-0.5 text-xs font-medium text-accent"
                  title="Your agent is given these sections in full."
                >
                  In full
                </span>
                <DisciplineChips disciplines={s.disciplines} />
                <span className="flex-1" />
                <WaitingBadge handle={s.handle} drift={s.driftCount} proposed={s.proposedChangeCount} />
                <ReadLink handle={s.handle} name={s.shortName ?? s.title} />
              </div>
              {s.sections.map((sec, i) => (
                <div key={`${sec.title}-${i}`} className="flex flex-col gap-1">
                  <div className="flex flex-wrap items-baseline gap-2 text-xs text-muted">
                    <span className="font-medium text-secondary">{sec.title}</span>
                    {sec.clauses.length > 0 && (
                      <span className="font-mono">{sec.clauses.map((c) => c.handle).join(', ')}</span>
                    )}
                  </div>
                  <blockquote className="border-l-2 border-edge pl-3 text-sm leading-relaxed text-primary whitespace-pre-line">
                    <Quote body={sec.content} highlights={sec.highlights} />
                  </blockquote>
                </div>
              ))}
            </article>
          ))}
        </div>
      )}

      {named.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold text-heading">Named, for your agent to read if it needs them</h3>
          <ul className="flex flex-col divide-y divide-edge-subtle rounded-lg border border-edge-subtle bg-panel">
            {named.map((s) => (
              <li key={s.handle} className="flex flex-wrap items-center gap-2 px-4 py-2.5" data-testid="search-result-named">
                <span className="text-sm text-heading">{s.shortName ?? s.title}</span>
                <span className="font-mono text-xs text-muted">{s.handle}</span>
                <DisciplineChips disciplines={s.disciplines} />
                <span className="flex-1" />
                <WaitingBadge handle={s.handle} drift={s.driftCount} proposed={s.proposedChangeCount} />
                <ReadLink handle={s.handle} name={s.shortName ?? s.title} />
              </li>
            ))}
          </ul>
        </div>
      )}

      {exactLink}
    </section>
  );
}
