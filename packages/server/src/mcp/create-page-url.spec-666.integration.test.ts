// spec-666 t-4 (ac-4): a create over MCP answers with the new page's URL, tells the
// agent to hand that link to the user, and names the right document type. Before
// this, the terse answer was `Spec created: ref: <ref> "<title>".` for every docType,
// with no URL, so the person had to ask the agent for the link.
//
// Driven through createMcpServer, so the URL is built by the real MCP workspaceUrl
// (APP_BASE_URL + the tenant path, std-2) and the response passes the guidance seat
// exactly as a client sees it. The degrade case (std-53) drives the handler directly
// with a ctx whose workspaceUrl throws, since that is the only way to fail it.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { CREATED_PAGE_PROSE } from "@memex/shared";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import { buildTenantUrl } from "../services/shared/tenant-url.js";
import { docsTools } from "../agent/handlers/docs.js";
import { standardsTools } from "../agent/handlers/standards.js";
import type { ToolCtx } from "../agent/handlers/tool-contract.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  seedSpec,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";

const AC_4 = "mindset-prod/memex-building-itself/specs/spec-666/acs/ac-4";
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const SHARE = "Give this link to the user so they can open the page.";

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

let fx: MilestoneFixtureMemex;
let memex: string;
let tenantUrl: string;
let actorEmail: string;

async function call(tool: string, args: Record<string, unknown>): Promise<string> {
  const registry = (createMcpServer(fx.actor.id) as unknown as { _registeredTools: Registry })._registeredTools;
  const r = await registry[tool].handler(args, {} as unknown);
  const text = r.content.map((c) => c.text).join("\n");
  expect(r.isError, text).toBeFalsy();
  expect(text).not.toMatch(UUID_RE);
  return text;
}

/** The ref line, then the URL line, then the instruction — in that order, at the top. */
function expectLink(out: string, firstLine: RegExp, url: string): void {
  const lines = out.split("\n");
  expect(lines[0]).toMatch(firstLine);
  expect(lines[1]).toBe(`URL: ${url}`);
  expect(lines[2]).toBe(SHARE);
}

