// Presence front-end types (born with Pulse, b-60). spec-646 removed the Pulse page and
// ms-9's integration removed the activity-feed types only it read; `PresentRow` is still
// read by the Spec page's presence indicator. Keep it in lockstep with the server's
// `PresentRow` (packages/server/src/services/presence.ts).

/**
 * WHO acted, derived server-side from the channel the activity arrived through.
 * Mirrors the `activity_log.actor_kind` CHECK constraint.
 */
export type ActorKind = 'human' | 'mcp_agent' | 'in_app_agent' | 'system';

/**
 * THROUGH WHAT surface the activity arrived. Mirrors the `activity_log.channel`
 * CHECK constraint.
 */
export type ActivityChannel = 'rest_ui' | 'mcp' | 'in_app_agent' | 'server';

/**
 * spec-122 (dec-4, ac-1) — a single "who's here NOW" presence row, as returned
 * by `GET /api/<ns>/<mx>/presence?ref=<spec>`. It says who is THERE on a spec right now (decaying
 * ~30s), not what changed. Mirrors the server's `PresentRow`
 * (packages/server/src/services/presence.ts).
 */
export interface PresentRow {
  /** Tenancy scope. */
  memexId: string;
  /** The spec doc this presence is on. */
  docId: string;
  /** The present human/agent's user id. */
  actorUserId: string;
  /** The present worker's display name ("Barrie" / "Claude Code (Barrie)"). */
  actorName: string | null;
  /** WHO is here (human vs agent). */
  actorKind: ActorKind;
  /** THROUGH WHAT surface they're here. */
  channel: ActivityChannel;
  /** Per-client discriminator (browser session / MCP session id). */
  clientId: string;
  /** ISO-8601 of the worker's most recent beat — drives "how long since". */
  lastSeenAt: string;
  /** Whether the row came from an explicit heartbeat or the passive floor. */
  source: 'heartbeat' | 'floor';
}
