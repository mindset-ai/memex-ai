// The near-title warnings every Spec page shows, extracted from DocDocument so the
// tabbed page and the new Spec page (spec-578) cannot drift apart (spec-578 issue-3:
// the first version of the new page shipped without them).
//
// spec-535 dec-4: the sensitive warning is the SIGNAL half — a banner beside the title,
// not a chip on the neutral grey byline, where a danger signal is camouflaged. Rendered
// for EVERY reader, including read-only visitors; only the setter (BylineSensitive) is
// gated on write access. No std-34 Prompt Button obligation: the flag is settable from
// the page, so no copy points at an MCP-only step. The supersession banners
// (spec-521) say the Spec was replaced, or replaces others.
//
// spec-589 dec-2 (c-15): the paused banner joins them, and the stack has a fixed
// order — Sensitive (safety first), Superseded (don't work from this at all), Paused
// (parked, ask first), Replaces (informational). It mirrors dec-5's agent-side order,
// where supersession comes before the pause. `onChange` lets the banner's Unpause…
// tell the page to refetch.
import type { DocWithGraph } from '../api/types';
import { SensitiveBanner } from './SensitiveBanner';
import { ReplacesBanner, SupersededByBanner } from './SupersessionBanner';
import { PausedBanner } from './PausedBanner';

export function SpecTitleBanners({ doc, onChange }: { doc: DocWithGraph; onChange?: () => void }) {
  return (
    <>
      {doc.sensitive && <SensitiveBanner contactName={doc.sensitiveByName ?? null} />}
      {doc.supersededByHandle && (
        <SupersededByBanner
          successorHandle={doc.supersededByHandle}
          supersededAt={doc.supersededAt ?? null}
          note={doc.supersessionNote ?? null}
        />
      )}
      {doc.pausedAt && (
        <PausedBanner
          docId={doc.id}
          title={doc.title}
          pausedByName={doc.pausedByName ?? null}
          pausedLatestAt={doc.pausedLatestAt ?? null}
          pausedAt={doc.pausedAt ?? null}
          pauseReason={doc.pauseReason ?? null}
          onChange={onChange}
        />
      )}
      {(doc.replacesHandles?.length ?? 0) > 0 && <ReplacesBanner predecessorHandles={doc.replacesHandles ?? []} />}
    </>
  );
}
