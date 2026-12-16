// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 — the Outcome events contract: what a sender posts, what it gets back, why an
// event is refused, what a measure is, and what the hidden Outcome page reads. Types and
// constants only. The server validates against these, Memex's own forwarder builds its
// requests from them and the page renders the read shape, so a limit or a code cannot
// drift between the three [per std-50].
//
// Vocabulary: an Outcome is what the product calls a milestone today, and a behaviour is
// one of its criteria. A measure is a distinct count: how many different subjects sent the
// behaviour's event inside the window (spec-684 dec-2).

// ── Addresses ───────────────────────────────────────────────────────────────────────────

/** Send one event. `Authorization: Bearer <sending key>`. */
export const OUTCOME_EVENTS_PATH = '/api/outcome-events';
/** Send up to OUTCOME_EVENTS_MAX_BATCH events in one call. Same key. */
export const OUTCOME_EVENTS_BATCH_PATH = '/api/outcome-events/batch';
/** The flat API root both addresses sit under (`routes/api-roots.ts`). */
export const OUTCOME_EVENTS_API_ROOT = 'outcome-events';

/**
 * The hidden page for one Outcome, and the members-only read behind it. Both are the
 * Memex's own path followed by this segment and the Outcome's handle (`ms-N` today):
 *   page  /:namespace/:memex/measured-outcomes/:outcomeHandle
 *   read  /api/:namespace/:memex/measured-outcomes/:outcomeHandle
 * The segment is deliberately not `outcomes`, which the rename (unit 2) will want.
 */
export const OUTCOME_PAGE_SEGMENT = 'measured-outcomes';

// ── Sending keys ────────────────────────────────────────────────────────────────────────

/**
 * What a per-Memex sending key may send (`memex_emission_keys.kind`). Each route accepts
 * its own kind only: a test-result key is refused by the Outcome events addresses and an
 * Outcome events key is refused by `/api/test-events`.
 */
export const SENDING_KEY_KINDS = ['test_results', 'outcome_events'] as const;
export type SendingKeyKind = (typeof SENDING_KEY_KINDS)[number];
export const OUTCOME_EVENTS_KEY_KIND = 'outcome_events' satisfies SendingKeyKind;

// ── Limits ──────────────────────────────────────────────────────────────────────────────

/** The most events one batch call may carry. */
export const OUTCOME_EVENTS_MAX_BATCH = 500;
/** The largest request body, in bytes, for one event and for a batch. */
export const OUTCOME_EVENT_MAX_BODY_BYTES = 16 * 1024;
export const OUTCOME_EVENTS_BATCH_MAX_BODY_BYTES = 1024 * 1024;

/**
 * The most events one Memex may have accepted in any one minute. Past it the call is
 * refused as `rate_limited` and the sender sends again later. A starting value.
 */
export const OUTCOME_EVENTS_MAX_ACCEPTED_PER_MINUTE = 600;

/** The longest event id, event key, subject and Spec ref, in characters. */
export const OUTCOME_EVENT_ID_MAX = 128;
export const OUTCOME_EVENT_KEY_MAX = 128;
export const OUTCOME_EVENT_SUBJECT_MAX = 128;
export const OUTCOME_EVENT_SPEC_REF_MAX = 256;

/**
 * An event key: a letter or digit, then letters, digits, dot, underscore, colon or hyphen
 * (`account.created`, `checkout:paid`). At most OUTCOME_EVENT_KEY_MAX characters.
 */
export const OUTCOME_EVENT_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
/** An event id or a subject: 1 to 128 visible ASCII characters, no spaces. */
export const OUTCOME_EVENT_TOKEN_PATTERN = /^[\x21-\x7E]{1,128}$/;

/**
 * How old an event's `occurred_at` may be when it arrives, in days, and how far ahead of
 * the server's clock, in milliseconds. Older or later is refused. The age bound is what
 * lets a stored day be final: nothing can land on a day more than this far back.
 */
export const OUTCOME_EVENT_MAX_AGE_DAYS = 90;
export const OUTCOME_EVENT_MAX_FUTURE_MS = 60 * 60 * 1000;

/** Raw events are kept this many days from the day they were received (dec-3). */
export const OUTCOME_EVENTS_RETENTION_DAYS = 90;
/**
 * How long the per-day set of subjects is kept, in days: the longest window plus the
 * oldest event accepted, plus one. Past it a stored day or window can no longer be recounted
 * and does not need to be.
 */
export const OUTCOME_SUBJECT_DAYS_RETENTION_DAYS = 181;

// ── What a sender posts ─────────────────────────────────────────────────────────────────

/** One event, as the body of OUTCOME_EVENTS_PATH and as an element of a batch. */
export interface OutcomeEventRequest {
  /** The sender's own id for this event. The same id twice is counted once per Memex. */
  event_id: string;
  /** The event's name. It must be the event key of a measure on a behaviour in the Memex. */
  event_key: string;
  /**
   * Who or what did it, as an opaque string the sender has already hashed. Never an email
   * address, a name or a raw user id.
   */
  subject: string;
  /** When it happened: ISO-8601 with a time zone. */
  occurred_at: string;
  /** The ref or handle of the Spec that sent it, where there is one. */
  spec_ref?: string;
}

