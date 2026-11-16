// Memex service. Owns lookups, URL helpers, slug availability, and creation
// for the memexes table (the workspace container per dec-9 of doc-15).
//
// Split out of services/orgs.ts in doc-19 t-1 so org-specific concerns stay
// in orgs.ts and namespace concerns live in services/namespaces.ts.

import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { MILESTONE_SETTINGS_CLASH_CODE } from "@memex/shared";
import { db, runWithMemexId } from "../db/connection.js";
import { memexes, milestones, namespaces, tags } from "../db/schema.js";
import type { Memex } from "../db/schema.js";
import { validateSlugFormat, type SlugFormatError } from "./shared/slug.js";
import { isUniqueViolation, pgError } from "./shared/pg-error.js";
import { ConflictError, NotFoundError, ValidationError } from "../types/errors.js";
import { mutate, type ChangeKey, type Mutated, type RequestCtx } from "./mutate.js";
import { insertRedirect, isRedirectSource } from "./redirects.js";
import { formatTag, validateTagInput } from "./tags.js";
import { lockTagScopeExclusive } from "./milestones/tag-binding.js";

export async function getMemexById(id: string): Promise<Memex | undefined> {
  return db.query.memexes.findFirst({ where: eq(memexes.id, id) });
}

/**
 * Resolve the owning org UUID for a memex (memexes → namespaces → ownerOrgId).
 * Returns null for personal-namespace memexes that have no ownerOrgId.
 */
export async function getOrgIdForMemex(memexId: string): Promise<string | null> {
  const row = await db
    .select({ ownerOrgId: namespaces.ownerOrgId })
    .from(memexes)
    .innerJoin(namespaces, eq(memexes.namespaceId, namespaces.id))
    .where(eq(memexes.id, memexId))
    .limit(1);
  return row[0]?.ownerOrgId ?? null;
}

// Returns { available, reason? } for a slug-in-namespace probe. Same shape
// as services/shared/slug.ts:isSlugAvailable but scoped to one namespace —
// memex slugs are unique per namespace, not globally.
export interface MemexSlugCheckResult {
  available: boolean;
  // "redirected" (spec-479 D-4): the slug is the source of a live rename
  // redirect and must not be re-registered — see the guard below.
  reason?: SlugFormatError | "taken" | "redirected";
}

export async function isMemexSlugAvailable(
  namespaceId: string,
  slug: string,
): Promise<MemexSlugCheckResult> {
  const normalized = slug.trim().toLowerCase();
  const format = validateSlugFormat(normalized);
  if (!format.valid) {
    return { available: false, reason: format.error };
  }
  const existing = await db.query.memexes.findFirst({
    where: (m, { and, eq }) =>
      and(eq(m.namespaceId, namespaceId), eq(m.slug, normalized)),
  });
  if (existing) return { available: false, reason: "taken" };

  // spec-479 D-4 reuse-guard: a slug that a prior rename points AWAY from (the
  // old_path of a live memex_rename redirect, `<ns-slug>/<slug>`) must stay
  // unavailable, or a fresh/renamed Memex here would shadow that redirect
  // (direct-first resolution, std-10 cl-91) and mis-route old links.
  const ns = await db.query.namespaces.findFirst({
    where: eq(namespaces.id, namespaceId),
    columns: { slug: true },
  });
  if (ns && (await isRedirectSource(`${ns.slug}/${normalized}`))) {
    return { available: false, reason: "redirected" };
  }

  return { available: true };
}

// spec-111 t-5 — the Memex-level visibility toggle. `public` grants read-only
// access to everyone (incl. anonymous) via canReadMemex; `private` keeps the
// org-members-only posture. Default is `private` (schema-enforced).
export type MemexVisibility = "public" | "private";

export function isMemexVisibility(value: unknown): value is MemexVisibility {
  return value === "public" || value === "private";
}

/**
 * Flip a Memex's visibility (`public` | `private`).
 *
 * Caller authorization (owner/admin) is enforced UPSTREAM by the route's
 * adminGate — this service is the data path only. Per std-8 the write goes
 * through `mutate()` and emits a `memex`/`updated` event on the unified bus so
 * the React UI (and any other reactive surface) sees the flip immediately.
 *
 * Throws ValidationError if the memex doesn't exist. The change takes effect
 * on the very next read because the row is updated in place — no caching layer
 * sits between this write and `canReadMemex`'s load.
 */
