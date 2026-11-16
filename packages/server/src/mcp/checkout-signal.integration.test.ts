// spec-511 — the checkout signal, end to end: the MCP surface appends it to a
// successful spec mutation, a claim and an unclaim, and the memex-checkout
// plugin's own parser (packages/cli/plugin) turns exactly those responses into
// the marker action it used to derive from tool names. This file is the pin
// between the two halves of the format (mcp/checkout-signal.ts ↔ CHECKOUT_SIGNAL).

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { randomBytes, createHash } from "node:crypto";
import { app } from "../app.js";
import { db } from "../db/connection.js";
import { users, mcpTokens, namespaces, memexes } from "../db/schema.js";
// The plugin is plain ESM shipped from packages/cli; importing it here is what
// makes a format change on either side fail this suite.
import { decideMarkerAction } from "../../../cli/plugin/lib/checkout-marker.js";

const created = { tokens: [] as string[], users: [] as string[], namespaces: [] as string[] };

afterAll(async () => {
  for (const id of created.tokens) await db.delete(mcpTokens).where(eq(mcpTokens.id, id)).catch(() => {});
  if (created.namespaces.length)
    await db.delete(namespaces).where(inArray(namespaces.id, created.namespaces)).catch(() => {});
  for (const id of created.users) await db.delete(users).where(eq(users.id, id)).catch(() => {});
});

async function mintUser(): Promise<{ token: string; memex: string }> {
  const sub = `cks-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`.toLowerCase();
  const [u] = await db.insert(users).values({ email: `${sub}@memex.ai` } as never).returning();
  created.users.push(u.id);
  const [ns] = await db.insert(namespaces).values({ slug: sub, kind: "user", ownerUserId: u.id } as never).returning();
  created.namespaces.push(ns.id);
  await db.insert(memexes).values({ name: "Personal", slug: "personal", namespaceId: ns.id } as never);
  const token = `mxt_${randomBytes(24).toString("hex")}`;
  const [tok] = await db
    .insert(mcpTokens)
    .values({
      userId: u.id,
      label: "checkout-signal-test",
      tokenHash: createHash("sha256").update(token).digest("hex"),
      prefix: token.slice(0, 12),
    } as never)
    .returning();
  created.tokens.push(tok.id);
  return { token, memex: `${sub}/personal` };
}

type Block = { type: string; text: string };

