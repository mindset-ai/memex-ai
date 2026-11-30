// spec-page redesign — an item's full detail, opened in place on the sheet.
//
// A task's checklist, blockers, section and plan; a criterion's kind, tests, where it
// came from and its test history: the content the old page's item drawer showed
// (spec-map/ItemContent, reused as it is). It opens under its row, as a region named by
// the item's handle, so a link to another item (a blocker, an origin decision) can
// scroll there and open that one too. A criterion's details also carry "Accept by
// hand" (spec-188): an audited override only a person can make, so it stays on the web.
import type { Task } from '../api/types';
import type { AcWithVerification } from '../api/acs';
import { ItemContent } from '../spec-map/ItemContent';
import { ItemActions } from '../spec-map/ItemActions';
import { useSpecPage } from './pageContext';
import { ChevronIcon } from './icons';

export function DetailsToggle({ handle }: { handle: string }) {
  const page = useSpecPage();
  const open = page.openDetails.has(handle);
  return (
    <button
      type="button"
      className="spec-ghost"
      aria-expanded={open}
      aria-controls={`${handle}-details`}
      aria-label={`${open ? 'Hide' : 'Show'} details for ${handle}`}
      onClick={() => page.toggleDetails(handle)}
    >
      <ChevronIcon down={!open} />
      Details
    </button>
  );
}

export function DetailsPanel({ handle, task, criterion }: { handle: string; task?: Task; criterion?: AcWithVerification }) {
  const page = useSpecPage();
  if (!page.openDetails.has(handle)) return null;
  const target = task ? ({ kind: 'task', task } as const) : criterion ? ({ kind: 'ac', row: criterion } as const) : null;
  if (!target) return null;
  return (
    <div
      id={`${handle}-details`}
      role="region"
      aria-label={handle}
      className="mt-3 rounded-lg border border-edge bg-surface/60 px-4 py-3"
    >
      <ItemContent
        target={target}
        acs={page.model.acs}
        gateOverrides={page.model.doc.gateOverrides}
        reopens={page.model.doc.reopens}
        canWrite={page.canWrite}
        onOpenItem={page.openItem}
        onChanged={page.reload}
        handleOf={page.handleOf}
      />
      {criterion && page.canWrite && (
        <div className="mt-3">
          <ItemActions target={target} canWrite={page.canWrite} phase={page.model.doc.status} onChanged={page.reload} />
        </div>
      )}
    </div>
  );
}
