// spec-596 t-6 (ac-13) — the in-app agent is bound to one Memex. A ref outside it
// must refuse with ONE text whatever exists there: the canonical resolver takes no
// caller identity, so letting it answer first surfaced its not-found reason
// (namespace / memex / doc) and redirect targets — an oracle on other Memexes.
// Driven through executeServerTool, the production entrypoint, not a mirror.
import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents, memexes, namespaces, users } from "../db/schema.js";
import { ensureUserNamespace } from "../services/user-namespaces.js";
import { createOrgForUser } from "../services/orgs.js";
import { insertRedirect } from "../services/redirects.js";
import { executeServerTool } from "./tools.js";

const AC_AGENT_UNIFORM = "mindset-prod/memex-building-itself/specs/spec-596/acs/ac-13";

const createdUserIds: string[] = [];
const createdNamespaceIds: string[] = [];

afterAll(async () => {
  if (createdUserIds.length) {
    await db.delete(users).where(inArray(users.id, createdUserIds)).catch(() => {});
  }
  if (createdNamespaceIds.length) {
    await db.delete(namespaces).where(inArray(namespaces.id, createdNamespaceIds)).catch(() => {});
  }
});

async function seedUser(): Promise<string> {
  const [user] = await db
    .insert(users)
    .values({ email: `agentref-${crypto.randomUUID()}@example.com`, emailVerifiedAt: new Date() } as typeof users.$inferInsert)
    .returning();
  await ensureUserNamespace(user.id);
  createdUserIds.push(user.id);
  return user.id;
}

async function seedOrg(owner: string, prefix: string) {
  const created = await createOrgForUser({ slug: `${prefix}-${crypto.randomUUID().slice(0, 8)}`, name: prefix, userId: owner });
  createdNamespaceIds.push(created.namespace.id);
  return created.namespace;
}

async function refusal(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error("expected a refusal, got success");
}

describe("in-app agent — refs outside its bound Memex (spec-596 t-6)", () => {
  let user: string;
  let boundMemexId: string;
  let boundNs: string;
  let otherNs: string;

  beforeAll(async () => {
    user = await seedUser();
    const ns = await seedOrg(user, "ab");
    boundNs = ns.slug;
    const [bound] = await db
      .insert(memexes)
      .values({ namespaceId: ns.id, slug: "main", name: "Bound", visibility: "private" })
      .returning();
    boundMemexId = bound.id;
    await db.insert(documents).values({ memexId: bound.id, handle: "spec-1", title: "Mine", docType: "spec" });
    // A rename of the bound Memex: its old path must still redirect inside it.
    await insertRedirect(`${boundNs}/old-main`, `${boundNs}/main`, "memex_rename");

    // Somebody else's private Memex, with a Spec, a rename and a move out of it.
    const stranger = await seedUser();
    const other = await seedOrg(stranger, "ao");
    otherNs = other.slug;
    const [secret] = await db
      .insert(memexes)
      .values({ namespaceId: other.id, slug: "secret", name: "Secret", visibility: "private" })
      .returning();
    await db.insert(documents).values({ memexId: secret.id, handle: "spec-1", title: "Hidden", docType: "spec" });
    await insertRedirect(`${otherNs}/old-secret`, `${otherNs}/secret`, "memex_rename");
  });

  const get = (ref: string) => executeServerTool(boundMemexId, "get", { ref }, user);

  it("every ref outside the bound Memex reads identically, whatever exists there (ac-13)", async () => {
    tagAc(AC_AGENT_UNIFORM);
    const rows = [
      { what: "missing namespace", ref: `no-such-${crypto.randomUUID().slice(0, 8)}/main/specs/spec-1` },
      { what: "missing Memex", ref: `${otherNs}/nope/specs/spec-1` },
      { what: "private Memex, missing Spec", ref: `${otherNs}/secret/specs/spec-999` },
      { what: "private Memex, existing Spec", ref: `${otherNs}/secret/specs/spec-1` },
      { what: "rename redirect elsewhere", ref: `${otherNs}/old-secret/specs/spec-1` },
    ];
    for (const { what, ref } of rows) {
      const message = await refusal(() => get(ref));
      expect(message, what).toBe(`Ref "${ref}" not found.`);
    }
  });

  it("a rename redirect INSIDE the bound Memex still redirects (ac-13)", async () => {
    tagAc(AC_AGENT_UNIFORM);
    const message = await refusal(() => get(`${boundNs}/old-main/specs/spec-1`));
    expect(message).toContain(`now lives at "${boundNs}/main/specs/spec-1"`);
  });

  it("a ref inside the bound Memex still resolves (control)", async () => {
    tagAc(AC_AGENT_UNIFORM);
    const out = await get(`${boundNs}/main/specs/spec-1`);
    expect(out).toContain("Mine");
  });
});
