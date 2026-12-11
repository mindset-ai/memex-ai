import { randomBytes, createHash } from "node:crypto";
import { eq, and, isNull, isNotNull, desc, gt, or, sql } from "drizzle-orm";
import { db } from "../db/connection.js";
import { mcpTokens, type McpToken } from "../db/schema.js";
import { mutate, type Mutated, type RequestCtx } from "./mutate.js";

// mcp_tokens is user-scoped (no memex column). Mint/revoke emit on the unified
// bus with memexId="" + userId set — the /api/me/events SSE channel filters by
// userId so /settings/tokens reacts in real time across tabs. The lastUsedAt
// heartbeat stays silent (no user-observable change; see std-8 §5 opt-out).

// Token shape: `mxt_<32 url-safe chars>`. Stored hashed; the prefix (first 8 chars) is
// kept plaintext so the settings UI can show "mxt_a1b2c3d4…" without compromising the
// secret. mxt_ namespace makes these instantly recognisable in logs and error messages.
const TOKEN_PREFIX = "mxt_";
const TOKEN_RANDOM_BYTES = 24; // 24 bytes → 32 chars base64url

function generateRawToken(): string {
  return TOKEN_PREFIX + randomBytes(TOKEN_RANDOM_BYTES).toString("base64url");
}

function hashToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

function displayPrefix(raw: string): string {
  // First 8 chars after `mxt_` — enough to disambiguate in a settings list without
  // leaking the secret.
  return raw.slice(0, TOKEN_PREFIX.length + 8);
}

export interface MintedToken {
  raw: string;
  row: McpToken;
}

export async function mintMcpToken(userId: string, label: string): Promise<Mutated<MintedToken>> {
  const raw = generateRawToken();
  return mutate(
    {},
    { memexId: "", userId, entity: "mcp_token", action: "created" },
    async () => {
      const [row] = await db
        .insert(mcpTokens)
        .values({
          userId,
          label,
          tokenHash: hashToken(raw),
          prefix: displayPrefix(raw),
        })
        .returning();
      return { raw, row };
    },
  );
}

// Returns the active token row if the raw token matches an unrevoked record.
// Caller is responsible for bumping lastUsedAt (async, non-blocking) on hot paths.
//
// spec-693 dec-1: a setup token past its never-used window is refused here, in the same
// lookup, so the caller answers it exactly like an unknown or revoked token. The window is
// compared with the database's now(), as every other token time is. Only a setup token on
// its FIRST use costs a second statement (claimFirstUse); every other verify is one read.
export async function verifyMcpToken(raw: string): Promise<McpToken | null> {
  if (!raw.startsWith(TOKEN_PREFIX)) return null;
  const hash = hashToken(raw);
  const row = await db.query.mcpTokens.findFirst({
    where: and(eq(mcpTokens.tokenHash, hash), isNull(mcpTokens.revokedAt), isLive()),
  });
  if (!row) return null;
  return row.unusedExpiresAt ? claimFirstUse(row.id, row.userId) : row;
}

function isLive() {
  return or(isNull(mcpTokens.unusedExpiresAt), gt(mcpTokens.unusedExpiresAt, sql`now()`));
}

// spec-693 dec-1: the first successful use of a setup token clears its never-used expiry,
// so it keeps working from then on (the agent re-sends the same header every session).
// Awaited, not fire-and-forget: a lost clear would let a token in use expire tomorrow.
// The WHERE re-checks liveness, so a token that expired or was revoked between the read
// and this write is refused; a concurrent first use that already cleared it still matches.
// Emits (not silent): Settings → Tokens shows the token is no longer waiting to be used.
async function claimFirstUse(tokenId: string, userId: string): Promise<McpToken | null> {
  return mutate(
    {},
    { memexId: "", userId, entity: "mcp_token", action: "updated" },
    async () => {
      const [row] = await db
        .update(mcpTokens)
        .set({ unusedExpiresAt: null, lastUsedAt: sql`now()` })
        .where(and(eq(mcpTokens.id, tokenId), isNull(mcpTokens.revokedAt), isLive()))
        .returning();
      return row ?? null;
    },
  );
}

