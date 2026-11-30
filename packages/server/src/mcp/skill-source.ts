// spec-663 dec-2 / dec-3 — Memex Skills served through the MCP Skills extension
// (SEP-2640, `io.modelcontextprotocol/skills`).
//
// The SDK's SkillsExtension owns the wire (skills/list, skills/get, the skill://
// resource template, the capability declaration). This module is the
// `SkillSource` it reads from: one instance per request, closed over the
// caller's identity, answering from the skills service. Nothing here writes.
//
// URI shape (dec-3): the skill root is `skill://<canonical skill ref>/<name>/`,
//
//   skill://<namespace>/<memex>/skills/<skill-N>/<name>/SKILL.md
//   skill://<namespace>/<memex>/skills/<skill-N>/<name>/<aux path>
//
// so the URI carries the std-10 ref verbatim and its last root segment is the
// Skill's name, as SEP-2640 requires. One MCP connection spans every Memex the
// caller can read, and the handle keeps two same-named Skills distinct.
//
// Access (dec-2, std-4 / std-7): a URI resolves only inside a Memex in the
// caller's accessible set — the same set list(of:'skills', all_memexes) uses.
// Unknown Memex, forbidden Memex, unknown or archived Skill, wrong name, unknown
// file: all answer `undefined`, which the SDK turns into one indistinguishable
// -32602. Each Memex is read under its own runWithMemexId (std-36).
//
// Integrity (dec-3): SKILL.md's digest is computed over the exact bytes served.
// Auxiliary files publish the stored size + sha256; before serving one, its
// bytes are checked against them, and a mismatch is logged and NOT served —
// never silently re-hashed (std-50).

import { createHash } from "node:crypto";
import type { SkillReadResult, SkillSource } from "@modelcontextprotocol/server/ext/skills";
import type { Skill } from "@modelcontextprotocol/server/ext/skills";
import { runWithMemexId } from "../db/connection.js";
import { NotFoundError } from "../types/errors.js";
import type { AccessibleMemex } from "../services/skills/skills-service.js";
import {
  getSkillPackage,
  listSkillPackages,
  readSkillFileBytes,
  type SkillPackage,
} from "../services/skills/skills-service.js";

const SCHEME = "skill://";
const SKILL_MD = "SKILL.md";
const HANDLE = /^skill-\d+$/;
/** Entries per skills/list page. Claude Code loads at most 100 skills a server. */
const PAGE_SIZE = 100;

const sha256 = (bytes: Uint8Array): string => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const enc = (segment: string): string => encodeURIComponent(segment);

function rootOf(pkg: SkillPackage): string {
  // ref is `<ns>/<mx>/skills/<skill-N>`; each segment is already URI-safe except
  // the name, whose letters may be non-ASCII.
  return `${SCHEME}${pkg.ref.split("/").map(enc).join("/")}/${enc(pkg.name)}/`;
}

function fileUri(pkg: SkillPackage, path: string): string {
  return rootOf(pkg) + path.split("/").map(enc).join("/");
}

function toEntry(pkg: SkillPackage): Skill {
  const skillMd = utf8(pkg.skillMd);
  return {
    uri: fileUri(pkg, SKILL_MD),
    frontmatter: pkg.frontmatter as Skill["frontmatter"],
    resources: [
      { uri: fileUri(pkg, SKILL_MD), digest: sha256(skillMd), size: skillMd.byteLength },
      ...pkg.files.map((f) => ({ uri: fileUri(pkg, f.path), digest: `sha256:${f.checksum}`, size: f.size })),
    ],
  };
}

interface ParsedUri {
  memexRef: string;
  handle: string;
  name: string;
  /** Path relative to the skill root; `SKILL.md` for the skill itself. */
  path: string;
}

