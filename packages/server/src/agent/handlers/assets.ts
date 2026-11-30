// spec-660 — assets on the agent surface:
//   - attachVerb / detachVerb: `spec(verb: "attach" | "detach")` (dec-1);
//   - assetsBlock: the Assets block every whole-document read of get_doc carries, with
//     ready images handed back as image content within the dec-2 budget;
//   - assetContentView: get / get_doc on `…/assets/asset-N`, one asset in full.
//
// The words an agent reads here are portable (std-22): they name no agent, tool vendor,
// language or file layout.

import {
  ASSET_INLINE_IMAGE_BUDGET_BYTES,
  ASSET_INLINE_IMAGE_MAX_BYTES,
  ASSET_INLINE_IMAGE_MAX_COUNT,
  assetHandle,
  assetHostLabel,
} from "@memex/shared";
import { buildChildRef } from "../../mcp/refs.js";
import {
  attachAsset,
  detachAsset,
  getAsset,
  listAssets,
  readAssetBytes,
  restoreAsset,
  sectionHandlesById,
  sectionIdForHandle,
  type AttachAssetInput,
  type AttachResult,
  type DocAsset,
} from "../../services/assets.js";
import { ValidationError } from "../../types/errors.js";
import {
  isDocLikeKind,
  reqCtx,
  resolveRefArg,
  type ReadView,
  type ResolvedRef,
  type ToolCtx,
} from "./tool-contract.js";

/** A diagram's source is shown inline up to this many characters; longer ones are opened
 *  one at a time, so a whole-document read stays inside its text budget. */
const INLINE_DIAGRAM_CHARS = 4000;

type Slugs = ResolvedRef["slugs"];
type DocLike = ResolvedRef["doc"];

function assetRef(slugs: Slugs, doc: DocLike, seq: number): string {
  return buildChildRef(slugs, doc, { type: "assets", seq });
}

