// spec-650 — the Drift map's scene: the knowledge-graph payload projected into a small,
// labelled 3D lattice (the spec-46 website hero's grammar), with a deterministic layout.
//
// Pure: no DOM, no canvas. The renderer (./lattice.ts) only projects and paints what
// this returns, so everything that decides WHAT is shown and WHERE lives here and is
// unit-tested through buildScene().
//
// What is drawn (dec-2 / dec-3): disciplines, Standards, one drift node per Standard
// with open drift, and — only for the one discipline a person has opened — that
// discipline's most recently resolved decisions. Decisions are otherwise counted, not
// drawn.
//
// Layout (no force simulation, dec-4): disciplines sit on a Fibonacci sphere; each
// Standard sits inside the sphere, pulled toward the discipline most of its clauses are
// tagged with; drift sits just outward of its Standard; drill-in decisions ring their
// discipline outside the sphere. A short, fixed relaxation pass keeps Standards apart.

import type { KnowledgeGraphData, DisciplineDecisionsData } from '../../api/insights';
import { waitingWords } from '../../pages/standards/disciplineGroups';

export type SceneNodeKind = 'discipline' | 'standard' | 'drift' | 'decision';
export type SceneEdgeKind = 'mesh' | 'governs' | 'mention' | 'drift' | 'ballot';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface SceneNode {
  id: string;
  kind: SceneNodeKind;
  /** Stable, human-readable key (the e2e hook and tests address nodes by it):
   *  discipline key · `std-N` · `drift:std-N` · `spec-N/dec-M`. */
  handle: string;
  /** Text painted beside the node. */
  label: string;
  /** One-line hover detail. */
  detail: string;
  /** Tenant-relative destination of a click; null = no page (a discipline drills in). */
  href: string | null;
  /** 0..1 — how loudly the node draws (drifted Standards and drift are 1). */
  emphasis: number;
  pos: Vec3;
}

export interface SceneEdge {
  a: string;
  b: string;
  kind: SceneEdgeKind;
  /** Drawn only while one of its ends is lit (hover / list focus): a Standard's
   *  secondary disciplines and Standard↔Standard mentions. Keeps the resting map to one
   *  line per Standard, as the website lattice does. */
  quiet?: boolean;
}

export interface Scene {
  nodes: SceneNode[];
  edges: SceneEdge[];
}

/** Sphere radius the disciplines sit on (lattice units). */
export const SPHERE_R = 1.6;
const STANDARD_R = 1.0;
const STANDARD_MIN_GAP = 0.3;
const DRIFT_OUT = 0.42;
const MESH_NEIGHBOURS = 3;
const TITLE_MAX = 34;

const GOLDEN = Math.PI * (3 - Math.sqrt(5));

const add = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const mul = (a: Vec3, k: number): Vec3 => ({ x: a.x * k, y: a.y * k, z: a.z * k });
const len = (a: Vec3): number => Math.hypot(a.x, a.y, a.z);
const norm = (a: Vec3, fallback: Vec3 = { x: 0, y: 1, z: 0 }): Vec3 => {
  const l = len(a);
  return l < 1e-6 ? fallback : mul(a, 1 / l);
};
const cross = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});