export async function updateMemexVisibility(
  memexId: string,
  visibility: MemexVisibility,
  ctx: RequestCtx = {},
): Promise<Mutated<Memex>> {
  return mutate(
    ctx,
    { memexId, entity: "memex", action: "updated" },
    async () => {
      const [updated] = await db
        .update(memexes)
        .set({ visibility, updatedAt: new Date() })
        .where(eq(memexes.id, memexId))
        .returning();
      if (!updated) {
        throw new ValidationError(`Memex ${memexId} not found`);
      }
      return updated;
    },
  );
}

/**
 * Flip a Memex's featured-demo flag (spec-500). When true AND visibility is
 * `public`, the Memex is surfaced read-only in EVERY authenticated user's
 * switcher — the "Explore" group — via `listMemberships`' featured channel: no
 * org membership required, and no `org_memberships` row is created, so the std-4
 * write-gate is untouched. Purely a listing signal; it is NOT wired to any
 * metrics/exclusion filter (dec-8 keeps the real memex-building-itself in
 * analytics/live/usage).
 *
 * This is flipped once per environment for `mindset-prod/memex-building-itself`
 * (an operator data step; see `scripts/set-featured-demo.ts`). The service is the
 * data path only. Per std-8 the write goes through `mutate()` and emits a
 * `memex`/`updated` event so reactive surfaces see the flip immediately.
 *
 * Throws ValidationError if the memex doesn't exist.
 */
export async function setFeaturedDemo(
  memexId: string,
  isFeaturedDemo: boolean,
  ctx: RequestCtx = {},
): Promise<Mutated<Memex>> {
  return mutate(
    ctx,
    { memexId, entity: "memex", action: "updated" },
    async () => {
      const [updated] = await db
        .update(memexes)
        .set({ isFeaturedDemo, updatedAt: new Date() })
        .where(eq(memexes.id, memexId))
        .returning();
      if (!updated) {
        throw new ValidationError(`Memex ${memexId} not found`);
      }
      return updated;
    },
  );
}

/**
 * Rename a Memex's display name (`memexes.name`). Cosmetic — no URL/slug
 * impact, so no redirect and no cooldown. Caller authorization (owner/admin)
 * is enforced UPSTREAM by the route's adminGate. Per std-8 the write goes
 * through `mutate()` and emits `memex`/`updated` on the unified bus.
 */
export async function updateMemexName(
  memexId: string,
  name: string,
  ctx: RequestCtx = {},
): Promise<Mutated<Memex>> {
  const trimmed = name.trim();
  if (!trimmed) throw new ValidationError("Memex name cannot be empty");
  return mutate(
    ctx,
    { memexId, entity: "memex", action: "updated" },
    async () => {
      const [updated] = await db
        .update(memexes)
        .set({ name: trimmed, updatedAt: new Date() })
        .where(eq(memexes.id, memexId))
        .returning();
      if (!updated) {
        throw new NotFoundError(`Memex ${memexId} not found`);
      }
      return updated;
    },
  );
}

/**
 * Rename a Memex's URL slug (`memexes.slug`), preserving its namespace. The
 * slug update and the `memex_rename` redirect (`<ns>/<old>` → `<ns>/<new>`,
 * std-10 §7) commit in ONE transaction so a half-applied rename can never
 * leave old links 404ing. Availability (format + per-namespace uniqueness +
 * the D-4 reuse-guard) is checked first. No cooldown / reservation — memex
 * slugs are per-namespace, not the global pool std-3 governs (spec-479 D-4).
 *
 * Caller authorization (owner/admin) is enforced UPSTREAM by the route's
 * adminGate. Per std-8 the write goes through `mutate()` and emits
 * `memex`/`updated` on the unified bus.
 */
export async function renameMemexSlug(
  memexId: string,
  newSlug: string,
  ctx: RequestCtx = {},
): Promise<Mutated<Memex>> {
  const normalized = newSlug.trim().toLowerCase();

  const memex = await getMemexById(memexId);
  if (!memex) throw new NotFoundError(`Memex ${memexId} not found`);
  if (normalized === memex.slug) {
    throw new ValidationError(
      "New slug matches the current slug — nothing to rename",
    );
  }

  const ns = await db.query.namespaces.findFirst({
    where: eq(namespaces.id, memex.namespaceId),
    columns: { slug: true },
  });
  if (!ns) throw new NotFoundError("Namespace not found");

  const avail = await isMemexSlugAvailable(memex.namespaceId, normalized);
  if (!avail.available) {
    if (avail.reason === "taken") {
      throw new ConflictError(
        `Slug '${normalized}' is already taken in this namespace`,
      );
    }
    if (avail.reason === "redirected") {
      throw new ConflictError(
        `Slug '${normalized}' is reserved by a redirect from a prior rename`,
      );
    }
    throw new ValidationError(`Invalid slug: ${avail.reason}`);
  }

  const oldPath = `${ns.slug}/${memex.slug}`;
  const newPath = `${ns.slug}/${normalized}`;

  return mutate(
    ctx,
    { memexId, entity: "memex", action: "updated" },
    async () =>
      db.transaction(async (tx) => {
        const [updated] = await tx
          .update(memexes)
          .set({ slug: normalized, updatedAt: new Date() })
          .where(eq(memexes.id, memexId))
          .returning();
        if (!updated) {
          throw new NotFoundError(`Memex ${memexId} not found`);
        }
        // Same transaction as the slug write → the rename and its redirect
        // commit atomically; a failure here rolls back the slug change too.
        await insertRedirect(oldPath, newPath, "memex_rename", tx);
        return updated;
      }),
  );
}

