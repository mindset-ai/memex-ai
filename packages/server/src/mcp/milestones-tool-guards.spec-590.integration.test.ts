// spec-590 t-12 review follow-ups — the milestone MCP surface's edges, driven through
// createMcpServer's registered handlers like milestones-tools.spec-590.integration:
//   - list_docs never lists milestones; switched off it is the fixed refusal (ac-10, ac-38);
//   - owner and assignee emails: one refusal whether the account is unknown or outside
//     the org, so the tool is not an account oracle (std-7; ac-37, ac-2), and the
//     assignee list is capped in the schema (std-39);
//   - each milestone verb takes only its own arguments, refusing the rest by name
//     rather than dropping them (ac-9, ac-39);
//   - get on ms-N keeps its latest history and the history pointer under a huge need
//     section (ac-25);
//   - notify never builds a footer from a milestone ref (ac-10).

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { MILESTONE_ASSIGNEES_MAX } from "@memex/shared";
import { db } from "../db/connection.js";
import { documents, memexes, orgDiscordWebhooks } from "../db/schema.js";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import { toolSpecs } from "../agent/tool-specs.js";
import { addSection } from "../services/sections.js";
import { MILESTONES_DISABLED_MESSAGE, createMilestone, updateMilestone } from "../services/milestones/index.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  seedSpec,
  type FixtureSpec,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const WEBHOOK_URL = "https://discord.com/api/webhooks/seed/spec-590-t-12";

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

async function call(userId: string, tool: string, args: Record<string, unknown>): Promise<ToolResult> {
  const registry = (createMcpServer(userId) as unknown as { _registeredTools: Registry })._registeredTools;
  return registry[tool].handler(args, {} as unknown);
}

const text = (r: ToolResult) => r.content.map((c) => c.text).join("\n");

function expectOk(r: ToolResult): string {
  const t = text(r);
  expect(r.isError, t).toBeFalsy();
  expect(t).not.toMatch(UUID_RE);
  return t;
}

function expectRefused(r: ToolResult, ...needles: string[]): string {
  const t = text(r);
  expect(r.isError, t).toBe(true);
  expect(t).not.toMatch(UUID_RE);
  for (const needle of needles) expect(t).toContain(needle);
  return t;
}

async function emailOf(userId: string): Promise<string> {
  const row = await db.query.users.findFirst({ where: (u, { eq: e }) => e(u.id, userId) });
  if (!row?.email) throw new Error("fixture user has no email");
  return row.email;
}

const memexOf = (s: { namespace: string; memex: string }) => `${s.namespace}/${s.memex}`;

let on: MilestoneFixtureMemex;
let off: MilestoneFixtureMemex;
let onSlugs: { namespace: string; memex: string };
let offSlugs: { namespace: string; memex: string };
let actorEmail: string;
let memberEmail: string;
let outsiderEmail: string;
let specs: FixtureSpec[];
let msRef: string;
let msHandle: string;
let offMsRef: string;

beforeAll(async () => {
  on = await seedMilestoneMemex("s590t12g-on");
  off = await seedMilestoneMemex("s590t12g-off");
  onSlugs = (await memexSlugsById(on.memexId))!;
  offSlugs = (await memexSlugsById(off.memexId))!;
  actorEmail = await emailOf(on.actor.id);
  memberEmail = await emailOf(on.member.id);
  outsiderEmail = await emailOf(on.outsider.id);
  specs = [await seedSpec(on.memexId), await seedSpec(on.memexId)];

  const actor = { actorUserId: on.actor.id, channel: "rest_ui" as const };
  const made = await createMilestone(actor, on.memexId, {
    title: "Guarded launch",
    ownerUserId: on.actor.id,
    tag: { kind: "new", value: "guarded-launch" },
  });
  msHandle = made.handle;
  msRef = `${memexOf(onSlugs)}/milestones/${made.handle}`;

  const offActor = { actorUserId: off.actor.id, channel: "rest_ui" as const };
  const hidden = await createMilestone(offActor, off.memexId, {
    title: "Secret Title",
    ownerUserId: off.actor.id,
    tag: { kind: "new", value: "secret-title" },
  });
  offMsRef = `${memexOf(offSlugs)}/milestones/${hidden.handle}`;
  await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, off.memexId));
});

