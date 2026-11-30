// spec-page redesign — the eye beside the Decisions, Acceptance criteria, Tasks and
// Activity headings. It opens a short note on what that part of a Spec is for, so a
// newcomer can read the page without knowing Memex's vocabulary first.
import { useEffect, useId, useRef, useState } from 'react';
import { EyeIcon } from './icons';

export type InfoTopic = 'decisions' | 'criteria' | 'tasks' | 'issues' | 'activity';

const NOTES: Record<InfoTopic, { title: string; body: string[] }> = {
  decisions: {
    title: 'What decisions are',
    body: [
      'The key choices this Spec depends on. Each sets out the options and what each one costs, and you make the call.',
      'Every decision has to be made before the Spec can move to Build. Your agent finds them, recommends an option with its reasons, and records what you choose.',
    ],
  },
  criteria: {
    title: 'What acceptance criteria are',
    body: [
      'The definition of done: what has to be true for this Spec to be finished.',
      'Each criterion is proved by an automated test tagged with its handle (ac-1, ac-2…), so its status here updates by itself as the tests run.',
    ],
  },
  tasks: {
    title: 'What tasks are',
    body: [
      'The pieces of work the Spec is built in. Your agent creates them when the Spec moves to Build; you do not add them yourself.',
      'Each task names the criteria it serves, and your agent marks it done only when its tests pass.',
    ],
  },
  issues: {
    title: 'What issues are',
    body: [
      'Problems found while building or verifying the Spec: a bug, or something left to do. Your agent files them as it tests the work.',
      'Each open issue needs fixing, or deciding about, before the Spec can be signed off as done.',
    ],
  },
  activity: {
    title: 'What activity shows',
    body: ['Everything that has happened on this Spec, newest first: who changed what and when, whether a person or their agent.'],
  },
};

export function SectionInfo({ topic }: { topic: InfoTopic }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const id = useId();
  const note = NOTES[topic];
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <span ref={ref} className="relative inline-flex">
      <button
        type="button"
        className="spec-ghost spec-icon"
        aria-label={note.title}
        aria-expanded={open}
        aria-controls={id}
        title={note.title}
        onClick={() => setOpen((v) => !v)}
      >
        <EyeIcon />
      </button>
      {open && (
        <span id={id} role="note" className="absolute left-0 top-full z-40 mt-1.5 block w-[min(340px,calc(100vw-48px))] rounded-xl border border-edge bg-page p-4 text-left shadow-lg">
          <b className="block text-sm font-semibold text-heading">{note.title}</b>
          {note.body.map((p) => (
            <span key={p} className="mt-1.5 block text-[13px] font-normal leading-relaxed text-secondary">
              {p}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}
