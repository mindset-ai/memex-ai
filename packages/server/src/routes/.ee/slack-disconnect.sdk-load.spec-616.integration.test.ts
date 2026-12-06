// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
// The `.ee` dirname is the license marker: tests for the Enterprise-only Slack integration.
//
// spec-616 t-9 (ac-10): Disconnect still revokes the local token when the Slack SDK
// cannot load. The SDK now loads at first use, so a load failure no longer stops the
// server booting. The Slack-side revoke is best-effort; the local revoke is the part
// the user asked for, and it must still happen.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";

const AC = "mindset-prod/memex-building-itself/specs/spec-616/acs/ac-10";

vi.mock("@slack/web-api", () => {
  throw new Error("cannot load @slack/web-api");
});

const { and, eq, isNull } = await import("drizzle-orm");
const { db } = await import("../../db/connection.js");
const { userSlackTokens } = await import("../../db/schema.js");
const { upsertUserByEmail } = await import("../../services/users.js");
const { storeUserSlackToken } = await import("../../services/.ee/slack/oauth.js");
const { Hono } = await import("hono");
const { slack } = await import("../auth/.ee/slack.js");
const { errorHandler } = await import("../../middleware/error-handler.js");

// The router alone, as the invites tests mount theirs: the full app adds nothing
// this claim depends on.
const app = new Hono();
app.onError(errorHandler);
app.route("/api/auth/slack", slack);

// Dev mode (no GOOGLE_CLIENT_ID): sessionMiddleware resolves dev@memex.ai, as in the
// invites tests.
const originalClientId = process.env.GOOGLE_CLIENT_ID;
beforeAll(() => {
  delete process.env.GOOGLE_CLIENT_ID;
});

let devUserId: string | undefined;
afterAll(async () => {
  if (originalClientId !== undefined) process.env.GOOGLE_CLIENT_ID = originalClientId;
  if (devUserId) {
    await db
      .delete(userSlackTokens)
      .where(and(eq(userSlackTokens.userId, devUserId), isNull(userSlackTokens.orgId)))
      .catch(() => {});
  }
});

describe("DELETE /api/auth/slack with an SDK that cannot load", () => {
  it("returns 200 and revokes the local token row", async () => {
    tagAc(AC);
    devUserId = (await upsertUserByEmail("dev@memex.ai")).id;
    await storeUserSlackToken({
      userId: devUserId,
      orgId: null,
      slackUserId: "U_SPEC616",
      slackWorkspaceId: `T_SPEC616_${Date.now().toString(36)}`,
      accessToken: "xoxp-spec616-test-token",
      scope: "chat:write",
    });

    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await app.request("/api/auth/slack", { method: "DELETE" });
      expect(res.status).toBe(200);
    } finally {
      errorLog.mockRestore();
    }

    const row = await db.query.userSlackTokens.findFirst({
      where: and(eq(userSlackTokens.userId, devUserId), isNull(userSlackTokens.orgId)),
    });
    expect(row?.revokedAt).toBeInstanceOf(Date);
  });
});
