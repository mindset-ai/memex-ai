// The app's filter chip: a rounded toggle with aria-pressed, selected or not. One source
// for its classes, so every filter chip row reads the same (Pulse's client chips, the
// Milestones page's stage chips, spec-592 t-8).

/** The filter chip's classes, selected (`pressed`) or not. */
export function filterChipClassName(pressed: boolean): string {
  return `inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors focus:outline-hidden focus-visible:ring-1 focus-visible:ring-edge-strong ${
    pressed
      ? 'border-edge-strong bg-selected text-primary'
      : 'border-edge bg-input text-secondary hover:text-primary hover:bg-overlay'
  }`;
}
