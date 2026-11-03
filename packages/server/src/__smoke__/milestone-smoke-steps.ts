// spec-591 t-15 — the pure half of the milestone sign-off smoke (std-17): how it finds the
// seeded smoke milestone in a response, and what each reply must look like. Kept apart
// from milestones.spec-591.smoke.test.ts so an offline test
// (mcp/milestone-smoke-steps.spec-591.integration.test.ts) can replay the steps against the
// real MCP rendering without a live host. It imports nothing that reaches db/connection
// (smoke-import-safety).
//
// The texts these read are rendered by agent/handlers/milestone-reads.ts (list and get)
// and agent/handlers/milestones.ts (`milestone ac`). A wording change there that breaks a
// pattern here goes red in the unit test first, not at the deploy tail (std-17 cl-56).

import { splitToolResult } from "../mcp/footer-delimiter.js";

/**
 * The milestone the smoke reads and writes (left in Plan, one AC, one member Spec), and
 * the Done milestone its Done list names. Both are provisioned in the smoke Memex by
 * seed-smoke.ts (db/seed-smoke-milestones.ts), idempotent by these titles, and found by
 * title, never by handle, so a reseed after a reset needs no change here.
 */
export const SMOKE_MILESTONE_TITLE = "Smoke milestone (spec-591)";
export const SMOKE_DONE_MILESTONE_TITLE = "Smoke Done milestone (spec-591)";
/**
 * spec-592 t-12: the Started (In progress) milestone the pause / unpause round trip and the
 * burn-up read run on (a burn-up exists only once a milestone has started). Provisioned
 * by the same seed, found by title the same way, and left unpaused by the smoke.
 */
export const SMOKE_STARTED_MILESTONE_TITLE = "Smoke started milestone (spec-592)";

/** Why the smoke skips: the fixture is not provisioned in the target environment. */
export const SMOKE_MILESTONE_SKIP =
  "skips loudly: run seed-smoke.ts to provision the milestone fixture " +
  `(Milestones on in the smoke Memex, "${SMOKE_MILESTONE_TITLE}" and "${SMOKE_DONE_MILESTONE_TITLE}")`;

/**
 * Whether the fixture is present, from the default milestone list's reply: Milestones is
 * on (the list was not refused) and the live smoke milestone is listed. Anything short of
 * that reads as absent, and the smoke skips loudly; once present, every check is strict.
 */
export function fixturePresent(listRefused: boolean, listText: string): boolean {
  return !listRefused && findMilestoneRef(listText, SMOKE_MILESTONE_TITLE) !== null;
}

const REF = String.raw`[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*`;

/** The milestone ref of the list line whose title is exactly `title`, or null. */
export function findMilestoneRef(listText: string, title: string): string | null {
  for (const line of listText.split("\n")) {
    const m = new RegExp(String.raw`^\d+\. ref: (${REF}\/milestones\/ms-\d+) "(.*?)" · `).exec(line);
    if (m && m[2] === title) return m[1];
  }
  return null;
}

/** The first milestone AC ref `get` lists under "Milestone ACs", or null. */
export function firstAcRef(getText: string, milestoneRef: string): string | null {
  const escaped = milestoneRef.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  const m = new RegExp(String.raw`^- ref: (${escaped}\/acs\/ac-\d+) \[`, "m").exec(getText);
  return m ? m[1] : null;
}

/** The first member Spec ref `get` lists under "Specs in order of work", or null. */
export function firstMemberSpecRef(getText: string): string | null {
  const start = getText.indexOf("\nSpecs in order of work (");
  if (start < 0) return null;
  const end = getText.indexOf("\nMilestone ACs (", start);
  const block = getText.slice(start, end < 0 ? undefined : end);
  const m = new RegExp(String.raw`^- ref: (${REF}\/specs\/spec-\d+) \[`, "m").exec(block);
  return m ? m[1] : null;
}

/** Non-Done stage labels as a list line renders them (` · <stage> · `). */
const NOT_DONE_STAGE = / · (Plan|In progress|Sign off) · /;

