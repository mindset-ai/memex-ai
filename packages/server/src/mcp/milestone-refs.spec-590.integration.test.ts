// spec-590 t-4 — the milestone doc type end to end at the registration layer: a
// `documents` row minted with doc_type 'milestone' gets an `ms-N` handle, its
// canonical ref `<ns>/<mx>/milestones/ms-N` resolves, every response emits it under
// `milestones/` (never `docs/ms-N`), search and the ⌘K handle jump find it, and the
// existing `section` and `comment` MCP verbs accept it.
//
// Driven through createMcpServer's registered handlers so the production resolver
// wrapper (membership + tenancy, std-7) is the one in play. No milestone behaviour
// is exercised here — that is the milestone service's (t-6/t-12).

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { keyBetween } from "@memex/shared";
import {
  memexes,
  milestones,
  namespaces,
  orgs,
  orgMemberships,
  tags,
  users,
  docSections,
  docComments,
} from "../db/schema.js";
import { createMcpServer } from "./tools.js";
import { createDocDraft, nextMilestoneHandle } from "../services/documents.js";
import { resolveRef } from "../services/resolver.js";
import { resolveJumpTo, searchMemex } from "../services/memex-search.js";

const AC_36 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-36";
const AC_15 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-15";

const created = { users: [] as string[], namespaces: [] as string[] };

afterAll(async () => {
  if (created.namespaces.length) {
    await db.delete(namespaces).where(inArray(namespaces.id, created.namespaces)).catch(() => {});
  }
  if (created.users.length) {
    await db.delete(users).where(inArray(users.id, created.users)).catch(() => {});
  }
});

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}

async function callTool(tool: string, args: Record<string, unknown>): Promise<ToolResult> {
  const server = createMcpServer(userId);
  const registry = (
    server as unknown as {
      _registeredTools: Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;
    }
  )._registeredTools;
  return await registry[tool].handler(args, {} as unknown);
}

const text = (r: ToolResult) => r.content.map((c) => c.text).join("\n");

let userId: string;
let nsSlug: string;
let memexId: string;
let msHandle: string;
let msRef: string;

beforeAll(async () => {
  const [u] = await db
    .insert(users)
    .values({ email: `s590-ms-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@memex.ai` } as never)
    .returning();
  created.users.push(u.id);
  userId = u.id;

  const sub = `s590m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`.toLowerCase();
  const [ns] = await db.insert(namespaces).values({ slug: sub, kind: "org" }).returning();
  created.namespaces.push(ns.id);
  const [org] = await db.insert(orgs).values({ namespaceId: ns.id, name: `Test ${sub}` }).returning();
  await db.update(namespaces).set({ ownerOrgId: org.id }).where(eq(namespaces.id, ns.id));
  // spec-590 t-12: milestones are hidden in a Memex with the switch off (ac-38), so
  // this registration-layer suite runs with it on.
  const [m] = await db
    .insert(memexes)
    .values({ namespaceId: ns.id, slug: "main", name: "main", milestonesEnabled: true })
    .returning();
  await db.insert(orgMemberships).values({ userId, orgId: org.id, role: "member" });
  nsSlug = ns.slug;
  memexId = m.id;

  // A doc-N and a spec-N first, so the ms-N sequence is shown to be its own.
  await createDocDraft(memexId, "A runbook", "purpose", "document");
  await createDocDraft(memexId, "A Spec", "purpose", "spec");
  const ms = await createDocDraft(memexId, "Quarterly launch", "The need for the launch.", "milestone");
  msHandle = ms.handle;
  // The 1:1 milestones row the milestone service writes beside every milestone
  // document (t-12's `get` reads it); inserted directly, as this suite needs no
  // milestone behaviour.
  const [tag] = await db.insert(tags).values({ memexId, scope: "milestone", value: "quarterly-launch" }).returning();
  await db
    .insert(milestones)
    .values({ documentId: ms.id, memexId, tagId: tag.id, rankKey: keyBetween(null, null) });
  msRef = `${nsSlug}/main/milestones/${msHandle}`;
});

