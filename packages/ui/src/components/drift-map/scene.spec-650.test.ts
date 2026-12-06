// spec-650 (t-2) — the Drift map scene: what is drawn, where, and what a click opens.
import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import type { KnowledgeGraphData, DisciplineDecisionsData } from '../../api/insights';
import { buildScene, driftOwnerPhrase, neighbourhood, SPHERE_R, type Vec3 } from './scene';

const SPEC = 'mindset-prod/memex-building-itself/specs/spec-650';
const AC = (n: number) => `${SPEC}/acs/ac-${n}`;

const dist = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const radius = (a: Vec3) => Math.hypot(a.x, a.y, a.z);

// 16 disciplines, 24 Standards each tagged to 1–3 disciplines (one untagged), two
// mentions, drift on std-3 (assigned) and std-7 (unassigned). Decisions are NOT in the
// payload (decisions=none) — the scene must not need them.
function graph(): KnowledgeGraphData {
  const facets = Array.from({ length: 16 }, (_, i) => ({
    id: `f${i}`,
    key: `disc-${i}`,
    name: `Discipline ${i}`,
    description: '',
    ord: i,
    standardCount: 2,
    decisionCount: 0,
    resolvedDecisionCount: 100 + i,
  }));
  const standards = Array.from({ length: 24 }, (_, i) => ({
    docId: `s${i}`,
    handle: `std-${i + 1}`,
    title: `Standard number ${i + 1} with a fairly long descriptive title`,
    clauseCount: 5,
    taggedClauseCount: 4,
    openDriftCount: i === 2 ? 3 : i === 6 ? 1 : 0,
    openRuleChangeCount: i === 9 ? 2 : 0,
    driftAssignees: i === 2 ? ['Avery Example'] : [],
    unassignedDriftCount: i === 2 ? 2 : i === 6 ? 1 : 0,
  }));
  const standardFacet = standards.flatMap((s, i) =>
    i === 23
      ? []
      : Array.from({ length: 1 + (i % 3) }, (_, k) => ({
          standardDocId: s.docId,
          facetId: `f${(i + k * 5) % 16}`,
          clauseCount: 3 - k, // k=0 is the primary discipline
          evidence: [],
        })),
  );
  return {
    nodes: { facets, standards, specs: [], decisions: [] },
    edges: {
      specDecision: [],
      standardFacet,
      decisionFacet: [],
      mentions: [
        { sourceDocId: 's0', targetDocId: 's1', count: 1, evidence: [] },
        { sourceDocId: 's0', targetDocId: 'gone', count: 1, evidence: [] },
      ],
      semantic: [],
      drift: [],
    },
    meta: { decisionFilter: 'none', truncated: false, counts: { facets: 16, standards: 24, specs: 0, decisions: 0 } },
  } as unknown as KnowledgeGraphData;
}

function drill(n: number): DisciplineDecisionsData {
  return {
    discipline: { id: 'f4', key: 'disc-4', name: 'Discipline 4' },
    total: 340,
    limit: 12,
    decisions: Array.from({ length: n }, (_, k) => ({
      id: `d${k}`,
      handle: `dec-${k + 1}`,
      title: `Decision ${k}`,
      specHandle: `spec-${600 + k}`,
      specTitle: 'A spec',
      resolvedAt: null,
      drifted: k === 0,
    })),
  };
}

describe('the Drift map layout is deterministic and meaningful (ac-10)', () => {
  it('the same graph always yields the same positions (ac-10)', () => {
    tagAc(AC(10));
    const a = buildScene(graph());
    const b = buildScene(graph());
    expect(a.nodes.map((n) => [n.handle, n.pos])).toEqual(b.nodes.map((n) => [n.handle, n.pos]));
  });

  it('each tagged Standard sits nearer its primary discipline than the sphere centre, inside the sphere (ac-10)', () => {
    tagAc(AC(10));
    const g = graph();
    const scene = buildScene(g);
    const byId = new Map(scene.nodes.map((n) => [n.id, n]));
    for (const s of g.nodes.standards) {
      const tags = g.edges.standardFacet.filter((e) => e.standardDocId === s.docId);
      const pos = byId.get(s.docId)!.pos;
      expect(radius(pos)).toBeLessThan(SPHERE_R);
      if (tags.length === 0) continue;
      const primary = [...tags].sort((x, y) => y.clauseCount - x.clauseCount)[0];
      expect(dist(pos, byId.get(primary.facetId)!.pos)).toBeLessThan(radius(pos));
    }
  });

  it('each drift node sits outward of its Standard (ac-10)', () => {
    tagAc(AC(10));
    const scene = buildScene(graph());
    const byHandle = new Map(scene.nodes.map((n) => [n.handle, n]));
    for (const h of ['std-3', 'std-7']) {
      const d = byHandle.get(`drift:${h}`)!;
      expect(radius(d.pos)).toBeGreaterThan(radius(byHandle.get(h)!.pos));
    }
  });
});

