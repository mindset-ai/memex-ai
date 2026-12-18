// b-68 t-1: the scaffold model.
//
// One model, many projections (b-68 D-6). All prompt-related content — the
// per-phase system prompt, the tool catalogue, the per-tool / per-phase
// nudges, the transition-gate rubrics, the Init Prompt tool reference — is
// constructed from records in this module. Both surfaces (the React/LangGraph
// agent and the MCP agent) consume the same projections, so what the agents
// receive can never drift from what the Inspect UI displays.
//
// House style (matches `spec-readiness.ts` and `tool-manifest.ts`): plain
// data, pure functions, no I/O, no globals. The base scaffold DATA lives in
// `scaffold-data.ts` (b-68 T-2). Org additions are loaded from
// `org_scaffold_additions` (b-68 T-3) and merged in at projection time.
//
// The model is a discriminated union keyed by `kind`. Structural typing
// replaces nominal classes because every node must serialize cleanly across
// the server↔React boundary — the same constraint that shaped
// `spec-readiness.ts` and b-67's `tool-manifest.ts`.

import type { ToolManifestEntry } from './tool-manifest.js';
import type { SpecPhase } from './spec-readiness.js';
import { retiredToolNames } from './retired-tool-names.js';

// ──────────────────────────────────────────────────────────────────────────
// Phase + transition vocabulary. spec-355 dry-1: `Phase` IS the canonical
// `SpecPhase` from spec-readiness.ts (kept as a local alias so the scaffold
// model's `Phase` name and all its consumers are untouched).
// ──────────────────────────────────────────────────────────────────────────

export type Phase = SpecPhase;

/** Forward transitions only. Backward moves don't carry rubric prose. */
export type Transition = 'specify' | 'build' | 'verify' | 'done';

// ──────────────────────────────────────────────────────────────────────────
// Discriminator + common shape.
// ──────────────────────────────────────────────────────────────────────────

export type ScaffoldNodeKind =
  | 'phase'
  | 'prompt_block'
  | 'tool'
  | 'transition_rubric'
  | 'guidance_block'
  | 'prompt_button';

// Per b-68 D-5 every node carries two text dimensions: `text` (what the agent
// reads, when applicable) and `rationale` (what a human reads in Inspect).
// `rationale` is never sent to the agent — the projections below strip it,
// and the drift-guard test (b-68 T-16) enforces that no projection output
// includes rationale strings.
interface BaseNodeShape {
  kind: ScaffoldNodeKind;
  rationale: string;
}

// ──────────────────────────────────────────────────────────────────────────
// Node variants.
// ──────────────────────────────────────────────────────────────────────────

/** One per phase. Owns the phase's intent, its allowance set (what tools are
 *  "Allowed now" / "Blocked now"), and the ordered ids of the React-only
 *  prompt blocks that compose its system prompt. Phase-targeted GuidanceBlocks
 *  ride the nudge channel; they're stored separately. */
export interface PhaseNode extends BaseNodeShape {
  kind: 'phase';
  phase: Phase;
  intent: string;
  allowance: PhaseAllowance;
  promptBlockIds: readonly string[];
}

export interface PhaseAllowance {
  /** Tool names the phase explicitly opens up (e.g. `create_task` in `build`). */
  allowed: readonly string[];
  /** Tool names the phase explicitly blocks (e.g. `create_task` in `specify`). */
  blocked: readonly string[];
}

/** A unit of prompt prose. `surface` decides whether this block ships in the
 *  React-only system prompt (`react_only`) or rides the shared nudge channel
 *  to both agents (`shared_nudge`). Per b-68 D-9 the React-only set is small
 *  (role/orientation, MDX components, render_* UI tools, UI context-awareness);
 *  everything behavioural is `shared_nudge`. */
export interface PromptBlockNode extends BaseNodeShape {
  kind: 'prompt_block';
  id: string;
  text: string;
  surface: PromptBlockSurface;
}

export type PromptBlockSurface = 'react_only' | 'shared_nudge';

/** A UI-triggered prompt button (spec-103 D-7), and the agent prose a surface serves by id.
 *
 *  spec-697 (dec-1, dec-3, dec-5): a copy-prompt button copies ONE short line in the
 *  person's own voice ("Build spec-12"), never a procedure. Two text fields, so each
 *  reader gets the right one:
 *
 *  - `text` is what the AGENT ends up reading for this node (b-68 D-5): for the nodes a
 *    server path serves by id (the three phase handoffs and the milestone plan prompt,
 *    through `get(view: 'prompt')`), the full procedure; for the MCP-instruction nodes,
 *    the instruction prose; for a copy-only node, the line itself, because the pasted
 *    line is all the agent receives and the server guidance supplies the how.
 *  - `copy` is the line the PERSON copies, present only where it differs from `text`
 *    (the server-served nodes above). Absent means `text` is already the line.
 *
 *  Projections: `toButtonPrompt` is the ONLY producer of clipboard text (std-23). It
 *  renders `copy ?? text` with the context and NEVER joins Org appends (spec-697 dec-3,
 *  ac-8). `toButtonProcedure` renders `text` plus the enabled Org appends: what a server
 *  path serves the agent, and what an in-app agent is seeded with. Object tokens in a
 *  copy line (`{spec}`, `{std}`, `{ms}`, `{ac}`, ...) are filled by the surface with
 *  `promptObject(...)`: the handle alone, or the handle and its URL
 *  for a person in more than one Memex (dec-1).
 *
 *  `label` is template metadata (the visible button label, tooltip and aria-label),
 *  never a per-surface prop, and always names an action (spec-697 ac-10: never "Copy
 *  prompt"). `rationale` (inherited from BaseNodeShape) is Inspect-only and never copied. */
