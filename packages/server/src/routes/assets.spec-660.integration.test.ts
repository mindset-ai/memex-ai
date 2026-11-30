// spec-660 — the page's REST read of a document's assets, through the real app: the list
// carries a short-lived signed URL for a ready image, the raw route redirects to a fresh
// one, a caller outside the Memex gets not-found for both (std-7), and a Spec's assets
// travel with it when it moves to another Memex (spec-293 dec-2).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";

vi.hoisted(() => {
  // Auth-mode session middleware, so a per-user Bearer is honoured.
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
  return undefined;
});

import { app } from "../app.js";
import { db, runWithMemexId } from "../db/connection.js";
import { memexes } from "../db/schema.js";
import { makeTestMemexWithDevAdmin } from "../services/test-helpers.js";
import { createDocDraft } from "../services/documents.js";
import { upsertUserByEmail } from "../services/users.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { attachAsset, listAssets } from "../services/assets.js";
import { moveDoc } from "../services/doc-move.js";
import { LocalStorageProvider, resolveLocalSigningSecret } from "../services/storage/index.js";
import { storageLocalRouter } from "./storage-local.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-660";
const AC = (n: number) => `${SPEC}/acs/ac-${n}`;
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

let memexId: string;
let slug: string;
let targetMemexId: string;
let docId: string;
let devId: string;
let bearer: string;
let outsiderBearer: string;
let storageDir: string;
const savedEnv = { provider: process.env.STORAGE_PROVIDER, dir: process.env.STORAGE_LOCAL_DIR };

beforeAll(async () => {
  storageDir = mkdtempSync(join(tmpdir(), "spec660-routes-"));
  process.env.STORAGE_PROVIDER = "local";
  process.env.STORAGE_LOCAL_DIR = storageDir;
  const seeded = await makeTestMemexWithDevAdmin("asr");
  memexId = seeded.memexId;
  slug = seeded.slug;
  targetMemexId = (await makeTestMemexWithDevAdmin("asr2")).memexId;
  const dev = await upsertUserByEmail("dev@memex.ai");
  devId = dev.id;
  bearer = signSessionToken(dev.id);
  const outsider = await upsertUserByEmail(`spec660-outsider-${Date.now()}@example.com`);
  outsiderBearer = signSessionToken(outsider.id);
  const doc = await createDocDraft(memexId, "Assets over REST", "Purpose.", "spec");
  docId = doc.id;
  const ctx = { channel: "mcp" as const, actorUserId: dev.id, actorName: "Dev" };
  await runWithMemexId(memexId, async () => {
    await attachAsset(memexId, docId, { title: "Spec link", url: "https://example.com/spec-notes" }, ctx);
    const { asset } = await attachAsset(memexId, docId, { title: "Shot", upload: { contentType: "image/png", bytes: PNG.byteLength } }, ctx);
    await new LocalStorageProvider({ baseDir: storageDir, secret: resolveLocalSigningSecret() }).putObject(asset.blobKey!, PNG);
  });
});

afterAll(async () => {
  process.env.STORAGE_PROVIDER = savedEnv.provider;
  process.env.STORAGE_LOCAL_DIR = savedEnv.dir;
  if (savedEnv.provider === undefined) delete process.env.STORAGE_PROVIDER;
  if (savedEnv.dir === undefined) delete process.env.STORAGE_LOCAL_DIR;
  await db.delete(memexes).where(eq(memexes.id, memexId)).catch(() => {});
  await db.delete(memexes).where(eq(memexes.id, targetMemexId)).catch(() => {});
  rmSync(storageDir, { recursive: true, force: true });
});

describe("spec-660: GET …/assets/doc/:docId and its raw image route", () => {
  it("lists every asset, a ready image with a signed read URL that serves its bytes", async () => {
    tagAc(AC(18));
    tagAc(AC(5));
    const res = await app.request(`/api/${slug}/main/assets/doc/${docId}`, { headers: { Authorization: `Bearer ${bearer}` } });
    expect(res.status).toBe(200);
    const list = (await res.json()) as Array<{ handle: string; kind: string; status: string; readUrl: string | null; host: string | null }>;
    expect(list.map((a) => [a.handle, a.kind, a.status])).toEqual([
      ["asset-1", "link", "ready"],
      ["asset-2", "image", "ready"],
    ]);
    expect(list[0].readUrl).toBeNull();
    expect(list[0].host).toBe("example.com");
    const signed = list[1].readUrl!;
    expect(signed).toMatch(/^\/api\/storage\/local\/read\?token=.+&type=image%2Fpng$/);
    const bytes = await storageLocalRouter.request(signed.replace("/api/storage/local", ""));
    expect(bytes.status).toBe(200);
    expect(bytes.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await bytes.arrayBuffer()).equals(PNG)).toBe(true);
  });

  it("the raw route authorizes, then redirects to a fresh signed URL", async () => {
    tagAc(AC(18));
    const res = await app.request(`/api/${slug}/main/assets/doc/${docId}/2/raw`, { headers: { Authorization: `Bearer ${bearer}` } });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toMatch(/\/api\/storage\/local\/read\?token=/);
    // A link has no bytes: not found, exactly like an asset that does not exist.
    const link = await app.request(`/api/${slug}/main/assets/doc/${docId}/1/raw`, { headers: { Authorization: `Bearer ${bearer}` } });
    expect(link.status).toBe(404);
  });

  it("a caller outside the Memex gets not-found for the list and the image, never a 403", async () => {
    tagAc(AC(17));
    tagAc(AC(5));
    const list = await app.request(`/api/${slug}/main/assets/doc/${docId}`, { headers: { Authorization: `Bearer ${outsiderBearer}` } });
    expect(list.status).toBe(404);
    const raw = await app.request(`/api/${slug}/main/assets/doc/${docId}/2/raw`, { headers: { Authorization: `Bearer ${outsiderBearer}` } });
    expect(raw.status).toBe(404);
  });

  it("a forged or wrong-direction storage token is refused", async () => {
    tagAc(AC(18));
    expect((await storageLocalRouter.request("/read?token=nope")).status).toBe(403);
    expect((await storageLocalRouter.request("/upload?token=nope", { method: "PUT", body: "x" })).status).toBe(403);
  });
});

describe("spec-660: assets move with their Spec", () => {
  it("after a move to another Memex, the Spec's assets read there and not in the source", async () => {
    tagAc(AC(6));
    await moveDoc(memexId, docId, targetMemexId, { channel: "rest_ui", actorUserId: devId, actorName: "Dev" });
    const there = await runWithMemexId(targetMemexId, () => listAssets(targetMemexId, docId));
    expect(there.map((a) => a.title)).toEqual(["Spec link", "Shot"]);
    const here = await runWithMemexId(memexId, () => listAssets(memexId, docId));
    expect(here).toEqual([]);
  });
});
