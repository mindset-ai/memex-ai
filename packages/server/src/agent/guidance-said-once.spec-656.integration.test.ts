// spec-656 — MCP guidance is true for the call and said once.
//
// Driven through the REAL MCP server (createMcpServer → runToolWithSpecTraffic →
// composeGuidanceEnvelope) so the choke point, the claim store and the seat are
// all live. A session id is the cadence key; the same calls without one are the
// "today's behaviour" control.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { db } from "../db/connection.js";
import { memexes, namespaces, orgs, orgMemberships, documents, users } from "../db/schema.js";
import { createMcpServer } from "../mcp/tools.js";
import { splitToolResult } from "../mcp/footer-delimiter.js";
import { formatMemexList } from "../formatting/formatters.js";
import { claimEach } from "../services/session-claims.js";
import { seedTestEvent } from "../services/test-helpers.js";
import { MILESTONE_SUGGESTED_SECTIONS } from "@memex/shared";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-656/acs/ac-${n}`;

const created = { users: [] as string[], memexes: [] as string[], sessions: [] as string[] };
let seq = 0;
function sessionKey(): string {
  const k = `s656-once-${process.pid}-${Date.now()}-${seq++}`;
  created.sessions.push(k);
  return k;
}

afterAll(async () => {
  if (created.sessions.length) {
    await db
      .execute(
        sql`DELETE FROM agent_session_claims WHERE session_id IN (${sql.join(
          created.sessions.map((k) => sql`${k}`),
          sql`, `,
        )})`,
      )
      .catch(() => {});
  }
  if (created.memexes.length) {
    await db.delete(documents).where(inArray(documents.memexId, created.memexes)).catch(() => {});
    await db.delete(memexes).where(inArray(memexes.id, created.memexes)).catch(() => {});
  }
  if (created.users.length) await db.delete(users).where(inArray(users.id, created.users)).catch(() => {});
});

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<
  string,
  { description?: string; handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }
>;

let userId: string;
let memex: string;

beforeAll(async () => {
  const sub = `s656once-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`.toLowerCase();
  const [u] = await db.insert(users).values({ email: `${sub}@memex.ai` } as never).returning();
  created.users.push(u.id);
  userId = u.id;
  const [ns] = await db.insert(namespaces).values({ slug: sub, kind: "org" }).returning();
  const [org] = await db.insert(orgs).values({ namespaceId: ns.id, name: `Test ${sub}` }).returning();
  await db.update(namespaces).set({ ownerOrgId: org.id }).where(eq(namespaces.id, ns.id));
  const [a] = await db.insert(memexes).values({ namespaceId: ns.id, slug: "main", name: `Test ${sub}` }).returning();
  created.memexes.push(a.id);
  await db.insert(orgMemberships).values({ userId: u.id, orgId: org.id, role: "administrator" });
  memex = `${ns.slug}/main`;
});

function registryFor(sessionId: string | undefined): Registry {
  const server = createMcpServer(userId, undefined, sessionId);
  return (server as unknown as { _registeredTools: Registry })._registeredTools;
}

/** A client bound to one MCP session (or none). Returns the footer of each call. */
function client(sessionId: string | undefined) {
  const registry = registryFor(sessionId);
  const raw = async (name: string, args: Record<string, unknown>): Promise<string> => {
    const res = await registry[name].handler(args, {} as unknown);
    const text = res.content.map((c) => c.text).join("\n");
    if (res.isError) throw new Error(`${name} failed: ${text}`);
    return text;
  };
  return {
    raw,
    footer: async (name: string, args: Record<string, unknown>) => splitToolResult(await raw(name, args)).footer ?? "",
  };
}

const none = { none: true, verdict: {} };

/** A fresh Spec in `phase`, made over MCP, with the phase set directly. */
async function specIn(phase: string, opts: { untestedAc?: boolean; decision?: boolean } = {}) {
  const c = client(undefined);
  const out = await c.raw("create_doc", { memex, title: `spec-656 probe ${seq++}`, purpose: "Probe." });
  const handle = out.match(/specs\/(spec-\d+)/)?.[1];
  if (!handle) throw new Error(out);
  const ref = `${memex}/specs/${handle}`;
  let decRef: string | undefined;
  if (opts.decision) {
    const d = await c.raw("decision", { verb: "create", ref, title: "A fork", facetBallot: none });
    decRef = `${ref}/decisions/${d.match(/decisions\/(dec-\d+)/)?.[1]}`;
  }
  let acRef: string | undefined;
  if (opts.untestedAc) {
    const a = await c.raw("ac", { verb: "create", ref, kind: "scope", statement: "It works." });
    acRef = `${ref}/acs/${a.match(/acs\/(ac-\d+)/)?.[1]}`;
  }
  await db.update(documents).set({ status: phase }).where(eq(documents.handle, handle));
  return { handle, ref, decRef, acRef };
}

const SPECIFY_ESSENCE = "You are now in specify";
const SHOWN_EARLIER = "guidance shown earlier this session";
const NAG = /⚠ \d+ untested acceptance criteri/;

describe("ac-1 — the phase essence is sent once per Spec and phase per session", () => {
  it("a second terse read in the same session carries a pointer and a next step, not the essay", async () => {
    tagAc(AC(1));
    const { ref } = await specIn("specify");
    const c = client(sessionKey());
    const first = await c.footer("get_doc", { ref });
    const second = await c.footer("get_doc", { ref });
    expect(first).toContain(SPECIFY_ESSENCE);
    expect(second).not.toContain(SPECIFY_ESSENCE);
    expect(second).toContain(SHOWN_EARLIER);
    expect(second).toMatch(/Next: /);
  });

  it("a non-orientation call after the essence was shown still gets a one-line next step", async () => {
    tagAc(AC(1));
    const { ref } = await specIn("specify");
    const c = client(sessionKey());
    await c.footer("get_doc", { ref });
    const later = await c.footer("list", { of: "tasks", ref });
    expect(later).not.toContain(SPECIFY_ESSENCE);
    expect(later).toContain(SHOWN_EARLIER);
    expect(later).toMatch(/Next: /);
  });

  it("verbose or not: a verbose read after the essence was shown does not repeat it", async () => {
    tagAc(AC(1));
    const { ref } = await specIn("specify");
    const c = client(sessionKey());
    expect(await c.footer("get_doc", { ref })).toContain(SPECIFY_ESSENCE);
    // The first verbose read may carry the phase's full handoff prompt — once per
    // session, as before this Spec; it never re-sends the essence, nor does a later one.
    expect(await c.footer("get_doc", { ref, verbose: true })).not.toContain(SPECIFY_ESSENCE);
    const later = await c.footer("get_doc", { ref, verbose: true });
    expect(later).not.toContain(SPECIFY_ESSENCE);
    expect(later).not.toContain("You are working in");
    expect(later).toContain(SHOWN_EARLIER);
  });

  it("a client with no session id gets the essence every time (today's behaviour)", async () => {
    tagAc(AC(1));
    const { ref } = await specIn("specify");
    const c = client(undefined);
    expect(await c.footer("get_doc", { ref })).toContain(SPECIFY_ESSENCE);
    expect(await c.footer("get_doc", { ref })).toContain(SPECIFY_ESSENCE);
  });
});

describe("ac-2 — rationed lines once per subject per session; safety lines always", () => {
  it("the untested-AC warning appears once per Spec per session", async () => {
    tagAc(AC(2));
    const { ref } = await specIn("build", { untestedAc: true });
    const c = client(sessionKey());
    const first = await c.footer("get_doc", { ref });
    const second = await c.footer("get_doc", { ref });
    expect(first).toMatch(NAG);
    expect(second).not.toMatch(NAG);
  });

  it("a failing AC is never rationed: every read in the session still shows it, terse and verbose", async () => {
    tagAc(AC(2));
    const { ref, acRef } = await specIn("build", { untestedAc: true });
    await seedTestEvent({ subjectRef: acRef!, status: "fail", testIdentifier: "s656::failing" });
    const c = client(sessionKey());
    const terse1 = await c.footer("get_doc", { ref });
    const terse2 = await c.footer("get_doc", { ref });
    const verbose = await c.footer("get_doc", { ref, verbose: true });
    const later = await c.footer("get_doc", { ref, verbose: true });
    const FAILING_TERSE = /⚠ 1 failing acceptance criterion \(ac-1\)/;
    const FAILING_VERBOSE = /failing \(1\): ac-1/;
    expect(terse1).toMatch(FAILING_TERSE);
    expect(terse2).toMatch(FAILING_TERSE);
    expect(verbose).toMatch(FAILING_VERBOSE);
    expect(later).toMatch(FAILING_VERBOSE);
  });

  it("'Replaces spec-N' rides orientation reads only, once per session; SUPERSEDED rides every read", async () => {
    tagAc(AC(2));
    const old = await specIn("build");
    const successor = await specIn("build");
    await client(undefined).raw("spec", { verb: "supersede", ref: old.ref, supersededBy: successor.ref });
    const c = client(sessionKey());
    const mutation = await c.raw("ac", { verb: "create", ref: successor.ref, kind: "scope", statement: "x" });
    expect(mutation).not.toContain(`Replaces ${old.handle}`);
    expect(await c.raw("get_doc", { ref: successor.ref })).toContain(`Replaces ${old.handle}`);
    expect(await c.raw("get_doc", { ref: successor.ref })).not.toContain(`Replaces ${old.handle}`);
    expect(await c.raw("get_doc", { ref: old.ref })).toContain("SUPERSEDED BY");
    expect(await c.raw("get_doc", { ref: old.ref })).toContain("SUPERSEDED BY");
  });
});

describe("ac-3 — no guidance line is false for the call", () => {
  it("resolving a decision on a build Spec never says the Spec can't move into build; in specify it still does", async () => {
    tagAc(AC(3));
    const build = await specIn("build", { decision: true });
    const specify = await specIn("specify", { decision: true });
    const c = client(undefined);
    const inBuild = await c.footer("decision", { verb: "resolve", ref: build.decRef, resolution: "Option A." });
    const inSpecify = await c.footer("decision", { verb: "resolve", ref: specify.decRef, resolution: "Option A." });
    expect(inBuild).not.toMatch(/can't move into build/);
    expect(inBuild).toContain("create the implementation acceptance criteria");
    expect(inSpecify).toMatch(/can't move into build/);
  });

  it("creating a decision during build carries no earlier-phase warning", async () => {
    tagAc(AC(3));
    const { ref } = await specIn("build");
    const out = await client(undefined).raw("decision", { verb: "create", ref, title: "A new fork", facetBallot: none });
    expect(out).not.toContain("Recording earlier-phase work");
  });

  it("reading another Spec's item names that Spec's phase instead of addressing the caller", async () => {
    tagAc(AC(3));
    tagAc(AC(9));
    const other = await specIn("verify", { decision: true });
    const footer = await client(sessionKey()).footer("get", { ref: other.decRef });
    expect(footer).not.toMatch(/You are now in/);
    expect(footer).toContain(`${other.handle} is in verify`);
  });

  it("a verbose read of another Spec's item does not hand over that Spec's working prompt either", async () => {
    tagAc(AC(3));
    tagAc(AC(9));
    const other = await specIn("verify", { decision: true });
    const footer = await client(sessionKey()).footer("get", { ref: other.decRef, verbose: true });
    expect(footer).not.toMatch(/You are now in|You are working in/);
  });
});

describe("ac-4 — the envelope is about the Spec the call's own ref names", () => {
  it("ac create with a parent decision on another Spec describes the called Spec", async () => {
    tagAc(AC(4));
    const mine = await specIn("specify");
    const theirs = await specIn("build", { decision: true, untestedAc: true });
    const footer = await client(undefined).footer("ac", {
      verb: "create",
      ref: mine.ref,
      kind: "implementation",
      parent_decision_ref: theirs.decRef,
      statement: "Cross-Spec parent.",
    });
    // The other Spec is in build with an untested AC; describing it would nag.
    expect(footer).not.toMatch(NAG);
  });

  it("ac link to a decision on another Spec describes the AC's own Spec", async () => {
    tagAc(AC(4));
    const mine = await specIn("specify", { untestedAc: true });
    const theirs = await specIn("build", { decision: true, untestedAc: true });
    const footer = await client(undefined).footer("ac", {
      verb: "link",
      ref: mine.acRef,
      decision_ref: theirs.decRef,
    });
    expect(footer).not.toMatch(NAG);
  });
});

describe("ac-5 — every input rule is learnable before the first call", () => {
  it("create_doc says purpose is required except when promoting", () => {
    tagAc(AC(5));
    const desc = registryFor(undefined).create_doc.description ?? "";
    expect(desc.slice(0, 200)).toMatch(/`purpose` is required except when promoting/);
  });

  it("section lists the milestone section types, each usable once, plus custom", () => {
    tagAc(AC(5));
    const desc = registryFor(undefined).section.description ?? "";
    for (const s of MILESTONE_SUGGESTED_SECTIONS) expect(desc).toContain(`'${s.sectionType}'`);
    expect(desc).toContain("'custom'");
    expect(desc).toMatch(/each once/);
  });

  it("list_memexes does not ask for a Memex the person or project already named", () => {
    tagAc(AC(5));
    const text = formatMemexList([
      { slug: "a", memexSlug: "main", name: "A", kind: "team", role: "member" },
      { slug: "b", memexSlug: "main", name: "B", kind: "team", role: "member" },
    ]);
    expect(text).toMatch(/unless the person or the project has already named it/);
    const one = formatMemexList([{ slug: "a", memexSlug: "main", name: "A", kind: "team", role: "member" }]);
    expect(one).toMatch(/unless the person or the project has already named it/);
  });
});

describe("ac-7 — claimEach: one statement, each key once per session", () => {
  it("grants only the keys this session has not yet been granted", async () => {
    tagAc(AC(7));
    const key = sessionKey();
    expect([...(await claimEach(key, ["block:a", "block:b"]))].sort()).toEqual(["block:a", "block:b"]);
    expect([...(await claimEach(key, ["block:a", "block:b"]))]).toEqual([]);
    expect([...(await claimEach(key, ["block:a", "block:c"]))]).toEqual(["block:c"]);
  });
});

describe("ac-10 — servesAcs takes a bare ac-N, and a refusal shows the expected form", () => {
  it("a bare ac-N resolves against the task's own Spec", async () => {
    tagAc(AC(10));
    const { ref } = await specIn("build", { untestedAc: true });
    const out = await client(undefined).raw("task", {
      verb: "create",
      ref,
      title: "Serves by handle",
      description: "d",
      facetBallot: none,
      servesAcs: ["ac-1"],
    });
    expect(out).toMatch(/serves ac-1/);
  });

  it("an unresolvable ref is refused with the canonical form, not 'not found'", async () => {
    tagAc(AC(10));
    const { ref } = await specIn("build", { untestedAc: true });
    const err = await client(undefined)
      .raw("task", { verb: "create", ref, title: "Bad ref", description: "d", facetBallot: none, servesAcs: ["acs/ac-1"] })
      .catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    const msg = (err as Error).message;
    expect(msg).toContain(`${ref}/acs/ac-N`);
    expect(msg).not.toMatch(/not found/i);
  });
});