beforeAll(async () => {
  fx = await seedMilestoneMemex("s666t4");
  const slugs = (await memexSlugsById(fx.memexId))!;
  memex = `${slugs.namespace}/${slugs.memex}`;
  tenantUrl = buildTenantUrl(slugs);
  const row = await (await import("../db/connection.js")).db.query.users.findFirst({
    where: (u, { eq }) => eq(u.id, fx.actor.id),
  });
  actorEmail = row!.email!;
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("create_doc names the doc type and returns the page URL (ac-4)", () => {
  it("a Spec: `Spec created`, the /specs URL, and the share instruction", async () => {
    tagAc(AC_4);
    const out = await call("create_doc", { memex, title: "Link me", purpose: "Why." });
    const handle = out.match(/\/specs\/(spec-\d+) "Link me"/)![1];
    expectLink(out, new RegExp(`^Spec created: ref: ${memex}/specs/${handle} "Link me"\\.$`), `${tenantUrl}/specs/${handle}`);
  });

  it("a Standard: `Standard created` and the /standards URL", async () => {
    tagAc(AC_4);
    const out = await call("create_doc", { memex, title: "A rule", purpose: "The rule.", docType: "standard" });
    const handle = out.match(/\/standards\/(std-\d+) "A rule"/)![1];
    expectLink(out, /^Standard created: ref: .*\/standards\/std-\d+ "A rule"\.$/, `${tenantUrl}/standards/${handle}`);
  });

  it("a document: `Document created` and the /docs URL", async () => {
    tagAc(AC_4);
    const out = await call("create_doc", { memex, title: "Notes", purpose: "Some notes.", docType: "document" });
    const handle = out.match(/\/docs\/(doc-\d+) "Notes"/)![1];
    expectLink(out, /^Document created: ref: .*\/docs\/doc-\d+ "Notes"\.$/, `${tenantUrl}/docs/${handle}`);
  });

  it("an execution plan: `Execution plan created`, never `Spec created`", async () => {
    tagAc(AC_4);
    const out = await call("create_doc", { memex, title: "Plan", purpose: "Steps.", docType: "execution_plan" });
    expect(out.split("\n")[0]).toMatch(/^Execution plan created: ref: \S+ "Plan"\.$/);
    expect(out.split("\n")[1]).toMatch(new RegExp(`^URL: ${tenantUrl}/docs/\\S+$`));
    expect(out).not.toContain("Spec created");
  });

  it("the share instruction is the one CREATED_PAGE_PROSE owns (std-15)", () => {
    tagAc(AC_4);
    expect(CREATED_PAGE_PROSE.shareLink("https://x.test/a")).toBe(`URL: https://x.test/a\n${SHARE}`);
  });
});

describe("the other creates with a page of their own carry its URL (ac-4)", () => {
  it("decision create: the /specs/spec-N/decisions/dec-N URL", async () => {
    tagAc(AC_4);
    const spec = await seedSpec(fx.memexId, { status: "specify" });
    const out = await call("decision", { verb: "create", ref: `${memex}/specs/${spec.handle}`, title: "Which store?" });
    expectLink(
      out,
      new RegExp(`^Decision created: ref: ${memex}/specs/${spec.handle}/decisions/dec-1 "Which store\\?"$`),
      `${tenantUrl}/specs/${spec.handle}/decisions/dec-1`,
    );
  });

  it("issue register on a Spec: the /specs/spec-N/issues/issue-N URL", async () => {
    tagAc(AC_4);
    const spec = await seedSpec(fx.memexId);
    const out = await call("issue", {
      verb: "register",
      spec_ref: `${memex}/specs/${spec.handle}`,
      title: "It broke",
      body: "Details.",
      type: "bug",
    });
    expectLink(
      out,
      new RegExp(`^ref: ${memex}/specs/${spec.handle}/issues/issue-1 \\[bug, open\\]$`),
      `${tenantUrl}/specs/${spec.handle}/issues/issue-1`,
    );
  });

  it("issue register promoted to a Spec: `Spec created from issue` and the /specs URL", async () => {
    tagAc(AC_4);
    const out = await call("issue", {
      verb: "register",
      memex,
      title: "Own Spec",
      body: "Details.",
      type: "todo",
      promote_to_spec: true,
    });
    const handle = out.match(/\/specs\/(spec-\d+) "Own Spec"/)![1];
    expectLink(out, /^Spec created from issue: ref: .* "Own Spec"\.$/, `${tenantUrl}/specs/${handle}`);
  });

  it("milestone create: the /milestones/ms-N URL", async () => {
    tagAc(AC_4);
    const out = await call("milestone", {
      verb: "create",
      memex,
      title: "Launch",
      owner: actorEmail,
      tag: { kind: "new", value: "s666-launch" },
    });
    const handle = out.match(/\/milestones\/(ms-\d+) created/)![1];
    expectLink(out, /^ref: .*\/milestones\/ms-\d+ created "Launch" in Plan/, `${tenantUrl}/milestones/${handle}`);
  });
});

describe("the URL read runs after the commit and degrades to the ref (std-53, ac-4)", () => {
  const ctxWith = (workspaceUrl: ToolCtx["workspaceUrl"]): ToolCtx => ({
    userId: fx.actor.id,
    channel: "mcp",
    resolveMemexFromEntity: async () => fx.memexId,
    resolveMemex: async () => fx.memexId,
    resolveRef: async () => {
      throw new Error("no ref in a create");
    },
    workspaceUrl,
    verbose: false,
  });

  it("create_doc reports success with the ref, and no URL, when the URL read fails", async () => {
    tagAc(AC_4);
    const createDoc = docsTools.find((t) => t.name === "create_doc")!;
    const out = (await createDoc.handler(
      { title: "No link", purpose: "Why." },
      ctxWith(async () => {
        throw new Error("transient");
      }),
    )) as string;
    expect(out).toMatch(/^Spec created: ref: \S+\/specs\/spec-\d+ "No link"\.$/);
    expect(out).not.toContain("URL:");
  });

  it("create_standard names a Standard and carries its URL (the in-app standards agent)", async () => {
    tagAc(AC_4);
    const createStandard = standardsTools.find((t) => t.name === "create_standard")!;
    const out = (await createStandard.handler(
      { title: "In-app rule", purpose: "The rule." },
      ctxWith(async () => tenantUrl),
    )) as string;
    const handle = out.match(/\/standards\/(std-\d+) "In-app rule"/)![1];
    expectLink(out, /^Standard created: ref: .* "In-app rule"\.$/, `${tenantUrl}/standards/${handle}`);
  });

  it("create_standard degrades to the ref when the URL read fails", async () => {
    tagAc(AC_4);
    const createStandard = standardsTools.find((t) => t.name === "create_standard")!;
    const out = (await createStandard.handler(
      { title: "Unlinked rule", purpose: "The rule." },
      ctxWith(async () => {
        throw new Error("transient");
      }),
    )) as string;
    // spec-669: a created Standard's response carries a "describe it" line after this one.
    expect(out.split("\n")[0]).toMatch(/^Standard created: ref: \S+ "Unlinked rule"\.$/);
    expect(out).not.toContain("URL:");
  });
});
