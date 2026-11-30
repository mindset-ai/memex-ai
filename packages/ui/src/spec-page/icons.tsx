// spec-page redesign — the page's stroke icons, inline as the codebase does elsewhere.
const base = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
};

export function CommentIcon() {
  return (
    <svg width="15" height="15" {...base}>
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  );
}

export function CopyIcon() {
  return (
    <svg width="16" height="16" {...base}>
      <rect x="9" y="9" width="13" height="13" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

export function CheckIcon() {
  return (
    <svg width="12" height="12" {...base} strokeWidth={3.5}>
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

export function ShareIcon() {
  return (
    <svg width="15" height="15" {...base}>
      <circle cx="18" cy="5" r="3" />
      <circle cx="6" cy="12" r="3" />
      <circle cx="18" cy="19" r="3" />
      <path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4" />
    </svg>
  );
}

export function EyeIcon() {
  return (
    <svg width="16" height="16" {...base}>
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

export function ChevronIcon({ down = false }: { down?: boolean }) {
  return (
    <svg width="14" height="14" {...base} style={{ transform: down ? 'rotate(180deg)' : undefined }}>
      <path d="m6 15 6-6 6 6" />
    </svg>
  );
}
