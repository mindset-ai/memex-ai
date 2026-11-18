// spec-585 QA 2026-11-18: the scaffold assistant's grounding, as a read it calls.
//
// The legacy engine injected the whole scaffold into the assistant's system prompt on
// every turn (buildScaffoldContext): the structure, the composed base prose, and the
// org's LIVE additions with their ids. The Mindset assistant got none of it, so it
// explained "what an agent reads" from general knowledge and could not name an existing
// addition to edit, disable or delete. The grounding is ~52k characters, five times the
// situational-awareness cap, so it travels as the `read_scaffold` page tool instead:
// the outline plus the org's additions by default, one section in full on request.
//
// Read FRESH (uncached), as the legacy context did: the assistant must see an addition
// the admin saved a moment ago, and the cache's bus invalidation is asynchronous.
import { BASE_SCAFFOLD, toScaffoldGrounding } from "@memex/shared";
import {
  filterOrgBlocksForMemex,
  listScaffoldAdditions,
  resolveScaffoldOwner,
} from "../services/scaffold-additions.js";

const SECTION_BREAK = /^(?=### )/m;

/** The scaffold grounding for a Memex, split into its top-level sections. The first
 *  entry is the overview (the target grammar and composition rules). */
async function scaffoldSections(memexId: string): Promise<string[]> {
  const owner = await resolveScaffoldOwner(memexId);
  const orgBlocks = owner ? filterOrgBlocksForMemex(await listScaffoldAdditions(owner), memexId) : [];
  return toScaffoldGrounding(BASE_SCAFFOLD, orgBlocks)
    .split(SECTION_BREAK)
    .map((s) => s.trim())
    .filter(Boolean);
}

const title = (section: string) => section.split("\n", 1)[0].replace(/^#+\s*/, "");

/**
 * With no `section`: the overview, the list of sections, and the org's current additions
 * (with the ids edit / disable / delete take). With one: every section whose title
 * contains it (case-insensitive), in full — e.g. "build", "tool", "gate", "buttons".
 */
export async function readScaffold(memexId: string, section?: string): Promise<string> {
  const [overview, ...rest] = await scaffoldSections(memexId);
  const want = section?.trim().toLowerCase();
  if (want) {
    const hits = rest.filter((s) => title(s).toLowerCase().includes(want));
    if (hits.length > 0) return hits.join("\n\n");
    return `No scaffold section matches "${section}". Sections: ${rest.map(title).join("; ")}.`;
  }
  const additions = rest.find((s) => /org's current additions/i.test(title(s)));
  return [
    overview,
    `### Sections — call read_scaffold({ section }) for one in full\n${rest.map((s) => `- ${title(s)}`).join("\n")}`,
    additions ?? "### Your org's current additions\nnone.",
  ].join("\n\n");
}