/**
 * What is wrong with a `list({ of: 'milestones', stage: 'done' })` reply, or [] when
 * nothing is: it opens with the Done heading (or says there are none), and no line is a
 * milestone that is not Done.
 */
export function doneListProblems(text: string): string[] {
  const lines = text.split("\n");
  const problems: string[] = [];
  const head = lines[0] ?? "";
  if (!/^Done milestones \(\d+\), newest first:$/.test(head) && head !== "No Done milestones in this Memex.") {
    problems.push(`unexpected first line: ${JSON.stringify(head)}`);
  }
  const stray = lines.filter((l) => /^\d+\. ref: /.test(l) && NOT_DONE_STAGE.test(l));
  if (stray.length > 0) problems.push(`lists milestones that are not Done: ${stray.join(" | ")}`);
  return problems;
}

/**
 * What is wrong with the reply to `milestone ac` with `covers: [specRef]` on `acRef`, or
 * []: it names the AC, says the set was set or was already exactly that, and lists the
 * one covering Spec. Re-sending the same set is the steady state, so "unchanged" is the
 * usual reply after the first run.
 */
export function coversReplyProblems(text: string, acRef: string, specRef: string): string[] {
  const problems: string[] = [];
  const head = text.split("\n")[0] ?? "";
  const set = head.startsWith(`ref: ${acRef} covering Specs set (1): `);
  const unchanged = head === `ref: ${acRef} covering Specs unchanged (1): already exactly these Specs.`;
  if (!set && !unchanged) problems.push(`unexpected first line: ${JSON.stringify(head)}`);
  if (!text.split("\n").some((l) => l.startsWith(`- ref: ${specRef} "`))) {
    problems.push(`the resulting set does not list ${specRef}`);
  }
  return problems;
}

// ── spec-592 t-12: pause, unpause and the burn-up on the started milestone ─────

/** Why the spec-592 smoke skips: the started milestone is not provisioned in the target environment. */
export const SMOKE_STARTED_SKIP =
  `skips loudly: run seed-smoke.ts to provision "${SMOKE_STARTED_MILESTONE_TITLE}" (Started) in the smoke Memex`;

/** The reason the smoke pauses and unpauses with: plain text, the same every run. */
export const SMOKE_PAUSE_REASON = "Post-deploy smoke (spec-592): pause and unpause round trip";

const firstLine = (text: string): string => text.split("\n")[0] ?? "";

/**
 * What is wrong with the reply to `milestone pause` (a reason, no `specs`) on `msRef`, or
 * []: it says the milestone is paused, or, after a run cut short, that it already was
 * (a re-pause keeps the pause's start). Rendered from MILESTONE_PAUSE_PROSE.
 */
export function pauseReplyProblems(text: string, msRef: string): string[] {
  const head = firstLine(text);
  const ok = head.startsWith(`ref: ${msRef} is paused. `) || head.startsWith(`ref: ${msRef} was already paused;`);
  return ok ? [] : [`unexpected first line: ${JSON.stringify(head)}`];
}

/**
 * What is wrong with a paused milestone's `get`, or []: the read LEADS with the pause,
 * "Paused <date> by <name>: "<reason>"" (the reason quoted on one line), and still names
 * the milestone below it.
 */
export function pausedReadProblems(text: string, msRef: string, reason: string): string[] {
  const head = firstLine(text);
  const problems: string[] = [];
  if (!head.startsWith("Paused ") || !head.endsWith(`: "${reason}"`)) {
    problems.push(`the read does not lead with the pause: ${JSON.stringify(head)}`);
  }
  if (!text.split("\n").includes(`ref: ${msRef}`)) problems.push(`the read does not name ${msRef}`);
  return problems;
}

/** What is wrong with the reply to `milestone unpause` (a reason, no `specs`) on a paused `msRef`, or []. */
export function unpauseReplyProblems(text: string, msRef: string): string[] {
  const head = firstLine(text);
  return head.startsWith(`ref: ${msRef} is no longer paused.`) ? [] : [`unexpected first line: ${JSON.stringify(head)}`];
}

