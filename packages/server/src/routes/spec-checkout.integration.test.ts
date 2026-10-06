import { describe, it, expect, beforeAll } from "vitest";
import { Hono } from "hono";
import { tagAc } from "@memex-ai-ac/vitest";
import { makeTestMemexWithDevAdmin } from "../services/test-helpers.js";
import { upsertUserByEmail } from "../services/users.js";
import { createDocDraft } from "../services/documents.js";
import { bumpHookKeyLastUsed, mintHookKey } from "../services/hook-keys.js";
import { listCheckoutEditsForSpec } from "../services/spec-checkout.js";
import { listPresent } from "../services/presence.js";
import { stampCheckout, getCheckout } from "../services/checkout.js";
import { specCheckoutRouter } from "./spec-checkout.js";
import { app as realApp } from "../app.js";
import { eq } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { db } from "../db/connection.js";
import { memexHookKeys } from "../db/schema.js";

// spec-371 t-4 — the record-only phone-home endpoint, driven through the REAL
// route against a real Postgres with a real (minted) hook key.
// ac-3  (scope): a checked-out edit is recorded to Memex against the claimed spec.
// ac-11 (dec-3): attribution is by thread_uid the hook supplies — never Mcp-Session-Id.
// ac-16 (dec-8): the response is record-only — no steering payload.
const AC_3 = "mindset-prod/memex-building-itself/specs/spec-371/acs/ac-3";
const AC_11 = "mindset-prod/memex-building-itself/specs/spec-371/acs/ac-11";
const AC_16 = "mindset-prod/memex-building-itself/specs/spec-371/acs/ac-16";
const AC_23 = "mindset-prod/memex-building-itself/specs/spec-371/acs/ac-23"; // checked_out_thread = conversation UID
// spec-430 ac-4 — after the single sign-in, a claimed spec's in-flow edits are recorded
// server-side, with no separate checkout-setup invocation.
const AC_4_430 = "mindset-prod/memex-building-itself/specs/spec-430/acs/ac-4";

const app = new Hono();
app.route("/api/spec-checkout", specCheckoutRouter);

interface Ctx {
  memexId: string;
  slug: string;
  ownerId: string;
  rawKey: string;
  keyId: string;
  docId: string;
  ref: string;
}

async function setup(prefix: string): Promise<Ctx> {
  const made = await makeTestMemexWithDevAdmin(prefix);
  const owner = await upsertUserByEmail("dev@memex.ai");
  const minted = await mintHookKey("test hook", owner.id);
  const doc = await createDocDraft(
    made.memexId,
    "Phone-home spec",
    "purpose",
    "spec",
    undefined,
    undefined,
    owner.id,
  );
  return {
    memexId: made.memexId,
    slug: made.slug,
    ownerId: owner.id,
    rawKey: minted.raw,
    keyId: minted.row.id,
    docId: doc.id,
    ref: `${made.slug}/main/specs/${doc.handle}`,
  };
}