/** spec-693 dec-1: what a person sees for a setup token in Settings → Tokens. */
export const SETUP_TOKEN_LABEL = "Getting Started setup";

/** spec-693 dec-1: a setup token not used within this long of minting stops working. */
export const SETUP_TOKEN_UNUSED_HOURS = 24;

/**
 * spec-693 dec-1: mint the Getting Started setup token, carried by the Claude Code one-paste
 * command. Revokes the caller's previous setup token that was never used (a used one is a
 * working connection and is left alone), then mints a new one that expires if it is not
 * used within {@link SETUP_TOKEN_UNUSED_HOURS}. One transaction; a per-user advisory lock
 * makes two Copies at once revoke-then-mint in turn, so at most one unused one survives.
 */
export interface MintedSetupToken extends MintedToken {
  /** When the token stops working if it has still not been used. */
  expiresAt: Date;
}

export async function mintSetupToken(userId: string, ctx: RequestCtx): Promise<Mutated<MintedSetupToken>> {
  const raw = generateRawToken();
  return mutate(
    ctx,
    { memexId: "", userId, entity: "mcp_token", action: "created" },
    () =>
      db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"mcp_setup_token:" + userId}, 0))`);
        await tx
          .update(mcpTokens)
          .set({ revokedAt: sql`now()` })
          .where(
            and(
              eq(mcpTokens.userId, userId),
              isNull(mcpTokens.revokedAt),
              isNotNull(mcpTokens.unusedExpiresAt),
            ),
          );
        const [row] = await tx
          .insert(mcpTokens)
          .values({
            userId,
            label: SETUP_TOKEN_LABEL,
            tokenHash: hashToken(raw),
            prefix: displayPrefix(raw),
            unusedExpiresAt: sql`now() + make_interval(hours => ${SETUP_TOKEN_UNUSED_HOURS})`,
          })
          .returning();
        // Inside the transaction, so a row without its expiry rolls back rather than ships.
        if (!row?.unusedExpiresAt) throw new Error("mintSetupToken: the setup token was stored without its expiry");
        return { raw, row, expiresAt: row.unusedExpiresAt };
      }),
  );
}

// Fire-and-forget update. Failures are swallowed because they can't block the request
// they're attached to — the only consequence of a missed bump is a stale lastUsedAt.
// Per the Reactivity Standard (std-8) opt-out criteria: heartbeat writes produce no
// user-observable change. silent: true is the documented exception.
export function bumpLastUsed(tokenId: string): void {
  void mutate(
    {},
    { memexId: "", entity: "mcp_token", action: "updated" },
    async () => {
      await db
        .update(mcpTokens)
        .set({ lastUsedAt: sql`now()` })
        .where(eq(mcpTokens.id, tokenId));
    },
    { silent: true },
  ).catch((err) => {
    console.warn("[mcp-tokens] bumpLastUsed failed", err);
  });
}

export async function listMcpTokensForUser(userId: string): Promise<McpToken[]> {
  return db.query.mcpTokens.findMany({
    where: eq(mcpTokens.userId, userId),
    orderBy: [desc(mcpTokens.createdAt)],
  });
}

// Revoke is scoped to the owning user — settings page only ever touches its own tokens.
// Returns the updated row or null if not found / not owned by `userId`.
export async function revokeMcpToken(
  tokenId: string,
  userId: string
): Promise<Mutated<McpToken | null>> {
  return mutate(
    {},
    { memexId: "", userId, entity: "mcp_token", action: "deleted" },
    async () => {
      const [row] = await db
        .update(mcpTokens)
        .set({ revokedAt: sql`now()` })
        .where(and(eq(mcpTokens.id, tokenId), eq(mcpTokens.userId, userId)))
        .returning();
      return row ?? null;
    },
  );
}
