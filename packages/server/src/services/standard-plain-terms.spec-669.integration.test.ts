// spec-669 t-1 (dec-1, ac-6): a Standard stores a short name and one plain-language
// sentence. They are written by the agent that creates or changes the Standard, through
// the existing `standard` tool (a verb, not a new tool — std-54), and by a person in the
// web app; both go through the one service write, which goes through mutate() (std-8).
//
// DB-backed on purpose: the claim is that the values are STORED and come back on the
// list read the Standards page makes. A unit test on the validator could pass while the
// column, the projection or the verb wiring is missing.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { eq, inArray } from "drizzle-orm";
import { db } from "../db/connection.js";
import { documents, memexes, namespaces, orgs, orgMemberships, users } from "../db/schema.js";
import { createMcpServer } from "../mcp/tools.js";
import { createDocDraft, listDocs } from "./documents.js";
import {
  createStandard,
  setStandardPlainTerms,
  SHORT_NAME_MAX,
  PLAIN_SUMMARY_MAX,
} from "./standards.js";
import { bus, type ChangeEvent } from "./bus.js";
import { ValidationError } from "../types/errors.js";

const AC6 = "mindset-prod/memex-building-itself/specs/spec-669/acs/ac-6";

const created = { users: [] as string[], memexes: [] as string[], docs: [] as string[] };

afterAll(async () => {
  if (created.docs.length) {
    await db.delete(documents).where(inArray(documents.id, created.docs)).catch(() => {});
  }
  if (created.memexes.length) {
    await db.delete(memexes).where(inArray(memexes.id, created.memexes)).catch(() => {});
  }
  if (created.users.length) {
    await db.delete(users).where(inArray(users.id, created.users)).catch(() => {});
  }
});

