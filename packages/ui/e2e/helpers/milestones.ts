// spec-590 t-18 — milestone seed / read helpers for the e2e journeys (journey A: from
// switching Milestones on to an In progress milestone; journey B: the ranked
// Milestones page and a Memex with Milestones off).
//
// Thin HTTP clients of the env-gated /api/__test__ surface (std-28 cl-5), in the same
// shape as seed.ts and retained.ts. Every write lands on the milestone service or the
// tag service on the server, so a seeded milestone is validated, attributed, recorded
// in its history and emitted on the bus exactly as a real one is. No SQL here.
//
// Seeded content is made up (std-31). Emails a helper mints are per-test unique
// (pass the fixture's `resources.uniq`), so parallel workers never collide (std-37).

// spec-591: the stage keys come from the one shared stage list (std-50).
import type { MilestoneStage } from "@memex/shared";

const API_URL =
  process.env.E2E_API_URL ??
  `http://localhost:${process.env.E2E_SERVER_PORT ?? 8090}`;

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_URL}/api/__test__${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`__test__ ${method} ${path} failed (${res.status}): ${text}`);
  }
  return (await res.json()) as T;
}

// ── People ──────────────────────────────────────────────────────────────────

/** Made-up display names for seeded owners and assignees (std-31). */
export const MILESTONE_PEOPLE_NAMES = ["Avery Lantern", "Rowan Quill", "Sage Harbor"] as const;

export interface MilestonePerson {
  userId: string;
  email: string;
  name: string;
}

/**
 * Create a user with a made-up name and add them to the org as an active member, so
 * they can own or be assigned a milestone (both must be org members). `uniq` is the
 * fixture's per-test suffix; the email is `<label>-<uniq>@example.com`.
 */
export async function seedMilestonePerson(opts: {
  orgId: string;
  uniq: string;
  label: string;
  name: string;
}): Promise<MilestonePerson> {
  const email = `${opts.label}-${opts.uniq}@example.com`.toLowerCase();
  await call("POST", "/ensure-user", { email });
  await call("POST", "/user-name", { email, name: opts.name });
  const { userId } = await call<{ userId: string }>("POST", "/org-add-member", {
    orgId: opts.orgId,
    email,
  });
  return { userId, email, name: opts.name };
}

// ── The switch ──────────────────────────────────────────────────────────────

/** The settings check the switch ran (t-10's MilestoneSettingsCheck, as the wire carries it). */
export interface MilestoneSettingsCheckView {
  kind: "group_change" | "switch_on" | "switch_off";
  ok: boolean;
  /** "Ready" or "Update these first" for the switch. */
  summary: string;
  group: string;
  renames: { tags: number; specs: number };
  clashes: Array<{ kind: "name_taken" | "two_tags"; message: string; specCount: number }>;
  clashCount: number;
}

/**
 * Switch Milestones on or off for a seeded Memex (default off on every Memex), through
 * the settings service. Switching on runs the clash check: a Memex where a Spec carries
 * two tags from the group is refused (409, the check in the body), and this throws.
 */
export async function setMilestonesEnabled(
  memexId: string,
  enabled: boolean,
  opts: { actorEmail?: string } = {},
): Promise<{ milestonesEnabled: boolean; check: MilestoneSettingsCheckView }> {
  return call("POST", "/set-milestones-enabled", { memexId, enabled, ...opts });
}

// ── Seeding milestones ──────────────────────────────────────────────────────

export type MilestoneTagChoice =
  | { kind: "new"; value: string }
  | { kind: "existing"; tagId: string };

export interface MilestoneReferenceInput {
  kind: "claude_artifact" | "markdown_file" | "document" | "link";
  label: string;
  /** http(s) only. */
  url: string;
  note?: string;
}

export interface SeedMilestoneInput {
  memexId: string;
  title: string;
  /** The tag the milestone binds: a new value in the milestone group, or an existing tag. */
  tag: MilestoneTagChoice;
  /** Who the writes are attributed to; default dev@memex.ai. */
  actorEmail?: string;
  /** Default: the seeding user. Must be an org member. */
  ownerEmail?: string;
  assigneeEmails?: string[];
  /** `YYYY-MM-DD` (GMT). Required to start. */
  targetDate?: string;
  /** One need section; title defaults to "Problem space", sectionType to "problem". */
  needSection?: { title?: string; content: string; sectionType?: string };
  references?: MilestoneReferenceInput[];
  /** Milestone AC statements, added in order (ac-1, ac-2, …). */
  acs?: string[];
  /** Specs to tag into the milestone (by doc id), in order, through the tag service. */
  specDocIds?: string[];
  /** Start it after everything else (needs a Spec and a target). */
  start?: boolean;
}

