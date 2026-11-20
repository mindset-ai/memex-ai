// spec-633: bringing dormant users back into the new first run.
//
// One helper runs after a successful sign-in, before that sign-in records anything of its own.
// It never runs in session middleware and never blocks a sign-in: a failed read leaves the
// user in the existing group, which is today's product.

import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import { db, runWithMemexId } from "../db/connection.js";
import { DEFAULT_FACETS } from "../db/default-facets.fixture.js";
import { DEFAULT_STANDARDS } from "../db/default-standards.fixture.js";
import { LEGACY_DEFAULT_STANDARDS } from "../db/default-standards.legacy.fixture.js";
import {
  docSections,
  documents,
  facets,
  memexes,
  namespaces,
  orgMemberships,
  standardClauses,
  users,
} from "../db/schema.js";
import type { ReturningPath, User } from "../db/schema.js";
import { afterCommit } from "./after-commit.js";
import { recordReturningStarted } from "./funnel-events.js";
import { initialiseCutDownFeatures } from "./memex-features.js";
import { mutate } from "./mutate.js";
import { isNewExperienceEnabled } from "./new-experience.js";
import { markUserReturning } from "./users.js";

export type ReturnTrigger = "password" | "magic_link" | "google" | "password_reset";

const DORMANT_AFTER_DAYS = 30;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Written by the seed itself; proven row by row in holdsOnlyDefaultContent.
const SEEDED_TABLES = new Set([
  "documents",
  "doc_sections",
  "standard_clauses",
  "standard_clause_facets",
]);
// Records about the Memex rather than things a person made in it.
const NOT_CONTENT_TABLES = new Set([
  "activity_log",
  "facet_routing_log",
  "presence",
  "qa_report_views",
  "usage_events",
  "user_memex_access",
]);

// A sign-in's own events, including those of an earlier attempt, are not the person being seen
// using the product. Literal SQL so the planner can walk the actor index newest first.
/**
 * The dormant rule as one predicate over the `users` table: last seen 30+ days ago, never
 * connected an agent, in no org. spec-635's reactivation email selects with this same
 * predicate (dec-2), so the email audience and the returning-user classification cannot
 * drift apart. Callers must select FROM users unaliased, because the subqueries name it.
 */
export function dormantAndUnconnectedSql(): SQL {
  return sql`(GREATEST(
        users.created_at,
        (SELECT e.occurred_at FROM usage_events e
          WHERE e.actor_user_id = users.id
            AND e.name NOT LIKE 'auth.%' AND e.name <> 'identity.merged'
          ORDER BY e.occurred_at DESC LIMIT 1),
        (SELECT c.created_at FROM mcp_tool_calls c
          WHERE c.user_id = users.id
          ORDER BY c.created_at DESC LIMIT 1)
      ) <= now() - make_interval(days => ${DORMANT_AFTER_DAYS})
    AND NOT EXISTS (SELECT 1 FROM mcp_sessions s WHERE s.user_id = users.id)
    AND NOT EXISTS (SELECT 1 FROM org_memberships m WHERE m.user_id = users.id))`;
}

async function isDormantAndUnconnected(userId: string): Promise<boolean> {
  const [row] = await db
    .select({ dormant: sql<boolean>`${dormantAndUnconnectedSql()}` })
    .from(users)
    .where(eq(users.id, userId));
  return !!row?.dormant;
}

interface PersonalMemex {
  id: string;
  namespaceId: string;
}

async function findPersonalMemex(userId: string): Promise<PersonalMemex | null> {
  const [row] = await db
    .select({ id: memexes.id, namespaceId: memexes.namespaceId })
    .from(memexes)
    .innerJoin(namespaces, eq(memexes.namespaceId, namespaces.id))
    .where(
      and(
        eq(namespaces.ownerUserId, userId),
        eq(namespaces.kind, "user"),
        isNull(memexes.replacedAt),
      ),
    )
    .limit(1);
  return row ?? null;
}

