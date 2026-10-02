// spec-578 t-9 — the done lens: the Spec's record. No map.
//
// It IS today's DoneSummary, fed the same data the tabbed page feeds it, so its six
// rows (Timeline, Decisions, Tasks, Acceptance, Issues, People) carry the same values
// by construction rather than by a parallel derivation. While the Spec is not done it
// is the preview ("This spec will be completed", no Reopen), as the tabbed Done tab
// shows it; once done, a reader with write access gets Reopen, which moves the Spec
// back to verify through the tabbed page's own call (updateDocStatus, with a reason).
//
// The People row needs the Spec's assignees, which the view model does not load: they
// are fetched here, only when this lens is read, as DocDocument fetches them; on a
// failure DoneSummary falls back to the creator, as it does on the tabbed page.
import { useEffect, useState } from 'react';
import { fetchDocAssignees, updateDocStatus, type DocAssigneeView } from '../api/client';
import { DoneSummary } from '../components/DoneSummary';
import type { SpecViewModel } from './specViewModel';

interface Props {
  model: SpecViewModel;
  /** Write access to the Memex: reopening a done Spec needs it (spec-196), not a posture. */
  canWrite: boolean;
  /** The Spec moved back to verify: re-read it. */
  onChanged: () => void;
  /** t-14: "Read the spec" and "QA report" open the lens that reads them. */
  onOpenLens: (lens: 'specify' | 'verify') => void;
}

export function DoneLens({ model, canWrite, onChanged, onOpenLens }: Props) {
  const { doc } = model;
  const [people, setPeople] = useState<DocAssigneeView[]>([]);
  useEffect(() => {
    let live = true;
    fetchDocAssignees(doc.id)
      .then((p) => live && setPeople(p))
      .catch(() => live && setPeople([]));
    return () => {
      live = false;
    };
  }, [doc.id]);

  const done = doc.status === 'done';
  return (
    <div data-testid="done-lens" className="mt-3">
      <DoneSummary
        doc={doc}
        decisions={model.decisions}
        tasks={model.tasks}
        acs={model.acs}
        issues={model.issues}
        people={people}
        preview={!done}
        variant="reading"
        onReadSpec={() => onOpenLens('specify')}
        onQaReport={() => onOpenLens('verify')}
        canReopen={done && canWrite}
        onReopen={async (reason: string) => {
          await updateDocStatus(doc.id, 'verify', reason);
          onChanged();
        }}
      />
    </div>
  );
}
