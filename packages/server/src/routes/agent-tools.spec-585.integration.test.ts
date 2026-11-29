// spec-585 t-3 (dec-3, std-38 cl-6): the in-app agent tool surface gates every call
// server-side — mode scope, write capability, the done-phase guard and tenancy (spec-651
// removed the reviewer-role gate: every writing member may do everything on every Spec) — and attributes what it writes to the user on the in_app_agent channel.
//
// Real Postgres, real handlers. Only canWriteMemex is stubbed (its membership logic has
// its own suites) so one test can be a writer and the next a non-writer. The route is
// called directly, the way a tampered page could call it: nothing here goes through a
// model or a tool definition filter.
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { docSections, documents, memexes, namespaces, users } from "../db/schema.js";
import { makeTestMemex } from "../services/test-helpers.js";
import { agentToolsRouter } from "./agent-tools.js";
import { seedDefaultFacetsForOwner } from "../services/default-facets.js";
import { ownerForMemex } from "../services/shared/memex-ownership.js";

const canWrite = vi.hoisted(() => ({ value: true }));
vi.mock("../mcp/auth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../mcp/auth.js")>()),
  canWriteMemex: vi.fn(async () => canWrite.value),
}));

const SPEC = "mindset-prod/memex-building-itself/specs/spec-585";
const AC = (n: number) => `${SPEC}/acs/ac-${n}`;

let memexId: string;
let otherMemexId: string;
let nsSlug: string;
let editorId: string;
let memberId: string;
let specRef: string;
let specId: string;
const createdUsers: string[] = [];

function app(userId: string, boundMemex = memexId) {
  const a = new Hono();
  a.use(
    "*",
    createMiddleware(async (c, next) => {
      c.set("user" as never, { id: userId, email: `${userId}@example.com`, name: "Agent User", status: "active" });
      c.set("currentMemexId" as never, boundMemex);
      await next();
    }),
  );
  a.route("/api/:namespace/:memex/t", agentToolsRouter);
  return a;
}

async function exec(userId: string, body: Record<string, unknown>, boundMemex?: string) {
  const res = await app(userId, boundMemex).request("/api/acme/main/t/execute", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as { result?: string; error?: string } };
}

async function newUser(): Promise<string> {
  const [u] = await db.insert(users).values({ email: `agent-tools-${randomUUID()}@example.com` } as never).returning();
  createdUsers.push(u.id);
  return u.id;
}

beforeAll(async () => {
  memexId = await makeTestMemex("agt");
  otherMemexId = await makeTestMemex("agt-other");
  const [row] = await db
    .select({ ns: namespaces.slug, mx: memexes.slug })
    .from(memexes)
    .innerJoin(namespaces, eq(namespaces.id, memexes.namespaceId))
    .where(eq(memexes.id, memexId));
  nsSlug = `${row.ns}/${row.mx}`;
  editorId = await newUser();
  memberId = await newUser();

  // The creation agent's surface creates the Spec; its creator is seeded as editor.
  const created = await exec(editorId, {
    mode: "creation",
    toolName: "create_doc",
    input: { memex: nsSlug, title: "Agent tools gate fixture", purpose: "A Spec the gate tests act on." },
  });
  expect(created.status, created.json.error).toBe(200);
  const handle = /spec-\d+/.exec(created.json.result ?? "")?.[0];
  expect(handle).toBeTruthy();
  specRef = `${nsSlug}/specs/${handle}`;
  const [doc] = await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.memexId, memexId), eq(documents.handle, handle!)));
  specId = doc.id;
});

afterAll(async () => {
  await db.delete(memexes).where(inArray(memexes.id, [memexId, otherMemexId])).catch(() => {});
  if (createdUsers.length) await db.delete(users).where(inArray(users.id, createdUsers)).catch(() => {});
});

