// End-to-end integration tests for the spec-64 t-1 REST search route.
//
//   GET /api/:namespace/:memex/search?q=&kind=&limit=
//
// These hit a REAL Postgres through the full Hono app + middleware stack
// (memexResolver → publicSessionMiddleware → resolveReadableMemexId →
// searchMemex). The route is a thin REST surface over searchMemex; the search
// core itself is covered by services/memex-search.integration.test.ts. Here we
// pin the HTTP contract: the `{ jumpTo, assigned, content }` envelope, UUID
// stripping, param forwarding, the unknown-tenant 404, the FTS-only fallback,
// draft inclusion, and archived exclusion.
//
// EMBEDDING_DISABLED=1 (hoisted below) forces resolveEmbeddingProvider() to
// return null for the whole file, so every request here runs the FTS-only path
// — deterministic and zero external API calls. ac-11 asserts that path 200s
// with content; the other ACs ride the same FTS arm, which is sufficient since
// the route forwards the same options regardless of provider.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { inArray, sql } from "drizzle-orm";

vi.hoisted(() => {
  // Force auth-mode session middleware so per-user Bearer tokens are honored
  // (mirrors public-content-read.integration.test.ts), and disable the
  // embedding provider so searchMemex runs FTS-only (ac-11 path).
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
  process.env.EMBEDDING_DISABLED = "1";
  return undefined;
});

import { db } from "../db/connection.js";
import { app } from "../app.js";
import { documents } from "../db/schema.js";
import { makeTestMemexWithDevAdmin } from "../services/test-helpers.js";
import { createDocDraft } from "../services/documents.js";
import { createStandard } from "../services/standards.js";
import { upsertUserByEmail } from "../services/users.js";
import { assign } from "../services/doc-assignees.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { tagAc } from "@memex-ai-ac/vitest";

// spec-64 — full canonical AC refs (…/acs/ac-N), never the bare handle.
const AC = (n: number) =>
  `mindset-prod/memex-building-itself/specs/spec-64/acs/ac-${n}`;
// spec-590 dec-17: ⌘K never lists one doc in both Jump to and content.
const AC_590_51 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-51";
// spec-590 t-29: searchMemex finds a Spec by its number; ⌘K's number jump is unchanged.
const AC_590_52 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-52";

interface ContentHit {
  kind: string;
  path: string;
  title: string;
  status: string;
  score: number;
  matchingSections: Array<{ id: string; sectionType: string }>;
  id?: unknown;
  parentDocId?: unknown;
  // spec-285: WHO/WHEN ride through the Omit projection into the wire shape.
  authorName?: string | null;
  lastUpdatedAt?: string | null;
}

interface SearchEnvelope {
  jumpTo: unknown;
  assigned: unknown;
  content: ContentHit[];
}

const createdDocIds: string[] = [];
let memexId: string;
let nsSlug: string;
// Bearer for dev@memex.ai, whom makeTestMemexWithDevAdmin enrols as an
// administrator member of the seeded (private-by-default) memex. We
// authenticate as that member so the read gate grants access.
let memberBearer: string;

// A unique token we can search for deterministically via FTS.
const TOKEN = "spec64searchroutetoken";

// spec-64 t-2 fixtures. A distinctive Spec title-substring (ac-18) that is ALSO
// a unique FTS token in the body, so one query proves the title appears in
// jumpTo AND the body hit appears in content within the same response.
const JUMP_TITLE_TOKEN = "Zorptastic";
// The exact handle of the title-substring Spec (ac-17 exact-handle jump).
let jumpSpecHandle: string;
// A Spec assigned to the dev user, surfaced by `@dev` (ac-19).
const ASSIGNED_TITLE = "Assigned spec for s64 t2";
let assignedSpecHandle: string;