export interface PromptButtonNode extends BaseNodeShape {
  kind: 'prompt_button';
  id: string;
  label: string;
  text: string;
  /** spec-697: the one-line clipboard template, when `text` is a procedure a server path
   *  serves. One line, in the person's voice, naming its object by token. */
  copy?: string;
  surfaces: readonly string[];
  /** spec-203 dec-1: the compressed footer projection of this handoff. The full
   *  `text` is served by `get(view: 'prompt')`; `essence` is the short nudge the
   *  in-chat footer machine emits on every spec-tool response so a chat-driven agent
   *  gets the current phase's handoff without the ~1500-word prompt. Co-located with
   *  `text` on ONE node so the two projections cannot drift (std-15). Only the three
   *  phase handoffs carry it. Projected by `toHandoffEssence` via
   *  `HANDOFF_BUTTON_BY_PHASE`. */
  essence?: string;
}

/** Tool node — extends b-67's `ToolManifestEntry` without forking it. Shared
 *  fields keep their original names and types; only `kind`, `rationale`, and
 *  optional `annotations` are added. */
export interface ToolNode extends ToolManifestEntry, BaseNodeShape {
  kind: 'tool';
  annotations?: ToolAnnotations;
}

export interface ToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
}

/** One per forward transition (→specify / →build / →verify / →done). Carries the
 *  rubric prose the agent walks at the gate. The deterministic fact sheet
 *  (open decisions, incomplete tasks, narrative freshness…) stays in code at
 *  `spec-readiness.ts`; only the rubric *prose* is scaffold content. */
export interface TransitionRubric extends BaseNodeShape {
  kind: 'transition_rubric';
  transition: Transition;
  text: string;
}

/** The unit of nudge / guidance. SAME shape for base content and Org additions
 *  — distinguished only by `source` (b-68 D-2). `target` picks where the block
 *  attaches; an absent dimension matches every value of that dimension. */
export interface GuidanceBlock extends BaseNodeShape {
  kind: 'guidance_block';
  /**
   * Stable identity for this block (spec-510 dec-8, t-11).
   *
   * REQUIRED, and on `GuidanceBlock` rather than `BaseNodeShape`: only this
   * node type needs to be addressable, and widening the base shape would make
   * `id` a concern of five node types to serve one consumer [per std-51].
   * `PromptButtonNode` and `PromptBlockNode` already carry their own `id`, so
   * this aligns the model with its siblings rather than adding a new concept.
   *
   * What reads it: spec-510's per-session cadence keys its seen-set on
   * `block:{id}`. `order` cannot serve — it is not unique (the four
   * classify-and-consult blocks all carry `order: 30`), and a content hash
   * cannot either, because editing a block's copy would silently reset the
   * suppression state of every live session (dec-8).
   *
   * Two populations, one field, and they cannot collide:
   *   - `source: 'base'` — a hand-authored kebab-case slug from
   *     `scaffold-data.ts` (`tripwire-protocol-build`). Human-readable on
   *     purpose: this string is what a suppression bug is diagnosed by, read
   *     straight out of a claim key in the database.
   *   - `source: 'org'`  — the `org_scaffold_additions` row's primary key,
   *     already projected onto `OrgScaffoldAdditionView`. Org additions are
   *     therefore suppressible on the same mechanism, with no new API.
   *
   * Required, not optional, so a construction site cannot omit one in silence
   * — an unsuppressible block would otherwise be indistinguishable from a
   * deliberate choice (t-11 ac-20).
   *
   * STABLE, like a database key: ids are persisted in live sessions' claim
   * keys, so renaming one orphans the suppression state of every session that
   * has already seen it.
   */
  id: string;
  source: GuidanceSource;
  target: GuidanceTarget;
  text: string;
  /**
   * The most characters `text` may carry (spec-589 dec-5).
   *
   * The envelope-wide limits in the response budget bound a whole response, not
   * one block, so a single block could grow until it crowded out everything
   * else on the footer without any check noticing. A block that rides a
   * response on every call of a state (`spec-paused` is shown on every paused
   * Spec) states its own cap here.
   *
   * Optional and data, not behaviour: nothing in the projection truncates to
   * it. The guard `scaffold-data.max-chars.test.ts` fails the build on
   * any base block whose `text` is longer than its `maxChars`, so the cap is
   * enforced at authoring time, where the fix is to shorten the prose. Org
   * additions never carry it — the storage has no column for it.
   */
  maxChars?: number;
  emphasis?: GuidanceEmphasis;
  enabled: boolean;
  order: number;
  // Org rows only — undefined on `source: 'base'` records.
  orgId?: string;
  /** spec-193 t-5 (dec-6 grain): the workspace this Org row is scoped to.
   *  `undefined` / NULL = account-wide — applies to every memex in the Org's
   *  namespace (the existing default, kept for security / house-style blocks).
   *  Set = applies ONLY to that memex (the override). Resolution merges
   *  account-wide + per-memex at query time. Rationale: you can aggregate
   *  account-wide items up, you cannot disaggregate a shared list back down per
   *  memex. Org rows only — undefined on `source: 'base'` records. */
  memexId?: string;
  authorId?: string;
  createdAt?: string;
  updatedAt?: string;
}

