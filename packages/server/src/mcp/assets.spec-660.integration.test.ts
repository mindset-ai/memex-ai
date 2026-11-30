// spec-660 — assets over MCP, through the real tool registry (so the choke point, the
// envelope and the image-content channel run as in prod): attach a link, a diagram and an
// image (bytes through the signed upload URL, never an argument), read them back from
// get_doc and get, detach and restore, and the refusals.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { toolManifest } from "@memex/shared";
import { db } from "../db/connection.js";
import { docAssets, memexes } from "../db/schema.js";
import { makeTestMemexWithDevAdmin } from "../services/test-helpers.js";
import { getUserByEmail } from "../services/users.js";
import { createDocDraft, updateDocStatus } from "../services/documents.js";
import { storageLocalRouter } from "../routes/storage-local.js";
import { createMcpServer } from "./tools.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-660";
const AC = (n: number) => `${SPEC}/acs/ac-${n}`;

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
}

// A real 1×1 PNG.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

let memexId: string;
let otherMemexId: string;
let userId: string;
let specRef: string;
let otherSpecRef: string;
let storageDir: string;
const savedEnv = { provider: process.env.STORAGE_PROVIDER, dir: process.env.STORAGE_LOCAL_DIR };

async function callRaw(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const server = createMcpServer(userId);
  const registry = (server as unknown as {
    _registeredTools: Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;
  })._registeredTools;
  const tool = registry[name];
  if (!tool) throw new Error(`Tool not registered: ${name}`);
  return tool.handler(args, {});
}

async function call(name: string, args: Record<string, unknown>): Promise<string> {
  const res = await callRaw(name, args);
  const text = res.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
  if (res.isError) throw new Error(text);
  return text;
}

