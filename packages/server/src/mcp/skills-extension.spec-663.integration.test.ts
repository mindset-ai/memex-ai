// spec-663 dec-2 / dec-3 — Memex Skills over the MCP Skills extension.
//
// Drives the REAL /mcp route through a REAL SDK v2 client and the SDK's own
// host-side `SkillsClient`, which verifies every file it reads against the
// listing's size + sha256 + frontmatter exactly as a host must (SEP-2640). A
// file that fails verification throws SkillVerificationError — so "it read"
// here means "a host would have loaded it".

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { eq, inArray } from "drizzle-orm";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { db } from "../db/connection.js";
import { memexes, namespaces, orgMemberships, orgs, users } from "../db/schema.js";
import { mintMcpToken } from "../services/mcp-tokens.js";
import { archiveSkill, createSkill } from "../services/skills/skills-service.js";
import { reconstructSkillMd } from "../services/skills/reconstruct-skill-md.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-663/acs/ac-${n}`;
const SKILLS_EXT = "io.modelcontextprotocol/skills";

const originalClientId = process.env.GOOGLE_CLIENT_ID;
beforeAll(() => {
  delete process.env.GOOGLE_CLIENT_ID;
  vi.resetModules();
});

const created = { users: [] as string[], memexes: [] as string[] };
const tag = `${process.env.VITEST_WORKER_ID ?? "0"}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

let token: string;
let mine: { id: string; ref: string };
let theirs: { id: string; ref: string };
const names = {
  text: `review-${tag}`,
  binary: `assets-${tag}`,
  archived: `gone-${tag}`,
  foreign: `foreign-${tag}`,
};
const BINARY = new Uint8Array([0, 255, 1, 254, 2, 253, 137, 80, 78, 71]);

async function makeOrgMemex(sub: string): Promise<{ id: string; ref: string; orgId: string }> {
  const [ns] = await db.insert(namespaces).values({ slug: sub, kind: "org" }).returning();
  const [org] = await db.insert(orgs).values({ namespaceId: ns.id, name: `Test ${sub}` }).returning();
  await db.update(namespaces).set({ ownerOrgId: org.id }).where(eq(namespaces.id, ns.id));
  const [mx] = await db
    .insert(memexes)
    .values({ name: sub, slug: "main", namespaceId: ns.id } as typeof memexes.$inferInsert)
    .returning();
  created.memexes.push(mx.id);
  return { id: mx.id, ref: `${sub}/main`, orgId: org.id };
}

const md = (name: string, description: string, body: string, extra?: Record<string, unknown>) =>
  reconstructSkillMd({ name, description, body, frontmatter: extra });

beforeAll(async () => {
  const [u] = await db
    .insert(users)
    .values({ email: `s663sk-${tag}@memex.ai`, name: "Skills probe" } as typeof users.$inferInsert)
    .returning();
  created.users.push(u.id);

  const a = await makeOrgMemex(`s663a-${tag}`.toLowerCase());
  const b = await makeOrgMemex(`s663b-${tag}`.toLowerCase());
  await db.insert(orgMemberships).values({ userId: u.id, orgId: a.orgId, role: "administrator" });
  mine = a;
  theirs = b; // the probe user is NOT a member of b's org

  await createSkill(mine.id, {
    skillMd: md(names.text, "Use when: reviewing code with the team checklist.", "# Review\n\nRead `references/checklist.md`.", {
      license: "MIT",
    }),
    files: [
      { path: "references/checklist.md", text: "- tests first\n- naïve café ✓\n" },
      { path: "references/deep/notes.txt", contentType: "text/plain", text: "nested" },
    ],
  });
  await createSkill(mine.id, {
    skillMd: md(names.binary, "Use when: a skill ships a binary asset.", "# Assets"),
    files: [{ path: "img/logo.png", contentType: "image/png", bytes: BINARY }],
  });
  const gone = await createSkill(mine.id, {
    skillMd: md(names.archived, "Use when: never — it is archived.", "# Gone"),
  });
  await archiveSkill(mine.id, gone.handle);
  await createSkill(theirs.id, {
    skillMd: md(names.foreign, "Use when: you are in the other org.", "# Foreign"),
  });

  ({ raw: token } = await mintMcpToken(u.id, "spec-663 skills probe"));
});

afterAll(async () => {
  if (originalClientId !== undefined) process.env.GOOGLE_CLIENT_ID = originalClientId;
  if (created.memexes.length)
    await db.delete(memexes).where(inArray(memexes.id, created.memexes)).catch(() => {});
  if (created.users.length)
    await db.delete(users).where(inArray(users.id, created.users)).catch(() => {});
});

async function connect(era: "legacy" | "modern"): Promise<Client> {
  const { app } = await import("../app.js");
  const transport = new StreamableHTTPClientTransport(new URL("http://memex.test/mcp"), {
    fetch: (url, init) => Promise.resolve(app.request(new Request(url, init))),
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client(
    { name: `spec-663-skills-${era}`, version: "0" },
    { versionNegotiation: { mode: era === "modern" ? { pin: "2026-07-28" } : "legacy" } },
  );
  await client.connect(transport);
  return client;
}

/** The probe's own Skills (other workers' fixtures may share the DB). */
const ours = (uri: string) => uri.includes(tag);

describe("spec-663 dec-2 — the extension is declared only where it is negotiated", () => {
  it("declares the Skills extension + resources on 2026-07-28 and nothing of it on a 2025-era connection (ac-8)", async () => {
    tagAc(AC(8));
    const modern = await connect("modern");
    const caps = modern.getServerCapabilities() as { resources?: unknown; extensions?: Record<string, unknown> };
    expect(caps.extensions?.[SKILLS_EXT]).toBeDefined();
    expect(caps.resources).toBeDefined();
    expect(new SkillsClient(modern).supported).toBe(true);
    await modern.close();

    const legacy = await connect("legacy");
    const legacyCaps = legacy.getServerCapabilities() as { extensions?: Record<string, unknown> };
    expect(legacyCaps.extensions?.[SKILLS_EXT]).toBeUndefined();
    expect(new SkillsClient(legacy).supported).toBe(false);
    // The skill tools stay on the legacy surface, untouched.
    const tools = (await legacy.listTools()).tools.map((t) => t.name);
    expect(tools).toEqual(expect.arrayContaining(["list", "get_skill", "skill_file"]));
    await legacy.close();
  });
});

describe("spec-663 dec-2 — access: exactly the caller's Memexes (std-4, std-7)", () => {
  it("lists the active Skills of the caller's Memexes and nothing else (ac-9, ac-1, ac-3)", async () => {
    tagAc(AC(9));
    tagAc(AC(1));
    tagAc(AC(3));
    const modern = await connect("modern");
    const { skills } = await new SkillsClient(modern).list();
    const listed = skills.filter((s) => ours(s.uri)).map((s) => s.frontmatter.name).sort();
    expect(listed).toEqual([names.binary, names.text].sort());
    // Never another org's Memex, never an archived Skill.
    expect(skills.some((s) => s.uri.includes(theirs.ref))).toBe(false);
    expect(skills.some((s) => s.frontmatter.name === names.archived)).toBe(false);
    await modern.close();
  });

  it("answers a forbidden Skill exactly as a non-existent one (ac-9, ac-3)", async () => {
    tagAc(AC(9));
    tagAc(AC(3));
    const modern = await connect("modern");
    const skills = new SkillsClient(modern);

    const errorOf = async (fn: () => Promise<unknown>) => {
      try {
        await fn();
        return "resolved";
      } catch (e) {
        const err = e as { code?: number; message?: string };
        return `${err.code}`;
      }
    };
    const foreign = `skill://${theirs.ref}/skills/skill-1/${names.foreign}/SKILL.md`;
    const missing = `skill://${mine.ref}/skills/skill-999999/nope/SKILL.md`;
    const foreignGet = await errorOf(() => skills.get(foreign));
    const missingGet = await errorOf(() => skills.get(missing));
    expect(foreignGet).toBe("-32602");
    expect(missingGet).toBe(foreignGet);

    const foreignRead = await errorOf(() => modern.readResource({ uri: foreign }));
    const missingRead = await errorOf(() => modern.readResource({ uri: missing }));
    expect(foreignRead).toBe(missingRead);
    expect(foreignRead).not.toBe("resolved");
    await modern.close();
  });
});