export type GuidanceSource = 'base' | 'org';

export type GuidanceEmphasis = 'do' | 'dont';

/**
 * A Spec's code-grounding state, as it is KNOWABLE at read time (spec-542 dec-3).
 *
 * Three values, because three is what the document persists: `grounded_in_code`
 * is a boolean and staleness is derived from `grounded_at` against decision/AC
 * `updated_at`. There is deliberately no `not_applicable` — that classification
 * is transient to an `assess_spec` call and is never written to the document, so
 * a footer cannot know it. Deriving it by guessing whether a decision "names
 * code shape" was considered and rejected: a guess rendered as a statement of
 * fact is the defect class spec-542 exists to remove.
 *
 * The fourth state — nothing known — is the ABSENCE of this value, never a
 * member of this union. "Nothing known" must not resolve to "known to be
 * ungrounded"; that conflation IS the spec-542 defect.
 */
export type GroundingState = 'not_grounded' | 'grounded' | 'grounded_stale';

export interface GuidanceTarget {
  phase?: Phase;
  tool?: string;
  transition?: Transition;
  /** Append guidance to a specific Prompt Button (spec-103 D-7). */
  button?: string;
  /**
   * Fire only when the Spec is in this grounding state (spec-542 dec-1).
   *
   * BASE-only today, so an Org cannot scope an addition by grounding. That is
   * deliberate, not an oversight — widening it means deciding what an Org may
   * assert about grounding.
   *
   * TWO GUARDS hold that line, and they protect different things:
   *   - the STORAGE protects the data. `org_scaffold_additions` has exactly four
   *     target columns and `services/scaffold-additions.ts` rebuilds every
   *     target from them, so no extra dimension survives a round-trip (spec-510
   *     t-5 measured it: adding a `target_channel` column is what reds the
   *     column-set guard).
   *   - the PARSER protects the author. `parseScaffoldTarget`
   *     (`packages/server/src/services/scaffold-target.ts`, spec-580) refuses
   *     this key with a 400 that names it as reserved to base guidance, on the
   *     Org and Personal routes and in the scaffold assistant. Until spec-580
   *     the parser dropped it behind a 201 (spec-510 issue-8).
   * Neither replaces the other. A new BASE-only dimension needs no parser
   * edit: the parser's key map is exhaustive over this interface, so `tsc`
   * forces the new key to be classified.
   */
  grounding?: GroundingState;
  /**
   * Fire only on this agent surface (spec-510 dec-4).
   *
   * Exists because some guidance names an affordance one surface cannot reach —
   * "the same text the web UI's copy-prompt button produces" is tokens spent
   * describing a world an MCP coding agent does not inhabit. The mirror of
   * [per std-34]'s honest-CTA rule. Per-channel prose is authored as TWO BLOCKS
   * OF DATA [per std-15], never a branch in a projector.
   *
   * Absent — which every block shipped before spec-510 is — matches BOTH
   * surfaces, exactly as before. That is what makes the dimension additive.
   *
   * BASE-only, like `grounding` above and for the reason spec-510 dec-10
   * recorded, held by the same two guards: the four target columns, and the
   * spec-580 parser that refuses it with a 400 rather than dropping it. Widening
   * that is a decision about what an Org may assert about the agent surface,
   * and nobody has asked for it.
   */
  channel?: GuidanceChannel;
  /**
   * Fire only when the Spec is (or is not) paused (spec-589 dec-5).
   *
   * A state dimension, matched exactly like `grounding`: absent matches every
   * Spec, so every block shipped before spec-589 reaches paused and unpaused
   * Specs alike; set, it matches only a caller that KNOWS the state. A caller
   * that does not know passes nothing, and then no paused-targeted block fires
   * — teaching an agent to stop for a pause that may not exist is the failure
   * spec-542 removed for grounding.
   *
   * BASE-only, like `grounding` and `channel` and held by the same two guards:
   * the four stored target columns, and the spec-580 parser, whose exhaustive
   * key map classifies this key as reserved to base guidance.
   */
  paused?: boolean;
}

/** The two agent surfaces a guidance block can be aimed at. Mirrors
 *  `ToolCtx.channel` on the server (spec-156 ac-19) — one vocabulary, so the
 *  seat can pass what it already holds straight through. */
export type GuidanceChannel = 'mcp' | 'in_app_agent';

export type ScaffoldNode =
  | PhaseNode
  | PromptBlockNode
  | ToolNode
  | TransitionRubric
  | GuidanceBlock
  | PromptButtonNode;

// ──────────────────────────────────────────────────────────────────────────
// Dataset shape. The base scaffold content lives in scaffold-data.ts
// (b-68 T-2). Org additions arrive at projection time via the `orgBlocks`
// argument; they are fetched server-side from `org_scaffold_additions` and
// already filtered to `source: 'org'` + the authenticated principal's Org.
// ──────────────────────────────────────────────────────────────────────────