afterAll(async () => {
  await db.delete(orgDiscordWebhooks).where(inArray(orgDiscordWebhooks.orgId, [on.orgId, off.orgId])).catch(() => {});
  await cleanupMilestoneFixtures();
});

describe("list_docs never lists milestones (ac-10, ac-38)", () => {
  it("list_docs with docType 'milestone' is refused, naming list({ of: \"milestones\" })", async () => {
    tagAc(AC(10));
    tagAc(AC(38));
    for (const docType of ["milestone", "milestones"]) {
      const r = await call(on.actor.id, "list_docs", { memex: memexOf(onSlugs), docType });
      expectRefused(r, 'list({ of: "milestones" })');
      expect(text(r)).not.toContain("Guarded launch");
    }
  });

  it("list_docs with docType 'milestone' in a switched-off Memex is the fixed refusal and reveals nothing", async () => {
    tagAc(AC(10));
    tagAc(AC(38));
    for (const docType of ["milestone", "milestones"]) {
      const r = await call(off.actor.id, "list_docs", { memex: memexOf(offSlugs), docType });
      expect(r.isError).toBe(true);
      expect(text(r)).toBe(`Not found: ${MILESTONES_DISABLED_MESSAGE}`);
    }
  });
});

describe("owner and assignee emails are not an account oracle (std-7)", () => {
  const create = (owner: string, assignees?: string[]) =>
    call(on.actor.id, "milestone", {
      verb: "create",
      memex: memexOf(onSlugs),
      title: "Oracle probe",
      owner,
      ...(assignees ? { assignees } : {}),
      tag: { kind: "new", value: "oracle-probe" },
    });

  it("an unknown email and a real account outside the org get the byte-identical refusal", async () => {
    tagAc(AC(37));
    tagAc(AC(2));
    const unknown = text(await create(`nobody-${Date.now()}@example.com`));
    const outside = text(await create(outsiderEmail));
    expect(unknown).toContain("not a member of this Memex's org");
    expect(outside).toBe(unknown);

    const unknownAssignee = text(await create(actorEmail, [memberEmail, `nobody-${Date.now()}@example.com`]));
    const outsideAssignee = text(await create(actorEmail, [memberEmail, outsiderEmail]));
    expect(unknownAssignee).toContain("not a member of this Memex's org");
    expect(outsideAssignee).toBe(unknownAssignee);
  });

  // spec-603 t-8 (spec-590 issue-15): the same cap as REST (MILESTONE_ASSIGNEES_MAX), so a
  // milestone given more than 50 assignees on the page can still have its list replaced
  // over MCP.
  it("the assignee list is capped in the schema, at the cap REST uses", () => {
    tagAc(AC(2));
    tagAc("mindset-prod/memex-building-itself/specs/spec-603/acs/ac-6");
    const spec = toolSpecs.find((s) => s.name === "milestone")!;
    const field = spec.schema.assignees as unknown as { safeParse: (v: unknown) => { success: boolean } };
    const emails = (n: number) => Array.from({ length: n }, (_, i) => `p${i}@example.com`);
    expect(field.safeParse(emails(MILESTONE_ASSIGNEES_MAX)).success).toBe(true);
    expect(field.safeParse(emails(MILESTONE_ASSIGNEES_MAX + 1)).success).toBe(false);
  });
});

