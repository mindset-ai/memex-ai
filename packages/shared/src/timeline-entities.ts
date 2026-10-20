// The entities that ride the bus but never appear on the activity timeline.
//
// "Bus yes, feed no": an event for one of these still reaches every live SSE
// subscriber (the board, AC-health chips, the Pulse test-signal monitor), but it
// is never written to `activity_log`, never shown as a line in Pulse (history or
// live), and so never reaches the agent's `── ACTIVITY ──` footer, which reads
// activity_log through activity_view.
//
//   - `test_event` — the CI telemetry firehose (one event per AC per test run).
//     Its system of record is the `test_events` table; Pulse shows it as an
//     aggregate volume graphic, not per-line (spec-115/spec-162).
//   - `spec_placement` — a board reorder (spec-455). Moving a card is
//     arrangement, not work: the live board must follow it, but a timeline line
//     per drag would be noise.
//
// One list, read by the server's activity sink and by the Pulse UI, so the two
// cannot disagree. The server types its copy against `ChangeEntity`, so an entry
// the bus does not know fails the server typecheck.

export const NON_TIMELINE_ENTITIES = ['test_event', 'spec_placement'] as const;

export type NonTimelineEntity = (typeof NON_TIMELINE_ENTITIES)[number];

const NON_TIMELINE: ReadonlySet<string> = new Set(NON_TIMELINE_ENTITIES);

/** True for an entity whose events are live-only: never a timeline line. */
export function isNonTimelineEntity(entity: string): entity is NonTimelineEntity {
  return NON_TIMELINE.has(entity);
}
