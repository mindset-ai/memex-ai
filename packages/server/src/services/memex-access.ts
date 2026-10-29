// Who counts as a member of a Memex, in one place. An org Memex's members are its
// org's ACTIVE memberships; a personal Memex has exactly one member, its owner.
// Every check that asks "may this person act here" or "may this person be named
// here" reads this, so a suspended membership or a personal Memex is never handled
// one way in one path and another way in the next.

import { and, eq, inArray } from "drizzle-orm";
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