export interface ScaffoldDataset {
  phases: readonly PhaseNode[];
  promptBlocks: readonly PromptBlockNode[];
  tools: readonly ToolNode[];
  transitions: readonly TransitionRubric[];
  /** Base GuidanceBlocks — every entry has `source: 'base'`. */
  baseGuidance: readonly GuidanceBlock[];
  /** Base Prompt Buttons (spec-103 D-7) — UI-triggered clipboard prompts. */
  promptButtons: readonly PromptButtonNode[];
}

// ──────────────────────────────────────────────────────────────────────────
// Projection output shapes. Downstream consumers in `packages/server` and
// `packages/ui` import these directly.
// ──────────────────────────────────────────────────────────────────────────

/** Anthropic system-block shape (matches the existing
 *  `packages/server/src/agent/types.ts` SystemBlock). */
export interface SystemBlock {
  type: 'text';
  text: string;
  cache_control?: { type: 'ephemeral' };
}

/** Minimal tool registration shape consumed by both the MCP server and the
 *  React/LangGraph agent's tool list. The handler stays in code (it has
 *  closures over services); the model only carries metadata. */
export interface ToolDefinition {
  name: string;
  description: string;
  annotations?: ToolAnnotations;
}

/** Init Prompt tool reference shape — what the React UI's
 *  specInitPrompt.ts (deleted) rendered (spec-697 removed it) into `MEMEX_MCP_TOOLS_REFERENCE`. Matches
 *  b-67's `ToolManifestEntry` because that's exactly the contract callers
 *  rely on. */
export type InitPromptRefEntry = ToolManifestEntry;

// ──────────────────────────────────────────────────────────────────────────
// Projection function inputs.
// ──────────────────────────────────────────────────────────────────────────

export interface ToNudgeInput {
  dataset: ScaffoldDataset;
  /** The tool emitting the nudge. Undefined when no tool context (e.g. an
   *  orient response that isn't tool-scoped) — only `target.tool === undefined`
   *  base blocks contribute. */
  tool?: string;
  /** The `"<tool>:<verb>"` operation the call performs (spec-511 t-13). Only a
   *  target that names a RETIRED tool reads it: `create_task` now means
   *  `task:create`, so it must not fire on `task:update`. Undefined matches no
   *  such target. */
  operation?: string;
  /** The Spec phase at call time. Undefined for tools that resolve no Spec
   *  (e.g. `list_memexes`) — falls through to phase-agnostic content per
   *  b-68 D-7. */
  phase?: Phase;
  /** The Spec's code-grounding state at call time (spec-542). Undefined for
   *  tools that resolve no Spec (e.g. `list_memexes`) — falls through to
   *  grounding-agnostic content exactly as `phase` does, which means NO
   *  grounding-targeted block fires and the response makes no grounding claim
   *  at all. Passing `not_grounded` here to stand in for "unknown" would
   *  reinstate the defect. */
  grounding?: GroundingState;
  /** The agent surface this response is for (spec-510 dec-4). Undefined where
   *  the caller does not know it, which matches only channel-agnostic blocks —
   *  the same shape as `grounding` above, and correct for the same reason: a
   *  caller that does not know must assert nothing rather than pick a default
   *  and silently emit the wrong surface's prose. */
  channel?: GuidanceChannel;
  /** Whether the resolved Spec is paused at call time (spec-589 dec-5). Pass
   *  true or false only when the caller knows; undefined matches only
   *  pause-agnostic blocks, the same shape as `grounding` above. */
  paused?: boolean;
  /** Org additions already filtered to `source: 'org'` + the principal's Org. */
  orgBlocks?: readonly GuidanceBlock[];
}

export interface ToRubricInput {
  dataset: ScaffoldDataset;
  transition: Transition;
  orgBlocks?: readonly GuidanceBlock[];
}

export interface ToButtonPromptInput {
  dataset: ScaffoldDataset;
  buttonId: string;
  context: Record<string, unknown>;
}

export interface ToButtonProcedureInput {
  dataset: ScaffoldDataset;
  buttonId: string;
  context: Record<string, unknown>;
  /** Org additions already filtered to `source: 'org'` + the principal's Org. */
  orgBlocks?: readonly GuidanceBlock[];
}

// ──────────────────────────────────────────────────────────────────────────
// Projections — pure functions, base-first composition, no precedence hedge.
//
// Per b-68 D-3 the composed output has NO "base wins" / "never overrides the
// above" preamble. The projection guarantees order (base before Org) but the
// rendered text reads as one coherent set of guidance, not a layered one.
// ──────────────────────────────────────────────────────────────────────────

/** Returns the React-only system-prompt blocks for a phase, in the order the
 *  PhaseNode declares them. Filters out `shared_nudge` blocks — those ride
 *  the nudge channel via `toNudge`. */
export function toPromptBlocks(
  dataset: ScaffoldDataset,
  phase: Phase,
  excludeIds?: ReadonlySet<string>,
): SystemBlock[] {
  const phaseNode = dataset.phases.find((p) => p.phase === phase);
  if (!phaseNode) return [];
  const byId = new Map(dataset.promptBlocks.map((b) => [b.id, b]));
  const blocks: SystemBlock[] = [];
  for (const id of phaseNode.promptBlockIds) {
    if (excludeIds?.has(id)) continue;
    const block = byId.get(id);
    if (!block) continue;
    if (block.surface !== 'react_only') continue;
    blocks.push({ type: 'text', text: block.text });
  }
  return blocks;
}