async function call(token: string, name: string, args: Record<string, unknown>) {
  const res = await app.request("/mcp", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const text = await res.text();
  const data = text.split("\n").find((line) => line.startsWith("data: "));
  const body = JSON.parse(data ? data.slice(6) : text) as { result?: { isError?: boolean; content?: Block[] } };
  return { isError: !!body.result?.isError, content: body.result?.content ?? [] };
}

/** What the plugin's PostToolUse hook would decide for this call and response. */
function pluginDecides(name: string, args: Record<string, unknown>, r: { isError: boolean; content: Block[] }) {
  return decideMarkerAction({
    session_id: "s",
    tool_name: `mcp__memex__${name}`,
    tool_input: args,
    // Claude Code passes a successful MCP result to the hook as its content blocks
    // (measured on 2.1.289); a failure carries isError.
    tool_response: r.isError ? { isError: true, content: r.content } : r.content,
  });
}

describe("spec-511 checkout signal on the MCP surface, read by the plugin's own parser", () => {
  let token: string;
  let memex: string;
  let spec: string;
  const specHandle = () => spec.split("/").pop();

  beforeAll(async () => {
    ({ token, memex } = await mintUser());
    const doc = await call(token, "create_doc", { memex, title: "Checkout fixture", purpose: "Signal." });
    expect(doc.isError, doc.content[0]?.text).toBe(false);
    spec = doc.content[0].text.match(new RegExp(`${memex}/specs/spec-\\d+`))![0];
  });

  it("a gated mutation ends with the arm signal, and the plugin writes the marker for that Spec", async () => {
    const args = { ref: spec, title: "Retitled" };
    const r = await call(token, "update_doc", args);
    expect(r.isError, r.content[0]?.text).toBe(false);
    expect(r.content.at(-1)).toEqual({ type: "text", text: `⟦memex checkout: ${spec}⟧` });
    expect(pluginDecides("update_doc", args, r)).toEqual({ action: "write", memex, spec: specHandle() });
  });

  it("the signal names the parent Spec when the call targets a child of it", async () => {
    const args = { ref: spec, title: "Which store?", context: "Two candidates." };
    const r = await call(token, "decision", { verb: "create", ...args });
    expect(r.isError, r.content[0]?.text).toBe(false);
    expect(r.content.at(-1)?.text).toBe(`⟦memex checkout: ${spec}⟧`);
  });

  it("claim arms and unclaim releases — under whatever name the tool is called", async () => {
    const claimed = await call(token, "claim_spec", { ref: spec });
    expect(claimed.content.at(-1)?.text).toBe(`⟦memex checkout: ${spec}⟧`);
    // Read through a name the plugin's fallback list has never heard of: the
    // signal alone has to carry the decision once spec-511 renames the tool.
    expect(pluginDecides("role", { verb: "claim", ref: spec }, claimed)).toEqual({
      action: "write",
      memex,
      spec: specHandle(),
    });

    const released = await call(token, "unclaim_spec", { ref: spec });
    expect(released.content.at(-1)?.text).toBe(`⟦memex checkout released: ${spec}⟧`);
    expect(pluginDecides("role", { verb: "unclaim", ref: spec }, released)).toEqual({ action: "clear" });
  });

  // #792 review M1: the signal names the Spec the gate checked out — never "the
  // last ref the handler resolved", which for these two is another Spec's decision.
  describe("a call that also resolves a second Spec", () => {
    let otherDecision: string;
    let ac: string;

    beforeAll(async () => {
      const other = await call(token, "create_doc", { memex, title: "Other spec", purpose: "Second Spec." });
      const otherSpec = other.content[0].text.match(new RegExp(`${memex}/specs/spec-\\d+`))![0];
      const dec = await call(token, "decision", { verb: "create", ref: otherSpec, title: "Elsewhere?", context: "x" });
      otherDecision = dec.content[0].text.match(new RegExp(`${otherSpec}/decisions/dec-\\d+`))![0];
    });

    it("create_ac on Spec A with a parent decision in Spec B signals A, the Spec it checked out", async () => {
      const r = await call(token, "ac", {
        verb: "create",
        ref: spec,
        kind: "scope",
        statement: "The fixture holds.",
        parent_decision_ref: otherDecision,
      });
      expect(r.isError, r.content[0]?.text).toBe(false);
      ac = r.content[0].text.match(new RegExp(`${spec}/acs/ac-\\d+`))![0];
      expect(r.content.at(-1)?.text).toBe(`⟦memex checkout: ${spec}⟧`);
    });

    // spec-511 t-13: link_ac_to_decision carried no `ref`, so it checked nothing out and
    // signalled nothing. ac(verb: "link") takes the AC as `ref`: it checks out the AC's
    // own Spec, and the signal names that Spec, never the linked decision's.
    it("ac(verb: link) checks out the AC's Spec and names it, not the decision's", async () => {
      const r = await call(token, "ac", { verb: "link", ref: ac, decision_ref: otherDecision });
      expect(r.isError, r.content[0]?.text).toBe(false);
      expect(r.content.at(-1)?.text).toBe(`⟦memex checkout: ${spec}⟧`);
    });
  });

  it("a read carries no signal, and the plugin skips it", async () => {
    const r = await call(token, "get_doc", { ref: spec });
    expect(r.isError).toBe(false);
    expect(r.content.some((b) => b.text.includes("⟦memex checkout"))).toBe(false);
    expect(pluginDecides("get_doc", { ref: spec }, r).action).toBe("skip");
  });

  it("a failed mutation carries no signal", async () => {
    const r = await call(token, "spec", { verb: "update", ref: `${memex}/specs/spec-999999`, title: "x" });
    expect(r.isError).toBe(true);
    expect(r.content.some((b) => b.text.includes("⟦memex checkout"))).toBe(false);
  });
});