describe("mode scope — a tool outside the agent's mode is refused even when called directly", () => {
  it("the drift agent cannot create a Spec; the issues agent cannot add a section", async () => {
    tagAc(AC(20));
    tagAc(AC(4));
    canWrite.value = true;
    const drift = await exec(editorId, { mode: "drift", toolName: "create_doc", input: { memex: nsSlug, title: "x", purpose: "y" } });
    expect(drift.status).toBe(403);
    expect(drift.json.error).toMatch(/not available in drift mode/);
    const issues = await exec(editorId, { mode: "issues", toolName: "section", input: { verb: "add", ref: specRef, sectionType: "x", content: "y" } });
    expect(issues.status).toBe(403);
  });

  it("the creation agent cannot reach build-phase task tools", async () => {
    tagAc(AC(20));
    const r = await exec(editorId, { mode: "creation", toolName: "task", input: { verb: "create", ref: specRef, title: "t", description: "d" } });
    expect(r.status).toBe(403);
    expect(r.json.error).toMatch(/not available in creation mode/);
  });

  it("no in-app agent may run the milestone tool, whatever its mode (spec-603)", async () => {
    tagAc(AC(20));
    canWrite.value = true;
    for (const body of [
      { mode: "spec", docId: specId },
      { mode: "creation" },
      { mode: "drift" },
      {},
    ]) {
      const r = await exec(editorId, { ...body, toolName: "milestone", input: { verb: "create", memex: nsSlug, title: "m" } });
      expect(r.status, JSON.stringify(body)).toBe(403);
      expect(r.json.error).toMatch(/not available to the in-app agent/);
    }
  });

  it("the creation surface refuses pause / unpause / proceed on the spec tool (spec-589)", async () => {
    tagAc(AC(20));
    canWrite.value = true;
    for (const verb of ["pause", "unpause", "proceed"]) {
      const viaMode = await exec(editorId, { mode: "creation", toolName: "spec", input: { verb, ref: specRef, reason: "r" } });
      expect(viaMode.status, verb).toBe(403);
      const legacy = await exec(editorId, { toolName: "spec", input: { verb, ref: specRef, reason: "r" } });
      expect(legacy.status, verb).toBe(403);
      expect(legacy.json.error).toMatch(/not available while creating a Spec/);
    }
  });

  it("an unknown mode is a 400, never a fall-through to the unrestricted surface", async () => {
    tagAc(AC(20));
    const r = await exec(editorId, { mode: "anything", toolName: "create_doc", input: {} });
    expect(r.status).toBe(400);
  });
});

describe("write capability, any member, done phase", () => {
  it("a non-writer is refused every write tool but can still read", async () => {
    tagAc(AC(21));
    tagAc(AC(4));
    canWrite.value = false;
    const write = await exec(editorId, { mode: "spec", docId: specId, toolName: "section", input: { verb: "add", ref: specRef, sectionType: "nw", content: "x" } });
    expect(write.status).toBe(403);
    const read = await exec(editorId, { mode: "spec", docId: specId, toolName: "get_doc", input: { ref: specRef } });
    expect(read.status).toBe(200);
    canWrite.value = true;
  });

  // spec-651 ac-1 / ac-7: there is no reviewer role left to hold a member back. A
  // member who did not create the Spec takes the checkout (the editor holds it from the
  // write above) and edits, with no promotion step.
  it("any writing member edits a Spec it did not create — there is no role gate", async () => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-651/acs/ac-1");
    tagAc("mindset-prod/memex-building-itself/specs/spec-651/acs/ac-7");
    const claim = await exec(memberId, { mode: "spec", docId: specId, toolName: "spec", input: { verb: "claim", ref: specRef } });
    expect(claim.status).toBe(200);
    const r = await exec(memberId, { mode: "spec", docId: specId, toolName: "section", input: { verb: "add", ref: specRef, sectionType: "rv", content: "x" } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    // Hand the checkout back, so the editor's later writes meet no collision.
    const unclaim = await exec(memberId, { mode: "spec", docId: specId, toolName: "spec", input: { verb: "unclaim", ref: specRef } });
    expect(unclaim.status).toBe(200);
  });

  it("while bound to a done Spec, a mutating tool is refused and a read still answers", async () => {
    tagAc(AC(21));
    await db.update(documents).set({ status: "done" }).where(eq(documents.id, specId));
    try {
      const write = await exec(editorId, { mode: "spec", docId: specId, toolName: "section", input: { verb: "add", ref: specRef, sectionType: "dn", content: "x" } });
      expect(write.status).toBe(403);
      expect(write.json.error).toMatch(/done/);
      const read = await exec(editorId, { mode: "spec", docId: specId, toolName: "get_doc", input: { ref: specRef } });
      expect(read.status).toBe(200);
    } finally {
      await db.update(documents).set({ status: "specify" }).where(eq(documents.id, specId));
    }
  });
});

describe("tenancy and attribution", () => {
  it("a doc bound from another Memex is not found, and no tool runs", async () => {
    tagAc(AC(22));
    const r = await exec(editorId, { mode: "spec", docId: specId, toolName: "get_doc", input: { ref: specRef } }, otherMemexId);
    expect(r.status).toBe(404);
  });

  it("a ref into another tenant's Memex resolves as not found", async () => {
    tagAc(AC(22));
    const r = await exec(editorId, { mode: "spec", toolName: "get_doc", input: { ref: specRef } }, otherMemexId);
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/not found/i);
  });

  it("an agent-made write goes through mutate() stamped in_app_agent with the signed-in user as actor", async () => {
    tagAc(AC(22));
    tagAc(AC(4));
    const r = await exec(editorId, {
      mode: "spec",
      docId: specId,
      toolName: "section",
      input: { verb: "add", ref: specRef, sectionType: "attributed", title: "Attributed", content: "Written by an in-app agent." },
    });
    expect(r.status, r.json.error).toBe(200);
    const [section] = await db
      .select({ channel: docSections.channel, actor: docSections.actorUserId })
      .from(docSections)
      .where(and(eq(docSections.docId, specId), eq(docSections.sectionType, "attributed")));
    expect(section).toEqual({ channel: "in_app_agent", actor: editorId });
  });
});