export interface SeededMilestone {
  milestoneId: string;
  /** `ms-N`. */
  handle: string;
  /** Canonical ref, `<ns>/<mx>/milestones/ms-N`. The page is `tenantPath(ns, mx, "/milestones/ms-N")`. */
  ref: string;
  tag: { id: string; scope: string; value: string; label: string };
  sectionId: string | null;
  acs: Array<{ id: string; seq: number; handle: string; ref: string }>;
  /** The milestone's Specs in board order. */
  specHandles: string[];
  started: boolean;
  /** A join whose board placement failed (empty when every join was placed). */
  placementWarnings: string[];
}

/**
 * Seed one milestone: create (owner, assignees, target, bound tag), then the need
 * section, references, ACs, Specs and optionally Start. A new milestone ranks last, so
 * seeding several in sequence gives them that rank order.
 */
export async function seedMilestone(input: SeedMilestoneInput): Promise<SeededMilestone> {
  return call<SeededMilestone>("POST", "/seed-milestone", input);
}

/**
 * Tag Specs into an existing milestone with its bound tag. `reason` is recorded on
 * the spec_joined (and any spec_left) history rows.
 */
export async function tagSpecsIntoMilestone(opts: {
  memexId: string;
  handle: string;
  specDocIds: string[];
  reason?: string;
  actorEmail?: string;
}): Promise<{ tag: string; specHandles: string[]; placementWarnings: string[] }> {
  return call("POST", "/tag-specs-into-milestone", opts);
}

export interface MilestoneOriginalPlan {
  targetDate: string;
  specs: Array<{ id: string; handle: string }>;
  acs: Array<{ id: string; statement: string }>;
}

/** Start a milestone (needs a Spec and a target date). */
export async function startMilestone(opts: {
  memexId: string;
  handle: string;
  actorEmail?: string;
}): Promise<{ handle: string; startedAt: string; originalPlan: MilestoneOriginalPlan }> {
  return call("POST", "/start-milestone", opts);
}

/**
 * Set the rank order: `order[0]` to the top, each next one directly after the one
 * before. Milestones not named stay below, in their order. Returns the whole list.
 */
export async function rankMilestones(opts: {
  memexId: string;
  order: string[];
  actorEmail?: string;
}): Promise<Array<{ handle: string; position: number }>> {
  const { order } = await call<{ order: Array<{ handle: string; position: number }> }>(
    "POST",
    "/rank-milestones",
    opts,
  );
  return order;
}

/** Re-order a milestone's not-Done Specs; `specHandles` must be exactly that list. */
export async function reorderMilestoneSpecs(opts: {
  memexId: string;
  handle: string;
  specHandles: string[];
  actorEmail?: string;
}): Promise<{ order: string[]; moved: string[] }> {
  return call("POST", "/reorder-milestone-specs", opts);
}

// ── Reading back ────────────────────────────────────────────────────────────

export interface MilestonePersonView {
  userId: string;
  name: string | null;
}

export interface MilestoneListEntry {
  id: string;
  handle: string;
  title: string;
  /** 1-based rank. */
  position: number;
  stage: MilestoneStage;
  targetDate: string | null;
  targetLabel: string;
  owner: MilestonePersonView | null;
  assignees: MilestonePersonView[];
  tag: { id: string; scope: string | null; value: string };
  statusText: string;
}

export interface MilestoneView extends Omit<MilestoneListEntry, "position"> {
  ref: string;
  sections: Array<{ id: string; title: string | null; content: string; sectionType: string }>;
  references: MilestoneReferenceInput[];
  acs: Array<{ id: string; seq: number; handle: string; statement: string }>;
  /** Board order. */
  specs: Array<{ id: string; handle: string; title: string; phase: string; boardKey: string }>;
  originalPlan: (MilestoneOriginalPlan & { recordedAt: string; text: string }) | null;
  planWarning: { count: number; text: string } | null;
  startBlockers: string[];
}

/** One milestone, read back through the milestone service (null if absent). */
export async function getMilestone(memexId: string, handle: string): Promise<MilestoneView | null> {
  const res = await fetch(
    `${API_URL}/api/__test__/milestone?memexId=${encodeURIComponent(memexId)}&handle=${encodeURIComponent(handle)}`,
  );
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`__test__ GET /milestone failed (${res.status}): ${await res.text()}`);
  return ((await res.json()) as { milestone: MilestoneView }).milestone;
}

/** A Memex's live milestones in rank order. */
export async function listMilestones(memexId: string): Promise<MilestoneListEntry[]> {
  const { milestones } = await call<{ milestones: MilestoneListEntry[] }>(
    "GET",
    `/milestones?memexId=${encodeURIComponent(memexId)}`,
  );
  return milestones;
}
