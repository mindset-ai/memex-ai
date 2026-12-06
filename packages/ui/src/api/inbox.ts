// spec-648 dec-2 — the Inbox nav badge's read: GET /api/<ns>/<mx>/inbox/count
// (routes/inbox.ts). Two count aggregates on the server, never a row.
import { fetchJson as fetchJsonRaw } from './fetchJson';
import { fetchWithRetry } from './http';
import { tBase } from './internal';

/** The caller's open items: drift assigned to them, issues on Specs assigned to them. */
export interface InboxCount {
  drift: number;
  issues: number;
  total: number;
  /** spec-669 dec-8: every open drift item in the Memex (the Everyone view's count). */
  driftOpen: number;
}

export async function fetchInboxCount(): Promise<InboxCount> {
  return fetchJsonRaw<InboxCount>(fetchWithRetry, `${tBase()}/inbox/count`);
}
