// Unified in-process change bus.
//
// One emit channel for every tenancy-scoped mutation in the system. Replaces
// (and during transition wraps) the older `doc-events.ts` EventEmitter. The
// SSE endpoints, the React UI's per-doc and per-Memex streams, and every
// future reactive surface subscribe here.
//
// Per the doc-16 audit (§9), the event shape preserves the existing
// `{ memexId, docId?, entity, action }` field names — the §2 architecture
// sketch's `{memex, resourceType, resourceId, op}` maps 1:1 onto those names,
// and renaming would break the per-doc SSE filter and force a 50-callsite
// rewrite for no benefit.

export type ChangeEntity =
  // doc-tree entities — `docId` is required on the event
  | "document"
  | "section"
  | "comment"
  | "decision"
  | "task"
  | "dependency"
  // Wave 2
  | "standard_drift"
  | "conversation_message"
  // spec-585 t-5: the per-user Mindset conversation pointer (agent_conversations).
  // Always written silent — no UI subscriber refetches on it (std-8 silent-allowed).
  | "agent_conversation"
  // spec-136: the tag catalogue (a per-Memex resource; no docId). Changes to a
  // tag *on a Spec* emit `document` updated instead, so the Spec's card refreshes.
  | "tag"
  // spec-300: a Skill's auxiliary-file manifest write (skill_files insert/delete),
  // scoped to the Skill document via docId. The Skill DOCUMENT itself (create /
  // edit / archive) emits `document` like every other docType; this entity covers
  // the manifest child rows so a file add/remove wakes live consumers (std-8).
  | "skill_file"
  // feat-ac-spike V0.0.1 — Acceptance Criteria primitive
  | "ac"
  | "ac_parent_link"
  // Issues (spec-112) — bug/todo primitive scoped to a Spec via docId. Writes
  // flow through mutate() with entity:"issue", docId:specId (std-8, ac-11).
  | "issue"
  // spec-150: standard clauses, scoped to a Standard via docId. Writes flow through
  // mutate() with entity:"clause". A clause write also regenerates its section's
  // derived content, so it emits a `section` updated event in the same composite.
  | "clause"
  // Assignment (spec-118), scoped to a Spec via docId: `doc_assignee` fires on
  // assign/unassign (std-8, ac-20). spec-651 removed per-Spec roles, and with them
  // the `doc_member` entity (promote/demote); older activity rows may still carry it.
  | "doc_assignee"
  // spec-320 — comment-level @-mention + assignment, scoped to a Spec via docId.
  // `comment_mention` fires on mention-add; `comment_assignee` on assign/unassign
  // (std-8). Mirrors the doc_assignee shape (spec-118 dec-8) one level
  // down — on a comment rather than a whole Spec — so open boards and the spec-315
  // "where you're needed" home surface refresh live.
  | "comment_mention"
  | "comment_assignee"
  // Pulse (b-60) — read/activity entities with no resource target.
  // `query` is a search event (no docId); `tool_call` is the generic MCP
  // invocation fallback when no more specific entity applies.
  | "query"
  | "tool_call"
  // CI test telemetry (spec-115/spec-162). A `test_event` created event fires on
  // every accepted POST /api/test-events so live consumers (AC-health chips, the
  // Pulse test-signal volume monitor) wake instantly. Memex-scoped (memexId set,
  // no docId). Deliberately NOT persisted to activity_log — it's a high-volume
  // firehose whose system of record is the test_events table (see
  // NON_TIMELINE_ENTITIES in @memex/shared, read by services/activity-log.ts).
  | "test_event"
  // Wave 3 — non-doc tenancy resources; `docId` is undefined for these
  | "org"
  | "org_membership"
  | "org_consent"
  | "org_scaffold_addition"
  | "user_namespace"
  | "memex"
  | "share_token"
  | "mcp_token"
  // Per-Memex AC-emission keys (spec-129). Memex-scoped (memexId set, no docId).
  | "memex_emission_key"
  | "user_slack_token"
  // Per-org Discord webhook URL (spec-138). Org-scoped (memexId="", no docId).
  | "org_discord_webhook"
  | "waitlist_entry"
  // Token-lifecycle + cache entities (silent-allowed per std-8 §6). They flow through
  // mutate({silent:true}) so the wrapper invariant holds even though no SSE
  // consumer subscribes — the brand and the coverage scanner stay structural.
  | "auth_token"
  | "login_request"
  | "cli_auth_request"
  | "invite_token"
  | "slack_user_cache"
  // spec-260 (dec-6): per-user QA-Reports read-state marker (qa_report_views
  // upsert). Memex-scoped, per-user, silent-allowed per std-8 §6 — viewing a
  // feed is not collaborative content; the badge zeroes client-locally.
  | "qa_report_view"
  // OAuth 2.1 token-lifecycle entities (b-31). User/Org-scoped infrastructure
  // with no memexId — silent-allowed per std-8 §6, same as the auth_token group.
  // They flow through mutate({silent:true}) so the Mutated<T> brand and the
  // coverage scanner hold even though no SSE consumer subscribes (spec-156 ac-18).
  | "oauth_client"
  | "oauth_code"
  | "oauth_refresh_token"
  // spec-21: per-user attribution record (silent-allowed per std-8 §6 — no SSE subscriber).
  | "user_attribution"
  // spec-448 (document versioning): a `document_versions` row created by
  // cutVersion (an ordinary cut) or restoreVersion (a restore's produced
  // version, carrying restored_from_version). Scoped via docId like every
  // other doc-tree entity.
  | "document_version"
  // spec-448 t-5: per-user "last-seen version" marker (doc_views upsert) — the
  // catch-up sibling of qa_report_view. Silent-allowed per std-8 §6 (a read
  // marker is not collaborative content); scoped via docId like every other
  // doc-tree entity, with userId set for the per-user fan-out.
  | "doc_view"
  // spec-455: a board placement (a drag, or the MCP `spec place` verb) — one
  // event per placement call however many Specs it placed or re-keyed. Memex-
  // scoped with NO docId (a group placement spans several Specs);
  // `payload.handles` names the placed Specs. The board's Memex-wide stream
  // refetches on it. Bus yes, feed no: never persisted to activity_log and never
  // a Pulse line (NON_TIMELINE_ENTITIES in @memex/shared).
  | "spec_placement"
  // spec-590: a milestone (a `documents` row of doc_type 'milestone' plus its 1:1
  // `milestones` row) — create, update, Start, rank, archive, and the scope changes
  // (a Spec gaining or losing the bound tag). Scoped via docId = the milestone's
  // document id, so the milestone page's per-doc stream wakes on every one of them.
  // milestone_events is the durable record; these are the live signal (std-8, dec-9).
  | "milestone"
  // spec-590 dec-10: a milestone AC (a `milestone_acs` row, never an `acs` row), added
  // or edited; spec-591 accepts it or withdraws its acceptance, and spec-608 removes it
  // (`removed`: the row is kept, marked removed). Scoped via docId = its milestone's
  // document id.
  | "milestone_ac";

