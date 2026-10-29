// Who counts as a member of a Memex, in one place. An org Memex's members are its
// org's ACTIVE memberships; a personal Memex has exactly one member, its owner.
// Every check that asks "may this person act here" or "may this person be named
// here" reads this, so a suspended membership or a personal Memex is never handled
// one way in one path and another way in the next.

import { and, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "../db/connection.js";
import { memexes, namespaces, orgMemberships, users } from "../db/schema.js";

/** The members of `memexId`, read lazily: `activeAmong` filters candidate ids, `admins` lists who administers it. */
export async function memexAccess(memexId: string) {
  const [ns] = await db
    .select({ ownerOrgId: namespaces.ownerOrgId, ownerUserId: namespaces.ownerUserId })
    .from(memexes)
    .innerJoin(namespaces, eq(namespaces.id, memexes.namespaceId))
    .where(eq(memexes.id, memexId))
    .limit(1);
  const orgId = ns?.ownerOrgId ?? null;
  const ownerUserId = ns?.ownerUserId ?? null;
  return {
    async activeAmong(ids: string[]): Promise<Set<string>> {
      if (ids.length === 0) return new Set();
      if (!orgId) return new Set(ids.filter((id) => id === ownerUserId));
      const rows = await db
        .select({ userId: orgMemberships.userId })
        .from(orgMemberships)
        .where(
          and(
            eq(orgMemberships.orgId, orgId),
            eq(orgMemberships.status, "active"),
            inArray(orgMemberships.userId, ids),
          ),
        );
      return new Set(rows.map((r) => r.userId));
    },
    async admins(): Promise<Array<{ id: string; label: string }>> {
      const rows = orgId
        ? await db
            .select({ id: users.id, name: users.name, email: users.email })
            .from(orgMemberships)
            .innerJoin(users, eq(users.id, orgMemberships.userId))
            .where(
              and(
                eq(orgMemberships.orgId, orgId),
                eq(orgMemberships.role, "administrator"),
                eq(orgMemberships.status, "active"),
              ),
            )
        : ownerUserId
          ? await db
              .select({ id: users.id, name: users.name, email: users.email })
              .from(users)
              .where(eq(users.id, ownerUserId))
          : [];
      return rows.map((r) => ({ id: r.id, label: r.name ?? r.email }));
    },
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resolve people named by email or user id to the MEMBERS of `memexId`. Each entry
 * maps to its member's user id, or to null when no member matches it, whether or not
 * such a user exists elsewhere: the caller learns membership and nothing more.
 */
export async function resolveMemexMembers(
  memexId: string,
  entries: readonly string[],
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>(entries.map((e) => [e, null]));
  const emails = entries.filter((e) => e.includes("@")).map((e) => e.trim().toLowerCase());
  const ids = entries.filter((e) => !e.includes("@") && UUID_RE.test(e.trim())).map((e) => e.trim());
  if (emails.length === 0 && ids.length === 0) return out;

  const found = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(
      or(
        ...(emails.length > 0 ? [inArray(sql`lower(${users.email})`, emails)] : []),
        ...(ids.length > 0 ? [inArray(users.id, ids)] : []),
      ),
    );
  const members = await (await memexAccess(memexId)).activeAmong(found.map((u) => u.id));
  for (const entry of entries) {
    const key = entry.trim();
    const user = key.includes("@")
      ? found.find((u) => u.email?.toLowerCase() === key.toLowerCase())
      : found.find((u) => u.id === key);
    out.set(entry, user && members.has(user.id) ? user.id : null);
  }
  return out;
}
