// spec-650 — the Drift map renderer: a Canvas2D port of the memex-website hero lattice
// (spec-46 in the memex-website repo: its substrate-lattice module). Same recipe: a hand-rolled
// perspective projection of a slowly turning 3D lattice, depth cues (near = bigger,
// brighter, crisper labels), edges coloured by kind, and drift as the one red, flowing
// signal. What changed for the product:
//
// - the scene is real data from ./scene.ts (disciplines, Standards, drift, drill-in
//   decisions), not a sample, and every node is clickable (hit-tested on its projection);
// - the pointer pauses the turn, hovering lights a node's neighbourhood and dims the rest,
//   dragging turns the lattice by hand, the wheel zooms within bounds;
// - the loop runs ONLY while auto-turning: it pauses off-screen, when the tab is hidden,
//   and under the pointer; any other change paints one frame on demand. Reduced motion
//   paints still frames only (spec-650 dec-4 — nothing simmers forever).
//
// Imperative and browser-only; the page (pages/DriftMap.tsx) owns data and DOM overlays.

import { neighbourhood, SPHERE_R, type Scene, type SceneEdgeKind, type SceneNode, type SceneNodeKind } from './scene';

export interface LatticePalette {
  discipline: string;
  standard: string;
  decision: string;
  drift: string;
  /** Label ink (the page's text colour). */
  ink: string;
  /** Secondary ink for receding labels and the mesh. */
  muted: string;
  sans: string;
  mono: string;
}

export interface LatticeCallbacks {
  onNodeClick(node: SceneNode): void;
  onHover?(node: SceneNode | null): void;
}

export interface LatticeController {
  setScene(scene: Scene): void;
  setPalette(palette: LatticePalette): void;
  /** Light a node and its neighbourhood from outside the canvas (e.g. the drift list). */
  setHighlight(id: string | null): void;
  /** Screen (viewport) position of a node by handle — the read-only e2e hook. */
  nodeScreenPosition(handle: string): { x: number; y: number } | null;
  nodeKind(handle: string): SceneNodeKind | null;
  destroy(): void;
}

interface Projected {
  sx: number;
  sy: number;
  r: number;
  near: number;
}

const ZOOM_MIN = 0.6;
const ZOOM_MAX = 2.6;
const TURN_SPEED = 0.08; // radians per second, as the website's 0.1 but a touch calmer
const DRAG_THRESHOLD = 4;

