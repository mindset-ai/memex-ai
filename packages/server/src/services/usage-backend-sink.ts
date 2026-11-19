// Back-end outcome sink (spec-244 t-3 / dec-8).
//
// A bus subscriber — sibling to the activity-log sink — that mirrors a WHITELISTED
// subset of mutate() ChangeEvents into usage_events, so funnels see confirmed
// OUTCOMES (document.created), not just front-end INTENTS (spec.create_clicked).
//
// The whitelist is DERIVED from the registry (dec-5 single source of truth): each
// back-end registry entry is named exactly `${entity}.${action}`, so a bus event
// is whitelisted iff `${event.entity}.${event.action}` is a registered back-end
// name. Adding a back-end outcome = adding one registry entry (the symmetric
// two-line ergonomic, spec-244 §Design). Non-whitelisted events are never written.
//
// Single-writer (localOnly, the spec-156 relay rule): the durable mirror runs
// exactly once at the origin instance, never on relayed foreign events.

import { BACKEND_EVENT_NAMES, sanitizeUsageProps, type USAGE_EVENT_REGISTRY } from "@memex/shared";
import { bus, type ChangeAction, type ChangeEntity, type ChangeEvent, type Unsubscribe } from "./bus.js";
import { recordFirstAgentResult, recordFirstSpecWithoutAgent } from "./funnel-events.js";
import { recordUsageEvent } from "./usage-events.js";

// Build-time guard (std-35 cl-26, spec-590 t-11): a whitelist name that is not a bus
// `${entity}.${action}` captures nothing, silently. It lives in a production module so
// the build itself fails (tsconfig.build.json skips test files, vitest does not type-check).
// It pairs every ChangeEntity with every ChangeAction, so it catches a name no bus type can
// produce, not a pair no emit produces: for milestone.* that per-entity pairing is closed by
// the runtime emit tests (services/milestones/adoption-events.spec-590.integration.test.ts,
// and services/milestones/adoption-events.spec-591.integration.test.ts for the sign-off
// stage moves).
type BusEventName = `${ChangeEntity}.${ChangeAction}`;
type BusDeliveredBackendName = Exclude<
  Extract<(typeof USAGE_EVENT_REGISTRY)[number], { source: "backend" }>,
  { delivery: "direct" }
>["name"];
type AssertTrue<T extends true> = T;
// `[never]` first, so the guard cannot pass vacuously if the extraction matches nothing.
type _BackendNamesAreBusNames = AssertTrue<
  [BusDeliveredBackendName] extends [never]
    ? false
    : [BusDeliveredBackendName] extends [BusEventName]
      ? true
      : false
>;

const WHITELIST: ReadonlySet<string> = new Set(BACKEND_EVENT_NAMES);

// spec-632 dec-4: a created document can also be a rung of the activation ladder. The
// channel says who made it: a coding agent over MCP, or a person in the app.
function recordDocumentMilestone(event: ChangeEvent): void {
  const actor = event.actorUserId ?? event.userId;
  const payload = (event.payload ?? {}) as { doc_type?: unknown; source?: unknown };
  if (!actor || typeof event.memexId !== "string" || typeof payload.doc_type !== "string") return;
  if (payload.source === "mcp") {
    void recordFirstAgentResult(actor, event.memexId, payload.doc_type);
  } else if (
    payload.doc_type === "spec" &&
    (payload.source === "rest_ui" || payload.source === "in_app_agent")
  ) {
    void recordFirstSpecWithoutAgent(actor, event.memexId, payload.source);
  }
}

/** The usage-event name for a bus event: `${entity}.${action}`. */
export function backendEventName(event: ChangeEvent): string {
  return `${event.entity}.${event.action}`;
}

/** True iff this bus event is a whitelisted back-end outcome (dec-8). */
export function isWhitelistedOutcome(event: ChangeEvent): boolean {
  return WHITELIST.has(backendEventName(event));
}

let unsubscribe: Unsubscribe | null = null;

/**
 * Register the back-end outcome sink against the bus. Idempotent (latch), like the
 * activity-log sink. localOnly so the row is written exactly once at the origin
 * instance (never on cross-instance relayed events). Wired once at startup from
 * index.ts, alongside startActivityLogSink().
 */
export function startUsageBackendSink(): Unsubscribe {
  if (unsubscribe) return unsubscribe;
  unsubscribe = bus.subscribe(
    {},
    (event) => {
      if (!isWhitelistedOutcome(event)) return;
      if (typeof event.memexId !== "string" || event.memexId.length === 0) return;
      // Detached + advisory: recordUsageEvent swallows its own failures; the extra
      // catch guards the bus dispatch path from any synchronous throw.
      void recordUsageEvent({
        memexId: event.memexId,
        actorUserId: event.actorUserId ?? event.userId ?? null,
        name: backendEventName(event),
        source: "backend",
        props: sanitizeUsageProps(event.payload),
      }).catch(() => {
        /* advisory — never disturb the emitter */
      });
      if (backendEventName(event) === "document.created") recordDocumentMilestone(event);
    },
    { localOnly: true },
  );
  return unsubscribe;
}

/** Tear down the sink. Test-only — production registers once per process lifetime. */
export function _stopUsageBackendSink(): void {
  if (unsubscribe) unsubscribe();
  unsubscribe = null;
}
