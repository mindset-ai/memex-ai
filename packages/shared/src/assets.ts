// spec-660 — assets on a document: the one vocabulary the server, the MCP surface and the
// Spec page share. An asset is a thing connected to a document that is not its prose:
//   - link:    an https URL, labelled by its host, never fetched by the server;
//   - diagram: Mermaid or SVG source passed as text, stored and rendered;
//   - image:   a stored png / jpeg / webp / gif / svg whose bytes arrive through a signed
//              upload URL (never through a tool argument).
// The kind is inferred from what the caller passes; the caller never names it.

export const ASSET_KINDS = ['link', 'diagram', 'image'] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

/** pending: an image whose upload has not been seen yet. ready: readable.
 *  missing: an image whose upload never arrived within ASSET_PENDING_TTL_MS.
 *  removed: detached (a soft remove — attaching the same ref restores it). */
export const ASSET_STATUSES = ['pending', 'ready', 'missing', 'removed'] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];

export const ASSET_DIAGRAM_TYPES = ['text/vnd.mermaid', 'image/svg+xml'] as const;
export const ASSET_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml'] as const;

/** Diagram source, in bytes of UTF-8. */
export const ASSET_DIAGRAM_MAX_BYTES = 64 * 1024;
/** One stored image. */
export const ASSET_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const ASSET_TITLE_MAX = 200;
export const ASSET_PURPOSE_MAX = 500;
export const ASSET_URL_MAX = 2048;
/** An upload not seen within a day reads as missing. */
export const ASSET_PENDING_TTL_MS = 24 * 60 * 60 * 1000;

/** dec-2: how many image bytes one read may carry inline, and how many images. Images
 *  past either limit are still listed, with a pointer to read them one at a time. */
export const ASSET_INLINE_IMAGE_BUDGET_BYTES = 2 * 1024 * 1024;
export const ASSET_INLINE_IMAGE_MAX_COUNT = 4;
/** An image larger than this is never inlined into a whole-document read. */
export const ASSET_INLINE_IMAGE_MAX_BYTES = 1024 * 1024;

const HOST_LABELS: ReadonlyArray<readonly [RegExp, string]> = [
  [/(^|\.)figma\.com$/, 'Figma'],
  [/(^|\.)claude\.ai$/, 'Claude'],
  [/^docs\.google\.com$/, 'Google Docs'],
  [/^drive\.google\.com$/, 'Google Drive'],
  [/(^|\.)loom\.com$/, 'Loom'],
  [/(^|\.)github\.com$/, 'GitHub'],
  [/(^|\.)notion\.(so|site)$/, 'Notion'],
  [/(^|\.)linear\.app$/, 'Linear'],
  [/(^|\.)miro\.com$/, 'Miro'],
];

/** Hosts whose links usually need the viewer to sign in. */
const SIGN_IN_HOSTS: ReadonlyArray<RegExp> = [
  /(^|\.)figma\.com$/,
  /(^|\.)claude\.ai$/,
  /^docs\.google\.com$/,
  /^drive\.google\.com$/,
  /(^|\.)notion\.(so|site)$/,
  /(^|\.)linear\.app$/,
  /(^|\.)miro\.com$/,
];

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** A short label for a link's host ("Figma", "Claude", "GitHub"), else the bare host. */
export function assetHostLabel(url: string): string {
  const host = hostOf(url);
  if (!host) return 'link';
  for (const [re, label] of HOST_LABELS) if (re.test(host)) return label;
  return host.replace(/^www\./, '');
}

/** True when the link's host usually asks the viewer to sign in. */
export function assetLinkMayNeedSignIn(url: string): boolean {
  const host = hostOf(url);
  return host !== null && SIGN_IN_HOSTS.some((re) => re.test(host));
}

/** The handle of an asset: `asset-N`. */
export function assetHandle(seq: number): string {
  return `asset-${seq}`;
}
