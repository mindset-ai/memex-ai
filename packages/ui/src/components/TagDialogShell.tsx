// spec-418 t-6 — the shared chrome for the three tag-curation dialogs (create /
// rename / delete). Factored out so every dialog inherits the same a11y contract
// once (ac-34, WCAG baseline):
//   - portal to <body>, role="dialog" aria-modal, labelled by its title;
//   - FOCUS TRAP: Tab / Shift+Tab cycle within the dialog, never escaping to the
//     page behind it;
//   - closes on Escape and on backdrop click;
//   - RETURNS focus to the trigger element on unmount (the row button / New-tag
//     button that opened it), so a keyboard user lands back where they were.
//
// Deliberately carries NO descriptive sub-header slot (dec-6/ac-24): the only text
// a dialog renders is its title, its load-bearing fields, the inline block reason,
// and its buttons. Anything longer than a phrase does not belong here.
//
// spec-608 t-9 (ac-4): the text a person reads wraps and is never cut. The title may
// shrink beside the close button (min-w-0) and break a long unbroken word, and the body
// sets wrap-break-word once: overflow-wrap is inherited, so every line in every dialog
// built on this shell breaks a word too long for the panel instead of running past it.

import { useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap';

interface TagDialogShellProps {
  /** The dialog's accessible name — rendered as the only heading. */
  title: string;
  testId: string;
  onClose: () => void;
  children: ReactNode;
  /** The action row (Cancel + the confirm/delete button). */
  footer: ReactNode;
  /**
   * The panel's width: 'md' (the default) for a short form, 'wide' for a two-column
   * form such as New milestone (spec-590 t-28).
   */
  width?: 'md' | 'wide';
  /**
   * The id of the element that says why the action is unavailable, if one is shown — the
   * dialog's accessible description (spec-590 t-37: a disabled confirm takes no focus, so
   * the reason is announced with the dialog instead).
   */
  describedBy?: string;
  /**
   * Keep every footer label on one line (spec-591 t-23, issue-5): a label too long for the
   * panel then shows as overflow in review instead of a silent two-line wrap. Opt-in, so the
   * other dialogs on this shell are unchanged; the sign-off dialogs pass it.
   */
  nowrapFooter?: boolean;
}

const PANEL_WIDTH = { md: 'max-w-md', wide: 'max-w-2xl' } as const;

export function TagDialogShell({
  title,
  testId,
  onClose,
  children,
  footer,
  width = 'md',
  describedBy,
  nowrapFooter = false,
}: TagDialogShellProps): React.ReactPortal {
  const panelRef = useRef<HTMLDivElement>(null);
  // Focus in on open, the Tab trap, Escape, and focus back to the trigger (ac-34) —
  // shared with PromptButton's copy dialog (spec-590 t-35).
  useDialogFocusTrap(panelRef, onClose);

  const titleId = `${testId}-title`;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={describedBy}
        data-testid={testId}
        tabIndex={-1}
        className={`w-full ${PANEL_WIDTH[width]} rounded-xl border border-edge bg-panel shadow-2xl focus:outline-hidden`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-4 border-b border-edge flex items-center justify-between gap-3">
          <h2 id={titleId} className="min-w-0 text-base font-semibold text-heading wrap-break-word">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex-none text-muted hover:text-primary transition-colors"
          >
            <span aria-hidden="true" className="text-lg leading-none">
              ×
            </span>
          </button>
        </div>
        <div className="p-6 space-y-3 wrap-break-word">{children}</div>
        <div
          data-testid={`${testId}-footer`}
          className={`px-6 py-4 border-t border-edge flex items-center justify-end gap-2${nowrapFooter ? ' whitespace-nowrap' : ''}`}
        >
          {footer}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** spec-599 dec-2: the refusal for a name an archived tag holds — the server's words
 *  (TAG_ARCHIVED_NAME_RESERVED), shown by the Create and Rename dialogs alike. */
export const ARCHIVED_NAME_RESERVED = 'An archived tag has this name: restore it or choose another.';

/** Split a `scope::value` / flat string into its parts — the client mirror of the
 *  server's parseTagInput, used by the create/rename dialogs to run the duplicate
 *  pre-check (case-insensitive) so the confirm can disable BEFORE a round-trip.
 *  Only the FIRST `::` separates; an empty scope collapses to a flat tag. */
export function parseTagString(raw: string): { scope: string | null; value: string } {
  const trimmed = raw.trim();
  const idx = trimmed.indexOf('::');
  if (idx === -1) return { scope: null, value: trimmed };
  const scope = trimmed.slice(0, idx).trim();
  const value = trimmed.slice(idx + 2).trim();
  return { scope: scope || null, value };
}

/** Format a structured tag back to its `scope::value` (or flat) string. */
export function formatTagString(tag: { scope: string | null; value: string }): string {
  return tag.scope === null ? tag.value : `${tag.scope}::${tag.value}`;
}

/** Find a catalogue tag that collides with `candidate` CASE-INSENSITIVELY on both
 *  scope and value — the client mirror of the server's duplicate guard (dec-8), so
 *  the create/rename confirm can block before a round-trip. `excludeId` skips the
 *  tag being renamed (renaming a tag to itself is not a duplicate). Returns the
 *  colliding tag (for the "A tag named …" reason) or null. */
export function findCiDuplicate<T extends { id: string; scope: string | null; value: string }>(
  tags: readonly T[],
  candidate: { scope: string | null; value: string },
  excludeId?: string,
): T | null {
  const cScope = candidate.scope?.toLowerCase() ?? null;
  const cValue = candidate.value.toLowerCase();
  return (
    tags.find(
      (t) =>
        t.id !== excludeId &&
        (t.scope?.toLowerCase() ?? null) === cScope &&
        t.value.toLowerCase() === cValue,
    ) ?? null
  );
}
