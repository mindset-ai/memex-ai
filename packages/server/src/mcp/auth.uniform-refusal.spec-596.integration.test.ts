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
import { resolveRefForUser } from "./tools.js";
import { insertRedirect } from "../services/redirects.js";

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
  let owner: string;
  let nsSlug: string;
  let privateDocId: string;

  beforeAll(async () => {
    owner = await seedUser();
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
    // A Memex rename leaves a redirect from the old path to the new one.
    await insertRedirect(`${created.namespace.slug}/old-secret`, `${created.namespace.slug}/secret`, "memex_rename");
    // A legacy cross-Memex Spec move: from a PUBLIC Memex into the private one.
    await db
      .insert(memexes)
      .values({ namespaceId: created.namespace.id, slug: "open", name: "Open", visibility: "public" });
    await insertRedirect(
      `${created.namespace.slug}/open/specs/spec-5`,
      `${created.namespace.slug}/secret/specs/spec-1`,
      "brief_move",
    );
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

  it("ref path: a private Memex's refs read like refs into a Memex that does not exist (ac-5)", async () => {
    tagAc(AC_UNIFORM);
    const ghostNs = `no-such-ns-${crypto.randomUUID().slice(0, 8)}`;
    const rows = [
      { what: "missing namespace", mx: `${ghostNs}/main`, spec: "spec-1" },
      { what: "missing Memex in a real namespace", mx: `${nsSlug}/no-such-memex`, spec: "spec-1" },
      { what: "private Memex, Spec that does not exist", mx: `${nsSlug}/secret`, spec: "spec-999" },
      { what: "private Memex, Spec that exists", mx: `${nsSlug}/secret`, spec: "spec-1" },
    ];
    for (const { what, mx, spec } of rows) {
      const message = await refusal(() => resolveRefForUser(stranger, `${mx}/specs/${spec}`));
      expect(message, what).toBe(expected(mx));
    }
  });

  it("ref path after a rename: a member's old ref still redirects; a stranger's gets the uniform refusal (ac-5)", async () => {
    tagAc(AC_UNIFORM);
    const oldRef = `${nsSlug}/old-secret/specs/spec-1`;

    const forMember = await refusal(() => resolveRefForUser(owner, oldRef));
    expect(forMember).toContain(`now lives at "${nsSlug}/secret/specs/spec-1"`);

    // The redirect must not tell a stranger the private Memex's new name.
    expect(await refusal(() => resolveRefForUser(stranger, oldRef))).toBe(expected(`${nsSlug}/old-secret`));
  });

  it("ref path: a move from a readable Memex into a private one never names the private destination (ac-5)", async () => {
    tagAc(AC_UNIFORM);
    const ref = `${nsSlug}/open/specs/spec-5`;

    const message = await refusal(() => resolveRefForUser(stranger, ref));
    expect(message).not.toContain("secret");
    // Indistinguishable from a Spec that never existed in that Memex: compared
    // against a REAL miss, not a literal, so the two can't drift apart.
    const neverExisted = await refusal(() => resolveRefForUser(stranger, `${nsSlug}/open/specs/spec-6`));
    expect(message.replaceAll("spec-5", "spec-N")).toBe(neverExisted.replaceAll("spec-6", "spec-N"));
  });
});