export class MemexCreationError extends Error {
  constructor(
    public readonly code: "kind_not_org" | "not_a_member",
    message: string,
  ) {
    super(message);
    this.name = "MemexCreationError";
  }
}

export interface CreateMemexInput {
  namespaceId: string;
  slug: string;
  name?: string;
  callerUserId: string;
}

// Inserts a Memex inside the given namespace.
//   - Validates slug format (std-3).
//   - Throws ValidationError if the namespace doesn't exist.
//   - Throws MemexCreationError('kind_not_org') if the namespace is a user
//     namespace — sibling personal Memexes are Q4-deferred (dec-3 of doc-19).
//   - Throws MemexCreationError('not_a_member') if the caller has no active
//     org membership.
//   - Maps Postgres 23505 → ConflictError for slug collisions.
//   - Defaults `name` to titlecased slug (e.g. website-rewrite → Website-rewrite).
export async function createMemex(
  input: CreateMemexInput,
  ctx: RequestCtx = {},
): Promise<Mutated<Memex>> {
  const slug = input.slug.trim().toLowerCase();
  const format = validateSlugFormat(slug);
  if (!format.valid) {
    throw new ValidationError(`Invalid slug: ${format.error}`);
  }

  const ns = await db.query.namespaces.findFirst({
    where: eq(namespaces.id, input.namespaceId),
  });
  if (!ns) throw new ValidationError("Namespace not found");

  if (ns.kind === "user") {
    throw new MemexCreationError(
      "kind_not_org",
      "Sibling personal Memexes are not supported in v1",
    );
  }

  if (!ns.ownerOrgId) {
    throw new ValidationError("Org namespace missing ownerOrgId");
  }

  const membership = await db.query.orgMemberships.findFirst({
    where: (m, { and, eq }) =>
      and(
        eq(m.userId, input.callerUserId),
        eq(m.orgId, ns.ownerOrgId!),
        eq(m.status, "active"),
      ),
  });
  if (!membership) {
    throw new MemexCreationError(
      "not_a_member",
      "Caller is not an active member of this org",
    );
  }

  const name = input.name?.trim() || slug.charAt(0).toUpperCase() + slug.slice(1);

  try {
    // std-8 (spec-156 W3 ac-22): creating a Memex is a tenant event — emit
    // memex/created on the unified bus, mirroring the personal-memex path in
    // services/user-namespaces.ts. The per-key factory resolves memexId from the
    // freshly-inserted row; userId is the caller so the right session's
    // /api/me/events stream wakes.
    return await mutate(
      ctx,
      (r: Memex) => ({
        memexId: r.id,
        userId: input.callerUserId,
        entity: "memex" as const,
        action: "created" as const,
      }),
      async () => {
        const [memex] = await db
          .insert(memexes)
          .values({
            namespaceId: ns.id,
            slug,
            name,
          })
          .returning();
        return memex;
      },
    );
  } catch (err) {
    if (pgError(err)?.code === "23505") {
      throw new ConflictError(`Slug '${slug}' is already taken in this namespace`);
    }
    throw err;
  }
}

