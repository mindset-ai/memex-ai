// spec-650 (t-3) — the Drift map page: its question, the drift list, the drill-in, and
// that it asks the server for the aggregate (no decisions, no semantic edges).
//
// jsdom has no canvas 2D context, so the lattice paints nothing here; the canvas is
// covered by journey-64. This file covers the DOM the person reads and acts on.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import type { KnowledgeGraphData, DisciplineDecisionsData } from '../api/insights';

const SPEC = 'mindset-prod/memex-building-itself/specs/spec-650';
const AC = (n: number) => `${SPEC}/acs/ac-${n}`;

const fetchKnowledgeGraph = vi.fn();
const fetchDisciplineDecisions = vi.fn();
vi.mock('../api/insights', async (orig) => ({
  ...(await orig<typeof import('../api/insights')>()),
  fetchKnowledgeGraph: (...a: unknown[]) => fetchKnowledgeGraph(...a),
  fetchDisciplineDecisions: (...a: unknown[]) => fetchDisciplineDecisions(...a),
}));

// PageHeader pulls auth/tenant context this suite doesn't exercise — stub it to its
// structural contract (title + actions slot), as the spec-498 suite did.
vi.mock('../components/PageHeader', () => ({
  PageHeader: ({ title, actions }: { title: string; actions?: React.ReactNode }) => (
    <div>
      <h1>{title}</h1>
      {actions}
    </div>
  ),
}));

import { DriftMap } from './DriftMap';
import { ThemeProvider } from '../components/ThemeContext';

function graph(drift: boolean): KnowledgeGraphData {
  return {
    nodes: {
      facets: [
        { id: 'f-sec', key: 'security', name: 'Security', description: '', ord: 1, standardCount: 1, decisionCount: 0, resolvedDecisionCount: 340 },
        { id: 'f-perf', key: 'performance', name: 'Performance', description: '', ord: 2, standardCount: 1, decisionCount: 0, resolvedDecisionCount: 7 },
      ],
      standards: [
        { docId: 's1', handle: 'std-1', title: 'Clean standard', clauseCount: 3, taggedClauseCount: 3, openDriftCount: 0, openRuleChangeCount: 0, driftAssignees: [], unassignedDriftCount: 0 },
        { docId: 's2', handle: 'std-2', title: 'Mildly drifted', clauseCount: 3, taggedClauseCount: 3, openDriftCount: drift ? 1 : 0, openRuleChangeCount: 0, driftAssignees: [], unassignedDriftCount: drift ? 1 : 0 },
        { docId: 's3', handle: 'std-3', title: 'Badly drifted', clauseCount: 3, taggedClauseCount: 3, openDriftCount: drift ? 4 : 0, openRuleChangeCount: 0, driftAssignees: drift ? ['Avery Example'] : [], unassignedDriftCount: drift ? 3 : 0 },
      ],
      specs: [],
      decisions: [],
    },
    edges: {
      specDecision: [],
      standardFacet: [{ standardDocId: 's1', facetId: 'f-sec', clauseCount: 3, evidence: [] }],
      decisionFacet: [],
      mentions: [],
      semantic: [],
      drift: [],
    },
    meta: { decisionFilter: 'none', truncated: false, counts: { facets: 2, standards: 3, specs: 0, decisions: 0 } },
  } as unknown as KnowledgeGraphData;
}

const DRILL: DisciplineDecisionsData = {
  discipline: { id: 'f-sec', key: 'security', name: 'Security' },
  total: 340,
  limit: 12,
  decisions: Array.from({ length: 12 }, (_, k) => ({
    id: `d${k}`, handle: `dec-${k + 1}`, title: `Decision ${k}`, specHandle: 'spec-9', specTitle: 'S', resolvedAt: null, drifted: false,
  })),
};

function renderPage() {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={['/alice/personal/drift-map']}>
        <DriftMap />
      </MemoryRouter>
    </ThemeProvider>,
  );
}

beforeEach(() => {
  fetchKnowledgeGraph.mockReset();
  fetchDisciplineDecisions.mockReset();
});
afterEach(() => cleanup());

describe('the Drift map asks one question of an aggregate (ac-2, ac-8, ac-12)', () => {
  it('states its question and fetches without decisions or semantic edges (ac-2, ac-8, ac-12)', async () => {
    tagAc(AC(2));
    tagAc(AC(8));
    tagAc(AC(12));
    fetchKnowledgeGraph.mockResolvedValue(graph(true));
    renderPage();
    expect(screen.getByTestId('drift-map-question').textContent).toBe(
      'Where is this codebase drifting from its Standards?',
    );
    await waitFor(() => expect(screen.getByTestId('drift-map-list')).toBeInTheDocument());
    expect(fetchKnowledgeGraph).toHaveBeenCalledWith({ decisions: 'none', semantic: false });
  });
});