/** What is wrong with an unpaused milestone's `get`, or []: it starts with `ref:` again, no pause line anywhere. */
export function unpausedReadProblems(text: string, msRef: string): string[] {
  const problems: string[] = [];
  const head = firstLine(text);
  if (head !== `ref: ${msRef}`) problems.push(`the read does not start with its ref: ${JSON.stringify(head)}`);
  if (text.split("\n").some((l) => l.startsWith("Paused "))) problems.push("the read still carries a pause line");
  return problems;
}

/**
 * What is wrong with `get({ ref: msRef, view: 'burnup' })` on an In progress milestone, or
 * []: its ref, then the header "Burn-up of ms-N · In progress · page 1 of N".
 */
export function burnupHeaderProblems(text: string, msRef: string): string[] {
  const lines = text.split("\n");
  const handle = msRef.split("/").at(-1) ?? "";
  const problems: string[] = [];
  if (lines[0] !== `ref: ${msRef}`) problems.push(`unexpected first line: ${JSON.stringify(lines[0] ?? "")}`);
  if (!new RegExp(String.raw`^Burn-up of ${handle} · In progress · page 1 of \d+$`).test(lines[1] ?? "")) {
    problems.push(`unexpected burn-up header: ${JSON.stringify(lines[1] ?? "")}`);
  }
  return problems;
}

// ── spec-593 t-7: a change after Start needs a reason, and giving one clears it ──

/** The reasons the smoke gives: the member Spec's leave, then its rejoin. Plain text, the same every run. */
export const SMOKE_LEAVE_REASON = "Post-deploy smoke (spec-593): the Spec left to prove a reason can be given";
export const SMOKE_REJOIN_REASON = "Post-deploy smoke (spec-593): the Spec put back after the reason round trip";

/** The milestone's tag as `get` names it (`Milestone ms-N "…" · <stage> · tag <tag>`), or null. */
export function milestoneTagOf(getText: string): string | null {
  const m = /^Milestone ms-\d+ ".*" · [^·]+ · tag (\S+)$/m.exec(getText);
  return m ? m[1] : null;
}

/** How many changes `get` says need a reason: its "Needs a reason (N):" block, 0 without one. */
export function pendingCountOf(getText: string): number {
  const m = /^Needs a reason \((\d+)\):$/m.exec(getText);
  return m ? Number(m[1]) : 0;
}

/**
 * What is wrong with `get` while exactly one change needs a reason, or []: the block says
 * "Needs a reason (1):" and lists `specRef` with what happened ("left the milestone" /
 * "joined the milestone").
 */
export function needsReasonProblems(getText: string, specRef: string, what: string): string[] {
  const problems: string[] = [];
  if (pendingCountOf(getText) !== 1) problems.push(`expected "Needs a reason (1):", read ${pendingCountOf(getText)}`);
  if (!getText.split("\n").some((l) => l.startsWith(`- ref: ${specRef} ${what} · by `))) {
    problems.push(`the block does not list ${specRef} ${what}`);
  }
  return problems;
}

/**
 * What is wrong with the reply to `milestone(verb: 'reason', ref, spec, reason)`, or []: it
 * leads with `ref: <ms> reason given: <spec> <what> · reason: "<reason>"` and, the count
 * back to zero, ends "Nothing else on ms-N needs a reason."
 */
export function reasonReplyProblems(text: string, msRef: string, specRef: string, what: string, reason: string): string[] {
  // The reply's own last line: since spec-598 a milestone write ends with its stage's footer.
  const lines = splitToolResult(text).body.trimEnd().split("\n");
  const handle = msRef.split("/").at(-1) ?? "";
  const problems: string[] = [];
  if (!(lines[0] ?? "").startsWith(`ref: ${msRef} reason given: ${specRef} ${what} · reason: "${reason}"`)) {
    problems.push(`unexpected first line: ${JSON.stringify(lines[0] ?? "")}`);
  }
  if (lines.at(-1) !== `Nothing else on ${handle} needs a reason.`) {
    problems.push(`unexpected last line: ${JSON.stringify(lines.at(-1) ?? "")}`);
  }
  return problems;
}