// ── spec-590 t-10: the Milestones switch and the milestone tag group (S4) ──────────────
//
// Two per-Memex settings (memexes.milestones_enabled, memexes.milestone_tag_group;
// dec-11), written only by an org admin through PATCH /memexes/:id (adminGate) — there
// is no MCP path (dec-12). Three changes, each one setting:
//
//   GROUP CHANGE (dec-12, ac-31). Every tag bound to a milestone (archived ones too:
//     their record still reads through the tag) is renamed into the new group, value and
//     id kept, so every milestone keeps its Specs: the links in document_tags keep their
//     tag ids and are never touched. Unbound tags in the old group stay where they are.
//   SWITCH ON (dec-13, ac-33). Runs the same check against the current group, so a Spec
//     already carrying two tags from it is fixed before milestones rely on it.
//   SWITCH OFF. Flips the flag, nothing else: milestones are hidden, never unprotected
//     (the tag service's guards ignore the switch) and their data is kept.
//
// THE CHECK, one function behind both the dry run and the apply. Two kinds of clash:
//   - name_taken: a tag outside the bound set already holds a bound tag's value in the
//     target group (case-insensitive, as renameTag's duplicate guard, tags.ts);
//   - two_tags: a document that would carry two tags from the target group — the bound
//     tags (moving there) plus every tag already in it — which is renameTag's
//     scope-exclusivity guard taken over the whole bound set at once, so two bound tags
//     on one Spec are caught as well. Like that guard it counts EVERY document carrying
//     the tags, archived or of any type: an archived double left in place becomes two
//     milestones the day it is unarchived (ac-11). Such rows are listed, labelled
//     archived / by type, so a person can find and fix them. renameTag's guards are
//     private to tags.ts, so the rules are restated here as set-based reads, not called
//     once per tag. (The rename counts and name_taken's carrier list stay live-Spec
//     only: they are display, not the guard.)
// Switch-on runs the same reads with the target = the current group: a bound tag can
// then only collide with itself, so name_taken is empty and two_tags is the doubles.
//
// THE APPLY. One transaction: the Memex's tag-scope advisory lock EXCLUSIVE first (the
// key tags.ts's applies take SHARED and renameTag / createMilestone take EXCLUSIVE; the
// t-5 lock order), then the check re-run under it — so no apply, rename or milestone
// create lands between the check and the write — then ONE set-based UPDATE over the
// bound tags rows, then the memexes row. While any clash remains it throws
// MilestoneSettingsClashError and writes nothing. A tag created between the check and
// the UPDATE (createTag does not take the lock) trips the CI unique index; that is
// re-checked and reported as the clash it is, never a raw 23505.
//
// SIZE AND LOCKS (std-39 cl-2, cl-4, cl-8). The UPDATE touches one tags row per
// milestone (a small catalogue) and the memexes row; no document_tags or documents row,
// so no chunking. Lock order: advisory → tags rows → memexes row. No cycle: every other
// writer of a bound tags row (renameTag) takes the advisory lock first; applies hold it
// SHARED before their FK KEY SHARE on a tags row, so this waits for them and they for
// it, never both ways; neither UPDATE changes a key column, so FK KEY SHARE checks on
// the tags or memexes row are not blocked. Switching off takes no advisory lock.
//
// BUS (std-8). One mutate(), attributed by the caller's ctx (std-32): memex/updated
// always; for a group change also tag/updated (the catalogue), milestone/updated per
// bound milestone (its tag pill) and document/updated per Spec carrying a bound tag (its
// card's label) — renameTag's fan-out, sized by a read before the write.

/** One Milestones setting per change, as PATCH /memexes/:id sends it. */
export type MilestoneSettingsChange =
  | { readonly milestonesEnabled: boolean }
  | { readonly milestoneTagGroup: string };

/** A tag a clash names. `milestone` is the handle of the milestone bound to it, if any. */
export interface MilestoneSettingTag {
  readonly id: string;
  readonly label: string;
  readonly milestone: string | null;
}

/**
 * A document a clash names: usually a live Spec. A two_tags clash can also name an
 * archived Spec or another document type, labelled here so a person can find it.
 */
export interface MilestoneSettingSpec {
  readonly id: string;
  readonly handle: string;
  readonly title: string;
  readonly docType: string;
  readonly archived: boolean;
}

/**
 * One clash. name_taken: `tags` = [the bound tag, the tag already in the new group],
 * `specs` = the Specs carrying that existing tag. two_tags: `specs` = [the Spec], `tags`
 * = the tags from the group it would carry. `specs` is capped; `specCount` is the total.
 */
export interface MilestoneSettingClash {
  readonly kind: "name_taken" | "two_tags";
  readonly message: string;
  readonly tags: readonly MilestoneSettingTag[];
  readonly specs: readonly MilestoneSettingSpec[];
  readonly specCount: number;
}

export interface MilestoneSettingsCheck {
  readonly kind: "group_change" | "switch_on" | "switch_off";
  readonly ok: boolean;
  /** "Renames N tags (used on M Specs)", "Ready", or "Update these first". */
  readonly summary: string;
  /** The group the check ran against: the new one, or the current one when switching. */
  readonly group: string;
  /** Bound tags the change renames, and the live Specs carrying them (0/0 unless a group change). */
  readonly renames: { readonly tags: number; readonly specs: number };
  /** Capped at CLASH_LIST_LIMIT; `clashCount` is the total. */
  readonly clashes: readonly MilestoneSettingClash[];
  readonly clashCount: number;
}