// Archived Specs count: they are still the person's work.
async function returningPathFor(personal: PersonalMemex | null): Promise<ReturningPath> {
  if (!personal) return "setup";
  // Awaited inside the callback: a Drizzle query runs when awaited, and RLS needs the context.
  const spec = await runWithMemexId(personal.id, async () => {
    const [row] = await db
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.memexId, personal.id), eq(documents.docType, "spec")))
      .limit(1);
    return row;
  });
  return spec ? "keep" : "setup";
}

/**
 * Classifies a user who has just authenticated, and returns the user as they now stand. Call it
 * once per successful sign-in, before anything that records activity. Never throws.
 */
export async function classifyReturningUser(user: User, trigger: ReturnTrigger): Promise<User> {
  if (!isNewExperienceEnabled() || user.status !== "active") return user;
  if (user.experience === "returning") {
    await settleReturningUser(user.id); // Finishes anything an earlier sign-in could not.
    return user;
  }
  if (user.experience !== null) return user;

  let classified: User | null;
  try {
    if (!(await isDormantAndUnconnected(user.id))) return user;
    const path = await returningPathFor(await findPersonalMemex(user.id));
    classified = await markUserReturning(user.id, path);
  } catch (err) {
    console.error("[returning-users] could not classify; user stays existing:", err);
    return user;
  }
  // Another sign-in won, or the user stopped qualifying; that request did the rest.
  if (!classified) return user;

  await recordReturningStarted(classified.id, trigger);
  await settleReturningUser(classified.id);
  return classified;
}

/**
 * Brings a returning user's Personal Memex into line with their path. Safe to repeat, so a step
 * that failed after classification is finished at the next sign-in. Never throws.
 *
 * `keep`: the Memex gets the cut-down feature state, with what its content needs on.
 * `setup`: once they belong to an org the Memex is left if proven empty. If it is not, it stays
 * visible and is treated the same way as a kept Memex.
 */
export async function settleReturningUser(userId: string): Promise<void> {
  await afterCommit("returning user: settle Personal Memex", async () => {
    const [user] = await db
      .select({ experience: users.experience, returningPath: users.returningPath })
      .from(users)
      .where(eq(users.id, userId));
    if (user?.experience !== "returning" || !isNewExperienceEnabled()) return;
    const personal = await findPersonalMemex(userId);
    if (!personal) return;

    if (user.returningPath === "setup") {
      const [membership] = await db
        .select({ orgId: orgMemberships.orgId })
        .from(orgMemberships)
        .where(and(eq(orgMemberships.userId, userId), eq(orgMemberships.status, "active")))
        .limit(1);
      if (!membership) return; // Still on the setup screen.
      if (await replaceEmptyPersonalMemex(personal, userId)) return;
    }
    await initialiseCutDownFeatures(personal.id, { channel: "server", actorUserId: userId });
  });
}

// The row lock conflicts with the foreign-key check of any insert into this Memex, so nothing
// can be added between the proof and the write. The Memex and its rows are kept.
function replaceEmptyPersonalMemex(personal: PersonalMemex, userId: string): Promise<boolean> {
  return runWithMemexId(personal.id, () =>
    mutate(
      { channel: "server", actorUserId: userId },
      { memexId: personal.id, userId, entity: "memex", action: "updated" },
      () =>
        db.transaction(async (tx) => {
          const [locked] = await tx
            .select({ visibility: memexes.visibility, replacedAt: memexes.replacedAt })
            .from(memexes)
            .where(eq(memexes.id, personal.id))
            .for("update");
          if (!locked || locked.replacedAt || locked.visibility !== "private") return false;
          if (!(await holdsOnlyDefaultContent(tx, personal))) return false;
          const now = new Date();
          await tx
            .update(memexes)
            .set({ replacedAt: now, updatedAt: now })
            .where(eq(memexes.id, personal.id));
          return true;
        }),
    ),
  );
}