// ── spec-608 t-10: an agent removes an AC in Plan; a need edit after Start needs a reason ──

/**
 * The AC the smoke adds to the Plan fixture (SMOKE_MILESTONE_TITLE) only to remove it again
 * with `milestone(verb: 'remove-ac')`, which an agent may do in Plan (dec-1). A removal is
 * final and its ac-N is never reused, so each run leaves one removed AC on the fixture (the
 * cost of proving the write path on the deployed image, as spec-593's scope rows are). The
 * removed ones are listed after the active ACs, so `firstAcRef` still names the fixture's own.
 */
export const SMOKE_REMOVABLE_AC_STATEMENT = "Post-deploy smoke (spec-608): an AC added only to be removed";

/** The need section the seed puts on the started fixture; the smoke edits it each run. */
export const SMOKE_NEED_TITLE = "Smoke need (spec-608)";

/**
 * The two texts the smoke swaps the need section between, so every run is a real edit
 * (the section's text changes) and the section never grows. The seed writes the first.
 */
export const SMOKE_NEED_TEXTS = [
  "The post-deploy smoke edits this section to prove a need edit after Start asks for a reason.",
  "The post-deploy smoke edited this section to prove a need edit after Start asks for a reason.",
] as const;

/** The reason the smoke gives the need edit: plain text, the same every run. */
export const SMOKE_NEED_REASON = "Post-deploy smoke (spec-608): the need edit is answered by its section";

/** Why the spec-608 need smoke skips: the started fixture has no need section yet. */
export const SMOKE_NEED_SKIP =
  `skips loudly: run seed-smoke.ts to provision the need section "${SMOKE_NEED_TITLE}" on "${SMOKE_STARTED_MILESTONE_TITLE}"`;

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** The AC ref a `milestone(verb: 'ac')` add reply leads with (`ref: <ac> added [active] "…"`), or null. */
export function addedAcRef(text: string, milestoneRef: string, statement: string): string | null {
  const m = new RegExp(String.raw`^ref: (${escapeRe(milestoneRef)}\/acs\/ac-\d+) added \[active\] "(.*)"$`).exec(firstLine(text));
  return m && m[2] === statement ? m[1] : null;
}

/**
 * What is wrong with the reply to `milestone(verb: 'remove-ac')` on `acRef` in Plan (no
 * reason), or []: it leads with `ref: <ac> removed "<statement>".` and says the AC no
 * longer counts toward Done.
 */
export function removeAcReplyProblems(text: string, acRef: string, statement: string): string[] {
  const problems: string[] = [];
  const head = firstLine(text);
  if (head !== `ref: ${acRef} removed "${statement}".`) problems.push(`unexpected first line: ${JSON.stringify(head)}`);
  if (!text.includes("It no longer counts toward Done.")) problems.push("the reply does not say the AC no longer counts toward Done");
  return problems;
}

/** The count in `get`'s "Removed milestone ACs (n), …" header; 0 when the read has none. */
export function removedAcCountOf(getText: string): number {
  const m = /^Removed milestone ACs \((\d+)\), not counted/m.exec(getText);
  return m ? Number(m[1]) : 0;
}

/**
 * What is wrong with `get` on the milestone after `acRef` was removed, or []: the removed
 * count rose by one from the read before, and `acRef` is no longer an active AC. It never
 * looks for the AC's own line: the read names only the newest removals, and removals grow
 * by one per deploy (std-39 cl-4), so a line search would depend on how many came before.
 */
export function removedAcProblems(beforeText: string, afterText: string, acRef: string): string[] {
  const problems: string[] = [];
  const before = removedAcCountOf(beforeText);
  const after = removedAcCountOf(afterText);
  if (after !== before + 1) problems.push(`the removed count went ${before} → ${after}, not up by one`);
  if (afterText.split("\n").some((l) => l.startsWith(`- ref: ${acRef} [active]`))) problems.push(`${acRef} is still listed as active`);
  return problems;
}

