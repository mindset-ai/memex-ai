// spec-591 t-10 — the "How milestones work" dialog (Design & UX § Stages, everywhere; S19,
// ac-7). A row of four stage tabs, opening on the milestone's current stage; each page has
// the stage name, a one-line lead, "What happens here" and a "Moving on" ("Afterwards" on
// Done) callout; the footer has "n of 4", Back and "Next: <stage>" ("Got it" on Done).
//
// Every word of the pages comes from the Scaffold (MILESTONE_GUIDE_PROSE, std-15), the one
// source spec-598 reads too, and the stage names from MILESTONE_STAGES. The page shown is
// React state only: nothing is read from or written to storage (dec-3, ac-11). On the
// focus-trapped TagDialogShell: Esc, × and the backdrop close it, and focus returns to the
// button that opened it.

import { useRef, useState, type KeyboardEvent } from 'react';
import { MILESTONE_GUIDE_PROSE } from '@memex/shared/scaffold-data';
import { MILESTONE_STAGES, type MilestoneStage } from '../../../../api/milestones';
import { TagDialogShell } from '../../../TagDialogShell';
import { Button } from '../../../ui/Button';

export interface MilestoneGuideDialogProps {
  /** The milestone's current stage: the page the guide opens on. */
  stage: MilestoneStage;
  onClose: () => void;
}

const PANEL_ID = 'milestone-guide-panel';
const tabId = (key: MilestoneStage) => `milestone-guide-tab-${key}`;

const SUBHEADING = 'mt-4 mb-1.5 text-[11px] font-bold uppercase tracking-widest text-muted';

function GuidePage({ stage }: { stage: MilestoneStage }) {
  const page = MILESTONE_GUIDE_PROSE.pages[stage];
  const label = MILESTONE_STAGES.find((s) => s.key === stage)?.label ?? stage;
  return (
    <div id={PANEL_ID} role="tabpanel" aria-labelledby={tabId(stage)} data-testid="milestone-guide-page">
      <h3 className="text-lg font-semibold text-heading">{label}</h3>
      <p className="mt-1 text-sm text-primary">{page.lead}</p>
      <h4 className={SUBHEADING}>{MILESTONE_GUIDE_PROSE.whatHappensHeading}</h4>
      <ul className="list-disc space-y-1 pl-5 text-sm leading-relaxed text-primary">
        {page.whatHappens.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      <h4 className={SUBHEADING}>{page.movingOnHeading}</h4>
      <div
        data-testid="milestone-guide-callout"
        className="space-y-1.5 rounded-md border border-edge-subtle bg-overlay px-3 py-2 text-sm leading-relaxed text-primary"
      >
        {page.movingOn.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </div>
    </div>
  );
}

export function MilestoneGuideDialog({ stage, onClose }: MilestoneGuideDialogProps) {
  const opening = Math.max(
    0,
    MILESTONE_STAGES.findIndex((s) => s.key === stage),
  );
  const [index, setIndex] = useState(opening);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const count = MILESTONE_STAGES.length;
  const current = MILESTONE_STAGES[index];
  const next = MILESTONE_STAGES[index + 1];

  // Back to page 1 disables Back while it holds focus; hand focus to the selected tab so
  // it never falls to <body>, outside the dialog.
  const back = () => {
    const to = Math.max(0, index - 1);
    setIndex(to);
    if (to === 0) tabRefs.current[to]?.focus();
  };

  // Arrow keys move along the tabs (wrapping), Home and End jump to the ends; the
  // selected tab takes focus, as a tablist's keyboard pattern has it.
  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const moves: Record<string, number> = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: count - 1 };
    if (!(e.key in moves)) return;
    e.preventDefault();
    const to = (moves[e.key] + count) % count;
    setIndex(to);
    tabRefs.current[to]?.focus();
  };

  return (
    <TagDialogShell
      title={MILESTONE_GUIDE_PROSE.title}
      testId="milestone-guide-dialog"
      width="wide"
      onClose={onClose}
      footer={
        <>
          <span className="mr-auto text-xs text-muted" data-testid="milestone-guide-position">
            {`${index + 1} of ${count}`}
          </span>
          <Button type="button" variant="secondary" disabled={index === 0} onClick={back}>
            Back
          </Button>
          <Button type="button" onClick={next ? () => setIndex(index + 1) : onClose}>
            {next ? `Next: ${next.label}` : 'Got it'}
          </Button>
        </>
      }
    >
      <p className="text-sm text-secondary">{MILESTONE_GUIDE_PROSE.intro}</p>
      <div role="tablist" aria-label="Stages" className="flex flex-wrap gap-1" onKeyDown={onTabKey}>
        {MILESTONE_STAGES.map((s, i) => {
          const selected = i === index;
          return (
            <button
              key={s.key}
              ref={(el) => {
                tabRefs.current[i] = el;
              }}
              type="button"
              role="tab"
              id={tabId(s.key)}
              aria-selected={selected}
              aria-controls={PANEL_ID}
              tabIndex={selected ? 0 : -1}
              data-autofocus={selected ? true : undefined}
              onClick={() => setIndex(i)}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                selected ? 'bg-accent/10 text-accent ring-1 ring-inset ring-accent/40' : 'bg-overlay text-secondary hover:text-primary'
              }`}
            >
              {s.label}
            </button>
          );
        })}
      </div>
      <GuidePage stage={current.key} />
    </TagDialogShell>
  );
}
