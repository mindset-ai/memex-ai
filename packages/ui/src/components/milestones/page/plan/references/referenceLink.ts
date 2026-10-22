// spec-590 t-33 — what a pasted link pre-fills on the add row: its kind (dec-5's four
// kinds) and a readable label. Both are only defaults, shown before saving and editable
// in place (std-50: nothing is defaulted silently); the server still validates what is
// sent (http(s) only, label ≤ 200, note ≤ 1,000, at most 50 — ac-17). Also how each kind
// reads, and the http(s)-only href guard every rendered reference goes through.
//
// Everything the two guesses know about particular hosts and path words is the data
// below, kept short and obvious; the functions only walk it.

import {
  MILESTONE_REFERENCE_LIMITS,
  type MilestoneReferenceKind,
} from '../../../../../api/milestones';

/** How each kind reads to a person (dec-5's four kinds). */
export const REFERENCE_KIND_LABELS: Record<MilestoneReferenceKind, string> = {
  claude_artifact: 'Claude artifact',
  markdown_file: 'Markdown file',
  document: 'Document',
  link: 'Link',
};

interface KnownHost {
  /** Matches this host and its subdomains. */
  host: string;
  /** Where a host serves more than this kind, only these paths. */
  path?: RegExp;
  kind: 'claude_artifact' | 'document';
  /** The label, where the path holds only an id. */
  name?: string;
  /** The title lives in a slug: drop Notion's `-<32 hex>` page id, and `-` / `+` are spaces. */
  slug?: true;
}

const KNOWN_HOSTS: readonly KnownHost[] = [
  { host: 'claude.ai', path: /\/artifacts?(\/|$)/, kind: 'claude_artifact', name: 'Claude artifact' },
  { host: 'docs.google.com', path: /^\/document\//, kind: 'document', name: 'Google Doc' },
  { host: 'docs.google.com', path: /^\/spreadsheets\//, kind: 'document', name: 'Google Sheet' },
  { host: 'docs.google.com', path: /^\/presentation\//, kind: 'document', name: 'Google Slides' },
  { host: 'notion.so', kind: 'document', slug: true },
  { host: 'notion.site', kind: 'document', slug: true },
  { host: 'atlassian.net', path: /^\/wiki\//, kind: 'document', slug: true }, // Confluence Cloud
  { host: 'sharepoint.com', kind: 'document' },
  { host: 'onedrive.live.com', kind: 'document' },
  { host: '1drv.ms', kind: 'document' }, // OneDrive short links
];

/** Last path words that say how a page is shown, not what it is. */
const GENERIC_SEGMENTS = new Set(['edit', 'view', 'preview', 'viewform', 'htmlview', 'pub', 'index', 'edit.aspx', 'view.aspx']);

/** Segments that are ids: a uuid, 16+ hex, or a 25+ character token with a digit in it. */
const ID_SEGMENTS: readonly RegExp[] = [
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^[0-9a-f]{16,}$/i,
  // The digit keeps a long readable slug ("how-we-plan-our-launches") from reading as an id.
  /^(?=.*\d)[A-Za-z0-9_-]{25,}$/,
];

function parseHttpUrl(raw: string): URL | null {
  try {
    const url = new URL(raw.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/** An http(s) link a browser would open, or null. */
export function safeHref(raw: string): string | null {
  return parseHttpUrl(raw)?.href ?? null;
}

function knownHost(url: URL): KnownHost | undefined {
  const on = (host: string) => url.hostname === host || url.hostname.endsWith(`.${host}`);
  return KNOWN_HOSTS.find((h) => on(h.host) && (!h.path || h.path.test(url.pathname)));
}

/**
 * The kind a pasted link most likely is. First match wins: a claude.ai artifact; a path
 * ending `.md`; a known document host; anything else (text that is not an http(s) URL
 * included) is a link.
 */
export function inferReferenceKind(raw: string): MilestoneReferenceKind {
  const url = parseHttpUrl(raw);
  if (!url) return 'link';
  const known = knownHost(url);
  if (known?.kind === 'claude_artifact') return 'claude_artifact';
  if (/\.md$/i.test(url.pathname)) return 'markdown_file';
  return known?.kind ?? 'link';
}

function decoded(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** `name.ext` → `name`, when the extension has a letter in it and a name comes before it. */
const withoutExtension = (name: string) => /^(.+)\.(?=[^.]*[a-z])[a-z0-9]{1,8}$/i.exec(name)?.[1] ?? name;

/** One line: whitespace, control and invisible format characters fold to single spaces. */
const oneLine = (text: string) => text.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim();

/** One path segment as a label, or '' when it says nothing (a generic word, an id). */
function segmentLabel(segment: string, slug: boolean): string {
  const full = decoded(segment);
  const name = withoutExtension(full);
  if (GENERIC_SEGMENTS.has(full.toLowerCase()) || GENERIC_SEGMENTS.has(name.toLowerCase())) return '';
  const unslugged = slug ? name.replace(/-[0-9a-f]{32}$/i, '') : name;
  if (ID_SEGMENTS.some((id) => id.test(unslugged))) return '';
  return oneLine(slug ? unslugged.replace(/[-+]+/g, ' ') : unslugged);
}

/**
 * A readable label for a pasted link: a known host's name where its path holds only an
 * id; otherwise the last path segment that says something (decoded, without its
 * extension, skipping generic words and ids); otherwise the host. Text that is not an
 * http(s) URL is its own label. Never longer than a label may be.
 */
export function deriveReferenceLabel(raw: string): string {
  const cap = (text: string) => text.slice(0, MILESTONE_REFERENCE_LIMITS.label);
  const url = parseHttpUrl(raw);
  if (!url) return cap(oneLine(raw));
  const known = knownHost(url);
  if (known?.name) return known.name;
  const segments = url.pathname.split('/').filter((s) => s.length > 0);
  for (let i = segments.length - 1; i >= 0; i--) {
    const label = segmentLabel(segments[i], known?.slug === true);
    if (label) return cap(label);
  }
  return cap(url.hostname);
}
