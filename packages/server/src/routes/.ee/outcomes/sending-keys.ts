// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-2 — REST for Outcome events sending keys, on the pattern of
// routes/emission-keys.ts. Mounted at /api/:namespace/:memex/outcome-sending-keys.
//
// Strict session on every verb: a key is a secret, so even the list needs membership of
// the Memex (requireMemexId sets the Memex only for members; anyone else gets not-found
// [per std-7]). A member creates a key, lists the ones they made and revokes their own; an
// administrator lists and revokes any. The raw key is in the create response and nowhere
// else, ever (ac-4); the list returns metadata only.
//
//   POST   /            { name } → 201 { key, ...metadata }
//   GET    /            → metadata of the keys in reach
//   POST   /:id/revoke  → 200 metadata, or 404

import { Hono } from "hono";
import { sessionMiddleware, type SessionEnv } from "../../../middleware/session.js";
import type { MemexResolverEnv } from "../../../middleware/memex-resolver.js";
import { requireMemexId } from "../../shared.js";
import { ValidationError } from "../../../types/errors.js";
import type { MemexEmissionKey } from "../../../db/schema.js";
import {
  listOutcomeSendingKeys,
  mintOutcomeSendingKey,
  revokeOutcomeSendingKey,
} from "../../../services/.ee/outcomes/sending-keys.js";

type Env = MemexResolverEnv & SessionEnv;

const NAME_MAX = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const outcomeSendingKeysRouter = new Hono<Env>();
outcomeSendingKeysRouter.use("/*", sessionMiddleware);

/** Metadata only: never the hash, never the key. */
function toSafe(row: MemexEmissionKey) {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    kind: row.kind,
    createdByUserId: row.createdByUserId,
    lastUsedAt: row.lastUsedAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
  };
}

outcomeSendingKeysRouter.post("/", async (c) => {
  const memexId = requireMemexId(c);
  const userId = c.get("currentUserId") as string;
  let body: { name?: unknown };
  try {
    body = await c.req.json<{ name?: unknown }>();
  } catch {
    throw new ValidationError("The body must be JSON: { \"name\": \"…\" }");
  }
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (name.length === 0 || name.length > NAME_MAX) {
    throw new ValidationError(`name is required: 1 to ${NAME_MAX} characters`);
  }
  const minted = await mintOutcomeSendingKey(memexId, name, userId);
  // The only time the raw key leaves the server. Only its hash is stored.
  return c.json({ key: minted.raw, ...toSafe(minted.row) }, 201);
});

outcomeSendingKeysRouter.get("/", async (c) => {
  const memexId = requireMemexId(c);
  const isAdmin = c.get("currentRole") === "administrator";
  const userId = c.get("currentUserId") as string;
  const rows = await listOutcomeSendingKeys(memexId, isAdmin ? {} : { ownerUserId: userId });
  return c.json(rows.map(toSafe));
});

outcomeSendingKeysRouter.post("/:id/revoke", async (c) => {
  const memexId = requireMemexId(c);
  const isAdmin = c.get("currentRole") === "administrator";
  const userId = c.get("currentUserId") as string;
  const id = c.req.param("id");
  if (!UUID.test(id)) return c.json({ error: "Sending key not found" }, 404);
  const row = await revokeOutcomeSendingKey(id, memexId, isAdmin ? {} : { ownerUserId: userId });
  if (!row) return c.json({ error: "Sending key not found" }, 404);
  return c.json(toSafe(row));
});

export { outcomeSendingKeysRouter };
