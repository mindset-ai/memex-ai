// spec-590 t-14 — the one read that tells the web app whether Milestones is on.
//
// The shell needs the Memex's two Milestones settings (the switch and the tag group)
// for every member, not only org admins: the sidebar shows Milestones to everyone when
// it is on (Design & UX § Memex settings). The session's memberships do not carry them,
// so this reads the path-resolved GET /api/<ns>/<mx>/memexes, which is member-readable
// (anonymous-friendly on a public Memex, std-7 404 otherwise) and already returns both
// fields (t-10's memexBody: "the settings page and the sidebar read them from the same
// GET"). One request per tenant, made by MilestonesSwitchProvider.
//
// Lives in api/, never under hooks/: the spec-582 vocabulary guard bans the bare word
// for delivery milestones there.

import { BASE_URL, fetchWithRetry } from './http';
import { fetchJson } from './fetchJson';

/** The Memex's Milestones settings, as the sidebar and the settings section read them. */
export interface MilestonesSwitchSettings {
  memexId: string;
  milestonesEnabled: boolean;
  milestoneTagGroup: string;
}

interface MemexBody {
  memex: { id: string; milestonesEnabled: boolean; milestoneTagGroup: string };
}

/** Read the switch and tag group for the Memex at /<namespace>/<memexSlug>. */
export async function fetchMilestonesSwitch(
  namespace: string,
  memexSlug: string,
): Promise<MilestonesSwitchSettings> {
  const url = `${BASE_URL}/${encodeURIComponent(namespace)}/${encodeURIComponent(memexSlug)}/memexes`;
  const body = await fetchJson<MemexBody>(fetchWithRetry, url, { method: 'GET' });
  return {
    memexId: body.memex.id,
    // Strictly true: anything else reads as off, so no Milestones surface shows that
    // the server has not said exists.
    milestonesEnabled: body.memex.milestonesEnabled === true,
    milestoneTagGroup: body.memex.milestoneTagGroup,
  };
}