function sizeLabel(bytes: number | null): string {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function diagramLang(contentType: string | null): string {
  return contentType === "image/svg+xml" ? "svg" : "mermaid";
}

function kindLabel(a: DocAsset): string {
  if (a.kind === "link") return `link · ${assetHostLabel(a.url ?? "")}`;
  if (a.kind === "diagram") return `diagram · ${diagramLang(a.contentType)}`;
  const type = (a.contentType ?? "image").replace("image/", "").replace("+xml", "");
  const size = sizeLabel(a.size);
  return `image · ${type}${size ? ` · ${size}` : ""}`;
}

function statusNote(a: DocAsset): string {
  if (a.status === "pending") return " — upload not arrived yet";
  if (a.status === "missing") return " — the upload never arrived; attach this ref again for a fresh upload URL";
  if (a.status === "removed") return " — detached; attach this ref to restore it";
  return "";
}

/** One asset's lines in a listing. */
function assetLines(a: DocAsset, ref: string, section: string | undefined, imageNote: string): string[] {
  const purpose = a.purpose ? ` — ${a.purpose}` : "";
  const where = section ? ` · ${section}` : "";
  const lines = [`- ${assetHandle(a.seq)} [${kindLabel(a)}] "${a.title}"${purpose}${where}${statusNote(a)}`, `  ref: ${ref}`];
  if (a.kind === "link" && a.url) lines.push(`  url: ${a.url}`);
  if (a.kind === "diagram" && a.textContent) {
    if (a.textContent.length <= INLINE_DIAGRAM_CHARS) {
      lines.push("  ```" + diagramLang(a.contentType), ...a.textContent.split("\n").map((l) => `  ${l}`), "  ```");
    } else {
      lines.push(`  (source is ${sizeLabel(a.size)}; read it with get({ ref: "${ref}" }))`);
    }
  }
  if (imageNote) lines.push(`  ${imageNote}`);
  return lines;
}

/**
 * The Assets block for a whole-document read (dec-2): EVERY asset that is not removed is
 * listed, and ready images ride along as image content while the per-read budget lasts.
 * An image past the budget is listed with how to open it. Empty string when the document
 * has no assets, so a read of a document without them is unchanged.
 */
export async function assetsBlock(resolved: Pick<ResolvedRef, "memexId" | "doc" | "slugs">, ctx: ToolCtx): Promise<string> {
  const { memexId, doc, slugs } = resolved;
  const assets = await listAssets(memexId, doc.id);
  if (assets.length === 0) return "";
  const sections = assets.some((a) => a.sectionId) ? await sectionHandlesById(doc.id) : new Map<string, string>();
  let budget = ASSET_INLINE_IMAGE_BUDGET_BYTES;
  let shown = 0;
  const body: string[] = [];
  for (const a of assets) {
    const ref = assetRef(slugs, doc, a.seq);
    let imageNote = "";
    if (a.kind === "image" && a.status === "ready") {
      const size = a.size ?? 0;
      const fits =
        ctx.attachImage !== undefined &&
        shown < ASSET_INLINE_IMAGE_MAX_COUNT &&
        size <= ASSET_INLINE_IMAGE_MAX_BYTES &&
        size <= budget;
      const bytes = fits ? await readAssetBytes(a) : null;
      if (bytes && ctx.attachImage) {
        ctx.attachImage({ data: bytes.toString("base64"), mimeType: a.contentType ?? "image/png" });
        shown += 1;
        budget -= bytes.byteLength;
        imageNote = `(shown below as image ${shown})`;
      } else {
        imageNote = `(open it with get({ ref: "${ref}" }) to see it)`;
      }
    }
    body.push(...assetLines(a, ref, a.sectionId ? sections.get(a.sectionId) : undefined, imageNote));
  }
  return [
    `## Assets (${assets.length})`,
    "Designs, screenshots, diagrams and links attached to this document. Open the designs and screenshots before you change anything they describe.",
    ...body,
  ].join("\n");
}

async function resolveDocForAssets(ctx: ToolCtx, ref: string): Promise<ResolvedRef> {
  const resolved = await resolveRefArg(ctx, ref);
  if (!isDocLikeKind(resolved.entity.kind)) {
    throw new ValidationError(
      `\`spec(verb: "attach")\` takes the document's ref (to add an asset) or an asset ref \`…/assets/asset-N\` (to restore one); got ${resolved.entity.kind}.`,
    );
  }
  return resolved;
}

function attachConfirmation(r: AttachResult, ref: string): string {
  const a = r.asset;
  const head = `${assetHandle(a.seq)} attached: ref: ${ref} [${kindLabel(a)}] "${a.title}"`;
  if (!r.upload) {
    return a.status === "ready" ? `${head}.` : `${head}${statusNote(a)}.`;
  }
  return [
    `${head} — PENDING until the file arrives.`,
    `Send the file now (the URL expires in ${Math.round(r.upload.expiresInSeconds / 60)} minutes; replace <path-to-file>):`,
    "",
    r.upload.curl,
    "",
    `Method ${r.upload.method}, headers ${JSON.stringify(r.upload.headers)} — the signature pins them. The asset becomes ready the next time it is read; check with get({ ref: "${ref}" }).`,
  ].join("\n");
}

/** `spec(verb: "attach")`: add an asset to the document `ref`, or restore `…/assets/asset-N`. */
export async function attachVerb(input: Record<string, unknown>, ctx: ToolCtx): Promise<string> {
  const ref = input.ref as string;
  const resolved = await resolveRefArg(ctx, ref);
  if (resolved.entity.kind === "asset") {
    const contentArgs = ["title", "purpose", "section", "url", "text", "contentType", "upload"].filter((k) => input[k] !== undefined);
    if (contentArgs.length > 0) {
      throw new ValidationError(
        `Attaching an asset ref restores that asset as it was; it does not take ${contentArgs.map((a) => `\`${a}\``).join(", ")}. To change one, detach it and attach a new one.`,
      );
    }
    const r = await restoreAsset(resolved.memexId, resolved.doc.id, resolved.entity.row.seq, reqCtx(ctx));
    return attachConfirmation(r, assetRef(resolved.slugs, resolved.doc, r.asset.seq)).replace(" attached:", " restored:");
  }
  const docResolved = await resolveDocForAssets(ctx, ref);
  if (input.title === undefined || input.title === "") {
    throw new ValidationError('`spec(verb: "attach")` needs `title`.');
  }
  const upload = input.upload as AttachAssetInput["upload"] | undefined;
  if (upload !== undefined && (typeof upload !== "object" || upload === null)) {
    throw new ValidationError("`upload` is an object: { filename, contentType, bytes }.");
  }
  const sectionId =
    typeof input.section === "string" && input.section.trim() !== ""
      ? await sectionIdForHandle(docResolved.doc.id, input.section)
      : null;
  const r = await attachAsset(
    docResolved.memexId,
    docResolved.doc.id,
    {
      title: input.title as string,
      purpose: (input.purpose as string | undefined) ?? null,
      sectionId,
      url: input.url as string | undefined,
      text: input.text as string | undefined,
      contentType: input.contentType as string | undefined,
      upload,
    },
    reqCtx(ctx),
  );
  return attachConfirmation(r, assetRef(docResolved.slugs, docResolved.doc, r.asset.seq));
}

/** `spec(verb: "detach")`: soft-remove `…/assets/asset-N`. */
export async function detachVerb(input: Record<string, unknown>, ctx: ToolCtx): Promise<string> {
  const ref = input.ref as string;
  const resolved = await resolveRefArg(ctx, ref);
  if (resolved.entity.kind !== "asset") {
    throw new ValidationError('`spec(verb: "detach")` takes an asset ref, `…/assets/asset-N`.');
  }
  const a = await detachAsset(resolved.memexId, resolved.doc.id, resolved.entity.row.seq, reqCtx(ctx));
  const out = assetRef(resolved.slugs, resolved.doc, a.seq);
  return `${assetHandle(a.seq)} detached: ref: ${out} "${a.title}". It no longer shows on the document; spec({ verb: "attach", ref: "${out}" }) restores it.`;
}

/** get / get_doc on `…/assets/asset-N`: that one asset in full, an image as image content. */
export const assetContentView: ReadView = {
  async handler(input, ctx) {
    const ref = input.ref as string;
    const resolved = await resolveRefArg(ctx, ref);
    if (resolved.entity.kind !== "asset") {
      throw new ValidationError(`Expected an asset ref; got ${resolved.entity.kind}.`);
    }
    const { memexId, doc, slugs } = resolved;
    // Re-read through the service: tenancy asserted there (std-7), and a pending upload confirmed.
    const a = await getAsset(memexId, doc.id, resolved.entity.row.seq);
    const out = assetRef(slugs, doc, a.seq);
    const section = a.sectionId ? (await sectionHandlesById(doc.id)).get(a.sectionId) : undefined;
    let imageNote = "";
    if (a.kind === "image" && a.status === "ready") {
      const bytes = ctx.attachImage ? await readAssetBytes(a) : null;
      if (bytes && ctx.attachImage) {
        ctx.attachImage({ data: bytes.toString("base64"), mimeType: a.contentType ?? "image/png" });
        imageNote = "(shown below)";
      } else {
        imageNote = "(this surface cannot show images; the file is on the document's page)";
      }
    }
    const lines = assetLines(a, out, section, imageNote);
    // One asset in full: a long diagram's whole source.
    if (a.kind === "diagram" && a.textContent && a.textContent.length > INLINE_DIAGRAM_CHARS) {
      lines.splice(2, 1, "  ```" + diagramLang(a.contentType), a.textContent, "  ```");
    }
    return [`On ${doc.handle}:`, ...lines].join("\n");
  },
};
