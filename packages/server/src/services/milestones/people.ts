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

/** The one refusal for a person who cannot be named on a milestone. The same text
 *  whether the account does not exist or sits outside the org, so the refusal is not
 *  an account oracle (std-7; t-12 review M2). */
function notMembersError(count: number): ValidationError {
  return new ValidationError(
    `${count === 1 ? "A person named is" : `${count} people named are`} not a member of ` +
      "this Memex's org. A milestone's owner and assignees must be members.",
  );
}

/** The given users who are active members of the org that owns the Memex (for a
 *  personal Memex, its owner), as name snapshots keyed by id. Two queries, whatever
 *  the list length. */
async function membersById(memexId: string, userIds: readonly string[]): Promise<Map<string, PersonSnapshot>> {
  if (userIds.length === 0) return new Map();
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
  return new Map(people.map((p) => [p.id, { userId: p.id, name: actorName(p) }]));
}

/**
 * The given users as name snapshots, in the order given — refusing any who is not an
 * active member of the org that owns the Memex.
 */
export async function assertMembers(memexId: string, userIds: readonly string[]): Promise<PersonSnapshot[]> {
  const byId = await membersById(memexId, userIds);
  const missing = userIds.filter((id) => !byId.has(id));
  if (missing.length > 0) throw notMembersError(missing.length);
  return userIds.map((id) => byId.get(id) as PersonSnapshot);
}

/** How a surface names people: by email. Matched as accounts are (trimmed, lower-case). */
const normaliseEmail = (email: string) => email.trim().toLowerCase();

/**
 * The user ids of the people named by email, in the order given, for a surface that
 * names people by email (MCP). One lookup for every email (std-39), then the
 * membership check: an unknown email and an account outside the org are counted
 * together and refused with the one message assertMembers gives, so nothing tells
 * them apart.
 */
export async function memberIdsByEmail(memexId: string, emails: readonly string[]): Promise<string[]> {
  if (emails.length === 0) return [];
  const wanted = [...new Set(emails.map(normaliseEmail))];
  const rows = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(inArray(users.email, wanted));
  const idByEmail = new Map(rows.map((r) => [normaliseEmail(r.email), r.id]));
  const known = wanted.filter((e) => idByEmail.has(e)).map((e) => idByEmail.get(e) as string);
  const members = await membersById(memexId, known);
  const refused = wanted.filter((e) => !members.has(idByEmail.get(e) ?? "")).length;
  if (refused > 0) throw notMembersError(refused);
  return emails.map((e) => idByEmail.get(normaliseEmail(e)) as string);
}