/** The need section `title` as `get` lists it under "Need (n sections):": its ref and text, or null. */
export function needSectionOf(getText: string, title: string): { ref: string; content: string } | null {
  const lines = getText.split("\n");
  const at = lines.findIndex((l) => new RegExp(String.raw`^- ref: ${REF}\/milestones\/ms-\d+\/sections\/s-\d+ ${escapeRe(title)}$`).test(l));
  if (at < 0) return null;
  const ref = /^- ref: (\S+) /.exec(lines[at])![1];
  return { ref, content: lines[at + 1] ?? "" };
}

/** The other of the two smoke texts: the one the section does not hold now. */
export function nextNeedText(current: string): string {
  return current === SMOKE_NEED_TEXTS[0] ? SMOKE_NEED_TEXTS[1] : SMOKE_NEED_TEXTS[0];
}

/**
 * What is wrong with `get` while the need edit is the one change needing a reason, or []:
 * "Needs a reason (1):" lists `need section "<title>" was edited` with the section's ref.
 */
export function needEditPendingProblems(getText: string, sectionRef: string, title: string): string[] {
  const problems: string[] = [];
  if (pendingCountOf(getText) !== 1) problems.push(`expected "Needs a reason (1):", read ${pendingCountOf(getText)}`);
  const line = getText.split("\n").find((l) => l.startsWith(`- need section "${title}" was edited · by `));
  if (!line) problems.push(`the block does not list need section "${title}" as edited`);
  else if (!line.endsWith(` · ref: ${sectionRef}`)) problems.push(`the line does not name ${sectionRef}: ${JSON.stringify(line)}`);
  return problems;
}

/**
 * What is wrong with the reply to `milestone(verb: 'reason', ref, section, reason)` on the
 * need edit, or []: it leads with `ref: <ms> reason given: need section "<title>" was
 * edited (ref: <section>) · reason: "<reason>"` and ends "Nothing else on ms-N needs a reason."
 */
export function needReasonReplyProblems(
  text: string,
  msRef: string,
  sectionRef: string,
  title: string,
  reason: string,
): string[] {
  const lines = splitToolResult(text).body.trimEnd().split("\n");
  const handle = msRef.split("/").at(-1) ?? "";
  const problems: string[] = [];
  const head = `ref: ${msRef} reason given: need section "${title}" was edited (ref: ${sectionRef}) · reason: "${reason}"`;
  if (!(lines[0] ?? "").startsWith(head)) problems.push(`unexpected first line: ${JSON.stringify(lines[0] ?? "")}`);
  if (lines.at(-1) !== `Nothing else on ${handle} needs a reason.`) {
    problems.push(`unexpected last line: ${JSON.stringify(lines.at(-1) ?? "")}`);
  }
  return problems;
}

// ── spec-599 t-6: archive and restore a milestone with its tag; archive and restore a tag ──

/**
 * The milestone the spec-599 smoke archives and restores each run (Plan, no Specs), and the
 * tag it archives and restores on its own (a flat label no milestone holds, carried by no
 * Spec). Both are provisioned by seed-smoke.ts, idempotent by title / name, and the seed
 * restores either one a cut-short run left archived. Each run adds history to the fixture
 * (archived, restored, a rank change), the cost of proving the path on the deployed image as
 * spec-593's scope rows are, and leaves it live, ranked last.
 */
export const SMOKE_ARCHIVE_MILESTONE_TITLE = "Smoke archive milestone (spec-599)";
export const SMOKE_ARCHIVE_TAG = "smoke-599-tag";

/** The reasons the smoke archives and restores with: plain text, the same every run. */
export const SMOKE_ARCHIVE_REASON = "Post-deploy smoke (spec-599): archived to prove the round trip";
export const SMOKE_RESTORE_REASON = "Post-deploy smoke (spec-599): restored after the round trip";