function post(rawKey: string | null, body: unknown) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (rawKey) headers.Authorization = `Bearer ${rawKey}`;
  return app.request("/api/spec-checkout", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

let ctx: Ctx;
beforeAll(async () => {
  ctx = await setup("phc");
});

describe("spec-371: record-only phone-home (ac-3, ac-11, ac-16)", () => {
  it("a valid key + accessible spec records the edit by thread_uid and acks record-only", async () => {
    tagAc(AC_3);
    tagAc(AC_11);
    tagAc(AC_16);
    tagAc(AC_4_430); // spec-430: in-flow edits recorded server-side, no separate checkout-setup
    const res = await post(ctx.rawKey, {
      ref: ctx.ref,
      thread_uid: "thread-phc-1",
      changed_paths: ["packages/server/src/a.ts"],
      commit_sha: "abc123",
      branch: "spec-371-spec-checkout",
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ recorded: true });

    // Recorded against the spec, keyed on the thread (ac-11).
    const rows = await listCheckoutEditsForSpec(ctx.memexId, ctx.docId);
    const mine = rows.find((r) => r.threadUid === "thread-phc-1");
    expect(mine).toBeDefined();
    expect(mine?.changedPaths).toEqual(["packages/server/src/a.ts"]);
    expect(mine?.commitSha).toBe("abc123");
    expect(mine?.branch).toBe("spec-371-spec-checkout");

    // The phone-home does NOT write presence — checkout is decoupled from the
    // presence plane in the rework (dec-5); the holder surface is the columns.
    const present = await listPresent(ctx.memexId, ctx.docId);
    expect(present.some((p) => p.clientId === "thread-phc-1")).toBe(false);
  });

  // spec-511: the plugin reports its version so the 0.2.0 population — which can no
  // longer bind once spec-511's folds rename the arming tools — can be counted before
  // t-12/t-13 ship. Stored on the hook key (one per user), not on every edit row.
  it("the plugin's reported version lands on the hook key; a report without one records NULL", async () => {
    const keyRow = async () => {
      const [row] = await db
        .select({ v: memexHookKeys.lastPluginVersion, used: memexHookKeys.lastUsedAt })
        .from(memexHookKeys)
        .where(eq(memexHookKeys.id, ctx.keyId));
      return row;
    };
    // bumpHookKeyLastUsed is fire-and-forget, so poll for the write.
    const until = async (want: string | null) => {
      for (let i = 0; i < 50; i++) {
        const row = await keyRow();
        if (row && row.used && row.v === want) return row.v;
        await new Promise((r) => setTimeout(r, 50));
      }
      return (await keyRow())?.v;
    };
    const base = { ref: ctx.ref, thread_uid: "thread-phc-ver", changed_paths: ["a.ts"] };

    expect((await post(ctx.rawKey, { ...base, plugin_version: "0.3.0" })).status).toBe(201);
    expect(await until("0.3.0")).toBe("0.3.0");

    // Another use of the same key that is NOT the phone-home (the skills route's
    // hook-key auth) bumps last_used but leaves the version AND the plugin's
    // phone-home clock as they were (#801 review M1).
    const phoned = async () =>
      (await db.select({ at: memexHookKeys.lastPhonehomeAt }).from(memexHookKeys).where(eq(memexHookKeys.id, ctx.keyId)))[0]?.at;
    const phonedBefore = await phoned();
    expect(phonedBefore).toBeInstanceOf(Date);
    bumpHookKeyLastUsed(ctx.keyId);
    await new Promise((r) => setTimeout(r, 200));
    expect((await keyRow())?.v).toBe("0.3.0");
    expect((await phoned())?.getTime()).toBe(phonedBefore!.getTime());

    // A 0.2.0 plugin sends no version: its last use reads as NULL, not as a stale "0.3.0".
    expect((await post(ctx.rawKey, base)).status).toBe(201);
    expect(await until(null)).toBeNull();
  });

  // #796 review M1: the hook ignores the response status, so refusing on a bad
  // version would silently drop the EDIT. The edit is recorded; the version is
  // treated as unknown and the key keeps what it had.
  it("an unusable plugin_version still records the edit and leaves the key's version alone", async () => {
    const keyVersion = async () =>
      (await db.select({ v: memexHookKeys.lastPluginVersion }).from(memexHookKeys).where(eq(memexHookKeys.id, ctx.keyId)))[0]?.v;
    expect((await post(ctx.rawKey, { ref: ctx.ref, thread_uid: "thread-phc-v0", changed_paths: ["a.ts"], plugin_version: "0.3.0" })).status).toBe(201);
    for (let i = 0; i < 50 && (await keyVersion()) !== "0.3.0"; i++) await new Promise((r) => setTimeout(r, 50));

    const res = await post(ctx.rawKey, {
      ref: ctx.ref,
      thread_uid: "thread-phc-badver",
      changed_paths: ["a.ts"],
      plugin_version: "not a version; drop table",
    });
    expect(res.status).toBe(201);
    const rows = await listCheckoutEditsForSpec(ctx.memexId, ctx.docId);
    expect(rows.some((r) => r.threadUid === "thread-phc-badver")).toBe(true);
    await new Promise((r) => setTimeout(r, 200));
    expect(await keyVersion()).toBe("0.3.0");
  });

  // The version the plugin will actually send is the one in its shipped manifest —
  // pin that it passes the route's check, so a manifest bump can't silently fail it.
  it("the shipped plugin manifest's version, and semver with build metadata, are accepted", async () => {
    const manifest = JSON.parse(
      readFileSync(join(__dirname, "..", "..", "..", "cli", "plugin", ".claude-plugin", "plugin.json"), "utf8"),
    );
    for (const v of [manifest.version, "1.0.0+build.5", "0.4.0-rc.1+sha.abc"]) {
      // Start each case from NULL: the key is shared across this file, and a value
      // left by an earlier test would let a rejected version pass unnoticed.
      await db.update(memexHookKeys).set({ lastPluginVersion: null }).where(eq(memexHookKeys.id, ctx.keyId));
      expect((await post(ctx.rawKey, { ref: ctx.ref, thread_uid: `thread-phc-${v}`, changed_paths: ["a.ts"], plugin_version: v })).status).toBe(201);
      let got: string | null | undefined;
      for (let i = 0; i < 50; i++) {
        got = (await db.select({ v: memexHookKeys.lastPluginVersion }).from(memexHookKeys).where(eq(memexHookKeys.id, ctx.keyId)))[0]?.v;
        if (got === v) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(got, v).toBe(v);
    }
  });

  it("a missing or invalid hook key is rejected 401 (the dedicated-credential gate)", async () => {
    tagAc(AC_16);
    expect(
      (await post(null, { ref: ctx.ref, thread_uid: "t", changed_paths: [] })).status,
    ).toBe(401);
    expect(
      (await post("mxh_not-a-real-key", { ref: ctx.ref, thread_uid: "t", changed_paths: [] }))
        .status,
    ).toBe(401);
  });

  it("a key whose creator is NOT a member of the spec's memex cannot record (→ 401, spec-430 dec-1)", async () => {
    tagAc(AC_11);
    // A user-scoped key authorises by MEMBERSHIP. Mint one for a stranger who is a
    // member of NO org that owns ctx's memex, then post against ctx's spec.
    const stranger = await upsertUserByEmail("stranger@example.com");
    const strangerKey = (await mintHookKey("stranger hook", stranger.id)).raw;
    const res = await post(strangerKey, {
      ref: ctx.ref, // the FIRST memex's spec — stranger is not a member there
      thread_uid: "thread-x",
      changed_paths: ["x.ts"],
    });
    expect(res.status).toBe(401);
  });

  it("the response never carries a steering payload — record-only (ac-16)", async () => {
    tagAc(AC_16);
    const res = await post(ctx.rawKey, {
      ref: ctx.ref,
      thread_uid: "thread-phc-2",
      changed_paths: ["b.ts"],
    });
    expect(res.status).toBe(201);
    const json = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(json)).toEqual(["recorded"]);
    expect(json.recorded).toBe(true);
  });

  it("the phone-home reconciles checked_out_thread to the conversation UID it carries (ac-23)", async () => {
    tagAc(AC_23);
    // The owner holds the checkout from an earlier (server-stamped) thread...
    await stampCheckout({ docId: ctx.docId, userId: ctx.ownerId, thread: "mcp-session-old" });
    // ...then an edit phone-home arrives carrying the real Claude Code conversation UID.
    const res = await post(ctx.rawKey, {
      ref: ctx.ref,
      thread_uid: "conversation-uid-xyz",
      changed_paths: ["src/a.ts"],
    });
    expect(res.status).toBe(201);
    // checked_out_thread is now the conversation UID — the join key for "return me
    // to the conversation that worked on this spec" (dec-12).
    expect((await getCheckout(ctx.docId))?.thread).toBe("conversation-uid-xyz");
  });

  // REGRESSION GUARD (the blind spot): the tests above mount specCheckoutRouter on a
  // FRESH isolated Hono, so they pass even when the route is unreachable in the real
  // app. A 3-segment flat route (`/api/spec-checkout/edit`) with no
  // `/api/:namespace/:memex` twin was silently dropped by Hono's RegExpRouter in the
  // assembled app (registered but never matched → 404). This asserts reachability
  // through the REAL app — a 404 here means the endpoint is dead in production.
  it("the endpoint is REACHABLE through the fully-assembled app (not just in isolation)", async () => {
    tagAc(AC_3);
    tagAc(AC_16);
    const res = await realApp.request("/api/spec-checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer mxh_unreachable-probe" },
      body: JSON.stringify({ ref: "x/y/specs/spec-1", thread_uid: "t", changed_paths: [] }),
    });
    // 401 = route matched and hit the hook-key auth gate. 404 = route shadowed/dropped.
    expect(res.status).not.toBe(404);
    expect(res.status).toBe(401);
  });
});
