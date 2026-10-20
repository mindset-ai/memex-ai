// spec-596 t-1 — the strict session middleware is the REST write gate (dec-2).
//
// A caller whose resolved access level is 'read' (a non-member on a public
// Memex: featured entry or visited pin) may read but never write. Every mutating
// verb is refused with 403 + the MCP read-only message (dec-1), before any
// handler runs; a member writes as before; a caller who cannot read the Memex
// at all still gets std-7's 404.
import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { app } from "../app.js";
import { documents, memexes, namespaces, users } from "../db/schema.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { ensureUserNamespace } from "../services/user-namespaces.js";
import { createOrgForUser } from "../services/orgs.js";
import { READ_ONLY_PUBLIC_MESSAGE } from "../mcp/auth.js";
import { recordPublicMemexVisit } from "../services/users.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-596/acs";
const AC_REFUSED = `${SPEC}/ac-1`;
const AC_MEMBERS_UNCHANGED = `${SPEC}/ac-2`;
const AC_403_MESSAGE = `${SPEC}/ac-7`;
const AC_PRIVATE_404 = `${SPEC}/ac-8`;
const AC_GATE_SCOPE = `${SPEC}/ac-9`;
const AC_OPT_OUTS = `${SPEC}/ac-11`;
const AC_READINESS = `${SPEC}/ac-12`;

const createdUserIds: string[] = [];
const createdNamespaceIds: string[] = [];

afterAll(async () => {
  if (createdUserIds.length) {
    await db.delete(users).where(inArray(users.id, createdUserIds)).catch(() => {});
  }
  if (createdNamespaceIds.length) {
    // Cascades to org / memex / membership / document rows.
    await db.delete(namespaces).where(inArray(namespaces.id, createdNamespaceIds)).catch(() => {});
  }
});

async function seedUser(): Promise<{ userId: string; bearer: string }> {
  const [user] = await db
    .insert(users)
    .values({
      email: `writegate-${crypto.randomUUID()}@example.com`,
      emailVerifiedAt: new Date(),
    } as typeof users.$inferInsert)
    .returning();
  await ensureUserNamespace(user.id);
  createdUserIds.push(user.id);
  return { userId: user.id, bearer: signSessionToken(user.id) };
}

async function seedMemex(opts: { visibility: "public" | "private"; isFeaturedDemo: boolean }) {
  const owner = await seedUser();
  const created = await createOrgForUser({
    slug: `wg-${crypto.randomUUID().slice(0, 8)}`,
    name: "Write Gate Co",
    userId: owner.userId,
  });
  createdNamespaceIds.push(created.namespace.id);
  const [memex] = await db
    .insert(memexes)
    .values({
      namespaceId: created.namespace.id,
      slug: "main",
      name: "Write Gate",
      visibility: opts.visibility,
      isFeaturedDemo: opts.isFeaturedDemo,
    })
    .returning();
  const [doc] = await db
    .insert(documents)
    .values({ memexId: memex.id, handle: "spec-1", title: "Original title", docType: "spec" })
    .returning();
  return { owner, base: `/api/${created.namespace.slug}/${memex.slug}`, docId: doc.id, memexId: memex.id };
}

function req(path: string, init: RequestInit & { bearer?: string } = {}): Promise<Response> {
  const headers = new Headers(init.headers ?? {});
  if (init.bearer) headers.set("Authorization", `Bearer ${init.bearer}`);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  headers.set("Host", "memex.ai");
  return Promise.resolve(app.request(path, { ...init, headers }));
}

async function titleOf(docId: string): Promise<string> {
  const [row] = await db.select({ title: documents.title }).from(documents).where(eq(documents.id, docId));
  return row.title;
}