describe('the drift list (ac-7, ac-6)', () => {
  it('names every drifted Standard, most drift first, with its count and who it is assigned to (ac-7)', async () => {
    tagAc(AC(7));
    fetchKnowledgeGraph.mockResolvedValue(graph(true));
    renderPage();
    const list = await screen.findByTestId('drift-map-list');
    const rows = within(list).getAllByRole('link');
    expect(rows.map((r) => r.getAttribute('data-testid'))).toEqual(['drift-map-row-std-3', 'drift-map-row-std-2']);
    // spec-669 ac-24: the same words as the Standards page and the Inbox.
    expect(within(list).getByText('5 drift on 2 Standards')).toBeInTheDocument();
    expect(screen.getByTestId('drift-map-owner-std-3').textContent).toBe('Avery Example · 3 unassigned');
    expect(screen.getByTestId('drift-map-owner-std-2').textContent).toBe('Unassigned');
    expect(within(list).queryByText('Clean standard')).not.toBeInTheDocument();
  });

  it('each row opens that Standard’s drift in the Inbox (ac-6)', async () => {
    tagAc(AC(6));
    fetchKnowledgeGraph.mockResolvedValue(graph(true));
    renderPage();
    const row = await screen.findByTestId('drift-map-row-std-3');
    expect(row.getAttribute('href')).toMatch(/\/inbox\?tab=drift&doc=std-3$/);
  });

  it('says so when nothing is drifting (ac-7)', async () => {
    tagAc(AC(7));
    fetchKnowledgeGraph.mockResolvedValue(graph(false));
    renderPage();
    expect(await screen.findByTestId('drift-map-no-drift')).toHaveTextContent('No open drift. Every Standard is holding.');
  });
});

describe('the discipline drill-in (ac-9, ac-3)', () => {
  it('opens from the select, states "k of N", and closes (ac-9, ac-3)', async () => {
    tagAc(AC(9));
    tagAc(AC(3));
    fetchKnowledgeGraph.mockResolvedValue(graph(true));
    fetchDisciplineDecisions.mockResolvedValue(DRILL);
    renderPage();
    const select = await screen.findByTestId('drift-map-discipline-select');
    // The select carries each discipline's full count.
    expect(within(select).getByRole('option', { name: 'Security (340)' })).toBeInTheDocument();
    fireEvent.change(select, { target: { value: 'security' } });
    expect(fetchDisciplineDecisions).toHaveBeenCalledWith('security');
    expect(await screen.findByTestId('drift-map-drill-count')).toHaveTextContent(
      '12 of 340 decisions, most recently resolved',
    );
    fireEvent.click(screen.getByTestId('drift-map-drill-close'));
    await waitFor(() => expect(screen.queryByTestId('drift-map-drill')).not.toBeInTheDocument());
  });
});

describe('error and empty states', () => {
  it('a failed load says so instead of a blank canvas', async () => {
    fetchKnowledgeGraph.mockRejectedValue(new Error('boom'));
    renderPage();
    expect(await screen.findByTestId('drift-map-error')).toHaveTextContent('boom');
  });
});

describe('the engine swap (ac-11)', () => {
  it('no UI source imports pixi.js or d3-force, and the UI package no longer depends on them (ac-11)', () => {
    tagAc(AC(11));
    const here = dirname(fileURLToPath(import.meta.url));
    const pkg = JSON.parse(readFileSync(join(here, '../../package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    expect(Object.keys(deps).filter((d) => /^(pixi\.js|d3-force|@types\/d3-force|@pixi\/)/.test(d))).toEqual([]);
    const lattice = readFileSync(join(here, '../components/drift-map/lattice.ts'), 'utf8');
    expect(lattice).toContain("getContext('2d')");
  });
});

// spec-669 dec-8 (ac-24, ac-29): the map counts what the Inbox holds against a Standard,
// drift reports and rule changes, and lists a Standard whose only open item is a rule change.
describe('spec-669 — the map counts drift and rule changes', () => {
  it('lists a rule-change-only Standard and says each count in the shared words', async () => {
    tagAc('mindset-prod/memex-building-itself/specs/spec-669/acs/ac-24');
    tagAc('mindset-prod/memex-building-itself/specs/spec-669/acs/ac-29');
    const g = graph(true);
    g.nodes.standards[0] = { ...g.nodes.standards[0], openRuleChangeCount: 2 };
    g.nodes.standards[1] = { ...g.nodes.standards[1], openRuleChangeCount: 1 };
    fetchKnowledgeGraph.mockResolvedValue(g);
    renderPage();
    const list = await screen.findByTestId('drift-map-list');
    const rows = within(list).getAllByRole('link');
    expect(rows.map((r) => r.getAttribute('data-testid'))).toEqual([
      'drift-map-row-std-3',
      'drift-map-row-std-1',
      'drift-map-row-std-2',
    ]);
    expect(screen.getByTestId('drift-map-count-std-1').textContent).toBe('2 rule changes');
    expect(screen.getByTestId('drift-map-count-std-2').textContent).toBe('1 drift · 1 rule change');
    expect(screen.getByTestId('drift-map-count-std-3').textContent).toBe('4 drift');
    expect(within(list).getByText('5 drift · 3 rule changes on 3 Standards')).toBeInTheDocument();
    expect(screen.getByTestId('drift-map-row-std-1').getAttribute('href')).toMatch(/\/inbox\?tab=drift&doc=std-1$/);
  });
});
