// spec-605 ac-25 — who counts as a member of a Memex, in the one place it is decided.
//
// A member is an active membership of an ACTIVE user: a user disabled globally cannot
// sign in anywhere, so a membership row they still hold makes them neither someone an
// item can be assigned to nor an administrator a refusal may name. Ids are compared
// case-insensitively, as the database stores them lowercase.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { orgMemberships, users } from "../db/schema.js";
import { memexAccess } from "./memex-access.js";
import { getOrgIdForMemex } from "./memexes.js";
import { upsertUserByEmail } from "./users.js";
import { makeTestMemex } from "./test-helpers.js";

const AC_25 = "mindset-prod/memex-building-itself/specs/spec-605/acs/ac-25";
const createdUsers: string[] = [];
let memexId: string;
let activeAdmin: string;
let disabledAdmin: string;
let activeMember: string;
let disabledMember: string;

async function person(label: string, orgId: string, role: "member" | "administrator", disabled: boolean): Promise<string> {
  const user = await upsertUserByEmail(`s605-access-${label}-${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`);
  createdUsers.push(user.id);
  await db.insert(orgMemberships).values({ userId: user.id, orgId, role });
  if (disabled) await db.update(users).set({ status: "disabled" }).where(eq(users.id, user.id));
  return user.id;
}

beforeAll(async () => {
  memexId = await makeTestMemex("s605-access");
  const orgId = await getOrgIdForMemex(memexId);
  if (!orgId) throw new Error("fixture memex has no org");
  activeAdmin = await person("admin", orgId, "administrator", false);
  disabledAdmin = await person("admin-off", orgId, "administrator", true);
  activeMember = await person("member", orgId, "member", false);
  disabledMember = await person("member-off", orgId, "member", true);
});

afterAll(async () => {
  if (createdUsers.length) await db.delete(users).where(inArray(users.id, createdUsers)).catch(() => {});
});

describe("memexAccess (spec-605 ac-25)", () => {
  it("counts only active users as members, whatever case their id is given in", async () => {
    tagAc(AC_25);
    const access = await memexAccess(memexId);
    const among = await access.activeAmong([activeMember, disabledMember.toUpperCase(), activeAdmin.toUpperCase()]);
    expect([...among].sort()).toStrictEqual([activeAdmin, activeMember].sort());
  });

  it("never names a disabled administrator", async () => {
    tagAc(AC_25);
    const admins = await (await memexAccess(memexId)).admins();
    const ids = admins.map((a) => a.id);
    expect(ids).toContain(activeAdmin);
    expect(ids).not.toContain(disabledAdmin);
  });
});