export type ChangeAction =
  // Mutation actions — the original bus contract.
  | "created"
  | "updated"
  | "deleted"
  // Pulse (b-60) — read/activity actions. Emitted alongside mutations onto the
  // same bus so the Pulse feed can render reads and writes uniformly.
  | "viewed"
  | "searched"
  | "assessed"
  | "called"
  // spec-179 (ac-5) — emitted alongside the plain "updated" event whenever a
  // Spec's status flips, carrying `payload: {from, to}`. Persisted by the
  // activity-log sink so per-phase durations are exactly computable from
  // transition history (documents.statusChangedAt only keeps the latest).
  | "status_changed"
  // spec-297 dec-2 — emitted alongside the generic "updated" when a decision is
  // RESOLVED, so the activation funnel has an unambiguous step ('decision.resolved'
  // is whitelisted into usage_events; 'decision.updated' is not).
  | "resolved"
  // spec-590 — milestone lifecycle and scope actions (entity "milestone"). `started`,
  // `ranked` and `archived` name the deliberate act, so `milestone.started` and friends
  // are unambiguous adoption events (std-35); `spec_joined` / `spec_left` are the scope
  // changes the tag service emits alongside `document/updated`.
  | "started"
  | "ranked"
  | "archived"
  | "spec_joined"
  | "spec_left"
  // spec-591 — sign-off. On entity "milestone": `signed_off` (In progress → Sign off),
  // `done` (Mark done) and `reopened` (Done → Sign off). On entity "milestone_ac":
  // `accepted` and `acceptance_withdrawn`. Each names
  // the deliberate act, so `milestone.signed_off`, `milestone.done` and
  // `milestone.reopened` are unambiguous adoption events (std-35); milestone_events stays
  // the durable record (dec-8).
  | "signed_off"
  | "done"
  | "reopened"
  | "accepted"
  | "acceptance_withdrawn"
  // spec-592 (dec-3, dec-5) — pausing a milestone. On entity "milestone": `paused` (a pause,
  // or a re-pause of a paused milestone) and `unpaused`, each naming the deliberate act, so
  // `milestone.paused` / `milestone.unpaused` are unambiguous adoption events (std-35). The
  // Specs paused with it emit their own document/updated; milestone_events stays the record.
  | "paused"
  | "unpaused"
  // spec-608 dec-2 — on entity "milestone_ac": `removed`, the deliberate act of removing a
  // milestone AC (the row is kept as `removed`; milestone_events' ac_removed is the record).
  // Not whitelisted as a usage event (std-35): no funnel needs it yet, as with `accepted`.
  | "removed";