// Per-worker-unique identifiers (std-37): parallel files never share a namespace slug.
function unique(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`.toLowerCase();
}

async function setupActor() {
  const slug = unique("s669");
  const [user] = await db
    .insert(users)
    .values({ email: `${slug}@memex.ai` } as never)
    .returning();
  created.users.push(user.id);
  const [ns] = await db.insert(namespaces).values({ slug, kind: "org" } as never).returning();
  const [org] = await db
    .insert(orgs)
    .values({ namespaceId: ns.id, name: `Test ${slug}` } as never)
    .returning();
  await db.update(namespaces).set({ ownerOrgId: org.id }).where(eq(namespaces.id, ns.id));
  const [memex] = await db
    .insert(memexes)
    .values({ name: `Test ${slug}`, slug: "main", namespaceId: ns.id } as never)
    .returning();
  created.memexes.push(memex.id);
  await db
    .insert(orgMemberships)
    .values({ userId: user.id, orgId: org.id, role: "administrator" } as never);
  return { userId: user.id, memexId: memex.id, memexArg: `${slug}/main` };
}

async function seedStandard(memexId: string, title: string) {
  const standard = await createStandard(memexId, {
    title,
    sections: [{ sectionType: "rule", content: "Every mutation goes through mutate()." }],
  });
  created.docs.push(standard.id);
  return standard;
}

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}

async function callTool(userId: string, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const server = createMcpServer(userId);
  const registry = (
    server as unknown as {
      _registeredTools: Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;
    }
  )._registeredTools;
  const tool = registry[name];
  if (!tool) throw new Error(`Tool not registered: ${name}`);
  return tool.handler(args, {} as unknown);
}

let actor: Awaited<ReturnType<typeof setupActor>>;
beforeAll(async () => {
  actor = await setupActor();
});

describe("spec-669 ac-6: a Standard stores a short name and a plain sentence", () => {
  it("a new Standard has neither, and the list read says so", async () => {
    tagAc(AC6);
    const standard = await seedStandard(actor.memexId, "Every mutation goes through mutate() and emits on the bus");
    const row = (await listDocs(actor.memexId, { docType: "standard" })).find((d) => d.id === standard.id);
    expect(row).toBeDefined();
    expect(row!.shortName).toBeNull();
    expect(row!.plainSummary).toBeNull();
  });

  it("stores both, trimmed, and returns them on the list read", async () => {
    tagAc(AC6);
    const standard = await seedStandard(actor.memexId, "Unauthorized resource access returns 404, not 403");
    const updated = await setStandardPlainTerms(actor.memexId, standard.id, {
      shortName: "  Hide what you can't see  ",
      plainSummary: " If someone has no access to a thing, answer as though it does not exist. ",
    });
    expect(updated.shortName).toBe("Hide what you can't see");
    expect(updated.plainSummary).toBe("If someone has no access to a thing, answer as though it does not exist.");

    const row = (await listDocs(actor.memexId, { docType: "standard" })).find((d) => d.id === standard.id);
    expect(row!.shortName).toBe("Hide what you can't see");
    expect(row!.plainSummary).toBe("If someone has no access to a thing, answer as though it does not exist.");
  });

  it("changes only the field that is passed, and an empty value clears it", async () => {
    tagAc(AC6);
    const standard = await seedStandard(actor.memexId, "Tenant routing is path-based");
    await setStandardPlainTerms(actor.memexId, standard.id, {
      shortName: "Paths, not subdomains",
      plainSummary: "A workspace lives at a path on the main domain.",
    });

    const renamed = await setStandardPlainTerms(actor.memexId, standard.id, { shortName: "One domain" });
    expect(renamed.shortName).toBe("One domain");
    expect(renamed.plainSummary).toBe("A workspace lives at a path on the main domain.");

    const cleared = await setStandardPlainTerms(actor.memexId, standard.id, { plainSummary: "   " });
    expect(cleared.shortName).toBe("One domain");
    expect(cleared.plainSummary).toBeNull();
  });

  it("refuses a value that is too long, a call that changes nothing, and a document that is not a Standard", async () => {
    tagAc(AC6);
    const standard = await seedStandard(actor.memexId, "Smoke tests are mandatory");
    await expect(
      setStandardPlainTerms(actor.memexId, standard.id, { shortName: "x".repeat(SHORT_NAME_MAX + 1) }),
    ).rejects.toThrow(ValidationError);
    await expect(
      setStandardPlainTerms(actor.memexId, standard.id, { plainSummary: "x".repeat(PLAIN_SUMMARY_MAX + 1) }),
    ).rejects.toThrow(ValidationError);
    await expect(setStandardPlainTerms(actor.memexId, standard.id, {})).rejects.toThrow(ValidationError);

    const spec = await createDocDraft(actor.memexId, "Not a standard", "purpose", "spec");
    created.docs.push(spec.id);
    await expect(
      setStandardPlainTerms(actor.memexId, spec.id, { shortName: "Nope" }),
    ).rejects.toThrow(ValidationError);

    // Nothing was written by any refused call.
    const [row] = await db.select().from(documents).where(eq(documents.id, standard.id));
    expect(row.shortName).toBeNull();
    expect(row.plainSummary).toBeNull();
  });

  it("the write goes through mutate(): it emits a document 'updated' event on the bus", async () => {
    tagAc(AC6);
    const standard = await seedStandard(actor.memexId, "Agent prompts live in markdown");
    const seen: ChangeEvent[] = [];
    const unsubscribe = bus.subscribe({ memexId: actor.memexId }, (event) => {
      if (event.docId === standard.id) seen.push(event);
    });
    try {
      await setStandardPlainTerms(
        actor.memexId,
        standard.id,
        { shortName: "Prompts are files" },
        { actorUserId: actor.userId, channel: "rest_ui" },
      );
    } finally {
      unsubscribe();
    }
    expect(seen.some((e) => e.entity === "document" && e.action === "updated")).toBe(true);
  });
});

describe("spec-669 ac-6: the existing standard tool writes them, with no new tool", () => {
  it("standard(verb: 'describe') sets both on the Standard named by ref", async () => {
    tagAc(AC6);
    const standard = await seedStandard(actor.memexId, "All LLM access goes through the metering wrapper");
    const ref = `${actor.memexArg}/standards/${standard.handle}`;
    const result = await callTool(actor.userId, "standard", {
      verb: "describe",
      ref,
      shortName: "One door to the model",
      plainSummary: "Every model call goes through one wrapper so its cost is always counted.",
    });
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    expect(result.content[0].text).toContain(ref);

    const [row] = await db.select().from(documents).where(eq(documents.id, standard.id));
    expect(row.shortName).toBe("One door to the model");
    expect(row.plainSummary).toBe("Every model call goes through one wrapper so its cost is always counted.");
  });

  it("describe with neither field is refused before any write", async () => {
    tagAc(AC6);
    const standard = await seedStandard(actor.memexId, "Charts share one palette");
    const result = await callTool(actor.userId, "standard", {
      verb: "describe",
      ref: `${actor.memexArg}/standards/${standard.handle}`,
    });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/shortName|plainSummary/);
  });

  it("creating a Standard tells its author to describe it, with the ref to use", async () => {
    tagAc(AC6);
    const result = await callTool(actor.userId, "create_doc", {
      memex: actor.memexArg,
      docType: "standard",
      title: "No real person names in a public workspace",
      purpose: "Anything written here can be read by anyone, so name roles, never people.",
    });
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    const text = result.content[0].text;
    const [row] = await db
      .select()
      .from(documents)
      .where(eq(documents.title, "No real person names in a public workspace"));
    created.docs.push(row.id);
    expect(text).toContain(`verb: "describe", ref: "${actor.memexArg}/standards/${row.handle}"`);

    // A Spec is not a Standard: it gets no such line.
    const spec = await callTool(actor.userId, "create_doc", {
      memex: actor.memexArg,
      title: "A Spec, not a rule",
      purpose: "purpose",
    });
    const [specRow] = await db.select().from(documents).where(eq(documents.title, "A Spec, not a rule"));
    created.docs.push(specRow.id);
    expect(spec.content[0].text).not.toContain('verb: "describe"');
  });

  it("no tool named for this was added", () => {
    tagAc(AC6);
    const server = createMcpServer(actor.userId);
    const names = Object.keys(
      (server as unknown as { _registeredTools: Record<string, unknown> })._registeredTools,
    );
    expect(names).toContain("standard");
    expect(names.filter((n) => /plain|short_?name|describe/i.test(n))).toEqual([]);
  });
});

// t-8: the web app's edit control. Same service as the tool verb, reached over HTTP
// with a session; the Memex comes from the URL.
describe("spec-669 ac-6: a person changes them in the web app", () => {
  let slug: string;
  let memexId: string;
  let standardId: string;

  beforeAll(async () => {
    slug = actor.memexArg.split("/")[0];
    memexId = actor.memexId;
    standardId = (await seedStandard(memexId, "Unauthorized access returns 404, not 403")).id;
  });

  const patch = async (path: string, body: unknown, opts: { signedIn?: boolean } = {}) => {
    const { app } = await import("../app.js");
    const { signSessionToken } = await import("./auth-jwt.js");
    return app.request(path, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        ...(opts.signedIn === false ? {} : { Authorization: `Bearer ${signSessionToken(actor.userId)}` }),
      },
      body: JSON.stringify(body),
    });
  };

  it("refuses a caller who is not signed in, and writes nothing", async () => {
    tagAc(AC6);
    const res = await patch(
      `/api/${slug}/main/standards/doc/${standardId}/plain-terms`,
      { shortName: "Anyone" },
      { signedIn: false },
    );
    expect(res.status).toBe(401);
    const [row] = (await listDocs(memexId, { docType: "standard" })).filter((d) => d.id === standardId);
    expect(row.shortName ?? null).toBeNull();
  });

  it("stores what was sent, through mutate(), and the list read returns it", async () => {
    tagAc(AC6);
    const events: ChangeEvent[] = [];
    const off = bus.subscribe({ memexId }, (e) => events.push(e));
    try {
      const res = await patch(`/api/${slug}/main/standards/doc/${standardId}/plain-terms`, {
        shortName: "  Hide what you may not see ",
        plainSummary: "A caller with no access is told the thing does not exist.",
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        id: standardId,
        shortName: "Hide what you may not see",
        plainSummary: "A caller with no access is told the thing does not exist.",
      });
    } finally {
      off();
    }
    expect(events.some((e) => e.entity === "document" && e.action === "updated" && e.docId === standardId)).toBe(true);

    const [row] = (await listDocs(memexId, { docType: "standard" })).filter((d) => d.id === standardId);
    expect(row).toMatchObject({ shortName: "Hide what you may not see" });
  });

  it("changes one field and leaves the other; an empty value clears it", async () => {
    tagAc(AC6);
    const res = await patch(`/api/${slug}/main/standards/doc/${standardId}/plain-terms`, { shortName: "" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      shortName: null,
      plainSummary: "A caller with no access is told the thing does not exist.",
    });
  });

  it("refuses a value that is too long or not text, and writes nothing", async () => {
    tagAc(AC6);
    const tooLong = await patch(`/api/${slug}/main/standards/doc/${standardId}/plain-terms`, { shortName: "x".repeat(61) });
    expect(tooLong.status).toBe(400);
    const notText = await patch(`/api/${slug}/main/standards/doc/${standardId}/plain-terms`, { plainSummary: 7 });
    expect(notText.status).toBe(400);
    const empty = await patch(`/api/${slug}/main/standards/doc/${standardId}/plain-terms`, {});
    expect(empty.status).toBe(400);
    const [row] = (await listDocs(memexId, { docType: "standard" })).filter((d) => d.id === standardId);
    expect(row).toMatchObject({ shortName: null, plainSummary: "A caller with no access is told the thing does not exist." });
  });

  it("a Standard in another Memex is not found through this one's URL", async () => {
    tagAc(AC6);
    const other = await setupActor();
    const elsewhere = await seedStandard(other.memexId, "Belongs to another Memex");
    const res = await patch(`/api/${slug}/main/standards/doc/${elsewhere.id}/plain-terms`, { shortName: "Mine now" });
    expect(res.status).toBe(404);
    const [row] = (await listDocs(other.memexId, { docType: "standard" })).filter((d) => d.id === elsewhere.id);
    expect(row.shortName ?? null).toBeNull();
  });
});
