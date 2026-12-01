// spec-664 (ac-14) — GET /api/invites/preview?token=…: the sign-in page a signed-out
// person meets on an invite link names the org being joined. Through the assembled app,
// with NO session: the token is the authorisation. A working link answers the org's name
// and nothing else; an unknown, expired or revoked link — or none — is the same 404
// [std-7], so a guessed token learns nothing.

import { afterAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { app } from "../app.js";
import { inviteTokens, namespaces, orgs } from "../db/schema.js";
import { createInviteToken, revokeInviteToken } from "../services/invite-tokens.js";

const AC14 = "mindset-prod/memex-building-itself/specs/spec-664/acs/ac-14";
const createdNamespaceIds: string[] = [];

afterAll(async () => {
  if (createdNamespaceIds.length) {
    await db.delete(namespaces).where(inArray(namespaces.id, createdNamespaceIds)).catch(() => {});
  }
});

async function makeOrg(name: string): Promise<string> {
  const slug = `ip-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const [ns] = await db.insert(namespaces).values({ slug, kind: "org" }).returning();
  createdNamespaceIds.push(ns!.id);
  const [org] = await db.insert(orgs).values({ namespaceId: ns!.id, name }).returning();
  await db.update(namespaces).set({ ownerOrgId: org!.id }).where(eq(namespaces.id, ns!.id));
  return org!.id;
}

const preview = (token?: string) =>
  app.request(`/api/invites/preview${token === undefined ? "" : `?token=${encodeURIComponent(token)}`}`, {
    headers: { Host: "memex.ai" },
  });

describe("GET /api/invites/preview (spec-664 ac-14)", () => {
  it("answers a working link with the org's name only, signed out", async () => {
    tagAc(AC14);
    tagAc(AC14.replace(/ac-14$/, 'ac-19'));
    const orgId = await makeOrg("Northwind Labs");
    const invite = await createInviteToken(orgId);
    const res = await preview(invite.token);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ orgName: "Northwind Labs" });
  });

  it("answers an unknown, expired or revoked link, or none, with the same bare 404", async () => {
    tagAc(AC14);
    tagAc(AC14.replace(/ac-14$/, 'ac-19'));
    const orgId = await makeOrg("Hidden Org");
    const expired = await createInviteToken(orgId);
    await db.update(inviteTokens).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(inviteTokens.id, expired.id));
    const revoked = await createInviteToken(orgId);
    await revokeInviteToken(revoked.id, orgId);

    const bodies: string[] = [];
    for (const token of [crypto.randomUUID(), expired.token, revoked.token, undefined, ""]) {
      const res = await preview(token);
      expect(res.status, String(token)).toBe(404);
      bodies.push(await res.text());
    }
    expect(new Set(bodies).size).toBe(1);
    expect(bodies[0]).not.toContain("Hidden Org");
  });
});
