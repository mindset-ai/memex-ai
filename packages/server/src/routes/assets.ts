// spec-660 t-4 — the REST read of a document's assets, for the Spec page.
//
// Read-only: the page shows assets and never changes them (dec-4); agents attach over MCP.
// Reads are permissive the way every page read is (public read, private 404 via
// resolveReadableMemexId, std-7).
//
// Images: the page signs in with a Bearer token, which an <img> element cannot send, so a
// stable authorizing route cannot serve an <img> directly. Each ready image instead carries
// `readUrl`, a short-lived signed URL (the StorageProvider's ~15 minute read URL) minted on
// this authorized read; the page reads the list again when one expires. `/raw` redirects to
// a fresh signed URL for a caller that can send its credentials (a script, an agent's fetch).

import { Hono } from "hono";
import { assetHandle, assetHostLabel, assetLinkMayNeedSignIn } from "@memex/shared";
import { type SessionEnv } from "../middleware/session.js";
import type { MemexResolverEnv } from "../middleware/memex-resolver.js";
import { resolveReadableMemexId } from "./shared.js";
import { mountStandardSessionPolicy } from "./session-policy.js";
import { resolveDocId } from "../services/documents.js";
import {
  assetReadUrl,
  getAsset,
  listAssets,
  sectionHandlesById,
  type DocAsset,
} from "../services/assets.js";
import { NotFoundError } from "../types/errors.js";

type Env = MemexResolverEnv & SessionEnv;
export const assetsRouter = new Hono<Env>();
mountStandardSessionPolicy(assetsRouter);

/** The page's view of one asset. No storage key, no internal id beyond the row's. */
export interface AssetView {
  id: string;
  handle: string;
  seq: number;
  kind: DocAsset["kind"];
  status: DocAsset["status"];
  title: string;
  purpose: string | null;
  section: string | null;
  sectionId: string | null;
  url: string | null;
  host: string | null;
  mayNeedSignIn: boolean;
  text: string | null;
  contentType: string | null;
  size: number | null;
  readUrl: string | null;
  at: string;
  actorName: string | null;
  channel: string;
}

async function toView(a: DocAsset, sections: Map<string, string>): Promise<AssetView> {
  return {
    id: a.id,
    handle: assetHandle(a.seq),
    seq: a.seq,
    kind: a.kind as AssetView["kind"],
    status: a.status as AssetView["status"],
    title: a.title,
    purpose: a.purpose,
    section: a.sectionId ? (sections.get(a.sectionId) ?? null) : null,
    sectionId: a.sectionId,
    url: a.url,
    host: a.url ? assetHostLabel(a.url) : null,
    mayNeedSignIn: a.url ? assetLinkMayNeedSignIn(a.url) : false,
    text: a.textContent,
    contentType: a.contentType,
    size: a.size,
    readUrl: await assetReadUrl(a),
    at: a.at.toISOString(),
    actorName: a.actorName,
    channel: a.channel,
  };
}

assetsRouter.get("/doc/:docId", async (c) => {
  const memexId = await resolveReadableMemexId(c);
  // By UUID or by handle: the Spec page asks by handle, alongside the doc read.
  const docId = await resolveDocId(memexId, c.req.param("docId"));
  const assets = await listAssets(memexId, docId);
  const sections = assets.some((a) => a.sectionId) ? await sectionHandlesById(docId) : new Map<string, string>();
  const views = await Promise.all(assets.map((a) => toView(a, sections)));
  c.header("cache-control", "private, no-store");
  return c.json(views);
});

assetsRouter.get("/doc/:docId/:seq/raw", async (c) => {
  const memexId = await resolveReadableMemexId(c);
  const seq = Number(c.req.param("seq"));
  if (!Number.isInteger(seq) || seq <= 0) throw new NotFoundError("Asset not found");
  const asset = await getAsset(memexId, c.req.param("docId"), seq);
  const url = asset.status === "removed" ? null : await assetReadUrl(asset);
  // std-7: an asset with nothing to show reads exactly like one that does not exist.
  if (!url) throw new NotFoundError("Asset not found");
  c.header("cache-control", "private, no-store");
  return c.redirect(url, 302);
});