beforeAll(async () => {
  const made = await makeTestMemexWithDevAdmin("s64");
  memexId = made.memexId;
  nsSlug = made.slug;

  const devUser = await upsertUserByEmail("dev@memex.ai");
  memberBearer = signSessionToken(devUser.id);

  // A DRAFT spec whose content carries the unique token (ac-13).
  const draftSpec = await createDocDraft(
    memexId,
    "Draft spec for search",
    `Overview mentions ${TOKEN} prominently.`,
    "spec",
  );
  createdDocIds.push(draftSpec.id);

  // A standard carrying the same token in a section (for the kind filter test).
  const std = await createStandard(memexId, {
    title: "Search standard",
    sections: [{ sectionType: "do", content: `Always ${TOKEN} when searching.` }],
  });
  createdDocIds.push(std.id);

  // An ARCHIVED spec carrying the token — must NOT appear (ac-14).
  const archivedSpec = await createDocDraft(
    memexId,
    "Archived spec for search",
    `This archived doc also mentions ${TOKEN}.`,
    "spec",
  );
  createdDocIds.push(archivedSpec.id);
  // createDocDraft already seeds an `overview` section carrying TOKEN, so the
  // archived doc is FTS-matchable on its own — a second `overview` section would
  // collide (sections.ts enforces unique sectionType per doc).
  await db.execute(
    sql`UPDATE documents SET archived_at = now() WHERE id = ${archivedSpec.id}`,
  );

  // spec-64 t-2 (ac-17/ac-18): a Spec whose TITLE carries JUMP_TITLE_TOKEN and
  // whose body (the seeded overview) carries the same token. The title drives
  // the jumpTo title-substring lane; the body drives the content FTS lane — both
  // from one query. We capture its minted spec-N handle for the exact-handle
  // jump test (ac-17).
  const jumpSpec = await createDocDraft(
    memexId,
    `${JUMP_TITLE_TOKEN} jump-to spec`,
    `This spec body also mentions ${JUMP_TITLE_TOKEN} so FTS matches it.`,
    "spec",
  );
  createdDocIds.push(jumpSpec.id);
  jumpSpecHandle = jumpSpec.handle;

  // spec-590 dec-17: a Standard whose TEXT (not title) carries JUMP_TITLE_TOKEN, so the
  // same query still has a content hit once the route drops the jumped Spec from the
  // content tier (it is listed in jumpTo).
  const jumpStd = await createStandard(memexId, {
    title: "Jump body standard",
    sections: [{ sectionType: "do", content: `Name ${JUMP_TITLE_TOKEN} in the body only.` }],
  });
  createdDocIds.push(jumpStd.id);

  // spec-64 t-2 (ac-19): a Spec assigned to the dev user, surfaced by `@dev`
  // (dev@memex.ai → email local-part "dev"). assign() is the spec-118 service
  // the board uses; assignedBy is the dev user (self-assign).
  const assignedSpec = await createDocDraft(memexId, ASSIGNED_TITLE, "Body.", "spec");
  createdDocIds.push(assignedSpec.id);
  assignedSpecHandle = assignedSpec.handle;
  await assign(memexId, assignedSpec.id, devUser.id, devUser.id);
});

afterAll(async () => {
  if (createdDocIds.length) {
    await db
      .delete(documents)
      .where(inArray(documents.id, createdDocIds))
      .catch(() => {});
  }
});

// The seeded memex is private-by-default (memexes.visibility defaults to
// 'private'), so an anonymous request would 404 at the read gate (std-7). We
// authenticate every request as the dev member (admin of the seeded memex) via
// a signed session token — membership resolves the path memex in
// publicSessionMiddleware, granting the read.
function req(path: string): Promise<Response> {
  const headers = new Headers();
  headers.set("Host", "memex.ai");
  headers.set("Authorization", `Bearer ${memberBearer}`);
  return Promise.resolve(app.request(path, { method: "GET", headers }));
}

const searchUrl = (params: Record<string, string>) => {
  const qs = new URLSearchParams(params).toString();
  return `/api/${nsSlug}/main/search?${qs}`;
};