describe("GET /definitions — the page-tool schemas come from the server", () => {
  it("serves a mode's surface plus only the host-page tools", async () => {
    tagAc(AC(25));
    const res = await app(editorId).request("/api/acme/main/t/definitions?mode=issues");
    const body = (await res.json()) as { tools: { name: string; inputSchema: unknown }[] };
    const names = body.tools.map((t) => t.name);
    expect(names).toContain("issue");
    expect(names).not.toContain("create_doc");
    expect(names.filter((n) => n.startsWith("render_")).sort()).toEqual(["render_confirmation", "render_handoff", "render_navigate"]);
    for (const t of body.tools) expect(t.inputSchema).toBeTruthy();
  });
});

describe("GET /context — the agent's situational awareness, derived server-side", () => {
  const get = async (userId: string, qs: string, bound?: string) => {
    const res = await app(userId, bound).request(`/api/${nsSlug}/t/context?${qs}`);
    return { status: res.status, body: (await res.json()) as { context?: Record<string, string> } };
  };

  it("gives the Spec agent its Spec, phase and connect values — all strings, no reviewer value", async () => {
    tagAc(AC(26));
    canWrite.value = true;
    const { status, body } = await get(editorId, `mode=spec&docId=${specId}`);
    expect(status).toBe(200);
    const ctx = body.context!;
    expect(ctx.memex).toBe(nsSlug);
    expect(ctx.specRef).toBe(specRef);
    expect(ctx.phase).toBe("specify");
    expect(ctx.readOnly).toBe("false");
    expect(ctx.reviewer).toBeUndefined();
    // A brand-new user has never used MCP: the disconnected tier carries real values.
    expect(ctx.mcpConnected).toBe("false");
    expect(ctx.openingTier).toBe("mcp_disconnected");
    expect(ctx.connectInstallCommand).toMatch(/^npx -y memex-ai install/);
    expect(ctx.specUrl.endsWith(`/${specRef}`)).toBe(true);
    for (const v of Object.values(ctx)) expect(typeof v).toBe("string");
  });

  it("marks a non-writer from server state, not from the request; there is no reviewer value", async () => {
    tagAc(AC(26));
    tagAc("mindset-prod/memex-building-itself/specs/spec-651/acs/ac-7");
    canWrite.value = false;
    const { body } = await get(memberId, `mode=spec&docId=${specId}&reviewer=true&readOnly=false`);
    expect(body.context!.reviewer).toBeUndefined();
    expect(body.context!.readOnly).toBe("true");
    canWrite.value = true;
  });

  it("a scoped agent gets the Memex and no Spec fields", async () => {
    tagAc(AC(26));
    const { body } = await get(editorId, "mode=issues");
    expect(body.context!.memex).toBe(nsSlug);
    expect(body.context!.specRef).toBeUndefined();
  });

  // QA audit, 2026-11-18: the facet ballot carried only the keys; the legacy block gave
  // each with its rubric, and the New Spec agent has no facets tool to look one up.
  it("gives the Spec and New Spec agents each facet key with its description", async () => {
    tagAc(AC(26));
    const owner = await ownerForMemex(memexId);
    if (owner) await seedDefaultFacetsForOwner(owner);
    const { body } = await get(editorId, "mode=creation");
    const vocab = body.context!.facetVocabulary;
    expect(vocab).toBeDefined();
    for (const line of vocab.split("\n")) expect(line).toMatch(/^- [\w-]+ — \S/);
  });

  // The Memex-wide reads (mindset/host-reads.ts). Local QA (2026-11-18) found the scoped
  // agents missing what the legacy prompt injected: the scaffold grounding, the list of
  // Standards, the open Issues. The first fix put the lists in situational awareness;
  // prod (2026-11-19) proved that wrong — 9.8k and 45k characters on a real Memex against
  // the element's 10,000 cap, which then refused ALL context. They are reads now.
  const read = async (qs: string) => {
    const res = await app(editorId).request(`/api/${nsSlug}/t/read?${qs}`);
    return { status: res.status, body: (await res.json()) as { result?: string; error?: string } };
  };
  const defNames = async (mode: string) =>
    ((await (await app(editorId).request(`/api/${nsSlug}/t/definitions?mode=${mode}`)).json()) as {
      tools: { name: string; hostRead?: boolean }[];
    }).tools;

  it("offers each mode only its own host reads, marked for the page to answer", async () => {
    tagAc(AC(25));
    const pick = (tools: { name: string; hostRead?: boolean }[]) => tools.filter((t) => t.hostRead).map((t) => t.name);
    expect(pick(await defNames("scaffold"))).toEqual(["read_scaffold"]);
    expect(pick(await defNames("standards"))).toEqual(["all_standards"]);
    expect(pick(await defNames("issues"))).toEqual(["all_open_issues"]);
    expect(pick(await defNames("spec"))).toEqual([]);
    // …and the read route refuses a read for another mode.
    expect((await read("mode=spec&tool=all_open_issues")).status).toBe(403);
    expect((await read("mode=issues&tool=nope")).status).toBe(403);
  });

  it("read_scaffold returns the overview, or one section in full", async () => {
    tagAc(AC(25));
    const overview = (await read("mode=scaffold&tool=read_scaffold")).body.result!;
    expect(overview).toMatch(/The scaffold you administer/);
    expect(overview).toMatch(/- Phase: build/);
    expect(overview).toMatch(/org's current additions/i);
    const build = (await read("mode=scaffold&tool=read_scaffold&section=build")).body.result!;
    expect(build).toMatch(/^### Phase: build/);
    expect(build).not.toMatch(/### Phase: verify/);
    expect((await read("mode=scaffold&tool=read_scaffold&section=nope")).body.result).toMatch(
      /No scaffold section matches "nope"/,
    );
  });

  it("all_standards returns every Standard with its ref", async () => {
    tagAc(AC(26));
    const title = `Context probe rule ${randomUUID().slice(0, 8)}`;
    const made = await exec(editorId, { mode: "standards", toolName: "create_standard", input: { title, purpose: "Probe rule." } });
    expect(made.status).toBe(200);
    const list = (await read("mode=standards&tool=all_standards")).body.result!;
    expect(list).toContain(title);
    expect(list).toMatch(new RegExp(`${nsSlug}/standards/std-\\d+`));
  });

  it("all_open_issues returns every open Issue, grouped by Spec with its phase", async () => {
    tagAc(AC(26));
    const title = `Context probe ${randomUUID().slice(0, 8)}`;
    const reg = await exec(editorId, {
      mode: "issues",
      toolName: "issue",
      input: { verb: "register", spec_ref: specRef, title, body: "Probe.", type: "todo" },
    });
    expect(reg.status).toBe(200);
    const open = (await read("mode=issues&tool=all_open_issues")).body.result!;
    expect(open).toContain(title);
    expect(open).toContain(`${specRef}/issues/issue-`);
    expect(open).toMatch(/spec-\d+ ".*" \(specify\)/);
  });

  it("no mode's situational awareness carries an unbounded list", async () => {
    tagAc(AC(26));
    for (const mode of ["standards", "issues", "scaffold", "drift", "skills"]) {
      const ctx = (await get(editorId, `mode=${mode}`)).body.context!;
      expect(ctx.standards, mode).toBeUndefined();
      expect(ctx.openIssues, mode).toBeUndefined();
    }
  });

  it("a Spec bound from another Memex is not found", async () => {
    tagAc(AC(22));
    const { status } = await get(editorId, `mode=spec&docId=${specId}`, otherMemexId);
    expect(status).toBe(404);
  });
});