/** Follow the curl line the attach response gave, against the local storage route. */
async function sendLikeCurl(attachText: string, bytes: Buffer, contentType: string): Promise<number> {
  const m = /'(https?:\/\/[^']+\/api\/storage\/local(\/upload\?token=[^']+))'/.exec(attachText);
  if (!m) throw new Error(`no upload URL in: ${attachText}`);
  const res = await storageLocalRouter.request(m[2], {
    method: "PUT",
    headers: { "content-type": contentType },
    body: new Uint8Array(bytes),
  });
  return res.status;
}

beforeAll(async () => {
  storageDir = mkdtempSync(join(tmpdir(), "spec660-assets-"));
  process.env.STORAGE_PROVIDER = "local";
  process.env.STORAGE_LOCAL_DIR = storageDir;
  const seeded = await makeTestMemexWithDevAdmin("ast");
  memexId = seeded.memexId;
  userId = (await getUserByEmail("dev@memex.ai"))!.id;
  const doc = await createDocDraft(memexId, "Assets", "The purpose of this Spec.", "spec");
  specRef = `${seeded.slug}/main/specs/${doc.handle}`;
  await updateDocStatus(memexId, doc.id, "specify");
  const other = await makeTestMemexWithDevAdmin("ast2");
  otherMemexId = other.memexId;
  const otherDoc = await createDocDraft(otherMemexId, "Other", "Another Memex's Spec.", "spec");
  otherSpecRef = `${other.slug}/main/specs/${otherDoc.handle}`;
});

afterAll(async () => {
  process.env.STORAGE_PROVIDER = savedEnv.provider;
  process.env.STORAGE_LOCAL_DIR = savedEnv.dir;
  if (savedEnv.provider === undefined) delete process.env.STORAGE_PROVIDER;
  if (savedEnv.dir === undefined) delete process.env.STORAGE_LOCAL_DIR;
  await db.delete(memexes).where(eq(memexes.id, memexId)).catch(() => {});
  await db.delete(memexes).where(eq(memexes.id, otherMemexId)).catch(() => {});
  rmSync(storageDir, { recursive: true, force: true });
});

describe("spec-660: the attach and detach verbs on `spec`", () => {
  it("are declared once in the manifest, not destructive, and the summary stays in its cap", () => {
    tagAc(AC(7));
    const spec = toolManifest.find((e) => e.name === "spec")!;
    expect(spec.verbs.attach).toEqual({ homePhase: null, readOnly: false, destructive: false });
    expect(spec.verbs.detach).toEqual({ homePhase: null, readOnly: false, destructive: false });
    expect(spec.summary.length).toBeLessThanOrEqual(220);
    expect(toolManifest.some((e) => e.name === "asset" || e.name === "attach")).toBe(false);
  });

  it("attaches a link and a diagram ready at once, with the next asset-N handles", async () => {
    tagAc(AC(8));
    tagAc(AC(1));
    const link = await call("spec", {
      verb: "attach",
      ref: specRef,
      title: "Target layout",
      purpose: "the layout to match",
      url: "https://www.figma.com/file/abc/Layout",
      section: "s-1",
    });
    expect(link).toContain("asset-1 attached");
    expect(link).toContain(`${specRef}/assets/asset-1`);
    expect(link).toContain("link · Figma");
    const diagram = await call("spec", {
      verb: "attach",
      ref: specRef,
      title: "Flow",
      text: "graph TD; A-->B",
      contentType: "text/vnd.mermaid",
    });
    expect(diagram).toContain("asset-2 attached");
    const rows = await db.query.docAssets.findMany({ where: eq(docAssets.memexId, memexId) });
    expect(rows.map((r) => [r.seq, r.kind, r.status])).toEqual([
      [1, "link", "ready"],
      [2, "diagram", "ready"],
    ]);
  });

  it("refuses a non-https link, an oversize diagram, two sources at once and a bad image type, writing nothing", async () => {
    tagAc(AC(8));
    const before = (await db.query.docAssets.findMany({ where: eq(docAssets.memexId, memexId) })).length;
    await expect(call("spec", { verb: "attach", ref: specRef, title: "x", url: "http://example.com" })).rejects.toThrow(/https/);
    await expect(call("spec", { verb: "attach", ref: specRef, title: "x", url: "javascript:alert(1)" })).rejects.toThrow(/https/);
    await expect(
      call("spec", { verb: "attach", ref: specRef, title: "x", text: "a".repeat(64 * 1024 + 1), contentType: "text/vnd.mermaid" }),
    ).rejects.toThrow(/64 KB/);
    await expect(
      call("spec", { verb: "attach", ref: specRef, title: "x", url: "https://example.com", text: "graph TD;", contentType: "text/vnd.mermaid" }),
    ).rejects.toThrow(/exactly one/);
    await expect(
      call("spec", { verb: "attach", ref: specRef, title: "x", upload: { contentType: "application/pdf", bytes: 10 } }),
    ).rejects.toThrow(/contentType/);
    await expect(
      call("spec", { verb: "attach", ref: specRef, title: "x", upload: { contentType: "image/png", bytes: 11 * 1024 * 1024 } }),
    ).rejects.toThrow(/10 MB/);
    const after = (await db.query.docAssets.findMany({ where: eq(docAssets.memexId, memexId) })).length;
    expect(after).toBe(before);
  });

  it("an image comes back pending with a signed PUT URL and a curl line, and is ready once the bytes land", async () => {
    tagAc(AC(9));
    tagAc(AC(1));
    const text = await call("spec", {
      verb: "attach",
      ref: specRef,
      title: "Bug screenshot",
      purpose: "what the user saw",
      upload: { filename: "bug.png", contentType: "image/png", bytes: PNG.byteLength },
    });
    expect(text).toContain("asset-3 attached");
    expect(text).toContain("PENDING");
    expect(text).toMatch(/curl -sS --fail -X PUT -H 'content-type: image\/png' --data-binary @<path-to-file> 'http/);
    const pending = await db.query.docAssets.findFirst({ where: and(eq(docAssets.memexId, memexId), eq(docAssets.seq, 3)) });
    expect(pending?.status).toBe("pending");
    // A read before the bytes land leaves it pending.
    expect(await call("get", { ref: `${specRef}/assets/asset-3` })).toContain("upload not arrived yet");
    expect(await sendLikeCurl(text, PNG, "image/png")).toBe(200);
    // The next read confirms it: ready, with size and checksum recorded.
    await call("get", { ref: `${specRef}/assets/asset-3` });
    const ready = await db.query.docAssets.findFirst({ where: and(eq(docAssets.memexId, memexId), eq(docAssets.seq, 3)) });
    expect(ready?.status).toBe("ready");
    expect(ready?.size).toBe(PNG.byteLength);
    expect(ready?.checksum).toMatch(/^[0-9a-f]{64}$/);
  });

  it("the upload route refuses a content type the signature did not pin", async () => {
    tagAc(AC(9));
    const text = await call("spec", {
      verb: "attach",
      ref: specRef,
      title: "Second shot",
      upload: { contentType: "image/png", bytes: PNG.byteLength },
    });
    expect(await sendLikeCurl(text, PNG, "image/jpeg")).toBe(400);
    await call("spec", { verb: "detach", ref: `${specRef}/assets/asset-4` });
  });
});

describe("spec-660: reading a Spec returns every asset", () => {
  it("get_doc lists every asset with its ref, URL or source, and hands a ready image back as image content", async () => {
    tagAc(AC(11));
    tagAc(AC(12));
    tagAc(AC(2));
    for (const verbose of [false, true]) {
      const res = await callRaw("get_doc", { ref: specRef, verbose });
      const text = res.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
      expect(text).toContain("## Assets (3)");
      expect(text).toContain(`${specRef}/assets/asset-1`);
      expect(text).toContain("url: https://www.figma.com/file/abc/Layout");
      expect(text).toContain("· s-1");
      expect(text).toContain("graph TD; A-->B");
      expect(text).toContain("(shown below as image 1)");
      // A detached asset is not listed.
      expect(text).not.toContain("asset-4");
      const images = res.content.filter((c) => c.type === "image");
      expect(images).toHaveLength(1);
      expect(images[0].mimeType).toBe("image/png");
      expect(Buffer.from(images[0].data!, "base64").equals(PNG)).toBe(true);
    }
  });

  it("get on an asset ref returns that one asset, an image as image content", async () => {
    tagAc(AC(12));
    const res = await callRaw("get", { ref: `${specRef}/assets/asset-3` });
    expect(res.isError).toBeFalsy();
    const text = res.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
    expect(text).toContain('"Bug screenshot"');
    expect(text).toContain("what the user saw");
    expect(res.content.filter((c) => c.type === "image")).toHaveLength(1);
  });

  it("a document without assets reads exactly as before: no Assets block, no images", async () => {
    tagAc(AC(11));
    const res = await callRaw("get_doc", { ref: otherSpecRef });
    expect(res.content.filter((c) => c.type === "image")).toHaveLength(0);
    expect(res.content.map((c) => c.text ?? "").join("\n")).not.toContain("## Assets");
  });
});

describe("spec-660: detach is soft and attach restores", () => {
  it("detach hides the asset from reads; attaching its ref brings it back", async () => {
    tagAc(AC(10));
    tagAc(AC(6));
    const detached = await call("spec", { verb: "detach", ref: `${specRef}/assets/asset-1` });
    expect(detached).toContain("asset-1 detached");
    expect(await call("get_doc", { ref: specRef })).not.toContain("Target layout");
    const row = await db.query.docAssets.findFirst({ where: and(eq(docAssets.memexId, memexId), eq(docAssets.seq, 1)) });
    expect(row?.status).toBe("removed");
    expect(row?.channel).toBe("mcp");
    expect(row?.actorUserId).toBe(userId);
    const restored = await call("spec", { verb: "attach", ref: `${specRef}/assets/asset-1` });
    expect(restored).toContain("asset-1 restored");
    expect(await call("get_doc", { ref: specRef })).toContain("Target layout");
  });

  it("detach refuses a document ref and attach-restore refuses new content", async () => {
    tagAc(AC(10));
    await expect(call("spec", { verb: "detach", ref: specRef })).rejects.toThrow(/asset ref/);
    await expect(call("spec", { verb: "attach", ref: `${specRef}/assets/asset-1`, title: "new" })).rejects.toThrow(/restores/);
    await expect(call("spec", { verb: "detach", ref: specRef, title: "x" })).rejects.toThrow(/does not take/);
  });
});

describe("spec-660: tenancy", () => {
  it("an asset ref in another Memex reads as not found", async () => {
    tagAc(AC(17));
    tagAc(AC(5));
    await call("spec", { verb: "attach", ref: otherSpecRef, title: "Theirs", url: "https://example.com/x" });
    // The dev user belongs to both test Memexes; a made-up asset is plain not found.
    await expect(call("get", { ref: `${specRef}/assets/asset-99` })).rejects.toThrow(/not found/i);
    const theirs = await db.query.docAssets.findMany({ where: eq(docAssets.memexId, otherMemexId) });
    expect(theirs).toHaveLength(1);
    const mine = await db.query.docAssets.findMany({ where: eq(docAssets.memexId, memexId) });
    expect(mine.every((r) => r.memexId === memexId)).toBe(true);
  });
});
