// spec-660: a document's assets — links, diagrams and stored images an agent attached.
// Read-only: the page shows them; agents attach them over MCP (dec-4).
import { fetchWithRetry } from './http';
import { tBase } from './internal';

export interface Asset {
  id: string;
  handle: string;
  seq: number;
  kind: 'link' | 'diagram' | 'image';
  status: 'pending' | 'ready' | 'missing' | 'removed';
  title: string;
  purpose: string | null;
  /** `s-N`, when the asset belongs to a section. */
  section: string | null;
  sectionId: string | null;
  url: string | null;
  /** A short label for a link's host ("Figma", "GitHub"). */
  host: string | null;
  mayNeedSignIn: boolean;
  /** A diagram's source. */
  text: string | null;
  contentType: string | null;
  size: number | null;
  /** A short-lived signed URL for a ready image; read the list again when it expires. */
  readUrl: string | null;
  at: string;
  actorName: string | null;
  channel: string;
}

export async function fetchAssets(docId: string): Promise<Asset[]> {
  const res = await fetchWithRetry(`${tBase()}/assets/doc/${docId}`);
  if (!res.ok) throw new Error(`Failed to fetch assets: ${res.status}`);
  return res.json();
}
