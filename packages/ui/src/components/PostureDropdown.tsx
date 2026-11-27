// spec-651: per-Spec roles are gone — everyone who can write a Memex can edit every
// Spec — so the "You are editing / reviewing" pill renders NOTHING. This file survives
// only because the Spec page files (pages/DocDocument*, spec-map/*), which spec-645
// rebuilds without any posture control, still import it and its class constants; it
// is deleted with its last caller.
import type { DocRole } from '../hooks/useDocRole';

// The header pill chrome — shared with the header's other pill controls (the
// Share button in DocDocument) so the header reads as one uniform family.
export const HEADER_PILL_CLASS =
  'inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md bg-btn-secondary hover:bg-btn-secondary-hover text-sm text-primary transition-colors';

// spec-252: the posture trigger now sits inside the coloured phase container,
// so it uses a transparent fill with a subtle outline (matching the Figma mock)
// rather than the filled header pill — it reads as a selector over the tint.
export const POSTURE_TRIGGER_CLASS =
  'inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md bg-transparent border border-edge hover:bg-overlay text-sm text-primary transition-colors';

interface PostureDropdownProps {
  myRole: DocRole;
  onSelect: (target: DocRole) => void;
}

/** Renders nothing: there is no posture to show or switch (spec-651). */
export function PostureDropdown(_props: PostureDropdownProps): null {
  return null;
}