function parse(uri: string): ParsedUri | undefined {
  if (!uri.startsWith(SCHEME)) return undefined;
  let segments: string[];
  try {
    segments = uri.slice(SCHEME.length).split("#")[0].split("/").map(decodeURIComponent);
  } catch {
    return undefined; // malformed percent-encoding
  }
  const [ns, mx, kind, handle, name, ...rest] = segments;
  if (!ns || !mx || kind !== "skills" || !handle || !HANDLE.test(handle) || !name || rest.length === 0) {
    return undefined;
  }
  if (rest.some((s) => s === "" || s === "." || s === "..")) return undefined;
  return { memexRef: `${ns}/${mx}`, handle, name, path: rest.join("/") };
}

function warn(message: string, error?: unknown): void {
  // std-14 / std-53: a dropped file names its cause, with the original error.
  console.warn(`[mcp:skills] ${message}`, ...(error === undefined ? [] : [error]));
}

/**
 * A SkillSource for one request. `listAccessibleMemexes` is the caller's
 * authorized Memex set (std-4), resolved at most once per request.
 */
export function memexSkillSource(listAccessibleMemexes: () => Promise<readonly AccessibleMemex[]>): SkillSource {
  let accessible: Promise<readonly AccessibleMemex[]> | undefined;
  const memexes = () => (accessible ??= listAccessibleMemexes());

  /** The package a URI names, or undefined when the caller may not see it. */
  async function resolve(parsed: ParsedUri): Promise<SkillPackage | undefined> {
    const memex = (await memexes()).find((m) => m.ref === parsed.memexRef);
    if (!memex) return undefined;
    try {
      const pkg = await runWithMemexId(memex.memexId, () => getSkillPackage(memex.memexId, parsed.handle));
      return pkg.name === parsed.name ? pkg : undefined;
    } catch (error) {
      if (error instanceof NotFoundError) return undefined;
      throw error;
    }
  }

  return {
    async list({ cursor }) {
      const all: Skill[] = [];
      for (const m of await memexes()) {
        const pkgs = await runWithMemexId(m.memexId, () => listSkillPackages(m.memexId));
        for (const pkg of pkgs) all.push(toEntry(pkg));
      }
      const start = cursor && /^\d+$/.test(cursor) ? Number(cursor) : 0;
      const page = all.slice(start, start + PAGE_SIZE);
      const next = start + PAGE_SIZE;
      return { skills: page, ...(next < all.length ? { nextCursor: String(next) } : {}) };
    },

    async get(uri) {
      const parsed = parse(uri);
      if (!parsed || parsed.path !== SKILL_MD) return undefined;
      const pkg = await resolve(parsed);
      return pkg ? toEntry(pkg) : undefined;
    },

    async read(uri): Promise<SkillReadResult | undefined> {
      const parsed = parse(uri);
      if (!parsed) return undefined;
      const pkg = await resolve(parsed);
      if (!pkg) return undefined;
      if (parsed.path === SKILL_MD) return { text: pkg.skillMd, mimeType: "text/markdown" };
      if (!pkg.files.some((f) => f.path === parsed.path)) return undefined;

      const memex = (await memexes()).find((m) => m.ref === parsed.memexRef)!;
      let file: Awaited<ReturnType<typeof readSkillFileBytes>>;
      try {
        file = await runWithMemexId(memex.memexId, () =>
          readSkillFileBytes(memex.memexId, parsed.handle, parsed.path),
        );
      } catch (error) {
        if (error instanceof NotFoundError) return undefined;
        throw error;
      }
      if (file.bytes.byteLength !== file.size || sha256(file.bytes) !== `sha256:${file.checksum}`) {
        warn(
          `not serving ${uri}: stored bytes (${file.bytes.byteLength} B, ${sha256(file.bytes)}) disagree with the published manifest (${file.size} B, sha256:${file.checksum})`,
        );
        return undefined;
      }
      // Text goes out as `text` only when it decodes as UTF-8 losslessly: the host
      // hashes the UTF-8 bytes of what it receives, so anything else goes as bytes.
      if (file.contentType.startsWith("text/")) {
        try {
          return { text: new TextDecoder("utf-8", { fatal: true }).decode(file.bytes), mimeType: file.contentType };
        } catch {
          // not valid UTF-8 — fall through to bytes
        }
      }
      return { bytes: file.bytes, mimeType: file.contentType };
    },
  };
}