export interface ChangeEvent {
  memexId: string;
  docId?: string;
  // Optional. Set for user-scoped resources (mcp_tokens, user-side org_consent
  // / org_membership events, namespace ownership) so the per-user SSE channel
  // at /api/me/events can fan-out by user. Memex-scoped entities (document,
  // section, decision, task, comment, dependency) leave this undefined.
  userId?: string;
  entity: ChangeEntity;
  action: ChangeAction;
  // spec-122 dec-3/dec-5 — the activity contract's WHO, propagated from the
  // RequestCtx by mutate(). Distinct from `userId` (the /me/events fan-out
  // target): `actorUserId` is WHO performed the action, written to
  // activity_log.actor_user_id; `actorName` is the denormalised display snapshot
  // (ac-12). The sink prefers actorUserId, falling back to userId for events that
  // predate this threading.
  actorUserId?: string;
  actorName?: string;
  // Pulse (b-60). Human-readable one-line summary of the activity. Conceptually
  // required for read actions (viewed/searched/assessed/called) but typed
  // optional so existing mutation emits keep compiling unchanged.
  narrative?: string;
  // Opaque originating-client identifier (e.g. a connection / session id) used
  // to attribute and de-dupe activity in the Pulse feed.
  clientId?: string;
  // Surface the activity originated from.
  channel?: "rest_ui" | "mcp" | "in_app_agent" | "server";
  // Arbitrary structured detail for the activity (e.g. search query text, tool
  // name + args summary). Kept loose on purpose — consumers narrow per entity.
  payload?: Record<string, unknown>;
}

export interface ChangeFilter {
  memexId?: string;
  entity?: ChangeEntity;
  docId?: string;
  userId?: string;
  // Pulse (b-60). Action allowlist. When provided, only events whose `action`
  // is in this set are delivered to the subscriber; all other matching events
  // are filtered out before delivery. When omitted, behaviour is unchanged —
  // every action is delivered (subject to the memexId/entity/docId/userId
  // filters above). This is the mechanism behind the Wave 2 SSE `?include=`
  // param. Default-open by design.
  actions?: readonly ChangeAction[];
}

export type Unsubscribe = () => void;

type Listener = (event: ChangeEvent) => void;

/**
 * Reserved payload marker for the cross-instance relay's reconnect nudge
 * (spec-156 ac-9). After the LISTEN connection re-establishes, the relay emits a
 * synthetic refetch-trigger so subscribers converge gaps opened during the
 * outage. Because the nudge carries no specific resource id, it must reach EVERY
 * live subscriber regardless of their memexId/userId/docId filter — every real
 * SSE stream filters by one of those (routes/doc-events.ts, routes/me.ts), so a
 * filtered nudge would reach nobody. The bus `subscribe` filter recognises this
 * marker and BYPASSES the identity filters (memexId/userId/docId) for it, while
 * still honouring the `actions` allowlist (the nudge's action is "updated", in
 * every mutation-only allowlist, so mutation streams still refetch).
 */
export const RELAY_RECONNECT_MARKER = "__relayReconnect";

