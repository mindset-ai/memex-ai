// spec-585: the in-app tool surface honours `verbose`, as MCP does.
//
// The legacy engine injected the open document into its system prompt on every
// turn, so the in-app ctx pinned `verbose: false` and returned "" for the
// workspace URL: a terse get_doc was only "the rare case it explicitly asks".
// Mindset agents get no such injection. Found in local QA: asked to edit a
// section, the Spec agent called get_doc twice (once with verbose: true), then
// get twice and search_memex, and got the header line and the footer every time,
// never a section. The flag the agent passed was dropped on the floor.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db } from "../db/connection.js";
import { documents, memexes, namespaces } from "../db/schema.js";
import { makeTestMemexWithDevAdmin } from "../services/test-helpers.js";
import { upsertUserByEmail } from "../services/users.js";
import { createDocDraft } from "../services/documents.js";
import { executeServerTool } from "./tools.js";

const created: string[] = [];

afterAll(async () => {
  if (created.length) await db.delete(documents).where(inArray(documents.id, created)).catch(() => {});
});

describe("in-app get_doc", () => {
  let memexId: string;
  let userId: string;
  let specRef: string;
  let tenantPath: string;
  const BODY = "The file downloads as spec-N-slug.pdf so names never collide.";

  beforeAll(async () => {
    const made = await makeTestMemexWithDevAdmin("s585gdv");
    memexId = made.memexId;
    userId = (await upsertUserByEmail("dev@memex.ai")).id;
    const doc = await createDocDraft(memexId, "Verbose probe", "Probe.", "spec");
    created.push(doc.id);
    const mx = await db.query.memexes.findFirst({ where: eq(memexes.id, memexId) });
    const ns = await db.query.namespaces.findFirst({ where: eq(namespaces.id, mx!.namespaceId) });
    tenantPath = `${ns!.slug}/${mx!.slug}`;
    specRef = `${tenantPath}/specs/${doc.handle}`;
    await executeServerTool(
      memexId,
      "section",
      { verb: "add", ref: specRef, sectionType: "design", title: "Design", content: BODY },
      userId,
      doc.id,
    );
  });

  it("returns the sections and the public URL when the agent passes verbose: true", async () => {
    const out = await executeServerTool(memexId, "get_doc", { ref: specRef, verbose: true }, userId);
    expect(out).toContain(BODY);
    expect(out).toContain(`/${tenantPath}/`);
  });

  it("stays terse without the flag, as on MCP", async () => {
    const out = await executeServerTool(memexId, "get_doc", { ref: specRef }, userId);
    expect(out).not.toContain(BODY);
  });
});
