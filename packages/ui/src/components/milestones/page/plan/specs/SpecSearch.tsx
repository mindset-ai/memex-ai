// spec-590 t-16 — "Search Specs to add…" (Design & UX § Plan; dec-4, ac-16).
//
// The search is the milestone's own route (searchSpecsForMilestone), which searches this
// Memex only and leaves archived Specs out, so the page and a coding agent find the same
// Specs. Each result shows its phase and either Add (in no milestone), "in <milestone>"
// with Move here (in another milestone — it asks for a reason), or that it is already
// here. An archived source milestone is flagged. Typing is debounced; a reply overtaken
// by a later query is dropped.
//
// Add / Move here are tracked as milestone.spec_added with via search | move_here: Add
// on the click, a move once it has happened (a refused reason is not a move). A join
// whose placement after the milestone's last Spec failed still stands; the caller shows
// that as a non-blocking notice (c-35, std-53).
//
// Add can meet a Spec that joined another milestone since the search ran; the server
// refuses that without a reason (move_needs_reason). The page then refreshes the results
// and opens Move here for it, rather than showing the API's wording.

import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../../../../../api/errors';
import {
  MOVE_NEEDS_REASON_CODE,
  addSpecToMilestone,
  moveSpecToMilestone,
  searchSpecsForMilestone,
  type MilestoneSpecJoined,
  type MilestoneSpecSearchResult,
} from '../../../../../api/milestones';
import { useTelemetry } from '../../../../../hooks/useTelemetry';
import { messageOf } from '../../messageOf';
import { MoveHereDialog } from './MoveHereDialog';

const DEBOUNCE_MS = 250;

export const SEARCH_HINT =
  "Adding gives the Spec this milestone's tag and puts it after the milestone's last Spec, on every board.";

export interface SpecSearchProps {
  handle: string;
  /** A Spec joined; `joined` carries any placement warnings. */
  onJoined: (joined: MilestoneSpecJoined) => void;
}

type SearchState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; results: MilestoneSpecSearchResult[] }
  | { status: 'error'; message: string };

function useSpecSearch(handle: string, query: string): [SearchState, () => void] {
  const [state, setState] = useState<SearchState>({ status: 'idle' });
  const latest = useRef(0);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    const q = query.trim();
    const n = ++latest.current;
    if (q.length === 0) {
      setState({ status: 'idle' });
      return;
    }
    const timer = setTimeout(() => {
      setState({ status: 'loading' });
      searchSpecsForMilestone(handle, q)
        .then((results) => n === latest.current && setState({ status: 'ready', results }))
        .catch((err: unknown) => n === latest.current && setState({ status: 'error', message: messageOf(err, 'Search failed.') }));
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [handle, query, nonce]);

  return [state, () => setNonce((x) => x + 1)];
}

export function SpecSearch({ handle, onJoined }: SpecSearchProps) {
  const { track } = useTelemetry(true);
  const [query, setQuery] = useState('');
  const [state, refresh] = useSpecSearch(handle, query);
  const [moving, setMoving] = useState<MilestoneSpecSearchResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // A Spec whose Add met "needs a reason": open Move here once the refreshed results show it.
  const [pendingMove, setPendingMove] = useState<string | null>(null);

  useEffect(() => {
    if (pendingMove === null || state.status !== 'ready') return;
    const found = state.results.find((r) => r.handle === pendingMove && r.action === 'move');
    if (found) {
      setPendingMove(null);
      setMoving(found);
    }
  }, [pendingMove, state]);

  const add = async (result: MilestoneSpecSearchResult) => {
    if (busy) return;
    track('milestone.spec_added', { via: 'search' });
    setBusy(result.handle);
    setError(null);
    try {
      onJoined(await addSpecToMilestone(handle, result.handle));
      refresh();
    } catch (err) {
      if (err instanceof ApiError && err.code === MOVE_NEEDS_REASON_CODE) {
        setPendingMove(result.handle);
        refresh();
      } else {
        setError(messageOf(err, 'Could not add the Spec.'));
      }
    } finally {
      setBusy(null);
    }
  };

  const moveHere = async (result: MilestoneSpecSearchResult, reason: string) => {
    const joined = await moveSpecToMilestone(handle, result.handle, reason);
    track('milestone.spec_added', { via: 'move_here' });
    setMoving(null);
    onJoined(joined);
    refresh();
  };

  return (
    <div className="space-y-2" data-testid="milestone-spec-search">
      <label htmlFor="milestone-spec-search-input" className="sr-only">
        Search Specs to add
      </label>
      <input
        id="milestone-spec-search-input"
        type="search"
        placeholder="Search Specs to add…"
        className="w-full rounded-md border border-edge bg-surface px-2.5 py-1.5 text-sm text-primary focus:outline-2 focus:outline-accent"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {state.status === 'loading' && <p className="text-xs text-muted">Searching…</p>}
      {state.status === 'error' && (
        <p role="alert" className="text-xs text-status-danger-text">
          {state.message}
        </p>
      )}
      {state.status === 'ready' && state.results.length === 0 && <p className="text-xs text-muted">No Specs found.</p>}
      {state.status === 'ready' && state.results.length > 0 && (
        <>
          <ul className="space-y-1" aria-label="Specs found">
            {state.results.map((r) => (
              <SearchResultRow
                key={r.handle}
                result={r}
                busy={busy === r.handle}
                onAdd={() => void add(r)}
                onMove={() => setMoving(r)}
              />
            ))}
          </ul>
          <p data-testid="milestone-spec-search-hint" className="text-xs text-muted">
            {SEARCH_HINT}
          </p>
        </>
      )}
      {error && (
        <p role="alert" className="text-xs text-status-danger-text">
          {error}
        </p>
      )}
      {moving && (
        <MoveHereDialog result={moving} onClose={() => setMoving(null)} onMove={(reason) => moveHere(moving, reason)} />
      )}
    </div>
  );
}

function SearchResultRow({
  result,
  busy,
  onAdd,
  onMove,
}: {
  result: MilestoneSpecSearchResult;
  busy: boolean;
  onAdd: () => void;
  onMove: () => void;
}) {
  const from = result.milestone;
  const action = 'rounded-md px-2 py-0.5 text-xs font-medium text-accent hover:bg-overlay disabled:opacity-50';
  return (
    <li
      data-testid="milestone-spec-search-result"
      data-handle={result.handle}
      className="flex items-center justify-between gap-2 rounded-md border border-edge-subtle px-3 py-1.5 text-sm"
    >
      <span className="min-w-0">
        <span className="mr-2 font-mono text-xs text-muted">{result.handle}</span>
        <span className="text-primary">{result.title}</span>
        <span className="ml-2 text-xs capitalize text-muted">{result.phase}</span>
        {from && result.action === 'move' && (
          <span className="block text-xs text-muted">
            {`in ${from.handle} ${from.title}${from.archived ? ' (archived)' : ''}`}
          </span>
        )}
        {result.action === 'none' && <span className="block text-xs text-muted">Already in this milestone</span>}
      </span>
      {result.action === 'add' && (
        <button type="button" className={action} onClick={onAdd} disabled={busy} aria-label={`Add ${result.handle}`}>
          Add
        </button>
      )}
      {result.action === 'move' && (
        <button type="button" className={action} onClick={onMove} aria-label={`Move ${result.handle} here`}>
          Move here
        </button>
      )}
    </li>
  );
}
