import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";

// spec-31 ac-5 — "Existing mxt_ PAT users experience zero regression." The two
// mxt_ branches below pin that a PAT routes ONLY through verifyMcpToken and
// passes orgFilter=undefined (the full legacy surface, no Org-scope filter) —
// identical behaviour whether OAuth is off or on.
const SPEC_31_AC_5 = "mindset-prod/memex-building-itself/specs/spec-31/acs/ac-5";
// spec-307: the dispatch now passes orgFilter=undefined for OAuth callers too (live
// membership), so the token's `org` claim is no longer the orgFilter. ac-5.
const AC_307_5 = "mindset-prod/memex-building-itself/specs/spec-307/acs/ac-5";

// b-31 W1 t-4 — the /mcp route accepts both `Bearer mxt_...` (existing) and
// OAuth JWTs (when OAUTH_ENABLED=1). This regression test pins the four
// branches of the prefix fork without booting the full MCP server: we mock
// the verifier modules + the MCP SDK so we can assert exactly which
// verifier was called and how the response was shaped.

const verifyMcpToken = vi.fn();
const bumpLastUsed = vi.fn();
const verifyAccessToken = vi.fn();
const createMcpServer = vi.fn(() => ({
  connect: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../services/mcp-tokens.js", () => ({
  verifyMcpToken,
  bumpLastUsed,
}));
vi.mock("../services/oauth/access-tokens.js", () => ({
  verifyAccessToken,
}));
vi.mock("../mcp/tools.js", () => ({
  createMcpServer,
}));
vi.mock("@modelcontextprotocol/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@modelcontextprotocol/server")>()),
  // spec-663: the v2 entry calls the server factory once per request; this stub
  // does the same (as a legacy-era request) so the factory arguments stay observable.
  createMcpHandler: (factory: (ctx: { era: "legacy" | "modern" }) => unknown) => ({
    fetch: vi.fn(async () => {
      await factory({ era: "legacy" });
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), { status: 200 });
    }),
  }),
}));
vi.mock("../mcp/migration-map.js", () => ({
  argMigrationErrorMessage: () => null,
  phaseValueMigrationErrorMessage: () => null,
}));
vi.mock("../db/connection.js", () => ({
  db: {},
}));

const originalFlag = process.env.OAUTH_ENABLED;

beforeEach(() => {
  verifyMcpToken.mockReset();
  bumpLastUsed.mockReset();
  verifyAccessToken.mockReset();
  createMcpServer.mockClear();
});

afterEach(() => {
  if (originalFlag === undefined) delete process.env.OAUTH_ENABLED;
  else process.env.OAUTH_ENABLED = originalFlag;
  vi.resetModules();
});

