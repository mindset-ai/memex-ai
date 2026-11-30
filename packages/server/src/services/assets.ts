// spec-660 — assets on a document: links, diagrams and stored images that shape it but are
// not its prose. One module, one small interface:
//
//   attachAsset   add a link / diagram / image (an image comes back pending, with a signed
//                 upload target the agent PUTs the bytes to itself — bytes never ride a tool
//                 argument, dec-1 / ac-9), or restore a detached one by its seq
//   detachAsset   soft remove (status 'removed'); attach with the same ref restores it
//   listAssets    every asset on a document that is not removed, in seq order; a pending
//                 image is confirmed on the way out (dec-2: no confirm call to forget)
//   getAsset      one asset by its seq, confirmed the same way
//   readAssetBytes  an image's bytes, for an agent to see it as content
//   assetReadUrl  a fresh short-lived signed read URL, for the page's raw route
//
// Tenancy: every read and write filters on memex_id as well as doc_id, and the table is
// RLS-gated (std-36). A document outside the Memex reads as not found (std-7). Every write
// goes through mutate() with entity "asset", stamping the std-32 WHO + HOW (std-8, std-32).

import { createHash } from "node:crypto";
import { and, asc, eq, ne } from "drizzle-orm";
import {
  ASSET_DIAGRAM_MAX_BYTES,
  ASSET_DIAGRAM_TYPES,
  ASSET_IMAGE_MAX_BYTES,
  ASSET_IMAGE_TYPES,
  ASSET_PENDING_TTL_MS,
  ASSET_PURPOSE_MAX,
  ASSET_TITLE_MAX,
  ASSET_URL_MAX,
  assetHandle,
  type AssetKind,
} from "@memex/shared";
import { db } from "../db/connection.js";
import { docAssets, docSections, documents, type DocAsset } from "../db/schema.js";
import { NotFoundError, ValidationError } from "../types/errors.js";
import { mutate, type RequestCtx } from "./mutate.js";
import { nextSeq, withSeqRetry } from "./shared/sequence.js";
import { getStorageProvider, LocalStorageProvider, type StorageProvider } from "./storage/index.js";

export type { DocAsset } from "../db/schema.js";

/** What a caller may pass to attach. Exactly one of url / text / upload. */
export interface AttachAssetInput {
  title: string;
  purpose?: string | null;
  /** The doc_sections row id the asset belongs to (the caller resolves s-N). */
  sectionId?: string | null;
  url?: string;
  text?: string;
  contentType?: string;
  upload?: { filename?: string; contentType: string; bytes: number };
}

export interface UploadInstructions {
  url: string;
  method: "PUT";
  headers: Record<string, string>;
  /** A ready shell line that sends the file. `<path-to-file>` is the caller's to fill. */
  curl: string;
  expiresInSeconds: number;
}

export interface AttachResult {
  asset: DocAsset;
  /** Present for an image: where to PUT its bytes. */
  upload?: UploadInstructions;
}

// Resolved per call (not memoized), like every other StorageProvider caller: the selecting
// env is the single source of truth, and a process that never touches an asset never needs
// a bucket.
function storage(): StorageProvider {
  return getStorageProvider();
}

const UPLOAD_TTL_SECONDS = 15 * 60;

function clean(value: string | null | undefined): string | undefined {
  if (value === null || value === undefined) return undefined;
  const t = value.trim();
  return t.length > 0 ? t : undefined;
}

function checksumOf(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function actorStamp(ctx: RequestCtx) {
  // std-32: a missing channel is a visible defect, never a silent 'server'.
  if (!ctx.channel) {
    throw new Error("assets: a write reached the assets service without a channel (std-32)");
  }
  return {
    actorUserId: ctx.actorUserId ?? null,
    actorName: ctx.actorName ?? null,
    channel: ctx.channel,
  };
}

async function assertDocInMemex(memexId: string, docId: string): Promise<void> {
  const row = await db.query.documents.findFirst({
    where: and(eq(documents.id, docId), eq(documents.memexId, memexId)),
    columns: { id: true },
  });
  if (!row) throw new NotFoundError("Document not found");
}

async function assertSectionOnDoc(docId: string, sectionId: string): Promise<void> {
  const row = await db.query.docSections.findFirst({
    where: and(eq(docSections.id, sectionId), eq(docSections.docId, docId)),
    columns: { id: true },
  });
  if (!row) throw new ValidationError("That section is not on this document.");
}

/** The kind the input implies, after checking exactly one source was given. */
function kindOf(input: AttachAssetInput): AssetKind {
  const sources = [input.url !== undefined, input.text !== undefined, input.upload !== undefined].filter(Boolean);
  if (sources.length !== 1) {
    throw new ValidationError(
      "An asset takes exactly one of `url` (a link), `text` + `contentType` (a diagram) or `upload` (an image file).",
    );
  }
  if (input.url !== undefined) return "link";
  if (input.text !== undefined) return "diagram";
  return "image";
}

function validLinkUrl(raw: string): string {
  const url = raw.trim();
  if (url.length > ASSET_URL_MAX) throw new ValidationError(`A link is at most ${ASSET_URL_MAX} characters.`);
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ValidationError("A link asset's `url` must be an absolute https URL.");
  }
  if (parsed.protocol !== "https:") {
    throw new ValidationError("A link asset's `url` must use https.");
  }
  if (parsed.username || parsed.password) {
    throw new ValidationError("A link asset's `url` must not carry credentials.");
  }
  return parsed.toString();
}

