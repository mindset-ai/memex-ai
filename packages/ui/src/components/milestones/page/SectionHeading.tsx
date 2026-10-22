// spec-590 t-30 item 17 — the milestone page's section label, as in the prototype: a
// small uppercase, tracked, muted heading ("NEED", "MILESTONE ACCEPTANCE", "SPECS IN
// ORDER OF WORK", "REFERENCES"), with an optional helper line under it. The text stays in
// sentence case in the DOM (std-19 keeps "Spec" capitalised); the capitals are CSS only,
// so the heading's accessible name is the ordinary words.

import type { ReactNode } from 'react';

export interface SectionHeadingProps {
  /** The heading's id, for the section's aria-labelledby. */
  id: string;
  children: ReactNode;
  /** The helper line under the label. */
  helper?: ReactNode;
  helperTestId?: string;
  /** h2 for a column's sections, h3 for one nested inside another (References). */
  level?: 2 | 3;
}

export function SectionHeading({ id, children, helper, helperTestId, level = 2 }: SectionHeadingProps) {
  const Heading = level === 2 ? 'h2' : 'h3';
  return (
    <div className="space-y-1">
      <Heading id={id} className="text-xs font-semibold uppercase tracking-widest text-muted">
        {children}
      </Heading>
      {helper && (
        <p data-testid={helperTestId} className="text-xs text-muted">
          {helper}
        </p>
      )}
    </div>
  );
}