describe("each milestone verb takes only its own arguments (ac-9, ac-39)", () => {
  const cases: Array<[string, Record<string, unknown>, string, string]> = [
    [
      "create",
      {
        memex: "",
        title: "x",
        owner: "",
        tag: { kind: "new", value: "never-made" },
        references: [{ kind: "link", label: "l", url: "https://example.com" }],
      },
      "references",
      "verb: update",
    ],
    ["update", { ref: "", tag: { kind: "new", value: "x" } }, "tag", "verb: create"],
    ["update", { ref: "", statement: "x" }, "statement", "verb: ac"],
    ["update", { ref: "", specs: [] }, "specs", "verb: order"],
    ["archive", { ref: "", title: "x" }, "title", "verb: create | update"],
    ["rank", { ref: "", top: true, reason: "x" }, "reason", "verb: archive"],
    ["ac", { ref: "", statement: "x", owner: "" }, "owner", "verb: create | update"],
  ];

  for (const [verb, raw, arg, remedy] of cases) {
    it(`milestone(verb: "${verb}") refuses \`${arg}\`, naming the verb that takes it`, async () => {
      tagAc(AC(9));
      tagAc(AC(39));
      const args = Object.fromEntries(
        Object.entries(raw).map(([k, v]) => [
          k,
          k === "ref" ? msRef : k === "memex" ? memexOf(onSlugs) : k === "owner" ? actorEmail : v,
        ]),
      );
      const r = await call(on.actor.id, "milestone", { verb, ...args });
      expectRefused(r, `milestone(verb: "${verb}")\` does not take \`${arg}\``, remedy);
    });
  }
});

describe("get on ms-N under a huge need section (ac-25)", () => {
  it("keeps the latest history, the history pointer and every Spec; the section is cut with a pointer to its ref", async () => {
    tagAc(AC(25));
    const actor = { actorUserId: on.actor.id, channel: "rest_ui" as const };
    for (let day = 1; day <= 14; day += 1) {
      await updateMilestone(actor, on.memexId, msHandle, { targetDate: `2031-03-${String(day).padStart(2, "0")}` });
    }
    for (const s of specs) {
      await call(on.actor.id, "spec", {
        verb: "update",
        ref: `${memexOf(onSlugs)}/specs/${s.handle}`,
        tags: ["milestone::guarded-launch"],
      });
    }
    const doc = await db.query.documents.findFirst({
      where: and(eq(documents.memexId, on.memexId), eq(documents.handle, msHandle)),
    });
    const section = await addSection(on.memexId, doc!.id, "problem", "zebra ".repeat(15_000));

    const t = expectOk(await call(on.actor.id, "get", { ref: msRef }));
    expect(t.length).toBeLessThan(58_000);
    const latest = t.match(/History \(latest (\d+) of (\d+), newest first\):/);
    expect(latest, t.slice(-2000)).not.toBeNull();
    expect(Number(latest![1])).toBe(10);
    expect(t).toContain(`more → get({ ref: "${msRef}", view: "history" })`);
    for (const s of specs) expect(t).toContain(`ref: ${memexOf(onSlugs)}/specs/${s.handle}`);
    const sectionRef = `${msRef}/sections/s-${section.seq}`;
    expect(t).toContain(`get({ ref: "${sectionRef}" })`);
  });
});

describe("notify never builds a footer from a milestone ref (ac-10)", () => {
  async function discordWith(userId: string, memex: string, specRef: string) {
    let body: unknown = null;
    const original = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url !== WEBHOOK_URL) return original(url, init);
        body = JSON.parse(init!.body as string);
        return { ok: true, status: 204, statusText: "No Content" } as unknown as Response;
      }),
    );
    try {
      const r = await call(userId, "notify", { destination: "discord", memex, text: "status", specRef });
      return { r, body };
    } finally {
      vi.unstubAllGlobals();
    }
  }

  it("a switched-off milestone's title never reaches the message", async () => {
    tagAc(AC(10));
    await db.insert(orgDiscordWebhooks).values({ orgId: off.orgId, webhookUrl: WEBHOOK_URL, channelName: "off-chan" });
    const { r, body } = await discordWith(off.actor.id, memexOf(offSlugs), offMsRef);
    expect(r.isError, text(r)).toBeFalsy();
    expect(JSON.stringify(body)).not.toContain("Secret Title");
    expect(body).not.toHaveProperty("embeds");
  });

  it("a milestone ref with the switch on gets no Spec footer, so never a /specs/ms-N link", async () => {
    tagAc(AC(10));
    await db.insert(orgDiscordWebhooks).values({ orgId: on.orgId, webhookUrl: WEBHOOK_URL, channelName: "on-chan" });
    const { body } = await discordWith(on.actor.id, memexOf(onSlugs), msRef);
    expect(JSON.stringify(body)).not.toContain(`/specs/${msHandle}`);
    expect(body).not.toHaveProperty("embeds");
  });
});