/** Returns the per-phase behavioural guidance for the in-app / React agent
 *  system prompt (spec-123 dec-8, Move 2).
 *
 *  Before spec-123 the React agent was phase-BLIND: `toPromptBlocks` ships only
 *  `react_only` blocks, so the per-phase `shared_nudge` behavioural prose (how
 *  to resolve decisions, run a build handoff, verify) reached the MCP agent via
 *  the `toNudge` channel but never the React agent — which forced bespoke
 *  opening-turn button prompts to carry the "how". dec-8 closes that gap by
 *  feeding the React agent the SAME scaffold nodes.
 *
 *  Single-source: this projects the BASE phase-targeted `GuidanceBlock`s — the
 *  exact records the MCP agent's `toNudge({ phase })` composes (PHASE_*_INTENT /
 *  DISCIPLINE / DOC_MANIPULATION / SEARCH …) — for `phase`, base-first by
 *  `order`. It deliberately matches ONLY `target.phase === phase` blocks: the
 *  cross-phase global blocks (`target: {}` — about-spec, mutation-protocol, …)
 *  and Org additions (`source: 'org'`) are NOT included, so the React system
 *  prompt keeps its narrow shape and Org overlays never bleed into it (b-68
 *  ac-31's org-isolation guarantee is preserved). Returns "" when the phase has
 *  no behavioural blocks. */
export function toPhaseGuidance(dataset: ScaffoldDataset, phase: Phase): string {
  const blocks = filterAndSort(
    dataset.baseGuidance,
    (b) =>
      b.source === 'base' &&
      b.target.phase === phase &&
      b.target.tool === undefined &&
      b.target.transition === undefined &&
      b.target.button === undefined,
  );
  return blocks.map((b) => b.text).join('\n\n');
}

/**
 * spec-510 t-13 (dec-12 A) — the RECOVERY projection: every base guidance block
 * a session in `phase` could have been shown, as one readable document.
 *
 * WHY THIS EXISTS. The cadence replaces guidance with a pointer, and dec-3's
 * premise is that the pointer names a way back. It did not: the topic it named
 * (`phases`) is hand-authored prose that happens to share a name with a block
 * family, and covered none of the tripwire, the standards protocol or the
 * code-grounding ask — 39% of the suppressed volume with no retrieval path at
 * all. dec-12 chose to make the pointer true by DERIVING its target from the
 * Scaffold rather than curating one alongside it.
 *
 * DERIVED IS THE WHOLE POINT [per ac-25]. A block added to `baseGuidance` is
 * recoverable through this function with no other edit. A hand-written topic
 * plus a maintained list of what it covers would pass the day it was written and
 * drift silently after — which is precisely the failure this replaces.
 *
 * SCOPED BY PHASE, measured rather than assumed. Projecting ALL 52 blocks is
 * 38,037 chars to recover the ~10,755 a build read suppresses — 3.5x, so an
 * agent that fetched it twice would have spent more than the cadence ever saved.
 * Per phase it is 12,795 for build against 10,755 suppressed (~1.19x): the
 * blocks it lost, plus the ones another tool in the same phase would have shown.
 * Proportionate is the property that matters here, not completeness.
 *
 * ACROSS TOOLS AND GROUNDING STATES, deliberately. A topic has no request
 * context, and the agent asking cannot say which tool-scoped blocks it happened
 * to lose. The union over every (tool x grounding) reachable in the phase is the
 * smallest honest answer to "what was I shown here".
 *
 * BASE ONLY. Org additions are per-tenant and this loader is tenant-agnostic; an
 * Org block cannot be projected into a topic served to everyone. Stated here so
 * the absence reads as a decision, not an oversight [per std-50].
 */
export function toGuidanceRecovery(dataset: ScaffoldDataset, phase: Phase): string {
  return filterAndSort(dataset.baseGuidance, (b) => b.source === 'base' && reachableInPhase(b, phase))
    .map((b) => b.text)
    .join('\n\n');
}

