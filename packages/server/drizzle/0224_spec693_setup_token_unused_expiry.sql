-- spec-693 t-2 (dec-1; ac-8, ac-9) — a setup token stops working if it is never used.
--
-- dec-1: the Claude Code one-paste command on Getting Started carries a personal `mxt_`
-- token, minted when the person clicks Copy. If that token has not been used within 24
-- hours of minting it is refused like any invalid token; once it has been used it keeps
-- working, because the agent stores the header and re-sends it every session.
--
-- WHAT THIS ADDS
--   mcp_tokens.unused_expires_at  timestamptz, nullable. Set only on a setup token, to
--                                 minted-at + 24h. verifyMcpToken refuses the token once
--                                 now() passes it; the first successful use sets it back
--                                 to NULL, so a used setup token behaves like any other.
--
-- NULL is every token minted any other way (device flow, desktop, smoke seed): they never
-- expire, exactly as before. A non-NULL value is therefore also what marks a setup token
-- still waiting for its first use, which is the set a second Copy revokes. The label
-- ("Getting Started setup") is what a person sees in Settings → Tokens. Nothing is
-- backfilled: no setup token exists before this file.
--
-- ── LOCKS AND COST [per std-39] ─────────────────────────────────────────────────────────
-- ADD COLUMN of a nullable column with no default is catalogue-only on pg11+: no rewrite,
-- no scan. ACCESS EXCLUSIVE on `mcp_tokens` for the catalogue write only (milliseconds),
-- under lock_timeout so a busy table fails the deploy fast instead of queueing every /mcp
-- token lookup behind it. No index: the verify lookup is by the unique token_hash and reads
-- the column off the row it already fetches; the revoke-previous lookup is by user_id
-- (mcp_tokens_user_id_idx), a handful of rows per person. Growth: 8 bytes on setup tokens.
--
-- RLS [per std-36]: unchanged. mcp_tokens is user-scoped, not a tenant table.
--
-- Revert: drizzle/reverts/0224_spec693_setup_token_unused_expiry.revert.sql

SET LOCAL lock_timeout = '3s';
--> statement-breakpoint

ALTER TABLE mcp_tokens
  ADD COLUMN IF NOT EXISTS unused_expires_at timestamp with time zone;
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
