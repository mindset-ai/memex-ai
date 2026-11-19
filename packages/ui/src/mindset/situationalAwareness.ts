// spec-585: situational awareness never exceeds the element's cap.
//
// <mindset-agent> refuses a situational-awareness map over 10,000 characters of JSON,
// and "refuses" means ALL of it: the agent starts with none, not even which Memex it is
// in (prod, 2026-11-19 — the Standards and Issues lists outgrew it on a real Memex). A
// list now travels as a host read instead (server mindset/host-reads.ts); this guard is
// what keeps a value that still grows — org guidance, the facet vocabulary — from
// blanking the rest. Over the cap, it drops the largest droppable values until the map
// fits, and says so on the console, so a degraded context is never a silent one.

/** The element's limit (mindset-four element surface, `setSituationalAwareness`). */
export const SITUATIONAL_AWARENESS_LIMIT = 10_000;

/** Never dropped: without these the agent does not know where it is or what it may do. */
const KEEP = new Set(['memex', 'specRef', 'phase', 'readOnly', 'reviewer', 'canNavigate', 'focus', 'entry']);

const size = (m: Record<string, string>) => JSON.stringify(m).length;

export function fitSituationalAwareness(
  map: Record<string, string>,
  limit = SITUATIONAL_AWARENESS_LIMIT,
): Record<string, string> {
  if (size(map) <= limit) return map;
  const out = { ...map };
  const droppable = Object.keys(out)
    .filter((k) => !KEEP.has(k))
    .sort((a, b) => out[b].length - out[a].length);
  const dropped: string[] = [];
  for (const k of droppable) {
    if (size(out) <= limit) break;
    delete out[k];
    dropped.push(k);
  }
  // eslint-disable-next-line no-console
  console.warn(
    `[mindset] situational awareness was over ${limit} characters; dropped ${dropped.join(', ') || 'nothing droppable'} so the agent keeps the rest.`,
  );
  return out;
}