/**
 * Is `block` reachable as a nudge in `phase` — by ANY caller, on any tool, in any
 * grounding state?
 *
 * ⚠ THIS DOES NOT ENUMERATE, AND THAT IS THE POINT (PR #740 round-9, H-18).
 *
 * The first version of `toGuidanceRecovery` looped over (tool x grounding) and
 * unioned the results. `matchesNudgeTarget` selects on FOUR dimensions — tool,
 * phase, grounding and `channel`, the last added by this same Spec's t-5 — so a
 * channel-targeted block was suppressible (the seat passes `ctx.channel`) and
 * could never enter the union (the projection passed `channel: undefined`, and
 * the matcher rejects a channel-targeted block when the context's is unset).
 * Suppressible and permanently unrecoverable: H-1 recreated inside the fix for
 * H-1. Latent only because no shipped block uses the dimension yet.
 *
 * The guard could not see it either, because it built its expected set from the
 * same two axes — both sides derived, both from the same blind spot. That is
 * s-14's "generate, don't curate" caveat landing on itself: a completeness check
 * answerable to the enumeration rather than to the source.
 *
 * SO THE ENUMERATION IS GONE. Reachability is decided from the matcher's SHAPE
 * instead, which is provable rather than maintained: every narrowing clause
 * there reads `target.X !== undefined && target.X !== context.X`, and any such
 * clause is satisfiable by a caller whose `context.X` equals `target.X`. Only
 * the two UNCONDITIONAL rejections — `transition` and `button` — can never be
 * satisfied. So "reachable at all" is exactly "carries neither", and a fifth
 * narrowing dimension added tomorrow is included automatically, with nothing to
 * keep in step.
 *
 * ⚠ `channel` IS NOT HANDLED HERE, DELIBERATELY AND LOUDLY. A recovery document
 * scoped only by phase cannot honour it: including a channel-targeted block
 * would hand an MCP agent prose written because the web UI has an affordance it
 * does not, which is what dec-4 exists to prevent; excluding it silently is the
 * defect above. Neither is acceptable, so while the dimension has no users the
 * guard `scaffold-model.recovery-completeness.spec-510.test.ts` FAILS THE BUILD
 * on the first base block that carries one, naming this function. Serving it means
 * scoping the topic by (phase, channel) and threading `ctx.channel` from the
 * `get_information` handler — real work, and work that should be done when
 * something needs it rather than guessed at now.
 */
function reachableInPhase(block: GuidanceBlock, phase: Phase): boolean {
  if (block.target.transition !== undefined) return false;
  if (block.target.button !== undefined) return false;
  if (block.target.phase !== undefined && block.target.phase !== phase) return false;
  // ⚠ `channel` IS NOT CHECKED, and this predicate is only correct BECAUSE
  // something outside this package refuses the dimension (PR #740 round-9/10).
  //
  // Read on its own the omission looks deliberate and harmless — it is neither.
  // A channel-targeted block reaching here is INCLUDED, so an in-app agent
  // fetching the phase topic would read prose written because an MCP agent lacks
  // an affordance, or the reverse. `scaffold-model.recovery-completeness.spec-510
  // .test.ts` fails the build on the first base block that carries one, which is
  // the only reason this line is safe to leave as it stands.
  //
  // Note the direction changed when the axis enumeration was removed: the old
  // loop made such a block ABSENT from recovery (silent), this makes it
  // OVER-INCLUDED (visible to whoever reads the topic). Over-inclusion is the
  // failure worth living with while the dimension has no users; neither is
  // correct, and the guard's message names the work that would be.
  return true;
}

/** Returns the minimal tool-registration shape for a ToolNode. Strips
 *  `rationale` — never sent to the agent. */
export function toToolDefinition(tool: ToolNode): ToolDefinition {
  return {
    name: tool.name,
    description: tool.summary,
    ...(tool.annotations ? { annotations: tool.annotations } : {}),
  };
}

/** Returns the (tool × phase) nudge text the agent receives appended to a
 *  tool response. Composes base + enabled Org blocks whose `target` matches
 *  the (tool, phase) context. Base first, Org second, each set ordered by
 *  `order`. `target.transition !== undefined` blocks are excluded — those
 *  ride `toRubric`. */
export function toNudge(input: ToNudgeInput): string {
  return toNudgeBlocks(input).map((b) => b.text).join('\n\n');
}

/** The same projection as `toNudge`, returning the matched blocks STILL
 *  ADDRESSABLE instead of one joined string (spec-510 t-2, dec-1).
 *
 *  WHY IT EXISTS. spec-510's cadence emits a static block in full on first
 *  sight and a one-line pointer thereafter. Deciding that per block requires
 *  seeing them as blocks — `toNudge` joins them, and by the time the seat has
 *  the string they are gone. Each block carries the `id` (spec-510 dec-8) the
 *  per-session claim key is built from.
 *
 *  ADDITIVE ON PURPOSE. `toNudge` is unchanged in signature and output — it now
 *  delegates here and joins, so there is ONE matching rule rather than two that
 *  can drift. If these two ever disagreed, the seat would suppress against one
 *  view of the guidance while the agent received another, with nothing to
 *  notice; the spec-510 t-2 suite pins their equivalence across every
 *  (tool × phase × grounding) combination.
 *
 *  STILL PURE, and that is dec-1's whole point: suppression is *deciding not to
 *  send*, which belongs to the seat, not to the projector. `packages/shared`
 *  stays free of request scope so it can serialize across the server↔React
 *  boundary [per std-15] — a session argument here would drag that scope in and
 *  break the React path, which has no session at all. */
export function toNudgeBlocks(input: ToNudgeInput): readonly GuidanceBlock[] {
  const { dataset, tool, operation, phase, grounding, channel, paused, orgBlocks } = input;
  const matches = (block: GuidanceBlock): boolean =>
    matchesNudgeTarget(block.target, { tool, operation, phase, grounding, channel, paused });

  const base = filterAndSort(dataset.baseGuidance, (b) => b.source === 'base' && matches(b));
  const org = filterAndSort(orgBlocks ?? [], (b) => b.source === 'org' && b.enabled && matches(b));

  return [...base, ...org];
}