describe("spec-663 dec-3 — URIs and bytes a host can verify", () => {
  it("publishes skill://<ns>/<mx>/skills/<skill-N>/<name>/SKILL.md with the stored frontmatter (ac-10, ac-1)", async () => {
    tagAc(AC(10));
    tagAc(AC(1));
    const modern = await connect("modern");
    const { skills } = await new SkillsClient(modern).list();
    const text = skills.find((s) => s.frontmatter.name === names.text)!;
    expect(text.uri).toMatch(
      new RegExp(`^skill://${mine.ref.replace("/", "\\/")}/skills/skill-\\d+/${names.text}/SKILL\\.md$`),
    );
    expect(text.frontmatter).toEqual({
      name: names.text,
      description: "Use when: reviewing code with the team checklist.",
      license: "MIT",
    });
    await modern.close();
  });

  it("serves every manifest file — SKILL.md, inline text, nested paths, bucket binary — with matching size + sha256 (ac-10, ac-1)", async () => {
    tagAc(AC(10));
    tagAc(AC(1));
    const modern = await connect("modern");
    const client = new SkillsClient(modern);
    const { skills } = await client.list();

    const text = skills.find((s) => s.frontmatter.name === names.text)!;
    expect(Array.isArray(text.resources) && text.resources.map((r) => r.uri.split(`${names.text}/`)[1]).sort()).toEqual([
      "SKILL.md",
      "references/checklist.md",
      "references/deep/notes.txt",
    ]);
    // read() verifies size + digest (+ frontmatter for SKILL.md) or throws.
    const skillMd = await client.read(text);
    expect(skillMd.verified).toBe(true);
    expect(skillMd.body).toContain("references/checklist.md");
    const checklist = await client.read(text, "references/checklist.md");
    expect(checklist.verified).toBe(true);
    expect(checklist.text).toBe("- tests first\n- naïve café ✓\n");
    expect((await client.read(text, "references/deep/notes.txt")).text).toBe("nested");

    const binary = skills.find((s) => s.frontmatter.name === names.binary)!;
    const logo = await client.read(binary, "img/logo.png");
    expect(logo.verified).toBe(true);
    expect(Array.from(logo.bytes)).toEqual(Array.from(BINARY));

    // skills/get returns the same entry the listing published.
    const got = await client.get(text.uri);
    expect(got.skill).toEqual(text);
    expect(got.cacheScope).toBe("private");
    await modern.close();
  });
});