/** The website lattice's seeded PRNG (mulberry32), so the layout is reproducible. */
function prng(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** n points evenly spread over a sphere of radius r (n = 1 sits at the top). */
function fibonacciSphere(n: number, r: number): Vec3[] {
  if (n === 1) return [{ x: 0, y: r, z: 0 }];
  return Array.from({ length: n }, (_, i) => {
    const y = 1 - (2 * (i + 0.5)) / n;
    const ring = Math.sqrt(1 - y * y);
    const th = i * GOLDEN;
    return { x: Math.cos(th) * ring * r, y: y * r, z: Math.sin(th) * ring * r };
  });
}

const truncate = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** Who a Standard's open drift is assigned to, as one phrase. */
export function driftOwnerPhrase(names: string[], unassigned: number): string {
  if (names.length === 0) return 'Unassigned';
  const who = names.join(', ');
  return unassigned > 0 ? `${who} · ${unassigned} unassigned` : who;
}

export function buildScene(data: KnowledgeGraphData, drill: DisciplineDecisionsData | null = null): Scene {
  const rnd = prng(11);
  const nodes: SceneNode[] = [];
  const edges: SceneEdge[] = [];

  // ── Disciplines on the sphere, in vocabulary order ────────────────────────
  const disciplines = [...data.nodes.facets].sort((a, b) => a.ord - b.ord || a.key.localeCompare(b.key));
  const spherePts = fibonacciSphere(disciplines.length, SPHERE_R);
  const discPos = new Map<string, Vec3>();
  disciplines.forEach((f, i) => {
    discPos.set(f.id, spherePts[i]);
    nodes.push({
      id: f.id,
      kind: 'discipline',
      handle: f.key,
      label: f.name ?? f.key,
      detail: `${plural(f.standardCount, 'Standard')} · ${plural(f.resolvedDecisionCount, 'decision')}`,
      href: null,
      emphasis: 0.6,
      pos: spherePts[i],
    });
  });
  // The structural mesh: each discipline to its nearest neighbours (undirected, once).
  const meshSeen = new Set<string>();
  for (const f of disciplines) {
    const p = discPos.get(f.id)!;
    const nearest = disciplines
      .filter((g) => g.id !== f.id)
      .map((g) => ({ id: g.id, d: len(sub(discPos.get(g.id)!, p)) }))
      .sort((a, b) => a.d - b.d || a.id.localeCompare(b.id))
      .slice(0, MESH_NEIGHBOURS);
    for (const n of nearest) {
      const key = f.id < n.id ? `${f.id}|${n.id}` : `${n.id}|${f.id}`;
      if (meshSeen.has(key)) continue;
      meshSeen.add(key);
      edges.push({ a: f.id, b: n.id, kind: 'mesh' });
    }
  }

  // ── Standards, pulled toward their primary discipline ─────────────────────
  const tagsByStandard = new Map<string, Array<{ facetId: string; clauseCount: number }>>();
  for (const e of data.edges.standardFacet) {
    if (!discPos.has(e.facetId)) continue;
    const list = tagsByStandard.get(e.standardDocId) ?? [];
    list.push({ facetId: e.facetId, clauseCount: e.clauseCount });
    tagsByStandard.set(e.standardDocId, list);
  }
  const standards = [...data.nodes.standards].sort((a, b) =>
    a.handle.localeCompare(b.handle, undefined, { numeric: true }),
  );
  const untagged = standards.filter((s) => !(tagsByStandard.get(s.docId)?.length));
  const innerPts = fibonacciSphere(Math.max(untagged.length, 1), STANDARD_R * 0.55);
  const stdPos = new Map<string, Vec3>();
  let untaggedIdx = 0;
  for (const s of standards) {
    const tags = tagsByStandard.get(s.docId) ?? [];
    let p: Vec3;
    if (tags.length === 0) {
      p = innerPts[untaggedIdx++];
    } else {
      const primary = [...tags].sort((a, b) => b.clauseCount - a.clauseCount || a.facetId.localeCompare(b.facetId))[0];
      const primaryDir = norm(discPos.get(primary.facetId)!);
      const centroid = tags.reduce((acc, t) => add(acc, discPos.get(t.facetId)!), { x: 0, y: 0, z: 0 });
      // Mostly the primary discipline, nudged toward the others it also governs.
      const dir = norm(add(mul(primaryDir, 0.75), mul(norm(centroid, primaryDir), 0.25)), primaryDir);
      p = mul(dir, STANDARD_R);
    }
    const jitter = { x: (rnd() - 0.5) * 0.3, y: (rnd() - 0.5) * 0.3, z: (rnd() - 0.5) * 0.3 };
    stdPos.set(s.docId, add(p, jitter));
  }
  // Relaxation: a fixed number of pairwise push-apart passes (deterministic order).
  const ids = standards.map((s) => s.docId);
  for (let pass = 0; pass < 24; pass++) {
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = stdPos.get(ids[i])!;
        const b = stdPos.get(ids[j])!;
        const d = sub(b, a);
        const dist = len(d);
        if (dist >= STANDARD_MIN_GAP) continue;
        const push = mul(norm(d, { x: 1, y: 0, z: 0 }), (STANDARD_MIN_GAP - dist) / 2);
        stdPos.set(ids[i], sub(a, push));
        stdPos.set(ids[j], add(b, push));
      }
    }
  }
  // Keep every Standard strictly inside the discipline sphere.
  for (const id of ids) {
    const p = stdPos.get(id)!;
    const r = len(p);
    if (r > STANDARD_R * 1.2) stdPos.set(id, mul(p, (STANDARD_R * 1.2) / r));
  }

  for (const s of standards) {
    // spec-669 dec-8 (ac-29): drift reports and rule changes both wait on a Standard.
    const words = waitingWords(s.openDriftCount, s.openRuleChangeCount ?? 0);
    const drifted = words !== '';
    const pos = stdPos.get(s.docId)!;
    nodes.push({
      id: s.docId,
      kind: 'standard',
      handle: s.handle,
      label: drifted ? `${s.handle} ${truncate(s.title, TITLE_MAX)}` : s.handle,
      detail: drifted ? `${s.title} · ${words}` : s.title,
      href: `/standards/${s.handle}`,
      emphasis: drifted ? 1 : 0.35,
      pos,
    });
    const tags = [...(tagsByStandard.get(s.docId) ?? [])].sort(
      (x, y) => y.clauseCount - x.clauseCount || x.facetId.localeCompare(y.facetId),
    );
    tags.forEach((t, i) => edges.push({ a: s.docId, b: t.facetId, kind: 'governs', quiet: i > 0 }));
    if (drifted) {
      const driftId = `drift:${s.docId}`;
      nodes.push({
        id: driftId,
        kind: 'drift',
        handle: `drift:${s.handle}`,
        label: words,
        detail: `${words} on ${s.handle} · ${driftOwnerPhrase(
          s.driftAssignees,
          s.unassignedDriftCount,
        )}`,
        href: `/inbox?tab=drift&doc=${encodeURIComponent(s.handle)}`,
        emphasis: 1,
        pos: add(pos, mul(norm(pos), DRIFT_OUT)),
      });
      edges.push({ a: driftId, b: s.docId, kind: 'drift' });
    }
  }
  const stdIds = new Set(ids);
  for (const m of data.edges.mentions) {
    if (stdIds.has(m.sourceDocId) && stdIds.has(m.targetDocId)) {
      edges.push({ a: m.sourceDocId, b: m.targetDocId, kind: 'mention', quiet: true });
    }
  }

  // ── Drill-in: one discipline's newest decisions, ringed outside the sphere ──
  if (drill && discPos.has(drill.discipline.id) && drill.decisions.length > 0) {
    const centre = discPos.get(drill.discipline.id)!;
    const out = norm(centre);
    const u = norm(cross(out, Math.abs(out.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 }));
    const v = cross(out, u);
    const n = drill.decisions.length;
    drill.decisions.forEach((d, k) => {
      const ang = (2 * Math.PI * k) / n;
      const ring = 0.5 + 0.14 * (k % 2);
      const pos = add(add(mul(centre, 1.3), mul(u, Math.cos(ang) * ring)), mul(v, Math.sin(ang) * ring));
      nodes.push({
        id: `decision:${d.id}`,
        kind: 'decision',
        handle: `${d.specHandle}/${d.handle}`,
        label: `${d.specHandle.replace(/^spec-/, '')}·${d.handle}`,
        detail: `${d.title} (${d.specHandle})`,
        href: `/specs/${d.specHandle}/decisions/${d.handle}`,
        emphasis: d.drifted ? 1 : 0.7,
        pos,
      });
      edges.push({ a: `decision:${d.id}`, b: drill.discipline.id, kind: 'ballot' });
    });
  }

  return { nodes, edges };
}

/** Every node joined to `id` by an edge, plus `id` itself — the hover highlight set. */
export function neighbourhood(scene: Scene, id: string): Set<string> {
  const out = new Set<string>([id]);
  for (const e of scene.edges) {
    if (e.kind === 'mesh') continue;
    if (e.a === id) out.add(e.b);
    else if (e.b === id) out.add(e.a);
  }
  return out;
}