describe('what the Drift map draws (ac-8, ac-3)', () => {
  it('draws disciplines, Standards and drift only — no decision nodes without a drill-in (ac-8)', () => {
    tagAc(AC(8));
    const scene = buildScene(graph());
    const kinds = new Set(scene.nodes.map((n) => n.kind));
    expect(kinds).toEqual(new Set(['discipline', 'standard', 'drift']));
    // spec-669: std-10 has only a rule change open, and is drawn with its node too.
    expect(scene.nodes).toHaveLength(16 + 24 + 3);
    // Disciplines carry their decision count instead of drawing decisions.
    expect(scene.nodes.find((n) => n.handle === 'disc-4')!.detail).toContain('104 decisions');
  });

  it('a drill-in adds only that discipline’s decisions, joined to it (ac-3, ac-9)', () => {
    tagAc(AC(3));
    tagAc(AC(9));
    const scene = buildScene(graph(), drill(12));
    const decisions = scene.nodes.filter((n) => n.kind === 'decision');
    expect(decisions).toHaveLength(12);
    expect(scene.edges.filter((e) => e.kind === 'ballot').every((e) => e.b === 'f4')).toBe(true);
    // Decisions ring the discipline OUTSIDE the sphere.
    for (const d of decisions) expect(radius(d.pos)).toBeGreaterThan(SPHERE_R);
    expect(decisions[0].label).toBe('600·dec-1');
    expect(decisions[0].emphasis).toBe(1); // drifted decision draws loud
  });

  it('drifted Standards are loud and titled; clean ones recede to a handle (ac-7)', () => {
    tagAc(AC(7));
    const scene = buildScene(graph());
    const drifted = scene.nodes.find((n) => n.handle === 'std-3')!;
    const clean = scene.nodes.find((n) => n.handle === 'std-4')!;
    expect(drifted.emphasis).toBeGreaterThan(clean.emphasis);
    expect(drifted.label.startsWith('std-3 Standard number 3')).toBe(true);
    expect(drifted.label.length).toBeLessThanOrEqual('std-3 '.length + 34);
    expect(clean.label).toBe('std-4');
    expect(scene.nodes.find((n) => n.handle === 'drift:std-3')!.detail).toContain(
      'Avery Example · 2 unassigned',
    );
  });

  it('drops mention edges to Standards that are not on the map', () => {
    const scene = buildScene(graph());
    expect(scene.edges.filter((e) => e.kind === 'mention')).toEqual([{ a: 's0', b: 's1', kind: 'mention', quiet: true }]);
  });
});

describe('what a click opens (ac-6)', () => {
  it('drift → Inbox drift tab, Standard → Standard, decision → decision, discipline → no page (ac-6)', () => {
    tagAc(AC(6));
    const scene = buildScene(graph(), drill(2));
    const href = (h: string) => scene.nodes.find((n) => n.handle === h)!.href;
    expect(href('drift:std-3')).toBe('/inbox?tab=drift&doc=std-3');
    expect(href('std-3')).toBe('/standards/std-3');
    expect(href('spec-600/dec-1')).toBe('/specs/spec-600/decisions/dec-1');
    expect(href('disc-4')).toBeNull();
  });
});

describe('the resting map draws one line per Standard (ac-10)', () => {
  it('only the primary discipline link is loud; secondary links and mentions are quiet (ac-10)', () => {
    tagAc(AC(10));
    const scene = buildScene(graph());
    const loud = scene.edges.filter((e) => e.kind === 'governs' && !e.quiet);
    // 23 tagged Standards → 23 loud links, one each, to the primary (highest clauseCount) discipline.
    expect(loud).toHaveLength(23);
    expect(new Set(loud.map((e) => e.a)).size).toBe(23);
    expect(loud.find((e) => e.a === 's5')!.b).toBe('f5');
    expect(scene.edges.filter((e) => e.kind === 'mention').every((e) => e.quiet)).toBe(true);
  });
});

describe('helpers', () => {
  it('driftOwnerPhrase names assignees, then the unassigned remainder (ac-7)', () => {
    tagAc(AC(7));
    expect(driftOwnerPhrase([], 2)).toBe('Unassigned');
    expect(driftOwnerPhrase(['A', 'B'], 0)).toBe('A, B');
    expect(driftOwnerPhrase(['A'], 1)).toBe('A · 1 unassigned');
  });

  it('neighbourhood skips the structural mesh', () => {
    const scene = buildScene(graph());
    const n = neighbourhood(scene, 's2');
    expect(n.has('drift:s2')).toBe(true);
    expect([...n].every((id) => !id.startsWith('f') || scene.edges.some((e) => e.kind === 'governs' && e.a === 's2' && e.b === id))).toBe(true);
  });
});

// spec-669 dec-8 (ac-29): a Standard whose only open item is a rule change is drawn as
// waiting, with its count in the shared words.
describe('spec-669 — rule changes on the map', () => {
  it('draws a rule-change-only Standard loud, with a node that opens it in the Inbox', () => {
    tagAc('mindset-prod/memex-building-itself/specs/spec-669/acs/ac-29');
    const scene = buildScene(graph());
    const std = scene.nodes.find((n) => n.handle === 'std-10')!;
    expect(std.emphasis).toBe(1);
    const node = scene.nodes.find((n) => n.handle === 'drift:std-10')!;
    expect(node.label).toBe('2 rule changes');
    expect(node.href).toBe('/inbox?tab=drift&doc=std-10');
  });
});
