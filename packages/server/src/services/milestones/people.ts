// spec-590 — a milestone's owner and assignees must be people who can work in its
// Memex: active members of the org that owns it (std-4). For a personal Memex (no org)
// that is its owner alone. Anything else is a ValidationError, checked on the server
// before any write (std-53: validation is hoisted above the write it protects).

import { and, eq, inArray } from "drizzle-orm";
import { db } from "../../db/connection.js";
import { memexes, namespaces, orgMemberships, users } from "../../db/schema.js";
import { NotFoundError, ValidationError } from "../../types/errors.js";
import { actorName } from "../actor.js";
import { isUuid } from "../shared/identifiers.js";

/** A person as a milestone event records them: the id plus a name snapshot. */
export interface PersonSnapshot {
  readonly userId: string;
  readonly name: string;
}

/** De-duplicate and shape-check a list of user ids (an owner is a list of one). */
export function normaliseUserIds(raw: unknown, field: string): string[] {
  if (!Array.isArray(raw)) throw new ValidationError(`${field} must be a list of user ids`);
  if (raw.some((id) => typeof id !== "string" || !isUuid(id))) {
    throw new ValidationError(`${field} must be a list of user ids`);
  }
  return [...new Set(raw as string[])];
}

/** The one owner a milestone has, as a list of one for assertMembers. */
export function normaliseOwner(raw: unknown): string[] {
  if (typeof raw !== "string" || !isUuid(raw)) {
    throw new ValidationError("A milestone has one owner, named by user id");
  }
  return [raw];
}

/**
 * The given users as name snapshots, in the order given — refusing any who is not an
 * active member of the org that owns the Memex. One query for the org, one for the
 * people, whatever the list length.
 */
export async function assertMembers(memexId: string, userIds: readonly string[]): Promise<PersonSnapshot[]> {
  if (userIds.length === 0) return [];
  const [owner] = await db
    .select({ orgId: namespaces.ownerOrgId, userId: namespaces.ownerUserId })
    .from(memexes)
    .innerJoin(namespaces, eq(namespaces.id, memexes.namespaceId))
    .where(eq(memexes.id, memexId))
    .limit(1);
  if (!owner) throw new NotFoundError("Memex not found");

  const people = owner.orgId
    ? await db
        .select({ id: users.id, name: users.name, email: users.email })
        .from(orgMemberships)
        .innerJoin(users, eq(users.id, orgMemberships.userId))
        .where(
          and(
            eq(orgMemberships.orgId, owner.orgId),
            eq(orgMemberships.status, "active"),
            inArray(orgMemberships.userId, [...userIds]),
          ),
        )
    : owner.userId && userIds.includes(owner.userId)
      ? await db
          .select({ id: users.id, name: users.name, email: users.email })
          .from(users)
          .where(eq(users.id, owner.userId))
      : [];

  const byId = new Map(people.map((p) => [p.id, { userId: p.id, name: actorName(p) }]));
  const missing = userIds.filter((id) => !byId.has(id));
  if (missing.length > 0) {
    throw new ValidationError(
      `${missing.length === 1 ? "A person named is" : `${missing.length} people named are`} not a member of ` +
        "this Memex's org. A milestone's owner and assignees must be members.",
    );
  }
  return userIds.map((id) => byId.get(id) as PersonSnapshot);
}