describe("ms-N handle sequence (ac-36)", () => {
  it("a milestone row is minted ms-1, independent of the doc-N and spec-N sequences", () => {
    tagAc(AC_36);
    expect(msHandle).toBe("ms-1");
  });

  it("nextMilestoneHandle continues the ms-N sequence", async () => {
    tagAc(AC_36);
    expect(await nextMilestoneHandle(memexId)).toBe("ms-2");
  });
});

describe("milestones/ms-N resolves (ac-36)", () => {
  it("the canonical ref resolves to the milestone row with the milestone kind", async () => {
    tagAc(AC_36);
    const res = await resolveRef(msRef);
    expect("found" in res && res.entity.kind).toBe("milestone");
    expect("found" in res && res.entity.kind === "milestone" && res.entity.row.handle).toBe(msHandle);
  });

  it("the same handle under docs/ is refused by the grammar, never resolved", async () => {
    tagAc(AC_36);
    const res = await resolveRef(`${nsSlug}/main/docs/${msHandle}`);
    expect("notFound" in res && res.reason).toMatch(/^parse_error/);
  });

  it("get on the milestone ref leads with the milestones/ ref and never emits docs/ms-N", async () => {
    tagAc(AC_36);
    const res = await callTool("get", { ref: msRef });
    expect(res.isError, text(res)).toBeFalsy();
    expect(text(res)).toContain(msRef);
    expect(text(res)).not.toMatch(/\/docs\/ms-\d/);
  });
});

describe("search and the handle jump find a milestone (ac-36)", () => {
  it("searchMemex on the exact ms-N handle returns the milestone hit", async () => {
    tagAc(AC_36);
    const hits = await searchMemex(memexId, msHandle, { disableVector: true });
    expect(hits[0]?.kind).toBe("milestone");
    expect(hits[0]?.path).toBe(msRef);
    expect(hits[0]?.strategies).toEqual(["handle"]);
  });

  it("the jump lane resolves ms-1, ms1 and 'ms 1' to the milestone", async () => {
    tagAc(AC_36);
    for (const query of ["ms-1", "ms1", "ms 1", "MS-1"]) {
      const hits = await resolveJumpTo(memexId, query);
      expect(hits.map((h) => h.path), query).toContain(msRef);
    }
  });

  it("a bare number fans out to the milestone too, ranked after the other kinds", async () => {
    tagAc(AC_36);
    const hits = await resolveJumpTo(memexId, "1");
    const paths = hits.map((h) => h.path);
    expect(paths).toContain(msRef);
    expect(paths.filter((p) => /\/(specs|docs)\/(spec|doc)-1$/.test(p))).toHaveLength(2);
    const msHit = hits.find((h) => h.path === msRef);
    const others = hits.filter((h) => h.path !== msRef && h.strategies.includes("handle"));
    for (const o of others) expect(o.score).toBeGreaterThan(msHit!.score);
  });

  it("an unscoped full-text search reaches a milestone's sections", async () => {
    tagAc(AC_36);
    const hits = await searchMemex(memexId, "launch", { disableVector: true });
    expect(hits.map((h) => h.path)).toContain(msRef);
  });

  it("kind 'milestone' scopes the search to milestones", async () => {
    tagAc(AC_36);
    // A non-milestone document matching the same query, so the scope has
    // something to exclude.
    await createDocDraft(memexId, "Launch runbook", "Steps for the launch.", "document");
    const unscoped = await searchMemex(memexId, "launch", { disableVector: true });
    expect(unscoped.some((h) => h.kind !== "milestone")).toBe(true);

    const hits = await searchMemex(memexId, "launch", { disableVector: true, kind: "milestone" });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.map((h) => h.path)).toContain(msRef);
    expect(hits.every((h) => h.kind === "milestone")).toBe(true);
  });
});