describe("spec-64 t-1 — REST search envelope (ac-6)", () => {
  it("responds 200 with a { jumpTo, assigned, content } body", async () => {
    tagAc(AC(6));
    const res = await req(searchUrl({ q: TOKEN }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as SearchEnvelope;
    // Envelope shape: exactly the three lanes, each an array.
    expect(Array.isArray(body.jumpTo)).toBe(true);
    expect(Array.isArray(body.assigned)).toBe(true);
    expect(Array.isArray(body.content)).toBe(true);
    // jumpTo + assigned are spec-64 t-2's lanes — empty in t-1.
    expect(body.jumpTo).toEqual([]);
    expect(body.assigned).toEqual([]);
    // content has at least the draft spec hit for the unique token.
    expect(body.content.length).toBeGreaterThan(0);
  });
});

describe("spec-64 t-1 — content hit shape + param forwarding (ac-7)", () => {
  it("content entries expose the public MemexSearchHit fields with NO UUIDs", async () => {
    tagAc(AC(7));
    const res = await req(searchUrl({ q: TOKEN }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as SearchEnvelope;
    expect(body.content.length).toBeGreaterThan(0);

    for (const hit of body.content) {
      // Public fields present.
      expect(hit).toHaveProperty("kind");
      expect(hit).toHaveProperty("path");
      expect(hit).toHaveProperty("title");
      expect(hit).toHaveProperty("status");
      expect(hit).toHaveProperty("score");
      expect(hit).toHaveProperty("matchingSections");
      // Internal doc UUIDs stripped (ac-7): the route drops `id` +
      // `parentDocId`. (matchingSections still carry their own section ids —
      // those are part of MemexSearchHit and out of scope for ac-7's strip,
      // which names exactly `id` and `parentDocId`.)
      expect(hit.id).toBeUndefined();
      expect(hit.parentDocId).toBeUndefined();
    }
  });

  it("forwards `kind` to searchMemex (kind=standard returns only standards)", async () => {
    tagAc(AC(7));
    const res = await req(searchUrl({ q: TOKEN, kind: "standard" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as SearchEnvelope;
    expect(body.content.length).toBeGreaterThan(0);
    for (const hit of body.content) {
      expect(hit.kind).toBe("standard");
    }
  });

  it("forwards `limit` to searchMemex (limit caps content length)", async () => {
    tagAc(AC(7));
    const res = await req(searchUrl({ q: TOKEN, limit: "1" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as SearchEnvelope;
    expect(body.content.length).toBeLessThanOrEqual(1);
  });

  it("an unknown namespace/memex returns 404", async () => {
    tagAc(AC(7));
    const res = await req(
      `/api/no-such-namespace-${Date.now()}/nope/search?q=${TOKEN}`,
    );
    expect(res.status).toBe(404);
  });
});

describe("spec-64 t-1 — FTS-only fallback when vector disabled (ac-11)", () => {
  it("responds 200 with FTS content even with no embedding provider", async () => {
    tagAc(AC(11));
    // EMBEDDING_DISABLED=1 is set for this whole file, so searchMemex resolved a
    // null provider and ran FTS-only. The route must still 200 with content.
    const res = await req(searchUrl({ q: TOKEN }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as SearchEnvelope;
    expect(body.content.length).toBeGreaterThan(0);
  });
});

describe("spec-64 t-1 — draft Specs are returned (ac-13)", () => {
  // spec-664: there is no draft phase any more; a new Spec starts in specify. The
  // claim stands for the first phase: a Spec just created is searchable.
  it("a new (specify) Spec matching the query appears in content", async () => {
    tagAc(AC(13));
    const res = await req(searchUrl({ q: TOKEN }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as SearchEnvelope;
    const draftHit = body.content.find(
      (h) => h.kind === "spec" && h.status === "specify",
    );
    expect(draftHit).toBeDefined();
  });
});

describe("spec-64 t-1 — archived docs excluded (ac-14)", () => {
  it("an archived spec matching the query does NOT appear", async () => {
    tagAc(AC(14));
    const res = await req(searchUrl({ q: TOKEN }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as SearchEnvelope;
    // The archived spec's title is unique; it must not surface.
    const archivedHit = body.content.find(
      (h) => h.title === "Archived spec for search",
    );
    expect(archivedHit).toBeUndefined();
  });
});

describe("spec-64 t-2 — exact handle surfaces in jumpTo (ac-17)", () => {
  it("typing a spec-N handle returns that exact entity in jumpTo", async () => {
    tagAc(AC(17));
    const res = await req(searchUrl({ q: jumpSpecHandle }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as SearchEnvelope;
    const jumpTo = body.jumpTo as ContentHit[];
    expect(Array.isArray(jumpTo)).toBe(true);
    // The exact-handle hit is present in jumpTo (not only in content).
    const hit = jumpTo.find((h) => h.path.endsWith(`/${jumpSpecHandle}`));
    expect(hit).toBeDefined();
    expect(hit?.kind).toBe("spec");
    // Public shape: no internal UUIDs leak through the jump lane either (ac-7).
    expect(hit?.id).toBeUndefined();
    expect(hit?.parentDocId).toBeUndefined();
  });
});

describe("spec-64 t-2 — title-substring in jumpTo + FTS hit in content (ac-18)", () => {
  it("free text returns a Spec title match in jumpTo AND other content hits in one response", async () => {
    tagAc(AC(18));
    const res = await req(searchUrl({ q: JUMP_TITLE_TOKEN }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as SearchEnvelope;

    // jumpTo carries the Spec whose TITLE contains the query (case-insensitive
    // substring), scoped to docType='spec'.
    const jumpTo = body.jumpTo as ContentHit[];
    const jumpHit = jumpTo.find((h) => h.title.includes(JUMP_TITLE_TOKEN));
    expect(jumpHit).toBeDefined();
    expect(jumpHit?.kind).toBe("spec");

    // content carries the Standard that names the token in its text — same response.
    // The jumped Spec itself is not repeated there (spec-590 dec-17; see below).
    const contentHit = body.content.find((h) => h.title === "Jump body standard");
    expect(contentHit).toBeDefined();
  });

  it("title-substring is case-insensitive", async () => {
    tagAc(AC(18));
    const res = await req(searchUrl({ q: JUMP_TITLE_TOKEN.toLowerCase() }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as SearchEnvelope;
    const jumpTo = body.jumpTo as ContentHit[];
    const jumpHit = jumpTo.find((h) => h.title.includes(JUMP_TITLE_TOKEN));
    expect(jumpHit).toBeDefined();
  });
});

// spec-590 dec-17: searchMemex now matches Spec titles, so the content tier would list a
// Spec the Jump-to lane already offers. The route drops from content every doc that is in
// jumpTo; a decision or issue under that doc is a different hit and stays.
describe("spec-590 dec-17 — ⌘K never lists one doc in both Jump to and content (ac-51)", () => {
  it("a Spec found by its title is in jumpTo and not repeated in content", async () => {
    tagAc(AC_590_51);
    const res = await req(searchUrl({ q: JUMP_TITLE_TOKEN }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as SearchEnvelope;
    const jumpPaths = (body.jumpTo as ContentHit[]).map((h) => h.path);
    expect(jumpPaths.some((p) => p.endsWith(`/specs/${jumpSpecHandle}`))).toBe(true);
    expect(body.content.some((h) => jumpPaths.includes(h.path))).toBe(false);
    expect(body.content.length).toBeGreaterThan(0);
  });

  it("a Spec named by its exact handle is in jumpTo and not repeated in content", async () => {
    tagAc(AC_590_51);
    const res = await req(searchUrl({ q: jumpSpecHandle }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as SearchEnvelope;
    const jumpPaths = (body.jumpTo as ContentHit[]).map((h) => h.path);
    expect(jumpPaths.some((p) => p.endsWith(`/specs/${jumpSpecHandle}`))).toBe(true);
    expect(body.content.some((h) => jumpPaths.includes(h.path))).toBe(false);
  });

  it("a decision on a jumped Spec stays in content: only the doc itself is deduped", async () => {
    tagAc(AC_590_51);
    const word = `Quillfather${Date.now().toString(36)}`;
    const s = await createDocDraft(memexId, `${word} plan`, "Body.", "spec", [
      { title: `Should ${word} ship first?` },
    ]);
    createdDocIds.push(s.id);
    const res = await req(searchUrl({ q: word }));
    const body = (await res.json()) as SearchEnvelope;
    expect((body.jumpTo as ContentHit[]).map((h) => h.path)).toEqual([expect.stringMatching(new RegExp(`/specs/${s.handle}$`))]);
    expect(body.content.map((h) => [h.kind, h.path])).toEqual([
      ["decision", expect.stringMatching(new RegExp(`/specs/${s.handle}/decisions/dec-1$`))],
    ]);
  });

  // t-27 review HIGH-1: the dedupe happens BEFORE the result cap. Deduping after it let
  // eight title hits fill content's eight places, then removed the five already in
  // jumpTo, so content kept three and a body-only Standard vanished.
  it("dedupes before the cap: content keeps every place, and a body-only Standard is still listed", async () => {
    tagAc(AC_590_51);
    const word = `Capfloe${Date.now().toString(36)}`;
    const SPECS = 10;
    for (let i = 0; i < SPECS; i++) {
      const s = await createDocDraft(memexId, `${word} item ${String(i).padStart(2, "0")}`, "Body.", "spec");
      createdDocIds.push(s.id);
    }
    const std = await createStandard(memexId, {
      title: "Cap body standard",
      sections: [{ sectionType: "do", content: `The body alone names ${word}.` }],
    });
    createdDocIds.push(std.id);

    for (const limit of [8, 3]) {
      const res = await req(searchUrl({ q: word, limit: String(limit) }));
      expect(res.status).toBe(200);
      const body = (await res.json()) as SearchEnvelope;
      const jumpPaths = (body.jumpTo as ContentHit[]).map((h) => h.path);
      expect(jumpPaths).toHaveLength(5);
      expect(body.content.some((h) => jumpPaths.includes(h.path))).toBe(false);
      const available = SPECS + 1 - jumpPaths.length;
      expect(body.content, `limit ${limit}`).toHaveLength(Math.min(limit, available));
      if (limit >= available) {
        expect(body.content.some((h) => h.title === "Cap body standard")).toBe(true);
      }
    }
  });
});

describe("spec-64 t-2 — @name returns that member's assigned Specs (ac-19)", () => {
  it("typing @dev returns the Spec assigned to dev@memex.ai in assigned", async () => {
    tagAc(AC(19));
    // dev@memex.ai has no display name, so @dev matches the email local-part.
    const res = await req(searchUrl({ q: "@dev" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as SearchEnvelope;
    const assigned = body.assigned as ContentHit[];
    expect(Array.isArray(assigned)).toBe(true);
    const hit = assigned.find((h) => h.path.endsWith(`/${assignedSpecHandle}`));
    expect(hit).toBeDefined();
    expect(hit?.kind).toBe("spec");
    // Public shape preserved on the assigned lane too (ac-7).
    expect(hit?.id).toBeUndefined();
    expect(hit?.parentDocId).toBeUndefined();
  });

  it("a non-@ query leaves assigned empty", async () => {
    tagAc(AC(19));
    const res = await req(searchUrl({ q: JUMP_TITLE_TOKEN }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as SearchEnvelope;
    expect(body.assigned).toEqual([]);
  });

  it("@<nobody> resolves to no members and returns empty assigned", async () => {
    tagAc(AC(19));
    const res = await req(searchUrl({ q: "@nosuchpersonzzz" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as SearchEnvelope;
    expect(body.assigned).toEqual([]);
  });
});

// spec-191: full canonical AC ref for the number-jump follow-on.
const AC191 = (n: number) =>
  `mindset-prod/memex-building-itself/specs/spec-191/acs/ac-${n}`;

describe("spec-191 — number jump is additive to jumpTo; content tier unchanged (ac-6)", () => {
  it("a numeric query surfaces the number jump in jumpTo while the content FTS lane is untouched", async () => {
    tagAc(AC191(6));
    // A dedicated Spec whose body carries no digit token, so the content FTS lane
    // finds nothing for a bare number — proving the number jump is purely additive
    // to the jumpTo lane and never altered searchMemex (FTS + pgvector + RRF).
    const numSpec = await createDocDraft(
      memexId,
      "Number jump route target",
      "Body without any digit token.",
      "spec",
    );
    createdDocIds.push(numSpec.id);
    const num = Number(numSpec.handle.split("-")[1]);

    const res = await req(searchUrl({ q: String(num) }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as SearchEnvelope;

    // The number jump reaches the human ⌘K palette through the REST route.
    const jumpTo = body.jumpTo as ContentHit[];
    const jumpHit = jumpTo.find((h) => h.path.endsWith(`/specs/${numSpec.handle}`));
    expect(jumpHit).toBeDefined();
    expect(jumpHit?.kind).toBe("spec");
    // Public shape preserved (no UUIDs leak through the jump lane).
    expect(jumpHit?.id).toBeUndefined();

    // ⌘K's content tier is unchanged: the Spec does NOT appear as a content hit. Since
    // spec-590 t-29 (ac-52) searchMemex resolves numbers too, through the same lookup;
    // the route passes the jumpTo doc ids as excludeDocIds, so content never repeats it.
    const inContent = body.content.find((h) =>
      h.path.endsWith(`/specs/${numSpec.handle}`),
    );
    expect(inContent).toBeUndefined();
  });
});

// spec-590 t-29 (ac-52): searchMemex now resolves a number with the Jump-to lane's own
// lookup. ⌘K must not change: the number jump stays in jumpTo, at its spec-191 score,
// and the content tier never lists the same Spec again (the dec-17 / t-27 rule).
describe("spec-590 t-29 — ⌘K's number jump is unchanged and never repeated in content (ac-52)", () => {
  it("a bare number, a short handle and a full handle list the Spec once, in jumpTo", async () => {
    tagAc(AC_590_52);
    tagAc(AC_590_51);
    const numSpec = await createDocDraft(memexId, "Number jump dedupe target", "Body without any digit token.", "spec");
    createdDocIds.push(numSpec.id);
    const num = Number(numSpec.handle.split("-")[1]);
    const isTarget = (h: ContentHit) => h.path.endsWith(`/specs/${numSpec.handle}`);

    for (const [q, score] of [[String(num), 0.9], [`s${num}`, 0.9], [numSpec.handle, 1]] as const) {
      const res = await req(searchUrl({ q }));
      expect(res.status).toBe(200);
      const body = (await res.json()) as SearchEnvelope;
      const jumpTo = (body.jumpTo as ContentHit[]).filter(isTarget);
      expect(jumpTo, `"${q}"`).toHaveLength(1);
      expect(jumpTo[0]).toMatchObject({ kind: "spec", score });
      expect(body.content.filter(isTarget), `"${q}"`).toEqual([]);
    }
  });

  // lookupByHandle used to take a doc's id from its LEFT-JOINed sections, so a doc with
  // none (a new milestone, a section-less Spec) jumped with a NULL id. That NULL reached
  // searchMemex's excludeDocIds as `NOT IN (NULL, …)`, which is never true, and emptied
  // content for any query that also jumped to such a doc.
  it("a section-less doc in jumpTo keeps its id, so content still lists the text hits", async () => {
    tagAc(AC_590_52);
    tagAc(AC_590_51);
    const big = 70000 + Math.floor(Math.random() * 9000);
    const [bare] = await db
      .insert(documents)
      .values({ memexId, handle: `spec-${big}`, title: "Section-less number target", docType: "spec" })
      .returning({ id: documents.id });
    createdDocIds.push(bare.id);
    const byText = await createDocDraft(memexId, "Section-less neighbour", `Its text says ${big}.`, "spec");
    createdDocIds.push(byText.id);

    const res = await req(searchUrl({ q: String(big) }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as SearchEnvelope;
    expect((body.jumpTo as ContentHit[]).map((h) => h.path)).toContain(`${nsSlug}/main/specs/spec-${big}`);
    expect(body.content.map((h) => h.path)).toEqual([`${nsSlug}/main/specs/${byText.handle}`]);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// spec-285 ac-3: the WHO/WHEN metadata added to MemexSearchHit rides through
// the REST route's `SearchContentHit = Omit<MemexSearchHit, "id"|"parentDocId">`
// projection with NO route change — every content hit exposes `authorName` and
// `lastUpdatedAt`, and a resolvable created_by surfaces a real name + ISO date.
// ─────────────────────────────────────────────────────────────────────────
const SPEC285_AC = (n: number) =>
  `mindset-prod/memex-building-itself/specs/spec-285/acs/ac-${n}`;

describe("spec-285 — REST search inherits author + timestamp (ac-3)", () => {
  it("every content hit exposes authorName + lastUpdatedAt, populated from created_by", async () => {
    tagAc(SPEC285_AC(3));
    const devUser = await upsertUserByEmail("dev@memex.ai");
    const expectedDisplay = devUser.name?.trim() || devUser.email;

    // Stamp a resolvable author on the token-bearing docs so the resolution path
    // (created_by_user_id → users.name ?? email) produces a concrete value.
    await db
      .update(documents)
      .set({ createdByUserId: devUser.id })
      .where(inArray(documents.id, createdDocIds));

    const res = await req(searchUrl({ q: TOKEN }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as SearchEnvelope & {
      content: Array<ContentHit & { authorName?: unknown; lastUpdatedAt?: unknown }>;
    };
    expect(body.content.length).toBeGreaterThan(0);

    for (const hit of body.content) {
      // Inheritance through Omit: the new fields are present on the wire shape.
      expect(hit).toHaveProperty("authorName");
      expect(hit).toHaveProperty("lastUpdatedAt");
    }

    // At least one hit resolved the stamped author to a concrete display + ISO date.
    const populated = body.content.find((h) => h.authorName === expectedDisplay);
    expect(populated).toBeDefined();
    expect(typeof populated!.lastUpdatedAt).toBe("string");
    expect(() => new Date(populated!.lastUpdatedAt as string).toISOString()).not.toThrow();
  });
});
