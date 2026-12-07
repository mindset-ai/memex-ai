// spec-669 dec-8 (ac-30): the one info button. The eye beside a heading or a page title
// opens a short note on what that part of Memex is for, so a newcomer can read the page
// without knowing Memex's vocabulary first. Notes live in ./infoNotes.
import { useEffect, useId, useRef, useState } from 'react';
import { EyeIcon } from '../../spec-page/icons';
import { INFO_NOTES, type InfoTopic } from './infoNotes';

export function InfoButton({ topic }: { topic: InfoTopic }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const id = useId();
  const note = INFO_NOTES[topic];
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
        data-testid={`info-button-${topic}`}
        onClick={() => setOpen((v) => !v)}
      >
        <EyeIcon />
      </button>
      {open && (
        <span
          id={id}
          role="note"
          className="absolute left-0 top-full z-40 mt-1.5 block w-[min(340px,calc(100vw-48px))] rounded-xl border border-edge bg-page p-4 text-left shadow-lg"
        >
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
