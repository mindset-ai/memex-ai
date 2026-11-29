// spec-658 — the checkout signal, RETIRED. spec-511 appended a `⟦memex checkout: ref⟧`
// block to every successful gated mutation, claim and unclaim, for the memex-checkout
// plugin's hooks to arm on. Those hooks left the plugin at 0.5.0, but 0.3.x / 0.4.x
// installs that can no longer be updated still arm on the block and nag after every
// file edit (spec-658 F-9). This file pins, over the real /mcp endpoint, that no
// response carries the block any more — while the checkout itself still happens.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { randomBytes, createHash } from "node:crypto";
import { app } from "../app.js";
import { db } from "../db/connection.js";
import { users, mcpTokens, namespaces, memexes } from "../db/schema.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-658";
const AC_1 = `${SPEC}/acs/ac-1`;
const AC_4 = `${SPEC}/acs/ac-4`;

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

const hasBlock = (content: Block[]) => content.some((b) => b.text.includes("⟦memex checkout"));

describe("spec-658 the checkout block is gone from every MCP response", () => {
  let token: string;
  let memex: string;
  let spec: string;

  beforeAll(async () => {
    ({ token, memex } = await mintUser());
    const doc = await call(token, "create_doc", { memex, title: "Checkout fixture", purpose: "Signal." });
    expect(doc.isError, doc.content[0]?.text).toBe(false);
    spec = doc.content[0].text.match(new RegExp(`${memex}/specs/spec-\\d+`))![0];
  });

  it("a gated mutation carries no checkout block, and still checks the Spec out", async () => {
    tagAc(AC_1);
    tagAc(AC_4);
    const r = await call(token, "spec", { verb: "update", ref: spec, title: "Retitled" });
    expect(r.isError, r.content[0]?.text).toBe(false);
    expect(hasBlock(r.content)).toBe(false);
    // The checkout itself is untouched: get_doc names the holder.
    const read = await call(token, "get_doc", { ref: spec, verbose: true });
    expect(read.content.map((b) => b.text).join("\n")).toMatch(/Checked out by:/);
  });

  it("a mutation on a child of the Spec carries no checkout block", async () => {
    tagAc(AC_1);
    tagAc(AC_4);
    const r = await call(token, "decision", { verb: "create", ref: spec, title: "Which store?", context: "Two candidates." });
    expect(r.isError, r.content[0]?.text).toBe(false);
    expect(hasBlock(r.content)).toBe(false);
  });

  it("an AC write carries no checkout block", async () => {
    tagAc(AC_1);
    tagAc(AC_4);
    const r = await call(token, "ac", { verb: "create", ref: spec, kind: "scope", statement: "The fixture holds." });
    expect(r.isError, r.content[0]?.text).toBe(false);
    expect(hasBlock(r.content)).toBe(false);
  });

  it("a claim and an unclaim carry no checkout block either", async () => {
    tagAc(AC_1);
    tagAc(AC_4);
    const claimed = await call(token, "claim_spec", { ref: spec });
    expect(claimed.isError, claimed.content[0]?.text).toBe(false);
    expect(hasBlock(claimed.content)).toBe(false);
    const released = await call(token, "unclaim_spec", { ref: spec });
    expect(released.isError, released.content[0]?.text).toBe(false);
    expect(hasBlock(released.content)).toBe(false);
  });

  it("a read carries no checkout block", async () => {
    tagAc(AC_1);
    const r = await call(token, "get_doc", { ref: spec });
    expect(r.isError).toBe(false);
    expect(hasBlock(r.content)).toBe(false);
  });
});