/** True if `event` is the relay's wildcard reconnect nudge (spec-156 ac-9). */
export function isRelayReconnect(event: ChangeEvent): boolean {
  return event.payload?.[RELAY_RECONNECT_MARKER] === true;
}

export interface SubscribeOpts {
  /**
   * Permanent subscribers survive `_reset()` and are not counted by the public
   * `_listenerCount()` helper. Reserved for module-load wiring — today only the
   * `doc-events.ts → bus` bridge installed during the t-1/t-2 migration window.
   */
  permanent?: boolean;
  /**
   * Single-writer persistence sink (spec-122). Deliver ONLY locally-originated
   * `emit()`s — NEVER foreign events re-emitted from the cross-instance relay
   * (`emitRelayed`). A durable-write subscriber (the activity-log sink) must run
   * exactly ONCE per logical event, at the origin instance. Without this, the
   * spec-156 relay fans every event out to all 3 Cloud Run instances and each
   * instance's sink persists its own copy — one `activity_log` row PER INSTANCE
   * (the "every event duplicated 3×" Pulse report). Live-delivery subscribers
   * (SSE streams, cache invalidation) leave this UNSET so they DO receive relayed
   * events — that cross-instance delivery is the relay's entire purpose.
   */
  localOnly?: boolean;
}

/**
 * A relay sink the bus forwards LOCALLY-originated emits to (spec-156 W1).
 * The single implementation is the Postgres LISTEN/NOTIFY relay
 * (services/bus-relay.ts), which publishes the event to other server
 * instances. The hook is deliberately narrow — one method — so the bus stays a
 * plain in-process fan-out and the relay is fully optional/injectable: tests
 * that construct or use the bus without a relay behave exactly as before.
 */
export interface BusRelay {
  /** Called for every locally-originated `emit()`. Must never throw. */
  publish(event: ChangeEvent): void;
}

export class ChangeBus {
  private listeners = new Set<Listener>();
  private permanent = new Set<Listener>();
  // Single-writer persistence sinks (spec-122). These receive ONLY
  // locally-originated emits — `emitRelayed` (foreign events from the
  // cross-instance relay) deliberately skips them so a durable write happens
  // exactly once, at the origin instance, rather than once per Cloud Run
  // instance the relay fans out to.
  private localOnlyListeners = new Set<Listener>();

  // Cross-instance relay (spec-156). Optional — undefined means single-process
  // behaviour (the historical default, and the posture under test). Set once at
  // boot via `attachRelay()`.
  private relay: BusRelay | undefined;

  // Passive observability counters (doc-16 dec-3). Incremented on every
  // emit / subscriber error so a periodic logger (services/bus-observability.ts)
  // can compute rolling-window deltas without touching the dispatch path.
  // Never reset in production; the snapshot consumer computes deltas.
  private emits = 0;
  private subscriberErrors = 0;

  /**
   * Install the cross-instance relay (spec-156 W1). Called once at server boot
   * from index.ts. Idempotent-by-overwrite; pass `undefined` to detach (used by
   * tests). Attaching a relay does NOT change local dispatch semantics — it only
   * adds a forward of each locally-originated emit to the relay's publish().
   */
  attachRelay(relay: BusRelay | undefined): void {
    this.relay = relay;
  }

  emit(event: ChangeEvent): void {
    // Locally-originated emit: this instance is the ORIGIN, so it dispatches to
    // every subscriber INCLUDING single-writer persistence sinks (localOnly) —
    // it owns the one durable write for this event.
    this.dispatch(event, true);
    // Forward to the cross-instance relay AFTER local dispatch. This is the
    // write-path NOTIFY (std-8 §6 read-emission posture): advisory, and the
    // relay swallows its own failures, so a relay problem can never disturb
    // local delivery or the caller. Only locally-originated emits are
    // forwarded — relayed-in foreign events arrive via emitRelayed() and are
    // never re-published, which is what prevents an inter-instance echo loop.
    if (this.relay !== undefined) {
      try {
        this.relay.publish(event);
      } catch (err) {
        // Belt-and-braces — publish() is contracted not to throw, but the bus
        // must stay alive regardless. eslint-disable-next-line no-console
        console.error("[bus] relay.publish threw (ignored)", err);
      }
    }
  }