export interface MilestoneSettingsApplied {
  readonly memex: Memex;
  readonly check: MilestoneSettingsCheck;
}

const READY_SUMMARY = "Ready";
const CLASH_SUMMARY = "Update these first";
const CLASH_LIST_LIMIT = 50;
const CLASH_SPEC_LIMIT = 20;

/** Refusal while a clash remains. Carries the check so a surface can list the clashes. */
export class MilestoneSettingsClashError extends ConflictError {
  constructor(readonly check: MilestoneSettingsCheck) {
    super(CLASH_SUMMARY, MILESTONE_SETTINGS_CLASH_CODE);
  }
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const tagLabel = (scope: string | null, value: string) => formatTag({ scope, value });
const idList = (ids: readonly string[]) => sql.join([...new Set(ids)].map((id) => sql`${id}`), sql`, `);

/**
 * The group, validated on the server: a string, non-blank after trimming, a valid tag
 * scope by tags.ts's own rules (length, no control characters), and without the `::`
 * separator — a group containing it could never be typed as `group::value`, because the
 * string form splits at the first `::`. Nor may it start or end with `:`, which would
 * fuse with the separator: `release:` + `::x` reads back as scope `release`, value
 * `:x`. Returns the trimmed group.
 */
function validateMilestoneTagGroup(raw: unknown): string {
  if (typeof raw !== "string") throw new ValidationError("milestone_tag_group must be a string");
  const trimmed = raw.trim();
  if (!trimmed) throw new ValidationError("The milestone tag group cannot be blank");
  if (trimmed.includes("::")) throw new ValidationError('The milestone tag group cannot contain "::"');
  if (trimmed.startsWith(":") || trimmed.endsWith(":")) {
    throw new ValidationError('The milestone tag group cannot start or end with ":"');
  }
  return validateTagInput(trimmed, "x").scope as string;
}

function validateChange(change: MilestoneSettingsChange): MilestoneSettingsChange {
  if ("milestoneTagGroup" in change) return { milestoneTagGroup: validateMilestoneTagGroup(change.milestoneTagGroup) };
  if (typeof change.milestonesEnabled !== "boolean") {
    throw new ValidationError("milestones_enabled must be true or false");
  }
  return { milestonesEnabled: change.milestonesEnabled };
}

type Reader = Pick<typeof db, "execute">;

async function rows<T>(reader: Reader, query: SQL): Promise<T[]> {
  return (await reader.execute(query)) as unknown as T[];
}

interface NameClashRow {
  bound_id: string;
  bound_scope: string | null;
  bound_value: string;
  milestone: string;
  existing_id: string;
  existing_scope: string | null;
  existing_value: string;
  existing_archived: boolean;
  total: number;
}

/** Bound tags whose value another tag already holds in `group` (CI). One query. */
function nameClashQuery(memexId: string, group: string): SQL {
  return sql`
    SELECT b.id AS bound_id, b.scope AS bound_scope, b.value AS bound_value, d.handle AS milestone,
           t.id AS existing_id, t.scope AS existing_scope, t.value AS existing_value,
           t.archived_at IS NOT NULL AS existing_archived,
           count(*) OVER ()::int AS total
    FROM milestones m
    JOIN tags b ON b.id = m.tag_id AND b.memex_id = m.memex_id
    JOIN documents d ON d.id = m.document_id AND d.memex_id = m.memex_id
    JOIN tags t ON t.memex_id = m.memex_id AND t.id <> b.id
               AND lower(t.scope) = lower(${group}) AND lower(t.value) = lower(b.value)
    WHERE m.memex_id = ${memexId}
    ORDER BY length(d.handle), d.handle
    LIMIT ${CLASH_LIST_LIMIT}`;
}

interface DoubleRow {
  id: string;
  handle: string;
  title: string;
  doc_type: string;
  archived: boolean;
  tags: Array<{ id: string; scope: string | null; value: string; milestone: string | null }>;
  total: number;
}

/**
 * Documents that would carry two or more tags from `group` once the bound tags sit in
 * it: the set is every bound tag plus every tag already in the group (CI). Every
 * document counts, archived or of any type, as in renameTag's scope-exclusivity guard
 * (see the header); live Specs are listed first. One query, grouped per document.
 */
function doublesQuery(memexId: string, group: string): SQL {
  return sql`
    WITH in_group AS (
      SELECT t.id, t.scope, t.value, d.handle AS milestone
      FROM tags t
      LEFT JOIN milestones m ON m.tag_id = t.id AND m.memex_id = t.memex_id
      LEFT JOIN documents d ON d.id = m.document_id AND d.memex_id = m.memex_id
      WHERE t.memex_id = ${memexId}
        AND (m.document_id IS NOT NULL OR lower(t.scope) = lower(${group}))
    )
    SELECT sp.id, sp.handle, sp.title, sp.doc_type, (sp.archived_at IS NOT NULL) AS archived,
           json_agg(json_build_object('id', g.id, 'scope', g.scope, 'value', g.value, 'milestone', g.milestone)
                    ORDER BY lower(g.value)) AS tags,
           count(*) OVER ()::int AS total
    FROM document_tags dt
    JOIN in_group g ON g.id = dt.tag_id
    JOIN documents sp ON sp.id = dt.document_id AND sp.memex_id = dt.memex_id
    WHERE dt.memex_id = ${memexId}
    GROUP BY sp.id, sp.handle, sp.title, sp.doc_type, sp.archived_at
    HAVING count(*) >= 2
    ORDER BY (sp.doc_type <> 'spec' OR sp.archived_at IS NOT NULL), length(sp.handle), sp.handle
    LIMIT ${CLASH_LIST_LIMIT}`;
}

interface SpecOfTagRow {
  tag_id: string;
  id: string;
  handle: string;
  title: string;
  total: number;
}

/** A live Spec as a clash names it (the carrier lists hold live Specs only). */
const liveSpec = (r: { id: string; handle: string; title: string }): MilestoneSettingSpec => ({
  id: r.id,
  handle: r.handle,
  title: r.title,
  docType: "spec",
  archived: false,
});

/** The live Specs carrying each of `tagIds` (capped per tag) and each tag's total. One query. */
async function specsCarrying(
  reader: Reader,
  memexId: string,
  tagIds: readonly string[],
): Promise<Map<string, { specs: MilestoneSettingSpec[]; total: number }>> {
  if (tagIds.length === 0) return new Map();
  const found = await rows<SpecOfTagRow>(
    reader,
    sql`
      SELECT tag_id, id, handle, title, total FROM (
        SELECT dt.tag_id, d.id, d.handle, d.title,
               count(*) OVER (PARTITION BY dt.tag_id)::int AS total,
               row_number() OVER (PARTITION BY dt.tag_id ORDER BY length(d.handle), d.handle) AS rn
        FROM document_tags dt
        JOIN documents d ON d.id = dt.document_id AND d.memex_id = dt.memex_id
        WHERE dt.memex_id = ${memexId} AND d.doc_type = 'spec' AND d.archived_at IS NULL
          AND dt.tag_id IN (${idList(tagIds)})
      ) x
      WHERE rn <= ${CLASH_SPEC_LIMIT}
      ORDER BY length(handle), handle`,
  );
  return found.reduce((out, r) => {
    const specs = [...(out.get(r.tag_id)?.specs ?? []), liveSpec(r)];
    return new Map(out).set(r.tag_id, { specs, total: r.total });
  }, new Map<string, { specs: MilestoneSettingSpec[]; total: number }>());
}

async function nameClashes(reader: Reader, memexId: string, group: string) {
  const found = await rows<NameClashRow>(reader, nameClashQuery(memexId, group));
  const carriers = await specsCarrying(reader, memexId, found.map((r) => r.existing_id));
  const clashes = found.map((r): MilestoneSettingClash => {
    const bound = tagLabel(r.bound_scope, r.bound_value);
    const existing = tagLabel(r.existing_scope, r.existing_value);
    const carried = carriers.get(r.existing_id) ?? { specs: [], total: 0 };
    return {
      kind: "name_taken",
      message:
        `"${bound}" (milestone ${r.milestone}) would become "${tagLabel(group, r.bound_value)}", but ` +
        `"${existing}" already exists${r.existing_archived ? " (archived)" : ""}` +
        `${carried.total ? ` on ${plural(carried.total, "Spec")}` : ""}. ` +
        // spec-599 dec-3: a tag Specs carry can't be deleted, and an archived tag still
        // holds its name (dec-2), so archiving does not free it: rename it out of the way.
        `Rename "${existing}" first${carried.total ? "" : ", or delete it"}.`,
      tags: [
        { id: r.bound_id, label: bound, milestone: r.milestone },
        { id: r.existing_id, label: existing, milestone: null },
      ],
      specs: carried.specs,
      specCount: carried.total,
    };
  });
  return { clashes, total: found[0]?.total ?? 0 };
}

/** How a two_tags clash names its document: the handle, labelled when it is not a live Spec. */
function docLabel(r: DoubleRow): string {
  const notes = [...(r.archived ? ["archived"] : []), ...(r.doc_type !== "spec" ? [r.doc_type] : [])];
  return notes.length ? `${r.handle} (${notes.join(", ")})` : r.handle;
}

async function doubles(reader: Reader, memexId: string, group: string, moving: boolean) {
  const found = await rows<DoubleRow>(reader, doublesQuery(memexId, group));
  const clashes = found.map((r): MilestoneSettingClash => {
    // In a group change the bound tags are named as they will read after the move.
    const after = r.tags.map((t) => `"${tagLabel(moving && t.milestone ? group : t.scope, t.value)}"`);
    return {
      kind: "two_tags",
      message:
        `${docLabel(r)} ${moving ? "would carry" : "carries"} ${r.tags.length} tags from "${group}": ` +
        `${after.join(", ")}. A Spec can be in only one milestone; remove all but one first.`,
      tags: r.tags.map((t) => ({ id: t.id, label: tagLabel(t.scope, t.value), milestone: t.milestone })),
      specs: [{ id: r.id, handle: r.handle, title: r.title, docType: r.doc_type, archived: r.archived }],
      specCount: 1,
    };
  });
  return { clashes, total: found[0]?.total ?? 0 };
}

/** Bound tags a move to `group` renames (scope not already exactly `group`), and the live Specs carrying them. */
async function renameCounts(reader: Reader, memexId: string, group: string) {
  const [counts] = await rows<{ tags: number; specs: number }>(
    reader,
    sql`
      SELECT count(DISTINCT t.id)::int AS tags, count(DISTINCT sp.id)::int AS specs
      FROM milestones m
      JOIN tags t ON t.id = m.tag_id AND t.memex_id = m.memex_id
      LEFT JOIN document_tags dt ON dt.tag_id = t.id AND dt.memex_id = t.memex_id
      LEFT JOIN documents sp ON sp.id = dt.document_id AND sp.memex_id = dt.memex_id
                            AND sp.doc_type = 'spec' AND sp.archived_at IS NULL
      WHERE m.memex_id = ${memexId} AND t.scope IS DISTINCT FROM ${group}`,
  );
  return counts ?? { tags: 0, specs: 0 };
}

/** The check itself (see the header): the same reads for the dry run and the apply. */
async function runCheck(
  reader: Reader,
  memex: Memex,
  change: MilestoneSettingsChange,
): Promise<MilestoneSettingsCheck> {
  const none = { tags: 0, specs: 0 };
  if ("milestonesEnabled" in change && !change.milestonesEnabled) {
    const group = memex.milestoneTagGroup;
    return { kind: "switch_off", ok: true, summary: READY_SUMMARY, group, renames: none, clashes: [], clashCount: 0 };
  }
  const moving = "milestoneTagGroup" in change;
  const group = moving ? change.milestoneTagGroup : memex.milestoneTagGroup;
  const named = await nameClashes(reader, memex.id, group);
  const doubled = await doubles(reader, memex.id, group, moving);
  const renames = moving ? await renameCounts(reader, memex.id, group) : none;
  const clashCount = named.total + doubled.total;
  const ok = clashCount === 0;
  const renamed = `Renames ${plural(renames.tags, "tag")} (used on ${plural(renames.specs, "Spec")})`;
  return {
    kind: moving ? "group_change" : "switch_on",
    ok,
    summary: !ok ? CLASH_SUMMARY : moving ? renamed : READY_SUMMARY,
    group,
    renames,
    clashes: [...named.clashes, ...doubled.clashes].slice(0, CLASH_LIST_LIMIT),
    clashCount,
  };
}

async function readMemex(reader: Pick<typeof db, "select">, memexId: string): Promise<Memex> {
  const [row] = await reader.select().from(memexes).where(eq(memexes.id, memexId)).limit(1);
  if (!row) throw new NotFoundError(`Memex ${memexId} not found`);
  return row;
}

/**
 * The dry run behind "Change…" and the switch (Design & UX § Memex settings): what the
 * change would do, or what must be fixed first. Writes nothing and takes no lock; the
 * apply re-runs it under the lock. Caller authorization is the route's adminGate.
 */
export async function checkMilestoneSettings(
  memexId: string,
  change: MilestoneSettingsChange,
): Promise<MilestoneSettingsCheck> {
  const clean = validateChange(change);
  return runWithMemexId(memexId, () =>
    db.transaction(async (tx) => runCheck(tx, await readMemex(tx, memexId), clean)),
  );
}

/**
 * The bus keys for a change, sized by a read before the write (mutate() emits a fixed
 * list). Planned BEFORE the tag-scope lock is taken — the pattern renameTag already
 * uses (its affected-Spec list, tags.ts) — so a Spec tagged with a bound tag between
 * this read and the commit gets no document/updated frame: its card shows the old
 * label until its next refetch. A stale label, not a data issue; the rows are right.
 */
async function settingsKeys(memexId: string, change: MilestoneSettingsChange): Promise<ChangeKey[]> {
  const memexKey: ChangeKey = { memexId, entity: "memex", action: "updated", payload: { ...change } };
  if (!("milestoneTagGroup" in change)) return [memexKey];
  const bound = await db
    .select({ milestoneId: milestones.documentId, tagId: milestones.tagId })
    .from(milestones)
    .where(eq(milestones.memexId, memexId));
  const carriers = bound.length
    ? await rows<{ id: string }>(
        db,
        sql`
          SELECT DISTINCT d.id FROM document_tags dt
          JOIN documents d ON d.id = dt.document_id AND d.memex_id = dt.memex_id
          WHERE dt.memex_id = ${memexId} AND d.doc_type = 'spec' AND d.archived_at IS NULL
            AND dt.tag_id IN (${idList(bound.map((b) => b.tagId))})`,
      )
    : [];
  return [
    memexKey,
    { memexId, entity: "tag", action: "updated" },
    ...bound.map((b): ChangeKey => ({ memexId, docId: b.milestoneId, entity: "milestone", action: "updated" })),
    ...carriers.map((s): ChangeKey => ({ memexId, docId: s.id, entity: "document", action: "updated" })),
  ];
}

/**
 * The WHERE of the group change's ONE set-based UPDATE: every tag bound to a milestone
 * in this Memex not already in `group`. A read-side builder only — the UPDATE itself
 * stays lexically inside applyMilestoneSettings's mutate() callback (std-8 cl-69).
 */
function boundTagsOutside(reader: Pick<typeof db, "select">, memexId: string, group: string): SQL | undefined {
  const bound = reader.select({ id: milestones.tagId }).from(milestones).where(eq(milestones.memexId, memexId));
  return and(eq(tags.memexId, memexId), inArray(tags.id, bound), sql`${tags.scope} IS DISTINCT FROM ${group}`);
}

/**
 * Apply one Milestones setting (see the header). A group change or switching on runs
 * the check under the exclusive tag-scope lock and is refused with
 * MilestoneSettingsClashError while any clash remains; switching off just flips the
 * flag. All or nothing, through one mutate() attributed by `ctx`. Caller authorization
 * (org admin) is enforced UPSTREAM by the route's adminGate.
 */
export async function applyMilestoneSettings(
  memexId: string,
  change: MilestoneSettingsChange,
  ctx: RequestCtx = {},
): Promise<Mutated<MilestoneSettingsApplied>> {
  const clean = validateChange(change);
  const switchingOff = "milestonesEnabled" in clean && !clean.milestonesEnabled;
  return runWithMemexId(memexId, async () => {
    // Keys planned before the lock (see settingsKeys): stale-label-until-refresh at worst.
    const keys = await settingsKeys(memexId, clean);
    try {
      return await mutate(ctx, keys, () =>
        db.transaction(async (tx): Promise<MilestoneSettingsApplied> => {
          if (!switchingOff) await lockTagScopeExclusive(tx, memexId);
          const check = await runCheck(tx, await readMemex(tx, memexId), clean);
          if (!check.ok) throw new MilestoneSettingsClashError(check);
          if ("milestoneTagGroup" in clean) {
            // Rename every bound tag into the new group, value and id kept.
            const group = clean.milestoneTagGroup;
            await tx.update(tags).set({ scope: group }).where(boundTagsOutside(tx, memexId, group));
          }
          const [updated] = await tx
            .update(memexes)
            .set({ ...clean, updatedAt: new Date() })
            .where(eq(memexes.id, memexId))
            .returning();
          if (!updated) throw new NotFoundError(`Memex ${memexId} not found`);
          return { memex: updated, check };
        }),
      );
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      // A tag took a bound tag's name in the new group after the check (createTag does
      // not take the tag-scope lock): report it as the clash it is.
      const recheck = await checkMilestoneSettings(memexId, clean);
      throw recheck.ok
        ? new ConflictError("A tag changed while the milestone tag group was being applied. Try again.")
        : new MilestoneSettingsClashError(recheck);
    }
  });
}