describe("strict session middleware — write gate (spec-596 t-1)", () => {
  let featured: Awaited<ReturnType<typeof seedMemex>>;
  let reader: { userId: string; bearer: string };

  beforeAll(async () => {
    featured = await seedMemex({ visibility: "public", isFeaturedDemo: true });
    reader = await seedUser();
  });

  it("refuses a read-only caller's write with 403 + the MCP read-only message, and writes nothing (ac-1, ac-7)", async () => {
    tagAc(AC_REFUSED);
    tagAc(AC_403_MESSAGE);

    const res = await req(`${featured.base}/docs/${featured.docId}/title`, {
      method: "POST",
      bearer: reader.bearer,
      body: JSON.stringify({ title: "Rewritten by a reader" }),
    });

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: READ_ONLY_PUBLIC_MESSAGE });
    expect(await titleOf(featured.docId)).toBe("Original title");
  });

  it("refuses every mutating verb, not just POST (ac-9)", async () => {
    tagAc(AC_GATE_SCOPE);

    for (const method of ["PUT", "PATCH", "DELETE"]) {
      const res = await req(`${featured.base}/docs/${featured.docId}/title`, {
        method,
        bearer: reader.bearer,
        body: JSON.stringify({ title: "x" }),
      });
      expect(res.status, method).toBe(403);
    }
  });

  it("still lets the read-only caller READ (ac-9)", async () => {
    tagAc(AC_GATE_SCOPE);

    const res = await req(`${featured.base}/docs/${featured.docId}`, { bearer: reader.bearer });
    expect(res.status).toBe(200);
  });

  it("lets a member write exactly as before (ac-2)", async () => {
    tagAc(AC_MEMBERS_UNCHANGED);

    const res = await req(`${featured.base}/docs/${featured.docId}/title`, {
      method: "POST",
      bearer: featured.owner.bearer,
      body: JSON.stringify({ title: "Renamed by a member" }),
    });
    expect(res.status).toBe(200);
    expect(await titleOf(featured.docId)).toBe("Renamed by a member");
  });

  it("keeps std-7's 404 for a caller who cannot read the Memex at all (ac-8)", async () => {
    tagAc(AC_PRIVATE_404);

    const priv = await seedMemex({ visibility: "private", isFeaturedDemo: false });
    const res = await req(`${priv.base}/docs/${priv.docId}/title`, {
      method: "POST",
      bearer: reader.bearer,
      body: JSON.stringify({ title: "x" }),
    });
    expect(res.status).toBe(404);
    expect(await titleOf(priv.docId)).toBe("Original title");
  });

  // dec-3: the read-semantics POSTs stay open to a read-only caller. Each is
  // asserted NOT refused by the gate; the handler's own answer is what comes back.
  it("lets a read-only caller send the presence heartbeat (ac-11)", async () => {
    tagAc(AC_OPT_OUTS);

    const res = await req(`${featured.base}/presence`, {
      method: "POST",
      bearer: reader.bearer,
      body: JSON.stringify({ ref: "spec-1" }),
    });
    expect(res.status).toBe(200);
  });

  it("lets a read-only caller record the QA-reports read receipt (ac-11)", async () => {
    tagAc(AC_OPT_OUTS);

    const res = await req(`${featured.base}/qa-reports/view`, { method: "POST", bearer: reader.bearer });
    expect(res.status).toBe(200);
  });

  it("lets a read-only caller reach the in-app agent, which keeps its own read-only mode (ac-11)", async () => {
    tagAc(AC_OPT_OUTS);

    // An invalid body: a 400 from the handler proves the gate let the request
    // through (the gate would have answered 403 first).
    const res = await req(`${featured.base}/llm/conversations`, {
      method: "POST",
      bearer: reader.bearer,
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
  });

  it("lets a read-only caller run the batched plan-readiness read (ac-12)", async () => {
    tagAc(AC_READINESS);

    // POST only because the id list can outgrow a query string; it reads.
    const res = await req(`${featured.base}/execution-plans/readiness`, {
      method: "POST",
      bearer: reader.bearer,
      body: JSON.stringify({ taskIds: [] }),
    });
    expect(res.status).toBe(200);
  });

  it("refuses a reader whose read-only access comes from a visited pin, not only a featured entry (ac-1)", async () => {
    tagAc(AC_REFUSED);

    const visited = await seedMemex({ visibility: "public", isFeaturedDemo: false });
    await recordPublicMemexVisit(reader.userId, visited.memexId);
    const res = await req(`${visited.base}/docs/${visited.docId}/title`, {
      method: "POST",
      bearer: reader.bearer,
      body: JSON.stringify({ title: "Rewritten by a visitor" }),
    });
    expect(res.status).toBe(403);
    expect(await titleOf(visited.docId)).toBe("Original title");
  });
});
