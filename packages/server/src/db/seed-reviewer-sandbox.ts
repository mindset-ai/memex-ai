// The reviewer sandbox's content: a small, believable project for the Claude
// Connectors Directory reviewer to explore (memex-reviewer/main). Imported by
// seed-reviewer.ts and its integration test only; never by the server.
//
// Every write goes through the live MCP tools, called by a real MCP client over
// an in-memory transport as the reviewer: the same phase gates, mutate() path and
// activity records (std-8, std-32) a connected Claude produces. Two acts have no
// tool and use their services directly, as the reviewer on the rest_ui channel:
// switching milestones on for the Memex, and archiving the old content on reset.
//
// The directory submission's use-case prompts name this content ("Export a
// project to PDF", its open decision about long exports). Change them together.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { and, eq, isNull } from "drizzle-orm";
import { db, runWithMemexId } from "./connection.js";
import { documents, memexes, milestones, tags } from "./schema.js";
import { createMcpServer } from "../mcp/tools.js";
import { archiveDoc } from "../services/documents.js";
import { applyMilestoneSettings } from "../services/memexes.js";
import type { RequestCtx } from "../services/mutate.js";

/** The idempotency key: a live Spec with this title means the sandbox is seeded. */
export const SANDBOX_ANCHOR_TITLE = "Export a project to PDF";

const RESET_REASON = "Reviewer sandbox rebuilt by seed-reviewer.ts";
const MILESTONE_TITLE = "Sharing release";
const MILESTONE_TAG_VALUE = "sharing-release";

type Call = (tool: string, args: Record<string, unknown>) => Promise<string>;

/** The first canonical ref in a tool response. */
function refIn(text: string, tool: string): string {
  const m = /ref: ([a-z0-9][a-z0-9/-]*[a-z0-9])/.exec(text);
  if (!m) throw new Error(`${tool}: no ref in response:\n${text}`);
  return m[1];
}

/** The `scope::value` label of the sandbox Memex's tag with this value, or null. */
async function tagLabel(memexId: string, value: string): Promise<string | null> {
  const [row] = await runWithMemexId(memexId, () =>
    db
      .select({ scope: tags.scope, value: tags.value })
      .from(tags)
      .where(and(eq(tags.memexId, memexId), eq(tags.value, value)))
      .limit(1),
  );
  if (!row) return null;
  return row.scope ? `${row.scope}::${row.value}` : row.value;
}

/** The tag label of the live milestone with this title, or null. */
async function liveMilestoneTag(memexId: string, title: string): Promise<string | null> {
  const [row] = await runWithMemexId(memexId, () =>
    db
      .select({ scope: tags.scope, value: tags.value })
      .from(documents)
      .innerJoin(milestones, eq(milestones.documentId, documents.id))
      .innerJoin(tags, eq(tags.id, milestones.tagId))
      .where(
        and(
          eq(documents.memexId, memexId),
          eq(documents.docType, "milestone"),
          eq(documents.title, title),
          isNull(documents.archivedAt),
        ),
      )
      .limit(1),
  );
  if (!row) return null;
  return row.scope ? `${row.scope}::${row.value}` : row.value;
}

/** An MCP client connected in-process to the server, acting as `userId`. */
async function connect(userId: string): Promise<{ call: Call; close: () => Promise<void> }> {
  const server = createMcpServer(userId);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "seed-reviewer", version: "1.0.0" });
  await client.connect(clientSide);
  const call: Call = async (tool, args) => {
    const res = await client.callTool({ name: tool, arguments: args });
    const text = (res.content as { type: string; text?: string }[])
      .map((c) => c.text ?? "")
      .join("\n");
    if (res.isError) throw new Error(`${tool} failed:\n${text}`);
    return text;
  };
  return { call, close: () => client.close() };
}

/** Whether the sandbox already holds the current content. */
export async function sandboxIsSeeded(memexId: string): Promise<boolean> {
  const [row] = await runWithMemexId(memexId, () =>
    db
      .select({ id: documents.id })
      .from(documents)
      .where(
        and(
          eq(documents.memexId, memexId),
          eq(documents.title, SANDBOX_ANCHOR_TITLE),
          isNull(documents.archivedAt),
        ),
      )
      .limit(1),
  );
  return Boolean(row);
}

/**
 * Archive every live document in the sandbox Memex, so a rebuild starts clean.
 * Archiving is a soft delete: rows stay, restorable, hidden from lists and search.
 * The milestone is kept: an archived milestone still holds its tag and there is no
 * restore, so the rebuild re-attaches the new Specs to the same milestone instead.
 */
export async function archiveSandbox(memexId: string, userId: string): Promise<number> {
  const ctx: RequestCtx = { actorUserId: userId, channel: "rest_ui" };
  const live = await runWithMemexId(memexId, () =>
    db
      .select({ id: documents.id, docType: documents.docType })
      .from(documents)
      .where(and(eq(documents.memexId, memexId), isNull(documents.archivedAt))),
  );
  const docs = live.filter((doc) => doc.docType !== "milestone");
  for (const doc of docs) await archiveDoc(memexId, doc.id, ctx, RESET_REASON);
  return docs.length;
}