/** Returns the composed gate rubric the agent walks at a forward transition.
 *  Base rubric prose first, then enabled Org `{transition}` blocks, ordered
 *  by `order`. Tool-targeted or phase-targeted blocks are excluded — they
 *  belong on the nudge channel, not the gate. */
export function toRubric(input: ToRubricInput): string {
  const { dataset, transition, orgBlocks } = input;
  const baseRubric = dataset.transitions.find((t) => t.transition === transition);

  const orgChecks = filterAndSort(
    orgBlocks ?? [],
    (b) =>
      b.source === 'org' &&
      b.enabled &&
      b.target.transition === transition &&
      b.target.phase === undefined &&
      b.target.tool === undefined,
  );

  const parts: string[] = [];
  if (baseRubric) parts.push(baseRubric.text);
  for (const o of orgChecks) parts.push(o.text);
  return parts.join('\n\n');
}

/** Returns the clipboard line for a Prompt Button (spec-103 D-7, spec-697), or `null`
 *  when no base `PromptButtonNode` matches `buttonId`. The ONLY producer of copied text
 *  (std-23). Returning null (rather than throwing) keeps this projection pure and total;
 *  the React component applies the env-aware dev-throw / prod-null policy (spec-103 D-4).
 *
 *  Renders the node's `copy` line, or its `text` when it has none, with `context`
 *  interpolated. Org appends are NEVER joined here (spec-697 dec-3, ac-8): they would
 *  make a one-line prompt long again, so the server serves them with the procedure
 *  (`toButtonProcedure`). Unresolved placeholders are left intact (`${key}`) for the
 *  caller to detect; never throws. `rationale` is Inspect-only and never included. */
export function toButtonPrompt(input: ToButtonPromptInput): string | null {
  const { dataset, buttonId, context } = input;
  const button = dataset.promptButtons.find((b) => b.id === buttonId);
  if (!button) return null;
  return interpolateContext(button.copy ?? button.text, context);
}

/** Returns what the agent reads for a Prompt Button: the node's `text` followed by the
 *  enabled Org appends for it, or `null` when no base node matches `buttonId`. This is
 *  what a server path serves when the agent fetches the procedure behind a copied line
 *  (`get(view: 'prompt')`), and what an in-app agent is seeded with (spec-697 dec-3:
 *  Org additions reach the agent here, never the clipboard).
 *
 *  Composition mirrors `toNudge`: base `text` first, then enabled Org blocks whose
 *  `target` is button-only (`button === buttonId`, other dimensions absent), ordered by
 *  `order`, joined base-first with no precedence preamble (spec-68 D-3). Interpolation
 *  runs AFTER composition, so Org appends may use the same `${...}` placeholders.
 *  Unresolved placeholders are left intact; never throws. `rationale` is never included. */
export function toButtonProcedure(input: ToButtonProcedureInput): string | null {
  const { dataset, buttonId, context, orgBlocks } = input;
  const button = dataset.promptButtons.find((b) => b.id === buttonId);
  if (!button) return null;

  const orgAppends = filterAndSort(
    orgBlocks ?? [],
    (b) =>
      b.source === 'org' &&
      b.enabled &&
      b.target.button === buttonId &&
      b.target.phase === undefined &&
      b.target.tool === undefined &&
      b.target.transition === undefined,
  );

  const composed = [button.text, ...orgAppends.map((b) => b.text)].join('\n\n');
  return interpolateContext(composed, context);
}

/** spec-203 dec-1: the single canonical phase→handoff-node mapping. Both the
 *  copy button (UI, `DocDocument`) and the in-chat footer (`toHandoffEssence`)
 *  select the handoff for a phase through THIS map, so node-selection is
 *  single-source and cannot drift between the two projections. `done` carries
 *  no handoff (it is terminal). spec-664 retired the draft phase. */
export const HANDOFF_BUTTON_BY_PHASE: Readonly<Partial<Record<Phase, string>>> = {
  specify: 'plan-handoff',
  build: 'opening-build-handoff',
  verify: 'verify-spec',
};

/** Returns the compressed footer `essence` of the handoff for `phase`, or
 *  `null` when the phase has no handoff (done) or its node carries no
 *  essence. This is the footer projection half of spec-203 dec-1: `get(view:
 *  'prompt')` serves the node's full `text` via `toButtonProcedure`; the footer
 *  projects the same node's `essence` here. Token-free by construction (the
 *  footer header already carries the Spec ref / URL), so it needs no
 *  interpolation context and Layer 1 stays free of identity/ctx plumbing. */
export function toHandoffEssence(dataset: ScaffoldDataset, phase: Phase): string | null {
  const buttonId = HANDOFF_BUTTON_BY_PHASE[phase];
  if (!buttonId) return null;
  const node = dataset.promptButtons.find((b) => b.id === buttonId);
  const essence = node?.essence?.trim();
  return essence ? essence : null;
}

/** Returns the Init Prompt tool reference entry. Same shape as b-67's
 *  `ToolManifestEntry` — the Init Prompt rendering doesn't change its
 *  contract; the source migrates from a hand-maintained array to the
 *  unified model. */