  /**
   * Dispatch a foreign event received FROM the relay into local subscribers,
   * without re-forwarding it to the relay (no echo loop) and without counting
   * it as a fresh local emit for relay-forwarding purposes. Used only by the
   * relay's LISTEN handler (spec-156 ac-6/ac-7).
   */
  emitRelayed(event: ChangeEvent): void {
    // Foreign event from another instance via the relay: dispatch for LIVE
    // delivery (SSE streams, cache invalidation) but NOT to localOnly persistence
    // sinks — those persist exactly once, at the origin instance. Re-persisting a
    // relayed event here is the cross-instance multi-write (one row per instance)
    // that spec-122 surfaced once Pulse rendered activity_log (spec-156 relay ×
    // the b-60 sink).
    this.dispatch(event, false);
  }

  private dispatch(event: ChangeEvent, includeLocalOnly: boolean): void {
    this.emits++;
    // Snapshot before iterating so a listener that unsubscribes itself (or
    // another) during dispatch doesn't perturb the iteration order or skip
    // subscribers that were live at emit time. localOnly sinks are included only
    // for locally-originated emits (see emit/emitRelayed).
    const snapshot = includeLocalOnly
      ? [...this.listeners, ...this.permanent, ...this.localOnlyListeners]
      : [...this.listeners, ...this.permanent];
    for (const listener of snapshot) {
      try {
        listener(event);
      } catch (err) {
        this.subscriberErrors++;
        // Subscriber errors must not poison the bus or affect other subscribers.
        // A throwing subscriber is a bug in the subscriber, not the bus.
        // eslint-disable-next-line no-console
        console.error("[bus] subscriber threw during dispatch", err);
      }
    }
  }

  /**
   * Counter snapshot. Used by the periodic observability logger to compute
   * rolling-window deltas against the previous snapshot. Cheap (no allocation
   * beyond the returned object), safe to call from a timer.
   */
  getMetrics(): { emits: number; subscriberErrors: number; listenerCount: number } {
    return {
      emits: this.emits,
      subscriberErrors: this.subscriberErrors,
      listenerCount: this.listeners.size + this.permanent.size + this.localOnlyListeners.size,
    };
  }

  subscribe(filter: ChangeFilter, handler: Listener, opts?: SubscribeOpts): Unsubscribe {
    // Precompute the action allowlist as a Set so dispatch is O(1) per event.
    // Undefined (or empty) allowlist means default-open — every action passes.
    const actionAllow =
      filter.actions && filter.actions.length > 0 ? new Set<ChangeAction>(filter.actions) : undefined;
    const listener: Listener = (event) => {
      // The relay reconnect nudge is a wildcard refetch-trigger (spec-156 ac-9):
      // it carries no specific resource id, so it bypasses the identity filters
      // (memexId/userId/docId) and reaches every live subscriber. The `actions`
      // allowlist is still honoured — the nudge's action ("updated") is in every
      // mutation-only allowlist, so mutation-only streams converge too.
      if (isRelayReconnect(event)) {
        if (actionAllow !== undefined && !actionAllow.has(event.action)) return;
        handler(event);
        return;
      }
      if (filter.memexId !== undefined && event.memexId !== filter.memexId) return;
      if (filter.entity !== undefined && event.entity !== filter.entity) return;
      if (filter.docId !== undefined && event.docId !== filter.docId) return;
      if (filter.userId !== undefined && event.userId !== filter.userId) return;
      if (actionAllow !== undefined && !actionAllow.has(event.action)) return;
      handler(event);
    };
    // localOnly wins over permanent: the only localOnly subscriber today (the
    // activity-log sink) is re-registered per process lifetime, never permanent.
    const target = opts?.localOnly
      ? this.localOnlyListeners
      : opts?.permanent
        ? this.permanent
        : this.listeners;
    target.add(listener);
    return () => {
      target.delete(listener);
    };
  }

  /** @internal test introspection — counts ephemeral listeners only. */
  _listenerCount(): number {
    return this.listeners.size;
  }

  /** @internal test reset; production code must never call this. Permanent subscribers are preserved. */
  _reset(): void {
    this.listeners.clear();
    this.localOnlyListeners.clear();
  }

  /** @internal test introspection — whether a cross-instance relay is attached. */
  _hasRelay(): boolean {
    return this.relay !== undefined;
  }
}

export const bus = new ChangeBus();
