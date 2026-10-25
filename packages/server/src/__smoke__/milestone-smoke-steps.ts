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