export function startLattice(
  canvas: HTMLCanvasElement,
  initialScene: Scene,
  initialPalette: LatticePalette,
  callbacks: LatticeCallbacks,
  opts: { reduce?: boolean } = {},
): LatticeController {
  const maybeCtx = canvas.getContext('2d');
  const reduce = !!opts.reduce;
  let scene = initialScene;
  let pal = initialPalette;
  let byId = new Map(scene.nodes.map((n) => [n.id, n]));
  const proj = new Map<string, Projected>();

  // Normalise any CSS colour to rgba() with a given alpha, through the canvas itself.
  const rgbCache = new Map<string, [number, number, number]>();
  const rgba = (c: string, a: number): string => {
    let rgb = rgbCache.get(c);
    if (!rgb && maybeCtx) {
      maybeCtx.fillStyle = c;
      const n = String(maybeCtx.fillStyle);
      const hex = n.match(/^#([0-9a-f]{6})$/i);
      if (hex) {
        const v = parseInt(hex[1], 16);
        rgb = [(v >> 16) & 255, (v >> 8) & 255, v & 255];
      } else {
        const m = n.match(/rgba?\(([^)]+)\)/);
        const p = m ? m[1].split(',').map((s) => parseFloat(s)) : [128, 128, 128];
        rgb = [p[0], p[1], p[2]];
      }
      rgbCache.set(c, rgb);
    }
    const [r, g, b] = rgb ?? [128, 128, 128];
    return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, a))})`;
  };
  const kindColour = (k: SceneNodeKind): string =>
    k === 'discipline' ? pal.discipline : k === 'standard' ? pal.standard : k === 'decision' ? pal.decision : pal.drift;
  const edgeColour = (k: SceneEdgeKind, a: SceneNode): string =>
    k === 'drift' ? pal.drift : k === 'ballot' ? pal.decision : k === 'mesh' ? pal.discipline : k === 'mention' ? pal.muted : kindColour(a.kind);

  // ── View state ─────────────────────────────────────────────────────────────
  let W = 0;
  let H = 0;
  let dpr = 1;
  let yaw = 0.6;
  let pitch = 0.35;
  let zoom = 1;
  let pointerInside = false;
  let hoverId: string | null = null;
  let externalId: string | null = null;
  let drag: { x: number; y: number; yaw: number; pitch: number; moved: boolean } | null = null;
  let visible = true;
  let running = false;
  let raf = 0;
  let last = 0;
  let destroyed = false;
  const t0 = performance.now();

  function resize() {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    W = canvas.clientWidth;
    H = canvas.clientHeight;
    if (!W || !H) return;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
  }

  function project() {
    const ca = Math.cos(yaw);
    const sa = Math.sin(yaw);
    const cb = Math.cos(pitch);
    const sb = Math.sin(pitch);
    const cx = W / 2;
    const cy = H / 2;
    // Fit the outermost ring (drill-in decisions sit at ~1.3 R) into the short side.
    const scale = ((Math.min(W, H) * 0.42) / (SPHERE_R * 1.35)) * zoom;
    const cam = SPHERE_R * 3;
    proj.clear();
    for (const n of scene.nodes) {
      const { x, y, z } = n.pos;
      const x1 = x * ca + z * sa;
      const z1 = -x * sa + z * ca;
      const y2 = y * cb - z1 * sb;
      const z2 = y * sb + z1 * cb;
      const p = cam / (cam + z2);
      const near = Math.max(0, Math.min(1, 1 - (z2 + SPHERE_R * 1.3) / (SPHERE_R * 2.6)));
      const base = n.kind === 'discipline' ? 3.4 : n.kind === 'drift' ? 3.6 : n.kind === 'decision' ? 2.6 : 2.2 + 1.6 * n.emphasis;
      proj.set(n.id, { sx: cx + x1 * scale * p, sy: cy + y2 * scale * p, r: (base + 1.6 * near) * Math.sqrt(zoom), near });
    }
  }

  function focusSet(): Set<string> | null {
    const id = hoverId ?? externalId;
    return id && byId.has(id) ? neighbourhood(scene, id) : null;
  }

  function frame(t: number) {
    const ctx = maybeCtx;
    if (!ctx || !W || !H) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    project();
    const lit = focusSet();
    const dim = (id: string) => (lit && !lit.has(id) ? 0.22 : 1);

    // Soft core glow, as on the website.
    const scale = ((Math.min(W, H) * 0.42) / (SPHERE_R * 1.35)) * zoom;
    const g = ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, scale * SPHERE_R * 1.4);
    g.addColorStop(0, rgba(pal.standard, 0.08));
    g.addColorStop(1, rgba(pal.standard, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, scale * SPHERE_R * 1.4, 0, Math.PI * 2);
    ctx.fill();

    // Edges: structure first (faint), then meaning, then drift (red, dotted, flowing).
    ctx.lineCap = 'round';
    for (const pass of ['mesh', 'mention', 'governs', 'ballot'] as const) {
      for (const e of scene.edges) {
        if (e.kind !== pass) continue;
        const a = proj.get(e.a);
        const b = proj.get(e.b);
        const na = byId.get(e.a);
        if (!a || !b || !na) continue;
        const both = !!lit && lit.has(e.a) && lit.has(e.b);
        // Quiet edges (secondary disciplines, mentions) exist only while lit.
        if (e.quiet && !both) continue;
        const nr = (a.near + b.near) / 2;
        const lift = both && pass !== 'mesh' ? 2.2 : 1;
        const base = pass === 'mesh' ? 0.06 + 0.12 * nr : pass === 'mention' ? 0.1 + 0.2 * nr : 0.06 + 0.2 * nr;
        ctx.strokeStyle = rgba(edgeColour(pass, na), base * lift * Math.min(dim(e.a), dim(e.b)) ** 0.5);
        ctx.lineWidth = pass === 'mesh' ? 0.8 : 1;
        ctx.beginPath();
        ctx.moveTo(a.sx, a.sy);
        ctx.lineTo(b.sx, b.sy);
        ctx.stroke();
      }
    }
    ctx.setLineDash([3, 4]);
    ctx.lineWidth = 1.4;
    ctx.lineDashOffset = reduce ? 0 : -t * 10;
    for (const e of scene.edges) {
      if (e.kind !== 'drift') continue;
      const a = proj.get(e.a);
      const b = proj.get(e.b);
      if (!a || !b) continue;
      ctx.strokeStyle = rgba(pal.drift, (0.45 + 0.45 * ((a.near + b.near) / 2)) * dim(e.a));
      ctx.beginPath();
      ctx.moveTo(a.sx, a.sy);
      ctx.lineTo(b.sx, b.sy);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Nodes, far to near, each with its label.
    const order = [...scene.nodes].sort((m, n) => (proj.get(m.id)?.near ?? 0) - (proj.get(n.id)?.near ?? 0));
    for (const n of order) {
      const p = proj.get(n.id);
      if (!p) continue;
      const col = kindColour(n.kind);
      const d = dim(n.id);
      const hot = n.id === hoverId || n.id === externalId;
      if (n.kind === 'drift' || (n.kind === 'standard' && n.emphasis >= 1)) {
        // Drift halo: pulses gently unless motion is reduced.
        const pulse = reduce ? 0.6 : 0.5 + 0.3 * Math.sin(t * 2.4 + p.sx * 0.01);
        ctx.fillStyle = rgba(pal.drift, 0.18 * pulse * d);
        ctx.beginPath();
        ctx.arc(p.sx, p.sy, p.r + 7, 0, Math.PI * 2);
        ctx.fill();
      }
      if (hot) {
        ctx.fillStyle = rgba(col, 0.3);
        ctx.beginPath();
        ctx.arc(p.sx, p.sy, p.r + 8, 0, Math.PI * 2);
        ctx.fill();
      }
      const fill = n.kind === 'standard' && n.emphasis >= 1 ? pal.drift : col;
      ctx.fillStyle = rgba(fill, (0.35 + 0.65 * p.near) * (0.55 + 0.45 * n.emphasis) * d + (hot ? 0.3 : 0));
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, p.r, 0, Math.PI * 2);
      ctx.fill();

      // Clean Standards recede: their handle shows only near the front or while lit.
      if (n.kind === 'standard' && n.emphasis < 1 && !hot && !(lit && lit.has(n.id)) && p.near < 0.72) continue;
      const fs = (n.kind === 'discipline' ? 11 : 9.5) + 3 * p.near;
      const loud = n.kind === 'drift' || n.emphasis >= 1 || n.kind === 'discipline';
      ctx.font = `${loud ? 500 : 400} ${fs}px ${n.kind === 'discipline' ? pal.sans : pal.mono}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const inkCol = n.kind === 'standard' && n.emphasis < 1 ? pal.muted : n.kind === 'standard' ? pal.ink : col;
      const alpha = (0.2 + 0.8 * p.near) * (0.45 + 0.55 * n.emphasis) * d + (hot ? 0.5 : 0);
      ctx.fillStyle = rgba(inkCol, alpha);
      ctx.fillText(n.label, p.sx + p.r + 4, p.sy);
    }
  }

  const now = () => (performance.now() - t0) / 1000;
  const paint = () => frame(reduce ? 0 : now());

  // ── The loop: only while auto-turning ──────────────────────────────────────
  const shouldRun = () => !reduce && !destroyed && visible && !document.hidden && !pointerInside && !drag;
  function loop(ts: number) {
    if (!running) return;
    const dt = Math.min(0.05, (ts - (last || ts)) / 1000);
    last = ts;
    yaw += TURN_SPEED * dt;
    pitch = 0.35 + Math.sin(now() * 0.18) * 0.1;
    frame(now());
    raf = requestAnimationFrame(loop);
  }
  function sync() {
    if (shouldRun()) {
      if (!running) {
        running = true;
        last = 0;
        raf = requestAnimationFrame(loop);
      }
    } else if (running) {
      running = false;
      cancelAnimationFrame(raf);
      raf = 0;
    }
  }

  // ── Pointer ────────────────────────────────────────────────────────────────
  function hit(clientX: number, clientY: number): SceneNode | null {
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    let best: SceneNode | null = null;
    let bestScore = Infinity;
    for (const n of scene.nodes) {
      const p = proj.get(n.id);
      if (!p) continue;
      const dd = Math.hypot(p.sx - x, p.sy - y);
      if (dd > p.r + 8) continue;
      const score = dd - p.near * 6; // prefer the nearer of two overlapping nodes
      if (score < bestScore) {
        bestScore = score;
        best = n;
      }
    }
    return best;
  }
  const setHover = (n: SceneNode | null) => {
    const id = n?.id ?? null;
    if (id === hoverId) return;
    hoverId = id;
    canvas.style.cursor = n ? 'pointer' : drag ? 'grabbing' : 'grab';
    callbacks.onHover?.(n);
    paint();
  };
  const onEnter = () => {
    pointerInside = true;
    sync();
  };
  const onLeave = () => {
    pointerInside = false;
    drag = null;
    setHover(null);
    sync();
  };
  const onDown = (e: PointerEvent) => {
    drag = { x: e.clientX, y: e.clientY, yaw, pitch, moved: false };
    canvas.setPointerCapture?.(e.pointerId);
  };
  const onMove = (e: PointerEvent) => {
    if (!pointerInside) onEnter();
    if (drag) {
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) > DRAG_THRESHOLD) drag.moved = true;
      if (drag.moved) {
        yaw = drag.yaw + dx * 0.008;
        pitch = Math.max(-1.2, Math.min(1.2, drag.pitch + dy * 0.008));
        canvas.style.cursor = 'grabbing';
        paint();
        return;
      }
    }
    setHover(hit(e.clientX, e.clientY));
  };
  const onUp = (e: PointerEvent) => {
    const wasDrag = drag?.moved;
    drag = null;
    canvas.releasePointerCapture?.(e.pointerId);
    if (wasDrag) {
      setHover(hit(e.clientX, e.clientY));
      return;
    }
    const n = hit(e.clientX, e.clientY);
    if (n) callbacks.onNodeClick(n);
  };
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    zoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, zoom * Math.exp(-e.deltaY * 0.0015)));
    paint();
  };
  canvas.addEventListener('pointerenter', onEnter);
  canvas.addEventListener('pointerleave', onLeave);
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.style.cursor = 'grab';
  canvas.style.touchAction = 'none';

  resize();
  const ro =
    typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => {
          resize();
          paint();
        })
      : null;
  ro?.observe(canvas);
  const io =
    typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver((es) => {
          visible = es[0]?.isIntersecting ?? true;
          sync();
        })
      : null;
  io?.observe(canvas);
  const onVis = () => sync();
  document.addEventListener('visibilitychange', onVis);
  if (document.fonts?.ready) void document.fonts.ready.then(() => !destroyed && paint());
  paint();
  sync();

  return {
    setScene(next) {
      scene = next;
      byId = new Map(scene.nodes.map((n) => [n.id, n]));
      if (hoverId && !byId.has(hoverId)) hoverId = null;
      paint();
    },
    setPalette(next) {
      pal = next;
      rgbCache.clear();
      paint();
    },
    setHighlight(id) {
      externalId = id;
      paint();
    },
    nodeScreenPosition(handle) {
      const n = scene.nodes.find((x) => x.handle === handle);
      const p = n ? proj.get(n.id) : undefined;
      if (!p) return null;
      const rect = canvas.getBoundingClientRect();
      return { x: rect.left + p.sx, y: rect.top + p.sy };
    },
    nodeKind(handle) {
      return scene.nodes.find((x) => x.handle === handle)?.kind ?? null;
    },
    destroy() {
      destroyed = true;
      running = false;
      cancelAnimationFrame(raf);
      ro?.disconnect();
      io?.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      canvas.removeEventListener('pointerenter', onEnter);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('wheel', onWheel);
    },
  };
}