async function holdsOnlyDefaultContent(tx: Tx, personal: PersonalMemex): Promise<boolean> {
  return (
    !(await hasRowsOutsideTheSeed(tx, personal)) &&
    (await facetsAreDefault(tx, personal.id)) &&
    (await standardsAreDefault(tx, personal.id))
  );
}

// Reads the table list from the catalogue, so a table added later counts as content until
// someone decides otherwise. Unknown is never treated as safe.
async function hasRowsOutsideTheSeed(tx: Tx, personal: PersonalMemex): Promise<boolean> {
  const tables = await tx.execute<{ name: string }>(sql`
    SELECT c.relname AS name
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid
    WHERE n.nspname = current_schema()
      AND c.relkind IN ('r', 'p')
      AND NOT c.relispartition
      AND a.attname = 'memex_id'
      AND NOT a.attisdropped`);
  const probes = [...tables]
    .map((table) => table.name)
    .filter((name) => !SEEDED_TABLES.has(name) && !NOT_CONTENT_TABLES.has(name))
    .map((name) => sql`EXISTS (SELECT 1 FROM ${sql.identifier(name)} WHERE memex_id = ${personal.id})`);
  probes.push(
    sql`EXISTS (SELECT 1 FROM org_scaffold_additions WHERE namespace_id = ${personal.namespaceId})`,
  );
  const [row] = await tx.execute<{ found: boolean }>(sql`SELECT (${sql.join(probes, sql` OR `)}) AS found`);
  return row?.found !== false;
}

async function facetsAreDefault(tx: Tx, memexId: string): Promise<boolean> {
  const rows = await tx
    .select({ key: facets.key, name: facets.name, description: facets.description })
    .from(facets)
    .where(and(eq(facets.ownerType, "memex"), eq(facets.ownerId, memexId)));
  return rows.every((row) => {
    const seeded = DEFAULT_FACETS.find((facet) => facet.key === row.key);
    return seeded?.name === row.name && seeded.description === row.description;
  });
}

// Every set Memex has seeded. A Personal Memex made before spec-634 holds the earlier six.
type SeededStandard = { title: string; sections: { sectionType: string; title: string; clauses: string[] }[] };
const SEEDED_STANDARDS: readonly SeededStandard[] = [...DEFAULT_STANDARDS, ...LEGACY_DEFAULT_STANDARDS];

// Default Standards carry no marker, so each one is compared with the text that seeded it. An
// edited, added or retitled document is the person's own.
async function standardsAreDefault(tx: Tx, memexId: string): Promise<boolean> {
  const docs = await tx
    .select({ id: documents.id, title: documents.title, type: documents.docType, version: documents.version })
    .from(documents)
    .where(eq(documents.memexId, memexId));
  const seededByDoc = new Map<string, SeededStandard>();
  for (const doc of docs) {
    const seeded = SEEDED_STANDARDS.find((standard) => standard.title === doc.title);
    const repeated = !!seeded && [...seededByDoc.values()].includes(seeded);
    if (!seeded || repeated || doc.type !== "standard" || doc.version !== 1) return false;
    seededByDoc.set(doc.id, seeded);
  }

  const sections = await tx
    .select({
      docId: docSections.docId,
      type: docSections.sectionType,
      title: docSections.title,
      description: docSections.description,
      preamble: docSections.preamble,
    })
    .from(docSections)
    .where(eq(docSections.memexId, memexId));
  const sectionsMatch = sections.every((section) => {
    const seeded = seededByDoc.get(section.docId)?.sections.find(
      (candidate) =>
        candidate.sectionType === section.type && (candidate.title ?? null) === section.title,
    );
    return !!seeded && !section.description && !section.preamble;
  });
  if (!sectionsMatch) return false;

  const clauses = await tx
    .select({ docId: standardClauses.docId, body: standardClauses.body })
    .from(standardClauses)
    .where(eq(standardClauses.memexId, memexId));
  return clauses.every((clause) =>
    seededByDoc
      .get(clause.docId)
      ?.sections.some((section) => section.clauses.includes(clause.body)),
  );
}
