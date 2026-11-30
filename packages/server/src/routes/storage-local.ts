// spec-660 t-1 — the local StorageProvider's signed upload / read endpoints.
//
// LocalStorageProvider (spec-300) mints app-relative URLs (`/api/storage/local/upload?token=…`,
// `/read?token=…`) but nothing served them: skill binaries were written server-side, so the
// URLs were never followed. An image asset's bytes arrive from the agent's own `curl` PUT to
// the signed URL, so in local dev and e2e that URL has to work.
//
// Authorization is the token itself: an HMAC over {key, op, exp, contentType} with the local
// signing secret. A write token can't be replayed as a read and vice versa, a write must carry
// the content type the token pinned, and every token expires (~15 min). Mounted only when the
// local provider is the one in use, which is never production (getStorageProvider defaults
// production to gcs, and resolveLocalSigningSecret refuses a weak secret there).

import { Hono } from "hono";
import { ASSET_IMAGE_MAX_BYTES } from "@memex/shared";
import {
  LocalStorageProvider,
  resolveLocalSigningSecret,
  verifyStorageToken,
  StorageTokenError,
  getStorageProvider,
} from "../services/storage/index.js";

export const storageLocalRouter = new Hono();

function localProvider(): LocalStorageProvider | null {
  const provider = getStorageProvider();
  return provider instanceof LocalStorageProvider ? provider : null;
}

storageLocalRouter.put("/upload", async (c) => {
  const provider = localProvider();
  if (!provider) return c.json({ error: "not_found" }, 404);
  const token = c.req.query("token") ?? "";
  let payload;
  try {
    payload = verifyStorageToken(token, resolveLocalSigningSecret());
  } catch (err) {
    if (err instanceof StorageTokenError) return c.json({ error: "invalid_token" }, 403);
    throw err;
  }
  if (payload.op !== "write") return c.json({ error: "invalid_token" }, 403);
  const contentType = (c.req.header("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (payload.contentType && contentType !== payload.contentType.toLowerCase()) {
    return c.json({ error: "content_type_mismatch", expected: payload.contentType }, 400);
  }
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  if (bytes.byteLength === 0) return c.json({ error: "empty_body" }, 400);
  if (bytes.byteLength > ASSET_IMAGE_MAX_BYTES) return c.json({ error: "too_large" }, 413);
  await provider.putObject(payload.key, bytes);
  return c.body(null, 200);
});

storageLocalRouter.get("/read", async (c) => {
  const provider = localProvider();
  if (!provider) return c.json({ error: "not_found" }, 404);
  const token = c.req.query("token") ?? "";
  let payload;
  try {
    payload = verifyStorageToken(token, resolveLocalSigningSecret());
  } catch (err) {
    if (err instanceof StorageTokenError) return c.json({ error: "invalid_token" }, 403);
    throw err;
  }
  if (payload.op !== "read") return c.json({ error: "invalid_token" }, 403);
  const bytes = await provider.read(payload.key);
  if (!bytes) return c.json({ error: "not_found" }, 404);
  const type = c.req.query("type");
  return c.body(new Uint8Array(bytes), 200, {
    "content-type": type && /^image\/[a-z0-9.+-]+$/.test(type) ? type : "application/octet-stream",
    "cache-control": "private, max-age=600",
    "x-content-type-options": "nosniff",
    // An SVG opened directly must not run script.
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  });
});
