// spec-650 — the Drift map (was Trails, spec-498). One question: where is this codebase
// drifting from its own Standards? (dec-2)
//
// The page fetches the knowledge graph WITHOUT decisions (dec-3: decisions are counted on
// their discipline, not drawn) and paints it as the spec-46 website lattice
// (components/drift-map/lattice.ts). Everything a person acts on is also in the DOM: the
// drift list is the accessible route to every open drift, and the discipline select opens
// a drill-in from the keyboard. Every node click acts directly (dec-2): drift → the
// Inbox's drift tab, Standard → the Standard, decision → the decision, discipline → its
// most recently resolved decisions, without leaving the page.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  fetchDisciplineDecisions,
  fetchKnowledgeGraph,
  type DisciplineDecisionsData,
  type KnowledgeGraphData,
} from '../api/insights';
import { tenantPath } from '../utils/tenantUrl';
import { waitingWords } from './standards/disciplineGroups';
import { PageHeader } from '../components/PageHeader';
import { useThemeName } from '../components/ThemeContext';
import { CHART_PALETTES } from '../components/insights/theme';
import { buildScene, driftOwnerPhrase, type SceneNode } from '../components/drift-map/scene';
import { startLattice, type LatticeController, type LatticePalette } from '../components/drift-map/lattice';

/** The read-only e2e hook (std-28): canvas nodes have no DOM. */
type DriftMapTestWindow = Window & {
  __driftMapE2E?: {
    nodePosition(handle: string): { x: number; y: number } | null;
    nodeKind(handle: string): string | null;
  };
};

const QUESTION = 'Where is this codebase drifting from its Standards?';

