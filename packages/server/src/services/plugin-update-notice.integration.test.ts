// spec-511 — the MCP surface tells a user whose memex-checkout plugin is out of
// date to update it, once per session. "Out of date" is read from the hook key the
// plugin phones home with (#797): a key used recently whose last use reported no
// version (0.2.0 sends none) or one below the minimum.

import { describe, it, expect, afterAll } from "vitest";
import { inArray, sql } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { db } from "../db/connection.js";
import { users, memexHookKeys } from "../db/schema.js";
import {
  MIN_CHECKOUT_PLUGIN_VERSION,
  pluginUpdateNoticeFor,
} from "./plugin-update-notice.js";

const made = { users: [] as string[] };
afterAll(async () => {
  if (made.users.length) {
    await db.delete(memexHookKeys).where(inArray(memexHookKeys.createdByUserId, made.users)).catch(() => {});
    await db.delete(users).where(inArray(users.id, made.users)).catch(() => {});
  }
});

/** A user with one hook key in the given state. */
async function userWithKey(key: {
  version: string | null;
  usedDaysAgo: number | null;
  revoked?: boolean;
  /** Plugin phone-home age; defaults to usedDaysAgo (the plugin made the use). */
  phonedHomeDaysAgo?: number | null;
}): Promise<string> {
  const [u] = await db.insert(users).values({ email: `pun-${randomUUID()}@example.com` } as never).returning();
  made.users.push(u.id);
  await db.insert(memexHookKeys).values({
    name: "test",
    hashedKey: randomUUID(),
    prefix: "mxh_test",
    createdByUserId: u.id,
    lastPluginVersion: key.version,
    lastUsedAt: key.usedDaysAgo === null ? null : sql`now() - (${key.usedDaysAgo} || ' days')::interval`,
    lastPhonehomeAt: (() => {
      const d = key.phonedHomeDaysAgo === undefined ? key.usedDaysAgo : key.phonedHomeDaysAgo;
      return d === null ? null : sql`now() - (${d} || ' days')::interval`;
    })(),
    revokedAt: key.revoked ? sql`now()` : null,
  } as never);
  return u.id;
}

const session = () => `pun-${randomUUID()}`;

describe("spec-511: the out-of-date checkout plugin notice", () => {
  it("a recently used key that reported no version gets the notice — once per session", async () => {
    const userId = await userWithKey({ version: null, usedDaysAgo: 1 });
    const s = session();
    const first = await pluginUpdateNoticeFor(userId, s);
    expect(first).toContain("claude plugin update memex-checkout@memex");
    expect(first).toContain("/reload-plugins");
    expect(await pluginUpdateNoticeFor(userId, s)).toBeNull();
    // A new session is told again — until the plugin reports a current version.
    expect(await pluginUpdateNoticeFor(userId, session())).toContain("claude plugin update");
  });

  it("asks the agent to relay it to the user word for word, refreshing the marketplace first", async () => {
    // Prod, 2026-10-07 to 10-09: the notice reached one 0.2.x user's agent in 14
    // sessions and was never passed on. Advice reads as optional; an instruction
    // with the text to say does not leave the agent the choice of paraphrase.
    const notice = await pluginUpdateNoticeFor(await userWithKey({ version: null, usedDaysAgo: 1 }), session());
    expect(notice).toContain("relay this to the user word for word");
    const marketplace = notice!.indexOf("claude plugin marketplace update memex");
    const update = notice!.indexOf("claude plugin update memex-checkout@memex");
    expect(marketplace).toBeGreaterThan(-1);
    expect(marketplace).toBeLessThan(update);
    expect(update).toBeLessThan(notice!.indexOf("/reload-plugins"));
  });

  it("the once-per-session claim holds across instances: another process deciding afresh is refused", async () => {
    // A second user in the SAME session misses this process's per-session cache, so
    // it reaches the shared claim — which the first user's notice already took.
    const s = session();
    const a = await userWithKey({ version: null, usedDaysAgo: 1 });
    const b = await userWithKey({ version: null, usedDaysAgo: 1 });
    expect(await pluginUpdateNoticeFor(a, s)).toContain("claude plugin update");
    expect(await pluginUpdateNoticeFor(b, s)).toBeNull();
  });

  it("a key whose last use reported a version below the minimum gets it too", async () => {
    const userId = await userWithKey({ version: "0.2.9", usedDaysAgo: 1 });
    expect(await pluginUpdateNoticeFor(userId, session())).toContain("claude plugin update");
  });

  it("no notice for a current plugin, an unused or long-idle key, a revoked key, or no key at all", async () => {
    for (const key of [
      { version: MIN_CHECKOUT_PLUGIN_VERSION, usedDaysAgo: 1 },
      { version: "1.0.0+build.5", usedDaysAgo: 1 },
      { version: null, usedDaysAgo: null },
      { version: null, usedDaysAgo: 45 },
      { version: null, usedDaysAgo: 1, revoked: true },
    ]) {
      const userId = await userWithKey(key);
      expect(await pluginUpdateNoticeFor(userId, session()), JSON.stringify(key)).toBeNull();
    }
    const [bare] = await db.insert(users).values({ email: `pun-${randomUUID()}@example.com` } as never).returning();
    made.users.push(bare.id);
    expect(await pluginUpdateNoticeFor(bare.id, session())).toBeNull();
  });

  // #801 review M1: the checkout key also authenticates `memex-ai skill push`, which
  // bumps last_used_at but is not the plugin. Someone with no plugin who pushes
  // skills must not be told to update one.
  it("a key used recently but never by the plugin (skill push only) gets no notice", async () => {
    const userId = await userWithKey({ version: null, usedDaysAgo: 0, phonedHomeDaysAgo: null });
    expect(await pluginUpdateNoticeFor(userId, session())).toBeNull();
  });

  it("one current key is enough: a user who updated on one machine is not nagged for an old one", async () => {
    const userId = await userWithKey({ version: null, usedDaysAgo: 2 });
    await db.insert(memexHookKeys).values({
      name: "second",
      hashedKey: randomUUID(),
      prefix: "mxh_test",
      createdByUserId: userId,
      lastPluginVersion: "0.3.0",
      lastUsedAt: sql`now()`,
      lastPhonehomeAt: sql`now()`,
    } as never);
    expect(await pluginUpdateNoticeFor(userId, session())).toBeNull();
  });

  it("no session id (stateless/test paths) → no notice, since 'once per session' cannot hold", async () => {
    const userId = await userWithKey({ version: null, usedDaysAgo: 1 });
    expect(await pluginUpdateNoticeFor(userId, undefined)).toBeNull();
  });

  it("the shipped plugin manifest's version is at least the minimum the notice asks for", () => {
    const manifest = JSON.parse(
      readFileSync(join(__dirname, "..", "..", "..", "cli", "plugin", ".claude-plugin", "plugin.json"), "utf8"),
    );
    const parts = (v: string) => v.split(/[-+]/)[0].split(".").map(Number);
    const [a, b] = [parts(manifest.version), parts(MIN_CHECKOUT_PLUGIN_VERSION)];
    const cmp = a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
    expect(cmp, `plugin ${manifest.version} < required ${MIN_CHECKOUT_PLUGIN_VERSION}`).toBeGreaterThanOrEqual(0);
  });
});