/** Why the spec-599 smoke skips: the archive fixture is not provisioned in the target environment. */
export const SMOKE_ARCHIVE_SKIP =
  `skips loudly: run seed-smoke.ts to provision "${SMOKE_ARCHIVE_MILESTONE_TITLE}" and the tag "${SMOKE_ARCHIVE_TAG}" in the smoke Memex`;

/** What is wrong with the archive reply (`ref: <ms> archived, its tag with it. …`), or []. */
export function archiveReplyProblems(text: string, msRef: string): string[] {
  const head = firstLine(text);
  const problems: string[] = [];
  if (!head.startsWith(`ref: ${msRef} archived, its tag with it. `)) problems.push(`unexpected first line: ${JSON.stringify(head)}`);
  if (!text.includes("list({ of: 'milestones', archived: true })")) problems.push("the reply does not say where archived milestones are found");
  return problems;
}

/**
 * What is wrong with `list({ of: 'milestones', archived: true })` while `msRef` is archived, or
 * []: a line names it with its title and ends with its archive line, the reason quoted.
 */
export function archivedListProblems(text: string, msRef: string, title: string, reason: string): string[] {
  const line = text.split("\n").find((l) => l.startsWith(`- ref: ${msRef} "${title}" · `));
  if (!line) return [`the archived list does not name ${msRef}`];
  return / · Archived [^·]+$/.test(line) && line.endsWith(`: "${reason}"`) ? [] : [`no archive line with the reason: ${JSON.stringify(line)}`];
}

/**
 * What is wrong with `get` on the archived `msRef`, or []: it OPENS with the archive line
 * ("Archived <date> by <name>: "<reason>""), then says it is read-only and how to restore it.
 */
export function archivedReadProblems(text: string, msRef: string, reason: string): string[] {
  const [first = "", second = ""] = text.split("\n");
  const problems: string[] = [];
  if (!first.startsWith("Archived ") || !first.endsWith(`: "${reason}"`)) {
    problems.push(`the read does not open with the archive line: ${JSON.stringify(first)}`);
  }
  if (!second.startsWith(`Read-only while archived: every write on it is refused. Restore it with milestone(verb: 'restore', ref: "${msRef}"`)) {
    problems.push(`the second line does not say how to restore it: ${JSON.stringify(second)}`);
  }
  return problems;
}

/** What is wrong with a write's refusal on the archived `msRef`, or [] (dec-6, s-2). */
export function archivedRefusalProblems(text: string, msRef: string): string[] {
  const handle = msRef.split("/").at(-1) ?? "";
  return text.includes(`${handle} is archived. Restore it to change it.`) ? [] : [`not the archived refusal: ${JSON.stringify(firstLine(text))}`];
}

/** What is wrong with the restore reply (`ref: <ms> restored in <stage>, at #N, the bottom of the ranking, with its tag.`), or []. */
export function restoreReplyProblems(text: string, msRef: string, stage: string): string[] {
  const head = firstLine(text);
  const shape = new RegExp(String.raw`^ref: ${escapeRe(msRef)} restored in ${escapeRe(stage)}, at #\d+, the bottom of the ranking, with its tag\.$`);
  return shape.test(head) ? [] : [`unexpected first line: ${JSON.stringify(head)}`];
}

/** What is wrong with the tag tool's archive reply (or, after a run cut short, "already archived"), or []. */
export function tagArchiveReplyProblems(text: string, label: string): string[] {
  const head = firstLine(text);
  const ok = head.startsWith(`Archived tag ${label}. The Specs that carry it keep it;`) || head.startsWith(`Tag ${label} is already archived.`);
  return ok ? [] : [`unexpected first line: ${JSON.stringify(head)}`];
}

/** What is wrong with the tag tool's restore reply, or []. */
export function tagRestoreReplyProblems(text: string, label: string): string[] {
  const head = firstLine(text);
  return head === `Restored tag ${label}. It is offered in pickers and board filters again.` ? [] : [`unexpected first line: ${JSON.stringify(head)}`];
}