function latticePalette(theme: 'dark' | 'light', host: Element): LatticePalette {
  const p = CHART_PALETTES[theme];
  const root = getComputedStyle(document.documentElement);
  return {
    // The Trails hues (spec-498 dec-2, from std-27's palette): discipline amber,
    // Standard emerald, decision cyan, drift rose — the reserved failure hue.
    discipline: p.phase.specify,
    standard: p.phase.done,
    decision: p.phase.verify,
    drift: p.verification.failing,
    ink: getComputedStyle(host).color || p.verification.untested,
    muted: p.verification.untested,
    sans: root.getPropertyValue('--font-sans').trim() || 'system-ui, sans-serif',
    mono: root.getPropertyValue('--font-mono').trim() || 'ui-monospace, monospace',
  };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Everything the Inbox holds against a Standard: drift reports plus rule changes. */
const waitingOn = (s: { openDriftCount: number; openRuleChangeCount?: number }): number =>
  s.openDriftCount + (s.openRuleChangeCount ?? 0);

export function DriftMap() {
  const navigate = useNavigate();
  const theme = useThemeName();
  const [graph, setGraph] = useState<KnowledgeGraphData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drill, setDrill] = useState<DisciplineDecisionsData | null>(null);
  const [drillKey, setDrillKey] = useState<string>('');
  const [drillError, setDrillError] = useState<string | null>(null);
  const [hovered, setHovered] = useState<SceneNode | null>(null);
  const [listHover, setListHover] = useState<string | null>(null);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const latticeRef = useRef<LatticeController | null>(null);
  // The lattice's click callback is bound once; route it through a ref that every render
  // refreshes, so it always sees the current drill state.
  const clickRef = useRef<(n: SceneNode) => void>(() => {});

  useEffect(() => {
    let cancelled = false;
    fetchKnowledgeGraph({ decisions: 'none', semantic: false })
      .then((g) => !cancelled && setGraph(g))
      .catch((err: unknown) => !cancelled && setError(err instanceof Error ? err.message : 'Failed to load'));
    return () => {
      cancelled = true;
    };
  }, []);

  // Open (or close) one discipline's drill-in. A stale response never overwrites a newer
  // choice: the key is re-checked when it lands.
  const drillKeyRef = useRef('');
  const openDiscipline = useCallback((key: string) => {
    drillKeyRef.current = key;
    setDrillKey(key);
    setDrillError(null);
    if (!key) {
      setDrill(null);
      return;
    }
    fetchDisciplineDecisions(key)
      .then((d) => drillKeyRef.current === key && setDrill(d))
      .catch((err: unknown) => {
        if (drillKeyRef.current !== key) return;
        setDrill(null);
        setDrillError(err instanceof Error ? err.message : 'Failed to load');
      });
  }, []);

  clickRef.current = (n: SceneNode) => {
    if (n.kind === 'discipline') {
      openDiscipline(drillKeyRef.current === n.handle ? '' : n.handle);
      return;
    }
    if (n.href) navigate(tenantPath(n.href));
  };

  const scene = useMemo(() => (graph ? buildScene(graph, drill) : null), [graph, drill]);

  // Mount the lattice once there is a scene; later scenes and palettes update it in place.
  useEffect(() => {
    const canvas = canvasRef.current;
    const host = hostRef.current;
    if (!scene || !canvas || !host) return;
    const palette = latticePalette(theme, host);
    if (latticeRef.current) {
      latticeRef.current.setPalette(palette);
      latticeRef.current.setScene(scene);
      return;
    }
    const reduce =
      typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const lattice = startLattice(
      canvas,
      scene,
      palette,
      { onNodeClick: (n) => clickRef.current(n), onHover: setHovered },
      { reduce },
    );
    latticeRef.current = lattice;
    (window as DriftMapTestWindow).__driftMapE2E = {
      nodePosition: (h) => lattice.nodeScreenPosition(h),
      nodeKind: (h) => lattice.nodeKind(h),
    };
  }, [scene, theme]);

  useEffect(
    () => () => {
      latticeRef.current?.destroy();
      latticeRef.current = null;
      delete (window as DriftMapTestWindow).__driftMapE2E;
    },
    [],
  );

  useEffect(() => {
    latticeRef.current?.setHighlight(listHover);
  }, [listHover]);

  const drifted = useMemo(
    () =>
      (graph?.nodes.standards ?? [])
        // spec-669 dec-8 (ac-29): what the Inbox holds against a Standard — drift
        // reports and rule changes — so a rule-change-only Standard is listed too.
        .filter((s) => waitingOn(s) > 0)
        .sort(
          (a, b) =>
            waitingOn(b) - waitingOn(a) ||
            a.handle.localeCompare(b.handle, undefined, { numeric: true }),
        ),
    [graph],
  );
  const totalDrift = drifted.reduce((n, s) => n + s.openDriftCount, 0);
  const totalRuleChanges = drifted.reduce((n, s) => n + (s.openRuleChangeCount ?? 0), 0);
  const disciplines = useMemo(
    () => [...(graph?.nodes.facets ?? [])].sort((a, b) => a.ord - b.ord || a.key.localeCompare(b.key)),
    [graph],
  );
  const isEmpty = graph !== null && graph.nodes.facets.length === 0 && graph.nodes.standards.length === 0;
  const drillName = drill?.discipline.name ?? drill?.discipline.key ?? drillKey;

  return (
    <div className="h-full flex flex-col px-6 py-6">
      <PageHeader
        title="Drift map"
        info="drift-map"
        actions={
          <select
            value={drillKey}
            onChange={(e) => openDiscipline(e.target.value)}
            aria-label="Show a discipline's decisions"
            className="text-xs px-2.5 py-1.5 rounded-md border border-edge bg-transparent text-secondary cursor-pointer hover:border-edge-strong focus:outline-hidden focus:border-edge-strong"
            data-testid="drift-map-discipline-select"
          >
            <option value="">Show a discipline&apos;s decisions…</option>
            {disciplines.map((f) => (
              <option key={f.id} value={f.key}>
                {f.name ?? f.key} ({f.resolvedDecisionCount})
              </option>
            ))}
          </select>
        }
      />
      <p className="text-sm text-secondary -mt-1 mb-3" data-testid="drift-map-question">
        {QUESTION}
      </p>

      {error ? (
        <div className="text-sm text-secondary py-12 text-center" data-testid="drift-map-error">
          Couldn&apos;t load the drift map: {error}
        </div>
      ) : (
        <div className="flex-1 min-h-[480px] flex gap-4">
          {graph && !isEmpty && (
            <section
              className="w-72 shrink-0 self-start max-h-full overflow-y-auto bg-panel border border-edge rounded-lg p-3"
              aria-label="Open drift"
              data-testid="drift-map-list"
            >
              {drifted.length === 0 ? (
                  <p className="text-xs text-secondary" data-testid="drift-map-no-drift">
                    No open drift. Every Standard is holding.
                  </p>
                ) : (
                  <>
                    <h2 className="text-[10px] uppercase tracking-wide font-medium text-status-danger-text mb-2">
                      {waitingWords(totalDrift, totalRuleChanges)} on {plural(drifted.length, 'Standard')}
                    </h2>
                    <ul className="space-y-1">
                      {drifted.map((s) => (
                        <li key={s.docId}>
                          <Link
                            to={tenantPath(`/inbox?tab=drift&doc=${encodeURIComponent(s.handle)}`)}
                            className="block rounded-md px-2 py-1.5 hover:bg-card-hover focus:bg-card-hover focus:outline-hidden"
                            onMouseEnter={() => setListHover(s.docId)}
                            onMouseLeave={() => setListHover(null)}
                            onFocus={() => setListHover(s.docId)}
                            onBlur={() => setListHover(null)}
                            data-testid={`drift-map-row-${s.handle}`}
                          >
                            <div className="flex items-baseline gap-1.5 text-xs">
                              <span className="font-mono text-muted shrink-0">{s.handle}</span>
                              <span className="truncate text-heading">{s.title}</span>
                              <span
                                className="ml-auto shrink-0 font-medium text-status-danger-text"
                                data-testid={`drift-map-count-${s.handle}`}
                              >
                                {waitingWords(s.openDriftCount, s.openRuleChangeCount ?? 0)}
                              </span>
                            </div>
                            <div className="text-[11px] text-muted truncate" data-testid={`drift-map-owner-${s.handle}`}>
                              {driftOwnerPhrase(s.driftAssignees, s.unassignedDriftCount)}
                            </div>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
            </section>
          )}
        <div ref={hostRef} className="relative flex-1 min-w-0 text-heading" data-testid="drift-map">
          <canvas
            ref={canvasRef}
            className="absolute inset-0 w-full h-full"
            role="img"
            aria-label={
              graph
                ? `Drift map: ${plural(graph.nodes.facets.length, 'discipline')}, ${plural(
                    graph.nodes.standards.length,
                    'Standard',
                  )}, ${waitingWords(totalDrift, totalRuleChanges) || 'no open drift'}. The list beside it names every Standard with something waiting.`
                : 'Drift map'
            }
            data-testid="drift-map-canvas"
          />

          {!graph && (
            <div className="absolute inset-0 flex items-center justify-center text-sm text-muted" data-testid="drift-map-loading">
              Loading the drift map…
            </div>
          )}

          {isEmpty && (
            <div className="absolute inset-0 z-10 flex items-center justify-center pointer-events-none" data-testid="drift-map-empty">
              <div className="max-w-md text-center border border-edge-subtle rounded-lg p-8 bg-surface/40 pointer-events-auto">
                <p className="text-sm text-secondary mb-1">Nothing to map yet.</p>
                <p className="text-xs text-muted">
                  The drift map shows where this codebase drifts from its Standards, discipline by discipline. It
                  fills in once this Memex has Standards.
                </p>
              </div>
            </div>
          )}

          {(drill || drillError) && (
            <div
              className="absolute top-3 right-3 z-10 max-w-xs bg-panel border border-edge rounded-lg shadow-lg p-3"
              data-testid="drift-map-drill"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="text-xs">
                  <span className="uppercase tracking-wide text-[10px] text-muted mr-1.5">Discipline</span>
                  <span className="font-medium text-heading">{drillName}</span>
                  {drill && (
                    <p className="text-secondary mt-1" data-testid="drift-map-drill-count">
                      {drill.decisions.length} of {plural(drill.total, 'decision')}, most recently resolved
                    </p>
                  )}
                  {drillError && <p className="text-secondary mt-1">Couldn&apos;t load its decisions: {drillError}</p>}
                </div>
                <button
                  type="button"
                  className="text-xs text-secondary hover:text-heading"
                  onClick={() => openDiscipline('')}
                  aria-label="Close discipline"
                  data-testid="drift-map-drill-close"
                >
                  ✕
                </button>
              </div>
            </div>
          )}

          {hovered && (
            <div
              className="absolute bottom-3 left-3 z-10 max-w-md bg-panel border border-edge rounded-lg shadow-lg px-3 py-2 text-xs pointer-events-none"
              data-testid="drift-map-hover"
            >
              <span className="text-heading">{hovered.detail}</span>
              <span className="text-muted ml-2">
                {hovered.kind === 'discipline'
                  ? drillKey === hovered.handle
                    ? 'Click to close'
                    : 'Click to show its decisions'
                  : 'Click to open'}
              </span>
            </div>
          )}

          <div
            className="absolute bottom-3 right-3 z-10 bg-panel border border-edge rounded-lg shadow-lg px-3 py-2 space-y-1"
            data-testid="drift-map-legend"
          >
            {(
              [
                ['Discipline', CHART_PALETTES[theme].phase.specify],
                ['Standard', CHART_PALETTES[theme].phase.done],
                ['Decision', CHART_PALETTES[theme].phase.verify],
                ['Drift (open)', CHART_PALETTES[theme].verification.failing],
              ] as const
            ).map(([label, color]) => (
              <div key={label} className="flex items-center gap-2 text-xs text-secondary">
                <span className="inline-block w-2.5 h-2.5 rounded-full" style={{ backgroundColor: color }} />
                {label}
              </div>
            ))}
          </div>
        </div>
        </div>
      )}
    </div>
  );
}