describe("section and comment verbs accept a milestone ref (ac-15, ac-36)", () => {
  let sectionRef: string;

  it("section add on the milestone ref writes an ordinary doc section and emits a milestones/ child ref", async () => {
    tagAc(AC_15);
    tagAc(AC_36);
    const res = await callTool("section", {
      verb: "add",
      ref: msRef,
      sectionType: "problem",
      title: "Problem space",
      content: "Launch teams copy numbers by hand.",
    });
    expect(res.isError, text(res)).toBeFalsy();
    const match = text(res).match(new RegExp(`${msRef}/sections/s-\\d+`));
    expect(match, text(res)).not.toBeNull();
    sectionRef = match![0];
    expect(text(res)).not.toMatch(/\/docs\/ms-\d/);
  });

  it("section update on a milestone section ref edits it", async () => {
    tagAc(AC_15);
    const res = await callTool("section", { verb: "update", ref: sectionRef, content: "Numbers go stale." });
    expect(res.isError, text(res)).toBeFalsy();
    const seq = Number(sectionRef.split("s-").pop());
    const doc = await resolveRef(msRef);
    const docId = "found" in doc ? doc.entity.row.id : "";
    const [row] = await db
      .select()
      .from(docSections)
      .where(and(eq(docSections.docId, docId), eq(docSections.seq, seq)));
    expect(row.content).toBe("Numbers go stale.");
    expect(row.sectionType).toBe("problem");
  });

  let commentRef: string;

  it("comment add on a milestone section posts a comment and emits a milestones/ comment ref", async () => {
    tagAc(AC_36);
    // comment(verb: "add") targets a section, decision or task (as on a Spec).
    const res = await callTool("comment", { verb: "add", ref: sectionRef, content: "Who signs this off?" });
    expect(res.isError, text(res)).toBeFalsy();
    const match = text(res).match(new RegExp(`${msRef}/comments/c-\\d+`));
    expect(match, text(res)).not.toBeNull();
    commentRef = match![0];
    expect(text(res)).not.toMatch(/\/docs\/ms-\d/);
    const rows = await db.select().from(docComments).where(eq(docComments.memexId, memexId));
    expect(rows.some((c) => c.content === "Who signs this off?")).toBe(true);
  });

  it("list(of: comments) takes the milestone ref (the doc-scoped path)", async () => {
    tagAc(AC_36);
    const res = await callTool("list", { of: "comments", ref: msRef });
    expect(res.isError, text(res)).toBeFalsy();
    expect(text(res)).toContain("Who signs this off?");
    expect(text(res)).not.toMatch(/\/docs\/ms-\d/);
  });

  it("comment resolve takes a milestone comment ref", async () => {
    tagAc(AC_36);
    const res = await callTool("comment", { verb: "resolve", ref: commentRef });
    expect(res.isError, text(res)).toBeFalsy();
    expect(text(res)).toContain(commentRef);
  });
});

// spec-603 t-8 (spec-598 issue-2): `section add` on a milestone ref keeps the page's need
// contract (services/milestones/sections.ts): only the suggested keys and `custom`, a used
// suggested key refused by name, and repeats of `custom` numbered rather than colliding.
describe("section add on a milestone ref keeps the need's contract (spec-603)", () => {
  const AC_6 = "mindset-prod/memex-building-itself/specs/spec-603/acs/ac-6";

  it("refuses a key that is not a need section, naming the ones it takes", async () => {
    tagAc(AC_6);
    const res = await callTool("section", { verb: "add", ref: msRef, sectionType: "goals_and_metrics", content: "x" });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("custom");
  });

  it("refuses a suggested key the need already uses, naming the section", async () => {
    tagAc(AC_6);
    const res = await callTool("section", { verb: "add", ref: msRef, sectionType: "problem", content: "Again." });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain('already has a "Problem space" section');
  });

  it("numbers a second own section instead of colliding, and titles a suggested key by default", async () => {
    tagAc(AC_6);
    const first = await callTool("section", { verb: "add", ref: msRef, sectionType: "custom", title: "Pricing", content: "a" });
    const second = await callTool("section", { verb: "add", ref: msRef, sectionType: "custom", title: "Legal", content: "b" });
    const goals = await callTool("section", { verb: "add", ref: msRef, sectionType: "goals", content: "c" });
    for (const r of [first, second, goals]) expect(r.isError, text(r)).toBeFalsy();
    const doc = await resolveRef(msRef);
    const docId = "found" in doc ? doc.entity.row.id : "";
    const rows = await db.select().from(docSections).where(eq(docSections.docId, docId));
    expect(rows.map((r) => r.sectionType)).toEqual(expect.arrayContaining(["custom", "custom-2", "goals"]));
    expect(rows.find((r) => r.sectionType === "goals")?.title).toBe("Design goals");
  });
});
