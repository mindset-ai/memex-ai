// spec-590 t-33 — what a pasted link pre-fills on the add row: its kind (dec-5's four
// kinds) and a readable label. Both are only defaults, shown before saving and editable
// in place (std-50: nothing is defaulted silently); the server still validates what is
// sent (http(s) only, label ≤ 200, note ≤ 1,000, at most 50 — ac-17). Also how each kind
// reads, and the http(s)-only href guard every rendered reference goes through.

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

/**
 * The kind a pasted link most likely is. First match wins: a claude.ai artifact; a path
 * ending `.md`; a Google Docs/Sheets/Slides, Notion, Confluence or SharePoint/OneDrive
 * document; anything else (text that is not an http(s) URL included) is a link.
 */
export function inferReferenceKind(raw: string): MilestoneReferenceKind {
  // The document hosts, as data: each matches itself and its subdomains, and, where a
  // host serves more than documents, only on its document paths.
  const DOCUMENT_HOSTS: ReadonlyArray<{ host: string; path?: RegExp }> = [
    { host: 'docs.google.com', path: /^\/(document|spreadsheets|presentation)\// }, // Docs, Sheets, Slides
    { host: 'notion.so' },
    { host: 'notion.site' },
    { host: 'atlassian.net', path: /^\/wiki\// }, // Confluence Cloud
    { host: 'sharepoint.com' },
    { host: 'onedrive.live.com' },
    { host: '1drv.ms' }, // OneDrive short links
  ];
  const url = parseHttpUrl(raw);
  if (!url) return 'link';
  const on = (host: string) => url.hostname === host || url.hostname.endsWith(`.${host}`);
  if (on('claude.ai') && /\/artifacts?(\/|$)/.test(url.pathname)) return 'claude_artifact';
  if (/\.md$/i.test(url.pathname)) return 'markdown_file';
  if (DOCUMENT_HOSTS.some((d) => on(d.host) && (!d.path || d.path.test(url.pathname)))) return 'document';
  return 'link';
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

/** One line: whitespace and control characters fold to single spaces. */
const oneLine = (text: string) => text.replace(/[\s\u0000-\u001F\u007F]+/g, ' ').trim();

/**
 * A readable label for a pasted link: its last path segment, decoded and without its
 * extension, or its host when the path is empty. Text that is not an http(s) URL is
 * its own label. Never longer than a label may be.
 */
export function deriveReferenceLabel(raw: string): string {
  const cap = (text: string) => text.slice(0, MILESTONE_REFERENCE_LIMITS.label);
  const url = parseHttpUrl(raw);
  if (!url) return cap(oneLine(raw));
  const segments = url.pathname.split('/').filter((s) => s.length > 0);
  const last = segments[segments.length - 1];
  const name = last ? oneLine(withoutExtension(decoded(last))) : '';
  return cap(name || url.hostname);
}