async function postMcp(authHeader?: string): Promise<Response> {
  // Reset modules so OAUTH_ENABLED is read fresh per test.
  vi.resetModules();
  const { app } = await import("../app.js");
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (authHeader) headers.Authorization = authHeader;
  return app.fetch(
    new Request("https://memex.ai/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }),
  );
}

describe("regression: /mcp token-prefix fork (b-31 t-4)", () => {
  it("missing Authorization → 401, no verifier called", async () => {
    delete process.env.OAUTH_ENABLED;
    const res = await postMcp();
    expect(res.status).toBe(401);
    expect(verifyMcpToken).not.toHaveBeenCalled();
    expect(verifyAccessToken).not.toHaveBeenCalled();
  });

  it("missing Authorization with OAUTH_ENABLED → 401 + WWW-Authenticate", async () => {
    process.env.OAUTH_ENABLED = "1";
    const res = await postMcp();
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toMatch(
      /Bearer resource_metadata=.*\/\.well-known\/oauth-protected-resource/,
    );
  });

  it("mxt_ token → verifyMcpToken only, OAuth verifier untouched", async () => {
    tagAc(SPEC_31_AC_5);
    delete process.env.OAUTH_ENABLED;
    verifyMcpToken.mockResolvedValue({ id: "tok-1", userId: "u-1" });
    const res = await postMcp("Bearer mxt_validtoken");
    expect(res.status).toBe(200);
    expect(verifyMcpToken).toHaveBeenCalledWith("mxt_validtoken");
    expect(bumpLastUsed).toHaveBeenCalledWith("tok-1");
    expect(verifyAccessToken).not.toHaveBeenCalled();
    // PAT path: orgFilter MUST be undefined (no Org-scope filter applied).
    // Third arg is the per-request Mcp-Session-Id (telemetry); always a string.
    // Sixth (spec-693) is the onboarding guidance: null here, no user row behind the mock.
    expect(createMcpServer).toHaveBeenCalledWith("u-1", undefined, expect.any(String), undefined, "legacy", null);
  });

  it("mxt_ token works even when OAUTH_ENABLED is on (coexistence)", async () => {
    tagAc(SPEC_31_AC_5);
    process.env.OAUTH_ENABLED = "1";
    verifyMcpToken.mockResolvedValue({ id: "tok-2", userId: "u-2" });
    const res = await postMcp("Bearer mxt_alsovalid");
    expect(res.status).toBe(200);
    expect(verifyMcpToken).toHaveBeenCalled();
    expect(verifyAccessToken).not.toHaveBeenCalled();
    // mxt_ STILL passes orgFilter=undefined even when OAuth is enabled.
    expect(createMcpServer).toHaveBeenCalledWith("u-2", undefined, expect.any(String), undefined, "legacy", null);
  });

  it("OAuth JWT with OAUTH_ENABLED off → 401, mxt_ error shape (no leak)", async () => {
    delete process.env.OAUTH_ENABLED;
    const res = await postMcp("Bearer eyJhbGciOiJIUzI1NiJ9.fake.jwt");
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: string };
    // Critically: returns the SAME message as mxt_-invalid so a probe can't
    // detect that OAuth is implemented but disabled in this deployment.
    expect(body.error).toBe("Invalid or revoked MCP token");
    expect(verifyAccessToken).not.toHaveBeenCalled();
  });

  it("spec-307: OAuth JWT with OAUTH_ENABLED on → verifyAccessToken; userId from claims.sub, claims.org IGNORED (orgFilter=undefined, live membership)", async () => {
    tagAc(AC_307_5);
    process.env.OAUTH_ENABLED = "1";
    verifyAccessToken.mockReturnValue({
      sub: "u-3",
      iss: "memex-oauth",
      aud: "memex-mcp",
      client_id: "c-1",
      org: "org-acme",
      scope: "memex.full",
      iat: 1,
      exp: 9999999999,
    });
    const res = await postMcp("Bearer eyJ.something.valid");
    expect(res.status).toBe(200);
    expect(verifyMcpToken).not.toHaveBeenCalled();
    expect(verifyAccessToken).toHaveBeenCalledWith("eyJ.something.valid");
    // spec-307: claims.org is NO LONGER the orgFilter — OAuth resolves live membership
    // exactly like a PAT (orgFilter undefined). The frozen "org-acme" scope is inert.
    expect(createMcpServer).toHaveBeenCalledWith("u-3", undefined, expect.any(String), undefined, "legacy", null);
  });

  it("spec-307: OAuth JWT with org=null (personal-only grant) also resolves live membership (orgFilter=undefined)", async () => {
    tagAc(AC_307_5);
    process.env.OAUTH_ENABLED = "1";
    verifyAccessToken.mockReturnValue({
      sub: "u-4",
      iss: "memex-oauth",
      aud: "memex-mcp",
      client_id: "c-1",
      org: null,
      scope: "memex.full",
      iat: 1,
      exp: 9999999999,
    });
    const res = await postMcp("Bearer eyJ.personal.only");
    expect(res.status).toBe(200);
    // spec-307: a personal-only token (org=null) no longer scopes to personal only —
    // it resolves the user's full live membership (orgFilter=undefined), the same
    // surface a PAT gets. This is what lets an existing token survive Org graduation.
    expect(createMcpServer).toHaveBeenCalledWith("u-4", undefined, expect.any(String), undefined, "legacy", null);
  });

  it("invalid OAuth JWT → 401 + WWW-Authenticate with error=invalid_token", async () => {
    process.env.OAUTH_ENABLED = "1";
    verifyAccessToken.mockImplementation(() => {
      throw new Error("signature mismatch");
    });
    const res = await postMcp("Bearer eyJ.bad.signature");
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toMatch(/error="invalid_token"/);
  });

  it("invalid mxt_ token never falls through to the OAuth path", async () => {
    process.env.OAUTH_ENABLED = "1";
    verifyMcpToken.mockResolvedValue(null);
    const res = await postMcp("Bearer mxt_revokedtoken");
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("Invalid or revoked MCP token");
    // CRITICAL: mxt_-invalid must NOT silently retry as an OAuth token.
    expect(verifyAccessToken).not.toHaveBeenCalled();
  });
});
