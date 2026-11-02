// spec-608 t-8 (dec-4) — editing one section of a milestone's need from the page.
//
// A need section is an ordinary doc_section, so its edit goes through the GENERIC section
// write (POST /docs/sections/:sectionId, the REST mirror of the MCP `section` update),
// not a milestone route. That service runs spec-608 t-4's milestone hook: in Plan it
// records nothing; In progress and at Sign off it records a need_edited history event
// that needs a reason; on a Done or archived milestone it refuses (MILESTONE_DONE_CODE /
// MILESTONE_ARCHIVED_CODE, carried on the ApiError). The page never decides whether a
// reason is needed: it sends the same write at every stage.
//
// Single-shot (fetchOnce), as the sign-off writes in ./milestones are: a retry after a
// 502/503 the server had in fact committed would record the edit twice. A failure
// surfaces in the editor and the person saves again.

import type { DocSection } from './types';
import { fetchJson } from './fetchJson';
import { fetchOnce } from './http';
import { tBase } from './internal';

/** Replace one need section's content. Rejects with the server's refusal as an ApiError. */
export function updateMilestoneNeedSection(sectionId: string, content: string): Promise<DocSection> {
  return fetchJson<DocSection>(fetchOnce, `${tBase()}/docs/sections/${encodeURIComponent(sectionId)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content }),
  });
}
