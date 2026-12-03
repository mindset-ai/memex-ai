// spec-666 dec-4 — a signed-out reader of a PUBLIC Memex gets live updates on the
// Spec they are reading. Reproduced on prod (2026-12-02): the page's reads answered
// 200 anonymously while every change stream answered 401, so nothing moved until a
// manual refresh.
//
// Like analytics-cost-panel.anonymous.integration.test.ts, this file sets a
// non-empty GOOGLE_CLIENT_ID so isDevMode() is false: without that, dev auth would
// sign every request in as dev@memex.ai and "anonymous" could not be tested.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { inArray, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";

vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "stub-non-empty-for-spec666-anon-sse";
  return undefined;
});

import { db } from "../db/connection.js";
import { documents, memexes, namespaces, orgs } from "../db/schema.js";
import { app } from "../app.js";
import { isDevMode } from "../middleware/session.js";
import { createDocDraft } from "../services/documents.js";
import { createDecision } from "../services/decisions.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-666/acs/ac-${n}`;

let seq = 0;
function unique(prefix: string): string {
  seq += 1;
  return `${prefix}-${Date.now().toString(36)}-${seq}`.toLowerCase();
}

const apex = { headers: { Host: "memex.ai" } };
const createdMemexIds: string[] = [];
const createdNamespaceIds: string[] = [];

async function makeMemex(visibility: "public" | "private") {
  const slug = unique("s666-sse");
  return db.transaction(async (tx) => {
    const [ns] = await tx.insert(namespaces).values({ slug, kind: "org" }).returning();
    const [org] = await tx.insert(orgs).values({ namespaceId: ns.id, name: `Anon ${slug}` }).returning();
    await tx.update(namespaces).set({ ownerOrgId: org.id }).where(eq(namespaces.id, ns.id));
    const [memex] = await tx
      .insert(memexes)
      .values({ namespaceId: ns.id, slug: "main", name: "Main", visibility })
      .returning();
    createdMemexIds.push(memex.id);
    createdNamespaceIds.push(ns.id);
    return { memexId: memex.id, slug: ns.slug };
  });
}

let pub: { memexId: string; slug: string; docId: string };
let priv: { memexId: string; slug: string; docId: string };

beforeAll(async () => {
  const p = await makeMemex("public");
  const pd = await createDocDraft(p.memexId, "Public spec", "Readable by anyone.");
  pub = { ...p, docId: pd.id };
  const q = await makeMemex("private");
  const qd = await createDocDraft(q.memexId, "Private spec", "Members only.");
  priv = { ...q, docId: qd.id };
});

afterAll(async () => {
  // A leaked PUBLIC memex reds spec-111-visibility-schema elsewhere (std-37).
  if (createdMemexIds.length > 0) {
    await db.delete(documents).where(inArray(documents.memexId, createdMemexIds)).catch(() => {});
    await db.delete(memexes).where(inArray(memexes.id, createdMemexIds)).catch(() => {});
  }
  if (createdNamespaceIds.length > 0) {
    await db.delete(namespaces).where(inArray(namespaces.id, createdNamespaceIds)).catch(() => {});
  }
});

/** Read SSE frames until `predicate` matches one, or the timeout passes. */
async function readUntil(
  res: Response,
  predicate: (event: string, data: string) => boolean,
  onReady?: () => Promise<void>,
  timeoutMs = 4000,
): Promise<{ event: string; data: string } | null> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Date.now() + timeoutMs;
  try {
    while (Date.now() < deadline) {
      const chunk = await Promise.race([
        reader.read(),
        new Promise<null>((r) => setTimeout(() => r(null), Math.max(0, deadline - Date.now()))),
      ]);
      if (!chunk || chunk.done) return null;
      buffer += decoder.decode(chunk.value, { stream: true });
      const parts = buffer.split("\n\n");
      buffer = parts.pop() ?? "";
      for (const part of parts) {
        let event = "";
        let data = "";
        for (const line of part.split("\n")) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          if (line.startsWith("data:")) data += line.slice(5).trim();
        }
        if (event === "ready" && onReady) await onReady();
        if (predicate(event, data)) return { event, data };
      }
    }
    return null;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

describe("spec-666 dec-4 — anonymous live updates on a public Memex's Spec", () => {
  it("really is anonymous: dev-mode auth is OFF in this file", () => {
    tagAc(AC(10));
    expect(isDevMode()).toBe(false);
  });

  it("opens the per-doc stream for a PUBLIC Memex and delivers a decision created on that doc", async () => {
    tagAc(AC(10));
    tagAc(AC(1));
    const res = await app.request(`/api/${pub.slug}/main/docs/events/${pub.docId}?include=mutations`, apex);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");

    const hit = await readUntil(
      res,
      (event, data) => event === "doc_change" && data.includes('"entity":"decision"'),
      async () => {
        await createDecision(pub.memexId, pub.docId, "Probe decision", undefined, "agent", { channel: "mcp" });
      },
    );
    expect(hit).not.toBeNull();
    const parsed = JSON.parse(hit!.data) as { docId?: string; entity: string };
    expect(parsed.docId).toBe(pub.docId);
  });

  it("returns 404 (not 401/403) for a PRIVATE Memex", async () => {
    tagAc(AC(10));
    const res = await app.request(`/api/${priv.slug}/main/docs/events/${priv.docId}?include=mutations`, apex);
    expect(res.status).toBe(404);
  });

  it("returns 404 for a doc that is not in the path Memex (no cross-Memex subscribe)", async () => {
    tagAc(AC(10));
    const res = await app.request(`/api/${pub.slug}/main/docs/events/${priv.docId}?include=mutations`, apex);
    expect(res.status).toBe(404);
  });

  it("keeps the Memex-wide stream signed-in only", async () => {
    tagAc(AC(11));
    const res = await app.request(`/api/${pub.slug}/main/docs/events?include=mutations`, apex);
    expect(res.status).toBe(401);
    await res.body?.cancel().catch(() => {});
  });
});