/** Seed the sandbox content into `memexLabel` (`<namespace>/<memex>`) as `userId`. */
export async function seedSandboxContent(
  memexId: string,
  memexLabel: string,
  userId: string,
  ownerEmail: string,
): Promise<void> {
  const ctx: RequestCtx = { actorUserId: userId, channel: "rest_ui" };
  const [memex] = await db.select({ on: memexes.milestonesEnabled }).from(memexes).where(eq(memexes.id, memexId));
  if (!memex?.on) await applyMilestoneSettings(memexId, { milestonesEnabled: true }, ctx);

  const { call, close } = await connect(userId);
  try {
    // ── Shared vocabulary ──────────────────────────────────────────
    // Tags outlive a reset (archiving leaves the vocabulary), so coin only the missing ones.
    for (const tag of ["priority::high", "area::sharing"]) {
      if (!(await tagLabel(memexId, tag.split("::")[1]))) await call("tag", { verb: "create", memex: memexLabel, tag });
    }

    // ── A Standard the work is held to ─────────────────────────────
    const std = refIn(
      await call("create_doc", {
        memex: memexLabel,
        title: "Accessibility",
        docType: "standard",
        purpose: "The accessibility bar every user-facing change meets before it ships.",
      }),
      "create_doc",
    );
    await call("section", {
      verb: "add",
      ref: std,
      sectionType: "rules",
      title: "Rules",
      clauses: [
        "Every interactive element can be reached and operated with the keyboard alone.",
        "Body text meets WCAG 2.2 AA contrast: at least 4.5:1 against its background.",
        "Every image has alt text, or is marked as decorative so screen readers skip it.",
      ],
      clauseFacets: [[], [], []],
    });

    // ── Spec in build: Export a project to PDF ─────────────────────
    const pdf = refIn(
      await call("create_doc", {
        memex: memexLabel,
        title: SANDBOX_ANCHOR_TITLE,
        purpose:
          "Customers want to share a project with people outside their team, such as clients and auditors, without inviting them. " +
          "A PDF export gives them a single file that keeps the project's structure: its pages in order, with headings, tables and images as they appear on screen.",
      }),
      "create_doc",
    );
    await call("ac", { verb: "create", ref: pdf, kind: "scope", statement: "A user can export any project they can read to a single PDF from the project menu." });
    await call("ac", { verb: "create", ref: pdf, kind: "scope", statement: "The PDF keeps headings, tables and images as they appear on screen." });
    await call("section", {
      verb: "add",
      ref: pdf,
      sectionType: "design",
      title: "Design",
      content:
        "Export to PDF sits in the project menu. Small projects download straight away; large ones show a progress screen.\n\n" +
        "The PDF opens with a title page (project name, export date, who exported it), then one page per project page, in sidebar order.",
    });
    const dRender = refIn(
      await call("decision", {
        verb: "create",
        ref: pdf,
        title: "Where should PDFs be rendered?",
        context: "Rendering in the browser is cheaper, but output differs between browsers and large projects can freeze the tab.",
        options: [
          { label: "On the server, in a headless browser", trade_offs: "Identical output for everyone; costs server time." },
          { label: "In the user's browser", trade_offs: "No server cost; output varies and large exports can hang the tab." },
        ],
      }),
      "decision",
    );
    const dScope = refIn(
      await call("decision", {
        verb: "create",
        ref: pdf,
        title: "What does an export include?",
        context: "Projects hold archived pages and comment threads as well as live pages.",
      }),
      "decision",
    );
    await call("spec", { verb: "update", ref: pdf, status: "specify", tags: ["priority::high", "area::sharing"] });
    await call("decision", { verb: "resolve", ref: dRender, chosenOptionIndex: 0, resolution: "On the server, in a headless browser: every customer gets the same PDF, and big exports never hang a tab." });
    await call("decision", { verb: "resolve", ref: dScope, resolution: "Live pages only, in sidebar order. Comments are left out; archived pages are excluded." });
    await call("ac", { verb: "create", ref: pdf, kind: "implementation", parent_decision_ref: dRender, statement: "Exports are rendered server-side in a headless browser, so the same project produces the same PDF in every browser." });
    await call("ac", { verb: "create", ref: pdf, kind: "implementation", parent_decision_ref: dScope, statement: "An export contains every live page in sidebar order and no archived pages or comments." });
    await call("assess_spec", { ref: pdf, mode: "phase", target: "build" });
    await call("spec", { verb: "update", ref: pdf, status: "build" });

    const tEndpoint = refIn(
      await call("task", { verb: "create", ref: pdf, title: "Add the export endpoint", description: "POST /projects/:id/export queues a render job and returns its id; GET returns status and, when done, a download link." }),
      "task",
    );
    const tRender = refIn(
      await call("task", { verb: "create", ref: pdf, title: "Render project pages in a headless browser", description: "Render each live page in sidebar order to PDF and stitch them behind a title page." }),
      "task",
    );
    const tMenu = refIn(
      await call("task", { verb: "create", ref: pdf, title: "Add Export to PDF to the project menu", description: "Menu item, progress screen for large projects, and the download when the job finishes." }),
      "task",
    );
    await call("task", { verb: "update", ref: tEndpoint, status: "complete" });
    await call("task", { verb: "update", ref: tRender, status: "in_progress" });
    await call("task", { verb: "update", ref: tMenu, addBlockerRef: tRender });
    await call("decision", {
      verb: "create",
      ref: pdf,
      title: "What happens when an export takes more than a minute?",
      context: "Projects with hundreds of pages can take several minutes to render.",
      options: [
        { label: "Email a download link when it's ready", trade_offs: "The user can leave; needs an email template and a link that expires." },
        { label: "Keep the user on a progress screen", trade_offs: "Simplest; the user waits, and closing the tab cancels the export." },
      ],
    });
    await call("issue", {
      verb: "register",
      spec_ref: pdf,
      type: "bug",
      severity: "high",
      title: "Export times out on projects with more than 200 pages",
      body: "Rendering stops after 60 seconds and the user gets an empty file. Seen on a 240-page project.",
    });
    await call("comment", {
      verb: "add",
      ref: `${pdf}/sections/s-2`,
      type: "question",
      content: "Do wide tables need landscape pages, or is shrinking them to fit enough?",
    });

    // ── Spec in specify: Invite teammates by link ──────────────────
    const invite = refIn(
      await call("create_doc", {
        memex: memexLabel,
        title: "Invite teammates by link",
        purpose:
          "Admins add teammates one email at a time today. A shareable invite link lets them bring a whole team in at once, " +
          "without giving up control of who joins.",
      }),
      "create_doc",
    );
    await call("ac", { verb: "create", ref: invite, kind: "scope", statement: "An admin can create an invite link and share it; anyone who opens it can join the workspace." });
    await call("ac", { verb: "create", ref: invite, kind: "scope", statement: "An admin can revoke a link, and it stops working at once." });
    await call("decision", {
      verb: "create",
      ref: invite,
      title: "How long should an invite link stay valid?",
      options: [
        { label: "7 days", trade_offs: "Safest if a link leaks; admins re-share it often." },
        { label: "30 days", trade_offs: "Covers a typical onboarding month; a leaked link stays usable longer." },
        { label: "Until an admin revokes it", trade_offs: "No re-sharing; relies on admins remembering to revoke." },
      ],
    });
    await call("decision", {
      verb: "create",
      ref: invite,
      title: "Can an invite link make someone an admin?",
      context: "Anyone holding the link can use it, so an admin link is riskier to leak.",
    });
    await call("spec", { verb: "update", ref: invite, status: "specify", tags: ["area::sharing"] });

    // ── Spec flagged as draft: Work offline ────────────────────────
    // spec-664: every Spec starts in specify; Draft is a label set on purpose.
    const offline = refIn(
      await call("create_doc", {
        memex: memexLabel,
        title: "Work offline",
        purpose: "Let people keep reading and editing pages on a train or a plane, and sync their changes when they reconnect.",
      }),
      "create_doc",
    );
    await call("spec", { verb: "draft", ref: offline });

    // ── A milestone over the sharing work ──────────────────────────
    // A rebuild keeps the milestone archiveSandbox left and re-attaches the new Specs.
    let msTag = await liveMilestoneTag(memexId, MILESTONE_TITLE);
    if (!msTag) {
      // A tag still bound to a milestone someone archived by hand cannot be reused.
      const tagValue = (await tagLabel(memexId, MILESTONE_TAG_VALUE)) ? `${MILESTONE_TAG_VALUE}-${Date.now()}` : MILESTONE_TAG_VALUE;
      const ms = refIn(
        await call("milestone", {
          verb: "create",
          memex: memexLabel,
          title: MILESTONE_TITLE,
          owner: ownerEmail,
          tag: { kind: "new", value: tagValue },
        }),
        "milestone",
      );
      await call("milestone", { verb: "ac", ref: ms, statement: "A customer can share a project outside their team, as a PDF or by inviting people with a link." });
      msTag = (await liveMilestoneTag(memexId, MILESTONE_TITLE)) as string;
    }
    await call("spec", { verb: "update", ref: pdf, tags: [msTag] });
    await call("spec", { verb: "update", ref: invite, tags: [msTag] });

    // ── A Skill the team reuses ────────────────────────────────────
    await call("skill", {
      verb: "create",
      memex: memexLabel,
      skill_md:
        "---\nname: release-notes\ndescription: Draft customer-facing release notes from the Specs that shipped in a milestone.\n---\n\n" +
        "# Release notes\n\n" +
        "1. List the Specs in the milestone that reached done.\n" +
        "2. For each, write one sentence on what a customer can now do, in plain words, with no internal names.\n" +
        "3. Group the sentences under New, Improved and Fixed.\n" +
        "4. Ask the milestone owner to check the draft before it is published.\n",
    });
  } finally {
    await close();
  }
}
