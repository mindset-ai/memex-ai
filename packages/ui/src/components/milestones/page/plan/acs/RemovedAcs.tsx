// spec-608 t-7 (dec-2) — the "Removed (n)" group at the foot of Milestone acceptance.
//
// A removed AC leaves the counted list and sits here, open by default as in the prototype
// ("AC row menu"): its words, then the server's sub-line "ac-N · Removed [date] by
// [person]: [reason]" with the handle in mono. No status pill, no "not counted" label and
// no actions: a removal is final, and its ac-N is never reused. The glyph is the bare AC
// shape in muted ink (no state), hidden from assistive tech like every row glyph. Every
// value is rendered as text (React escapes it): the reason is plain text, never markup.

import type { MilestoneRemovedAcView } from '../../../../../api/milestones';
import { MapGlyph } from '../../../../../spec-map/MapGlyph';

/** The server's sub-line with its leading `ac-N` set in mono; as sent otherwise. */
function SubLine({ ac }: { ac: MilestoneRemovedAcView }) {
  if (!ac.text.startsWith(ac.handle)) return <>{ac.text}</>;
  return (
    <>
      <span className="font-mono">{ac.handle}</span>
      {ac.text.slice(ac.handle.length)}
    </>
  );
}

export function RemovedAcs({ acs }: { acs: readonly MilestoneRemovedAcView[] }) {
  if (acs.length === 0) return null;
  return (
    <details open data-testid="milestone-acs-removed" className="pt-2">
      <summary className="cursor-pointer py-1 text-[13px] font-semibold text-secondary">{`Removed (${acs.length})`}</summary>
      <ul>
        {acs.map((ac) => (
          <li
            key={ac.id}
            data-testid="milestone-ac-removed"
            className="grid grid-cols-[22px_minmax(0,1fr)] items-start gap-2.5 border-b border-edge-subtle py-2.5 text-sm last:border-b-0"
          >
            <span className="pt-0.5" aria-hidden="true">
              <MapGlyph kind="ac" size={18} />
            </span>
            <div className="min-w-0">
              <p data-testid="milestone-ac-removed-statement" className="whitespace-pre-wrap text-secondary">
                {ac.statement}
              </p>
              <p data-testid="milestone-ac-removed-sub" className="mt-0.5 whitespace-pre-wrap text-xs text-muted">
                <SubLine ac={ac} />
              </p>
            </div>
          </li>
        ))}
      </ul>
    </details>
  );
}