/** The body of OUTCOME_EVENTS_BATCH_PATH: 1 to OUTCOME_EVENTS_MAX_BATCH events. */
export interface OutcomeEventBatchRequest {
  events: OutcomeEventRequest[];
}

// ── Refusals ────────────────────────────────────────────────────────────────────────────

/**
 * Every reason an event or a call is refused. Closed: a sender can switch on it.
 *   unknown_key              no key, or one that is unknown, revoked or expired
 *   wrong_key_kind           a real key, but not one for sending Outcome events
 *   invalid_body             the body is not JSON of the expected shape
 *   body_too_large           the body is over the byte limit
 *   batch_too_large          more than OUTCOME_EVENTS_MAX_BATCH events, or none
 *   backlog_full             too many events are waiting to be counted; send again later
 *   rate_limited             this Memex is over OUTCOME_EVENTS_MAX_ACCEPTED_PER_MINUTE;
 *                            send again later
 *   invalid_event            a field of the event is missing, too long or malformed
 *   unknown_event_key        no measure in this Memex is counting this event key: none
 *                            uses it, or the Outcome of the one that does is archived (or
 *                            its criterion was removed). Setting a measure switches an
 *                            event on; removing the measure or archiving the Outcome
 *                            switches it off. An Outcome's stage does not: events for a
 *                            Done Outcome are still counted.
 *   occurred_at_out_of_range the event is older than OUTCOME_EVENT_MAX_AGE_DAYS or in the future
 * The first seven refuse the whole call. The last three refuse one event, and in a batch
 * the other events are still accepted; `rate_limited` may also refuse the tail of a batch
 * that crosses the limit part-way. Every refusal after the key is known is recorded (so not
 * `unknown_key`), as a count per hour, not a row per event.
 */
export const OUTCOME_EVENT_REFUSAL_REASONS = [
  'unknown_key',
  'wrong_key_kind',
  'invalid_body',
  'body_too_large',
  'batch_too_large',
  'backlog_full',
  'rate_limited',
  'invalid_event',
  'unknown_event_key',
  'occurred_at_out_of_range',
] as const;
export type OutcomeEventRefusalReason = (typeof OUTCOME_EVENT_REFUSAL_REASONS)[number];

/** The reasons that refuse a whole call, with the HTTP status each answers with. */
export const OUTCOME_EVENT_CALL_REFUSAL_STATUS = {
  unknown_key: 401,
  wrong_key_kind: 401,
  invalid_body: 400,
  body_too_large: 413,
  batch_too_large: 413,
  backlog_full: 429,
  rate_limited: 429,
} as const satisfies Partial<Record<OutcomeEventRefusalReason, number>>;
export type OutcomeEventCallRefusalReason = keyof typeof OUTCOME_EVENT_CALL_REFUSAL_STATUS;

/** The reasons that refuse one event. Alone, the call answers 422; in a batch, 200. */
export type OutcomeEventItemRefusalReason =
  | Exclude<OutcomeEventRefusalReason, OutcomeEventCallRefusalReason>
  | 'rate_limited';
export const OUTCOME_EVENT_ITEM_REFUSAL_STATUS = 422;

/** The longest `detail` a refusal carries, in characters. */
export const OUTCOME_EVENT_REFUSAL_DETAIL_MAX = 500;
/**
 * Refusals are stored as one count per Memex, hour, key, reason and event key. This is the
 * most such buckets one Memex may open in one hour; past it a refusal is counted against
 * the bucket with no event key, so made-up event names cannot grow the table.
 */
export const OUTCOME_REFUSAL_BUCKETS_PER_HOUR_MAX = 200;

// ── What a sender gets back ─────────────────────────────────────────────────────────────

/** A refused call, or a refused single event: the body of every non-2xx answer. */
export interface OutcomeEventRefusedResponse {
  /** A sentence a person can act on. */
  error: string;
  reason: OutcomeEventRefusalReason;
  detail?: string;
}

/** One event accepted (202). `duplicate` is true when the id had been counted already. */
export interface OutcomeEventAcceptedResponse {
  accepted: true;
  duplicate: boolean;
}

/** What happened to the event at `index` of a batch. */
export type OutcomeEventBatchItemResult =
  | { index: number; status: 'accepted' }
  | { index: number; status: 'duplicate' }
  | { index: number; status: 'refused'; reason: OutcomeEventItemRefusalReason; detail?: string };

/**
 * A batch that was read (200), whatever became of each event. `results` has one entry per
 * event sent, in the order sent; the three numbers are its tallies.
 */
export interface OutcomeEventBatchResponse {
  accepted: number;
  duplicates: number;
  refused: number;
  results: OutcomeEventBatchItemResult[];
}

// ── A measure on a behaviour ────────────────────────────────────────────────────────────