export function toInitPromptRef(tool: ToolNode): InitPromptRefEntry {
  return {
    name: tool.name,
    summary: tool.summary,
    args: tool.args,
    group: tool.group,
    readOnlyHint: tool.readOnlyHint,
    destructiveHint: tool.destructiveHint,
    // spec-511 t-7: so does the operation identity.
    resource: tool.resource,
    verbs: tool.verbs,
    ...(tool.autoAssignExempt !== undefined
      ? { autoAssignExempt: tool.autoAssignExempt }
      : {}),
  };
}

// ──────────────────────────────────────────────────────────────────────────
// Internal helpers.
// ──────────────────────────────────────────────────────────────────────────

/** What a stored target tool name means today (spec-511 t-13). */
export interface ResolvedTargetTool {
  /** The live tool the name dispatches to. */
  tool: string;
  /** Set when the name means ONE verb of that tool (create_task → create). */
  verb?: string;
}

/**
 * spec-511 t-13: an Org addition stores its target tool by name, and folds retire
 * names. A retired name is read through the alias table: `create_task` means
 * `task` + verb `create`; a rename that carries the verb means every verb of its
 * new tool; a tombstone means nothing (null). Any other name is itself. Pure, so
 * the runtime matcher and the Scaffold editor read a target the same way.
 */
export function resolveTargetTool(name: string): ResolvedTargetTool | null {
  if (!Object.hasOwn(retiredToolNames, name)) return { tool: name };
  const declared = retiredToolNames[name as keyof typeof retiredToolNames];
  if (declared.tool === null) return null;
  return 'verb' in declared ? { tool: declared.tool, verb: declared.verb } : { tool: declared.tool };
}

/** Does a stored target tool name match the dispatching (tool, operation)? A
 *  verb-scoped target needs the operation; a caller that cannot say which verb
 *  asserts nothing. */
export function toolTargetMatches(name: string, context: { tool?: string; operation?: string }): boolean {
  const resolved = resolveTargetTool(name);
  if (resolved === null || resolved.tool !== context.tool) return false;
  return resolved.verb === undefined || context.operation === `${resolved.tool}:${resolved.verb}`;
}

/**
 * A nudge target matches a (tool, phase) context when every dimension present
 * on the target equals the context's value for that dimension. Absent target
 * dimensions match every value (b-68 D-1).
 *
 * `target.transition` is a non-fit on the nudge channel — those blocks belong
 * on the gate rubric and are filtered out here. `target.button` blocks
 * likewise ride `toButtonProcedure` (the button's procedure), not the nudge channel, so
 * they are excluded too (spec-103 D-7) — otherwise a button-only block (phase
 * and tool absent) would match every nudge.
 */
function matchesNudgeTarget(
  target: GuidanceTarget,
  context: {
    tool?: string;
    operation?: string;
    phase?: Phase;
    grounding?: GroundingState;
    channel?: GuidanceChannel;
    paused?: boolean;
  },
): boolean {
  if (target.transition !== undefined) return false;
  if (target.button !== undefined) return false;
  if (target.phase !== undefined && target.phase !== context.phase) return false;
  if (target.tool !== undefined && !toolTargetMatches(target.tool, context)) return false;
  // spec-542: written in the same shape as the two clauses above, which is what
  // makes it correct in both directions from one line — an untargeted block
  // still matches every state (back-compat for the other global blocks), and a
  // grounding-targeted block does NOT match when the state is unknown, so a
  // read that knows nothing asserts nothing. Note this must stay an early
  // `return false` and never become an early `return true`: as a positive match
  // it would let grounding override a phase or tool mismatch.
  if (target.grounding !== undefined && target.grounding !== context.grounding) return false;
  // spec-510 dec-4: same shape again, and the same trap — this must stay an
  // early `return false`. As a positive match, a channel hit would override a
  // phase or tool mismatch and send an agent prose meant for a different
  // context. Absent channel still matches every surface, which is what keeps
  // every pre-spec-510 block reaching both.
  if (target.channel !== undefined && target.channel !== context.channel) return false;
  // spec-589 dec-5: the same shape a third time, and the same trap. An unknown
  // pause state (context.paused undefined) does not match a paused-targeted
  // block, so a read that cannot say whether the Spec is paused teaches nothing
  // about pausing.
  if (target.paused !== undefined && target.paused !== context.paused) return false;
  return true;
}

/**
 * Replaces `{key}` (or `${key}`) placeholders in a button template with values
 * from `context`. Both brace styles are accepted so prompt authors can write
 * either. Unknown keys are left intact (the original `{key}` / `${key}` token)
 * so the caller can detect incomplete context (spec-103 runbook) — interpolation
 * never throws. Only `{word}` runs of word-characters match, so JS-object
 * snippets like `{ ref: '...' }` (with spaces) are left untouched.
 */
function interpolateContext(
  template: string,
  context: Record<string, unknown>,
): string {
  return template.replace(/\$?\{(\w+)\}/g, (match, key: string) => {
    if (!(key in context)) return match;
    const value = context[key];
    return value === undefined || value === null ? '' : String(value);
  });
}

function filterAndSort(
  blocks: readonly GuidanceBlock[],
  predicate: (b: GuidanceBlock) => boolean,
): GuidanceBlock[] {
  return blocks
    .filter(predicate)
    .slice()
    .sort((a, b) => a.order - b.order);
}
