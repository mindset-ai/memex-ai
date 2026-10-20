// spec-596 t-4 (ac-5) — MCP workspace resolution refuses a missing namespace, a
// missing Memex, and a Memex the caller cannot reach with ONE text (std-7): the
// identifier the caller supplied, then the same sentence. Before this, the three
// read differently, so a caller could tell which Memexes exist.
import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents, memexes, namespaces, users } from "../db/schema.js";
import { ensureUserNamespace } from "../services/user-namespaces.js";
import { createOrgForUser } from "../services/orgs.js";
import {
  resolveMemexFromEntity,
  resolveMemexFromEntityForRead,
  resolveWorkspace,
  resolveWorkspaceForRead,
} from "./auth.js";

const AC_UNIFORM = "mindset-prod/memex-building-itself/specs/spec-596/acs/ac-5";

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
    .values({ email: `uniform-${crypto.randomUUID()}@example.com`, emailVerifiedAt: new Date() } as typeof users.$inferInsert)
    .returning();
  await ensureUserNamespace(user.id);
  createdUserIds.push(user.id);
  return user.id;
}

async function refusal(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error("expected a refusal, got success");
}

const expected = (label: string) =>
  `Memex "${label}" not found. Call list_memexes() to see the Memexes you can access.`;

describe("MCP workspace resolution — one refusal text (spec-596 t-4)", () => {
  let stranger: string;
  let nsSlug: string;
  let privateDocId: string;

  beforeAll(async () => {
    const owner = await seedUser();
    const created = await createOrgForUser({
      slug: `uf-${crypto.randomUUID().slice(0, 8)}`,
      name: "Uniform Co",
      userId: owner,
    });
    createdNamespaceIds.push(created.namespace.id);
    const [secret] = await db
      .insert(memexes)
      .values({ namespaceId: created.namespace.id, slug: "secret", name: "Secret", visibility: "private" })
      .returning();
    const [doc] = await db
      .insert(documents)
      .values({ memexId: secret.id, handle: "spec-1", title: "Hidden", docType: "spec" })
      .returning();
    privateDocId = doc.id;
    nsSlug = created.namespace.slug;
    stranger = await seedUser();
  });

  const cases = () => [
    { what: "missing namespace", arg: `no-such-ns-${crypto.randomUUID().slice(0, 8)}/main` },
    { what: "missing Memex in a real namespace", arg: `${nsSlug}/no-such-memex` },
    { what: "real private Memex the caller cannot reach", arg: `${nsSlug}/secret` },
  ];

  it("write path (resolveWorkspace): all three refusals read identically (ac-5)", async () => {
    tagAc(AC_UNIFORM);
    for (const { what, arg } of cases()) {
      expect(await refusal(() => resolveWorkspace(stranger, arg)), what).toBe(expected(arg));
    }
  });

  it("read path (resolveWorkspaceForRead): all three refusals read identically (ac-5)", async () => {
    tagAc(AC_UNIFORM);
    for (const { what, arg } of cases()) {
      expect(await refusal(() => resolveWorkspaceForRead(stranger, arg)), what).toBe(expected(arg));
    }
  });

  it("entity path: a doc in an unreachable Memex reads like a doc that does not exist (ac-5)", async () => {
    tagAc(AC_UNIFORM);
    const missing = crypto.randomUUID();
    for (const resolve of [resolveMemexFromEntity, resolveMemexFromEntityForRead]) {
      expect(await refusal(() => resolve(stranger, "doc", privateDocId))).toBe(`doc "${privateDocId}" not found.`);
      expect(await refusal(() => resolve(stranger, "doc", missing))).toBe(`doc "${missing}" not found.`);
    }
  });
});