/** The bounds on a measure. The window's upper bound is also the table CHECK in 0225. */
export const OUTCOME_MEASURE_TARGET_MIN = 1;
export const OUTCOME_MEASURE_TARGET_MAX = 2_000_000_000;
export const OUTCOME_MEASURE_WINDOW_DAYS_MIN = 1;
export const OUTCOME_MEASURE_WINDOW_DAYS_MAX = 90;
/** The longest reason a change of target or window may carry. */
export const OUTCOME_MEASURE_REASON_MAX = 2000;

/**
 * A behaviour's measure: count the different subjects that sent `eventKey` in the last
 * `windowDays` days, against `target`. All three are set together. The event key cannot
 * change once set; the target and window can, each time with who, when and why.
 */
export interface BehaviourMeasure {
  eventKey: string;
  target: number;
  windowDays: number;
  /** Who last set or changed the target or window, when (ISO-8601) and why. */
  changedByName: string | null;
  changedAt: string | null;
  changeReason: string | null;
}

// ── What the hidden Outcome page reads ──────────────────────────────────────────────────

/** How many of the latest refusals the read returns. */
export const OUTCOME_PAGE_RECENT_REFUSALS_MAX = 10;
/** The most days one behaviour's daily series covers, ending today (UTC). */
export const OUTCOME_PAGE_SERIES_MAX_DAYS = 90;

/**
 * One day of a behaviour's line: the UTC day, its count of distinct subjects and the
 * number of accepted events behind it (t-4, ac-22: twelve people once each and one person
 * twelve times both send twelve events, and read differently).
 */
export interface OutcomeDailyPoint {
  /** `YYYY-MM-DD`, UTC. */
  day: string;
  count: number;
  /** Accepted events that day (each event id counted once). At least `count`. */
  eventCount: number;
}

/** One measured behaviour, as a step on the page. */
export interface OutcomePageBehaviour {
  /** The criterion's handle within its Outcome (`ac-N`) and its position in the order. */
  handle: string;
  seq: number;
  /** The behaviour's words. */
  statement: string;
  eventKey: string;
  target: number;
  windowDays: number;
  /**
   * Distinct subjects in the window ending today. `null` means no event has ever arrived
   * for this behaviour, which the page says in words; it is never shown as a zero.
   */
  count: number | null;
  /**
   * Accepted events in the same window (each event id counted once), shown beside the count
   * of people (ac-22). `null` exactly when `count` is null. The target is always on people.
   */
  eventCount: number | null;
  /** Oldest day first, every day present (a day with no events is a point with 0). */
  dailySeries: OutcomeDailyPoint[];
  /** When the latest event for this behaviour was received (ISO-8601), or null. */
  lastEventAt: string | null;
}

/**
 * Refusals as the page and an agent read them: one entry per hour, key, reason and event
 * key, with how many events it covers.
 */
export interface OutcomeEventRefusalView {
  reason: OutcomeEventRefusalReason;
  /** The event key refused, or null where the refusal was of a whole call. */
  eventKey: string | null;
  /** The sending key's display prefix. Never the key. */
  keyPrefix: string;
  /** The start of the UTC hour (ISO-8601) this entry counts. */
  hour: string;
  /** How many events were refused for this reason in the hour. */
  count: number;
  firstSeenAt: string;
  lastSeenAt: string;
  /** The detail of one of them, as an example. */
  sampleDetail: string | null;
}

/**
 * The read behind the hidden page, and what an agent's view of the same Outcome carries.
 * `behaviours` holds the Outcome's measured behaviours only, in criterion order. Returned
 * to members of the Memex only; anyone else gets the ordinary not-found answer.
 */
export interface OutcomePageRead {
  outcome: { handle: string; title: string };
  behaviours: OutcomePageBehaviour[];
  health: {
    /** When the latest event for any of these behaviours was received, or null. */
    lastEventAt: string | null;
    /** Events refused for this Memex in the last 24 hours. */
    refusalsLast24h: number;
    /** The latest refusal entries, newest first, at most OUTCOME_PAGE_RECENT_REFUSALS_MAX. */
    recentRefusals: OutcomeEventRefusalView[];
  };
}

// ── What Memex sends about itself ───────────────────────────────────────────────────────

/**
 * The usage events Memex forwards to its own Outcome events address (dec-4, dec-7), in the
 * order of the onboarding steps they mark: signed up, verified email, finished workspace
 * setup, copied the install command, agent connected, agent's first call, agent's first
 * result, first task created. Each is a name in USAGE_EVENT_REGISTRY (a test holds that);
 * the event key sent is the name itself.
 */
export const OUTCOME_FORWARDED_USAGE_EVENT_NAMES = [
  'account.created',
  'auth.email_verified',
  'setup.completed',
  'connect.install_action',
  'mcp.connected',
  'mcp.tool_called',
  'activation.first_agent_result',
  'task.created',
] as const;
export type OutcomeForwardedUsageEventName = (typeof OUTCOME_FORWARDED_USAGE_EVENT_NAMES)[number];