function blobKeyFor(memexId: string, docId: string, seq: number, contentType: string): string {
  const ext = contentType === "image/svg+xml" ? "svg" : contentType.split("/")[1];
  return `assets/${memexId}/${docId}/asset-${seq}-${Date.now().toString(36)}.${ext}`;
}

/** The upload URL as something a shell can reach: the local driver mints an app-relative
 *  path, which only works once it is joined to the app's own origin. */
function absolute(url: string): string {
  if (/^https?:\/\//.test(url)) return url;
  // Deployed, APP_BASE_URL is the one origin serving app and API. In local dev it is often
  // unset, and the API process itself serves /api/storage/local, so its own port is right.
  const base = (process.env.APP_BASE_URL ?? `http://localhost:${process.env.PORT ?? "8080"}`).replace(/\/$/, "");
  return `${base}${url.startsWith("/") ? "" : "/"}${url}`;
}

function curlLine(target: { url: string; headers: Record<string, string> }): string {
  const headers = Object.entries(target.headers)
    .map(([k, v]) => `-H '${k}: ${v}'`)
    .join(" ");
  return `curl -sS --fail -X PUT ${headers} --data-binary @<path-to-file> '${target.url}'`;
}

async function uploadInstructions(key: string, contentType: string): Promise<UploadInstructions> {
  const target = await storage().getUploadUrl(key, contentType);
  const url = absolute(target.url);
  return {
    url,
    method: "PUT",
    headers: target.headers,
    curl: curlLine({ url, headers: target.headers }),
    expiresInSeconds: UPLOAD_TTL_SECONDS,
  };
}

/** Attach a new asset to a document. A link or diagram is ready at once; an image is
 *  pending until its bytes are seen in storage. */
export async function attachAsset(
  memexId: string,
  docId: string,
  input: AttachAssetInput,
  ctx: RequestCtx,
): Promise<AttachResult> {
  // Validation is hoisted above the write it protects (std-53).
  const title = clean(input.title);
  if (!title) throw new ValidationError("An asset needs a `title`.");
  if (title.length > ASSET_TITLE_MAX) throw new ValidationError(`An asset title is at most ${ASSET_TITLE_MAX} characters.`);
  const purpose = clean(input.purpose);
  if (purpose && purpose.length > ASSET_PURPOSE_MAX) {
    throw new ValidationError(`An asset purpose is at most ${ASSET_PURPOSE_MAX} characters.`);
  }
  const kind = kindOf(input);
  const stamp = actorStamp(ctx);

  let url: string | null = null;
  let textContent: string | null = null;
  let contentType: string | null = null;
  let size: number | null = null;
  let checksum: string | null = null;

  if (kind === "link") {
    url = validLinkUrl(input.url as string);
  } else if (kind === "diagram") {
    contentType = clean(input.contentType)?.toLowerCase() ?? null;
    if (!contentType || !(ASSET_DIAGRAM_TYPES as readonly string[]).includes(contentType)) {
      throw new ValidationError(
        `A diagram asset needs \`contentType\`: one of ${ASSET_DIAGRAM_TYPES.join(", ")}.`,
      );
    }
    const text = input.text as string;
    const bytes = Buffer.from(text, "utf8");
    if (bytes.byteLength === 0 || text.trim().length === 0) throw new ValidationError("A diagram asset's `text` is empty.");
    if (bytes.byteLength > ASSET_DIAGRAM_MAX_BYTES) {
      throw new ValidationError(
        `A diagram is at most ${ASSET_DIAGRAM_MAX_BYTES / 1024} KB of text; this one is ${Math.ceil(bytes.byteLength / 1024)} KB. Attach it as an image instead.`,
      );
    }
    textContent = text;
    size = bytes.byteLength;
    checksum = checksumOf(bytes);
  } else {
    const upload = input.upload as NonNullable<AttachAssetInput["upload"]>;
    contentType = clean(upload.contentType)?.toLowerCase() ?? null;
    if (!contentType || !(ASSET_IMAGE_TYPES as readonly string[]).includes(contentType)) {
      throw new ValidationError(`An image asset's \`upload.contentType\` must be one of ${ASSET_IMAGE_TYPES.join(", ")}.`);
    }
    if (!Number.isInteger(upload.bytes) || upload.bytes <= 0) {
      throw new ValidationError("An image asset's `upload.bytes` is the file's size in bytes, a positive whole number.");
    }
    if (upload.bytes > ASSET_IMAGE_MAX_BYTES) {
      throw new ValidationError(`An image is at most ${ASSET_IMAGE_MAX_BYTES / (1024 * 1024)} MB; this one is ${(upload.bytes / (1024 * 1024)).toFixed(1)} MB.`);
    }
  }

  await assertDocInMemex(memexId, docId);
  const sectionId = input.sectionId ?? null;
  if (sectionId) await assertSectionOnDoc(docId, sectionId);

  const asset = await mutate(
    ctx,
    (row: DocAsset) => ({ memexId, docId, entity: "asset", action: "created", narrative: `attached ${assetHandle(row.seq)} "${row.title}"` }),
    async () =>
      withSeqRetry(async () => {
        const seq = await nextSeq(docAssets, docAssets.seq, docAssets.docId, docId);
        const [row] = await db
          .insert(docAssets)
          .values({
            memexId,
            docId,
            seq,
            kind,
            status: kind === "image" ? "pending" : "ready",
            title,
            purpose: purpose ?? null,
            sectionId,
            url,
            textContent,
            blobKey: kind === "image" ? blobKeyFor(memexId, docId, seq, contentType as string) : null,
            contentType,
            size,
            checksum,
            ...stamp,
          })
          .returning();
        return row;
      }, "doc_assets_doc_id_seq_unique"),
  );

  if (kind !== "image") return { asset };
  return { asset, upload: await uploadInstructions(asset.blobKey as string, contentType as string) };
}

async function findBySeq(memexId: string, docId: string, seq: number): Promise<DocAsset> {
  const row = await db.query.docAssets.findFirst({
    where: and(eq(docAssets.memexId, memexId), eq(docAssets.docId, docId), eq(docAssets.seq, seq)),
  });
  if (!row) throw new NotFoundError(`${assetHandle(seq)} not found`);
  return row;
}

/** Restore a detached asset (attach with the same ref). A detached image comes back as it
 *  was confirmed; one whose upload never arrived comes back missing. A fresh upload target
 *  is returned for an image that is not ready, so the agent can send it again. */
export async function restoreAsset(
  memexId: string,
  docId: string,
  seq: number,
  ctx: RequestCtx,
): Promise<AttachResult> {
  const stamp = actorStamp(ctx);
  const existing = await findBySeq(memexId, docId, seq);
  let asset = existing;
  if (existing.status === "removed") {
    const status = existing.kind !== "image" || existing.checksum ? "ready" : "pending";
    asset = await mutate(
      ctx,
      { memexId, docId, entity: "asset", action: "updated", narrative: `restored ${assetHandle(seq)}` },
      async () => {
        const [row] = await db
          .update(docAssets)
          .set({ status, at: new Date(), updatedAt: new Date(), ...stamp })
          .where(and(eq(docAssets.id, existing.id), eq(docAssets.memexId, memexId)))
          .returning();
        return row;
      },
    );
  }
  if (asset.kind === "image" && asset.status !== "ready") {
    asset = await confirmUpload(asset);
    if (asset.status !== "ready") {
      return { asset, upload: await uploadInstructions(asset.blobKey as string, asset.contentType as string) };
    }
  }
  return { asset };
}

/** Soft-remove an asset. Idempotent: detaching a removed asset changes nothing. */
export async function detachAsset(
  memexId: string,
  docId: string,
  seq: number,
  ctx: RequestCtx,
): Promise<DocAsset> {
  const stamp = actorStamp(ctx);
  const existing = await findBySeq(memexId, docId, seq);
  if (existing.status === "removed") return existing;
  return mutate(
    ctx,
    { memexId, docId, entity: "asset", action: "deleted", narrative: `detached ${assetHandle(seq)} "${existing.title}"` },
    async () => {
      const [row] = await db
        .update(docAssets)
        .set({ status: "removed", updatedAt: new Date(), ...stamp })
        .where(and(eq(docAssets.id, existing.id), eq(docAssets.memexId, memexId)))
        .returning();
      return row;
    },
  );
}

/** A pending image: look for its bytes. Seen → ready (size + checksum recorded). Not seen
 *  and older than a day → missing. Otherwise unchanged. One storage read per pending row
 *  (std-39); a ready or missing row is never touched. A storage fault leaves the row as it
 *  was and is logged, so a read never fails on it. */
async function confirmUpload(asset: DocAsset): Promise<DocAsset> {
  if (asset.kind !== "image" || (asset.status !== "pending" && asset.status !== "missing") || !asset.blobKey) {
    return asset;
  }
  let bytes: Buffer | null;
  try {
    bytes = await storage().read(asset.blobKey);
  } catch (err) {
    console.error(`[assets] could not check the upload for ${assetHandle(asset.seq)}`, err);
    return asset;
  }
  let next: Partial<DocAsset> | null = null;
  if (bytes && bytes.byteLength > 0) {
    if (bytes.byteLength > ASSET_IMAGE_MAX_BYTES) {
      next = { status: "missing" };
    } else {
      next = { status: "ready", size: bytes.byteLength, checksum: checksumOf(bytes) };
    }
  } else if (asset.status === "pending" && Date.now() - asset.at.getTime() > ASSET_PENDING_TTL_MS) {
    next = { status: "missing" };
  }
  if (!next || next.status === asset.status) return asset;
  const patch = next;
  // A system-observed transition: the actor columns keep whoever attached it.
  return mutate(
    { channel: "server" },
    { memexId: asset.memexId, docId: asset.docId, entity: "asset", action: "updated", narrative: `${assetHandle(asset.seq)} upload ${patch.status === "ready" ? "arrived" : "did not arrive"}` },
    async () => {
      const [row] = await db
        .update(docAssets)
        .set({ ...patch, updatedAt: new Date() })
        .where(and(eq(docAssets.id, asset.id), eq(docAssets.memexId, asset.memexId)))
        .returning();
      return row ?? asset;
    },
  );
}

/** Every asset on a document that is not removed, in seq order. */
export async function listAssets(memexId: string, docId: string): Promise<DocAsset[]> {
  const rows = await db.query.docAssets.findMany({
    where: and(eq(docAssets.memexId, memexId), eq(docAssets.docId, docId), ne(docAssets.status, "removed")),
    orderBy: [asc(docAssets.seq)],
  });
  const out: DocAsset[] = [];
  for (const row of rows) out.push(row.status === "pending" ? await confirmUpload(row) : row);
  return out;
}

/** One asset by seq (including a removed one, which a caller may restore). */
export async function getAsset(memexId: string, docId: string, seq: number): Promise<DocAsset> {
  const row = await findBySeq(memexId, docId, seq);
  return row.status === "pending" ? confirmUpload(row) : row;
}

/** A ready image's bytes, or null when it has none to give. */
export async function readAssetBytes(asset: DocAsset): Promise<Buffer | null> {
  if (asset.kind !== "image" || asset.status !== "ready" || !asset.blobKey) return null;
  try {
    return await storage().read(asset.blobKey);
  } catch (err) {
    console.error(`[assets] could not read ${assetHandle(asset.seq)}`, err);
    return null;
  }
}

/** A fresh short-lived signed read URL for a ready image (the page's raw route redirects to
 *  it). The caller has already authorized the asset's Memex. */
export async function assetReadUrl(asset: DocAsset): Promise<string | null> {
  if (asset.kind !== "image" || asset.status !== "ready" || !asset.blobKey) return null;
  const provider = storage();
  const url = await provider.getSignedReadUrl(asset.blobKey);
  // The local driver serves bytes as octet-stream unless told the type.
  if (provider instanceof LocalStorageProvider && asset.contentType) {
    return `${url}&type=${encodeURIComponent(asset.contentType)}`;
  }
  return url;
}

/** The handle-ordered seq of an `asset-N` handle, or null when it is not one. */
export function assetSeqOf(handle: string): number | null {
  const m = /^asset-([1-9][0-9]*)$/.exec(handle);
  return m ? Number(m[1]) : null;
}

/** The id of section `s-N` (or a full section ref ending in it) on a document, or a
 *  refusal naming the sections that exist. */
export async function sectionIdForHandle(docId: string, handle: string): Promise<string> {
  const m = /(?:^|\/)s-([1-9][0-9]*)$/.exec(handle.trim());
  if (!m) throw new ValidationError("`section` is a section handle like `s-2` (or its full ref).");
  const row = await db.query.docSections.findFirst({
    where: and(eq(docSections.docId, docId), eq(docSections.seq, Number(m[1]))),
    columns: { id: true },
  });
  if (!row) throw new ValidationError(`There is no section s-${m[1]} on this document.`);
  return row.id;
}

/** section id → `s-N`, for the sections on a document. */
export async function sectionHandlesById(docId: string): Promise<Map<string, string>> {
  const rows = await db.query.docSections.findMany({
    where: eq(docSections.docId, docId),
    columns: { id: true, seq: true },
  });
  return new Map(rows.map((r) => [r.id, `s-${r.seq}`]));
}
