// spec-300 t-10 — the Skills SERVICE: the single server code path both the MCP
// tools (later task) and the React UI wrap. It WIRES the three pre-built layers,
// it does not re-implement them:
//
//   * t-1 (data)      — Skills are docType='skill' rows in `documents` with a
//                       nullable `description`, `skill_capabilities` (this task),
//                       and a `skill_files` manifest child table. Handles are
//                       minted `skill-N` by createDocDraft/nextSkillHandle.
//   * t-3 (transform) — parseSkillMd / validateSkill / reconstructSkillMd. Parse +
//                       validate on WRITE, reconstruct verbatim on READ.
//   * t-2 (storage)   — getStorageProvider(): binary auxiliary-file bytes live in
//                       the blob store, never Postgres (dec-19). Authorization is
//                       OUR job here; the provider only moves bytes.
//
// Every mutation goes through mutate() on the unified bus (std-8). Tenancy is
// caller-enforced: services receive an already-resolved memexId, and cross-Memex
// lookups 404 via NotFoundError (std-7).

import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, runWithMemexId } from "../../db/connection.js";
import { documents, docSections, skillFiles, memexes, namespaces } from "../../db/schema.js";
import type { Doc, SkillFile } from "../../db/schema.js";
import { NotFoundError, ValidationError } from "../../types/errors.js";
import { mutate, forwardBrand, type Mutated, type RequestCtx } from "../mutate.js";
import { resolveActorColumns } from "../actor.js";
import { recordSkillUse } from "./skill-metering.js";
import { isUuid } from "../shared/identifiers.js";
import { createDocDraft } from "../documents.js";
import { getStorageProvider, type StorageProvider } from "../storage/index.js";
import { parseSkillMd } from "./parse-skill-md.js";
import { validateSkill } from "./validate-skill.js";
import { reconstructSkillMd } from "./reconstruct-skill-md.js";
import type { ParsedSkill } from "./types.js";
import {
  normalizeCapabilities,
  DEFAULT_SKILL_CAPABILITIES,
  type SkillCapabilities,
} from "./skill-capabilities.js";
import {
  skillBlobKey,
  checksumOf,
  putSkillBlob,
  deleteSkillBlob,
  getSkillBlob,
} from "./skill-storage.js";

const SKILL_DOC_TYPE = "skill";

// ── Input / output shapes ─────────────────────────────────────────────────────

/** A text auxiliary file — stored INLINE in `text_content` (dec-19). */
export interface SkillTextFileInput {
  readonly path: string;
  readonly purpose?: string;
  /** MIME type; defaults to `text/plain` when omitted. */
  readonly contentType?: string;
  readonly text: string;
}

/** A binary auxiliary file — bytes go to the blob store (`storage_kind='bucket'`). */
export interface SkillBinaryFileInput {
  readonly path: string;
  readonly purpose?: string;
  readonly contentType: string;
  readonly bytes: Uint8Array;
}

export type SkillFileInput = SkillTextFileInput | SkillBinaryFileInput;

function isBinaryFile(f: SkillFileInput): f is SkillBinaryFileInput {
  return "bytes" in f && f.bytes !== undefined;
}

export interface CreateSkillInput {
  /** The full SKILL.md text — parsed + validated (t-3) before anything is stored. */
  readonly skillMd: string;
  /** Memex-native capability flags (dec-20). Defaults to all-false when omitted. */
  readonly capabilities?: unknown;
  /** Auxiliary files bundled with the Skill. Optional. */
  readonly files?: readonly SkillFileInput[];
  /** The original filename of the uploaded PRIMARY definition, when the create
   *  arrives from a file upload (drag-and-drop). When supplied it MUST be a
   *  `SKILL.md` — a non-SKILL.md primary is rejected BEFORE parsing (ac-9). MCP /
   *  in-app authors that hand raw SKILL.md text omit it. */
  readonly filename?: string;
}

export interface EditSkillInput {
  /** New SKILL.md text — re-parsed + validated; updates name/description/body. */
  readonly skillMd?: string;
  /** Replacement capability flags. */
  readonly capabilities?: unknown;
  /** Auxiliary files to ADD or REPLACE on the existing skill (spec-300 issue-7). A
   *  file whose path already exists REPLACES it (old blob dropped, new row inserted);
   *  a new path is added. Same union as create-time files. */
  readonly files?: readonly SkillFileInput[];
  /** Auxiliary-file paths to REMOVE from the manifest (+ delete their blobs).
   *  Removing an absent path is a no-op (idempotent) — except under `existing-only`. */
  readonly removeFiles?: readonly string[];
  /** spec-511 dec-3 (option 2): which file paths this edit may touch. The REST
   *  route keeps the default, `add-or-replace`. MCP splits it: `skill(verb: edit)`
   *  is `new-only` — it never destroys bytes, so a path that exists is refused and
   *  `removeFiles` is not accepted — and `skill_file` is `existing-only`, where every
   *  named path must exist. Checked before ANY write (std-53). */
  readonly filePaths?: SkillFilePathRule;
}

export type SkillFilePathRule = "add-or-replace" | "new-only" | "existing-only";

/** One table-of-contents entry — path + purpose + type + size, NEVER contents (ac-15). */
export interface SkillFileTocEntry {
  readonly path: string;
  readonly purpose: string | null;
  readonly contentType: string;
  readonly size: number;
}

/** The read shape: the verbatim SKILL.md plus a file TOC (no inline contents). */
export interface SkillView {
  readonly ref: string;
  readonly handle: string;
  readonly name: string;
  readonly description: string;
  readonly capabilities: SkillCapabilities;
  /** Verbatim SKILL.md, reconstructed from stored fields (t-3). */
  readonly skillMd: string;
  readonly files: readonly SkillFileTocEntry[];
  /** The Skill's meaningful last-edit time — max section updatedAt, so the UI can
   *  show a "last-updated" stamp on the detail view (spec-300 t-5). */
  readonly lastUpdatedAt: Date;
}

/** One Memex the caller may read, as resolved + authorized by the ctx layer
 *  (std-4). The cross-Memex skills union (spec-300 dec-25) consumes exactly this
 *  set — the service never decides WHICH Memexes are visible, only fetches skills
 *  for the ones it is handed. */
export interface AccessibleMemex {
  readonly memexId: string;
  /** `<namespace>/<memex>` — the display + grouping label. */
  readonly ref: string;
  /** The Memex's display name (memexes.name). */
  readonly memexName: string;
}

/** One Memex's slice of the cross-Memex union: its identity + its active skills. */
export interface MemexSkillGroup {
  readonly memexId: string;
  readonly memexRef: string;
  readonly memexName: string;
  readonly skills: readonly SkillListItem[];
}

/** The list shape: metadata only — no body, no allowed-tools. */
export interface SkillListItem {
  readonly ref: string;
  readonly handle: string;
  readonly name: string;
  readonly description: string;
  readonly capabilities: SkillCapabilities;
  /** The Skill's meaningful last-edit time — max section updatedAt, so list-page
   *  cards can show "last-updated" (spec-300 t-5). */
  readonly lastUpdatedAt: Date;
}

/** One file's byte-access result. Bucket files hand back a short-TTL signed URL
 *  (ac-16); inline text files hand back the text directly (no blob to sign). */
export type SkillFileAccess =
  | { readonly kind: "inline"; readonly contentType: string; readonly text: string }
  | { readonly kind: "bucket"; readonly contentType: string; readonly url: string };

// ── Internal helpers ──────────────────────────────────────────────────────────

interface SkillDocRow extends Doc {
  namespaceSlug: string;
  memexSlug: string;
}

/** Load an ACTIVE Skill document by handle or id within the memex. Cross-Memex /
 *  wrong-docType / archived → NotFoundError (std-7). Also resolves the ns/mx slugs
 *  for canonical-ref building in one join. */
async function loadActiveSkillDoc(
  memexId: string,
  ref: string,
  opts: { includeArchived?: boolean } = {},
): Promise<SkillDocRow> {
  const idMatch = isUuid(ref)
    ? eq(documents.id, ref)
    : eq(documents.handle, ref);
  const [row] = await db
    .select({
      doc: documents,
      namespaceSlug: namespaces.slug,
      memexSlug: memexes.slug,
    })
    .from(documents)
    .innerJoin(memexes, eq(documents.memexId, memexes.id))
    .innerJoin(namespaces, eq(memexes.namespaceId, namespaces.id))
    .where(
      and(
        idMatch,
        eq(documents.memexId, memexId),
        eq(documents.docType, SKILL_DOC_TYPE),
        // Restore is the one path that must see an ARCHIVED skill; every other
        // caller stays active-only so archived skills are invisible (std-7).
        ...(opts.includeArchived ? [] : [isNull(documents.archivedAt)]),
      ),
    )
    .limit(1);
  if (!row) {
    throw new NotFoundError(`Skill ${ref} not found`);
  }
  return { ...row.doc, namespaceSlug: row.namespaceSlug, memexSlug: row.memexSlug };
}

/** Canonical Skill ref per std-10: `<namespace>/<memex>/skills/<skill-handle>`. */
function buildSkillRef(row: { namespaceSlug: string; memexSlug: string; handle: string }): string {
  return `${row.namespaceSlug}/${row.memexSlug}/skills/${row.handle}`;
}

/** The Skill's body lives in its first (lowest-seq) document section. */
async function firstSectionBody(docId: string): Promise<string> {
  const [section] = await db
    .select({ content: docSections.content })
    .from(docSections)
    .where(eq(docSections.docId, docId))
    .orderBy(asc(docSections.seq))
    .limit(1);
  return section?.content ?? "";
}

/** The Skill's meaningful last-edit time: the max `updatedAt` across its sections
 *  (bumped on every SKILL.md body edit). Falls back to `fallback` (the doc's own
 *  create/status timestamp) when the doc somehow has no sections. */
async function lastEditAt(docId: string, fallback: Date): Promise<Date> {
  const [row] = await db
    .select({ max: sql<Date | null>`max(${docSections.updatedAt})` })
    .from(docSections)
    .where(eq(docSections.docId, docId));
  return row?.max ?? fallback;
}

async function firstSectionId(docId: string): Promise<string | null> {
  const [section] = await db
    .select({ id: docSections.id })
    .from(docSections)
    .where(eq(docSections.docId, docId))
    .orderBy(asc(docSections.seq))
    .limit(1);
  return section?.id ?? null;
}

/** Guard the PRIMARY skill definition's filename (ac-9). A file offered as the
 *  skill definition must be a `SKILL.md`; a `.txt`/`.json`/anything-else primary is
 *  rejected with a user-visible error BEFORE any parsing. Auxiliary files are
 *  unaffected — they may be any type. A create that carries no filename (MCP /
 *  in-app authors handing raw SKILL.md text) skips the check. Basename-only and
 *  case-insensitive so `path/to/SKILL.md` and `Skill.md` are accepted. */
function assertSkillMdPrimary(filename: string | undefined): void {
  if (filename === undefined) return;
  const base = filename.split(/[\\/]/).pop() ?? filename;
  if (base.toLowerCase() !== "skill.md") {
    throw new ValidationError(
      `The primary skill definition must be a SKILL.md file (got "${base}"). ` +
        `Bundle other file types as auxiliary files instead.`,
    );
  }
}

/** Line endings normalised and trailing whitespace dropped, for comparing bodies. */
function comparableText(text: string): string {
  return text.replace(/\r\n/g, "\n").trimEnd();
}

/** spec-627 dec-2 — refuse a SKILL.md whose body would not be stored as submitted.
 *
 *  (a) Parser-independent: the parsed body must be the exact tail of the submitted
 *      text, and what precedes it (the head) must be the frontmatter block alone:
 *      it opens on a `---` line, ends on one, and holds exactly those two
 *      delimiter lines. A column-0 `---` cannot sit inside valid frontmatter, so
 *      a third one means body text (up to a `---` rule) was left out of the body.
 *      This is the check that catches a parser dropping content, at the end (the
 *      skills-ref truncation) or at the start; a round-trip alone would cut the
 *      same way twice and pass.
 *  (b) Reconstruct → reparse must give back the same body, so what is read back
 *      later matches what was stored.
 *
 *  Validation, so it runs before any write and is never wrapped (std-53). */
function assertBodyStoredAsSubmitted(skillMd: string, parsed: ParsedSkill): void {
  const submitted = comparableText(skillMd);
  const body = comparableText(parsed.body);
  const head = submitted.slice(0, submitted.length - body.length).trimEnd();
  const headLines = head.split("\n");
  const isDelimiter = (line: string) => /^---[ \t]*$/.test(line);
  const headIsFrontmatterOnly =
    isDelimiter(headLines[0] ?? "") &&
    isDelimiter(headLines[headLines.length - 1] ?? "") &&
    headLines.filter(isDelimiter).length === 2;
  const bodyIsTail = submitted.endsWith(body) && headIsFrontmatterOnly;

  const reparsed = parseSkillMd(
    reconstructSkillMd({
      name: parsed.name ?? "",
      description: parsed.description ?? "",
      body: parsed.body,
      frontmatter: parsed.frontmatter,
    }),
  );
  const reconstructStable = reparsed.body === parsed.body;

  if (!bodyIsTail || !reconstructStable) {
    throw new ValidationError(
      "The Skill was not saved: its body would be altered on save, so the stored " +
        "SKILL.md would not match what was submitted. Nothing was written.",
    );
  }
}

/** spec-628 dec-1 — the optional frontmatter a Skill stores: every parsed key except
 *  `name` (→ title) and `description` (→ its column), `allowed-tools` included. `null`
 *  when there is none, so the column stays SQL NULL rather than `{}`. */
function optionalFrontmatter(
  frontmatter: Readonly<Record<string, unknown>>,
): Record<string, unknown> | null {
  const { name: _name, description: _description, ...rest } = frontmatter;
  return Object.keys(rest).length > 0 ? rest : null;
}

/** Parse + validate a SKILL.md and return the authoritative fields. `name` and
 *  `description` are guaranteed present post-validate; `frontmatter` is the optional
 *  rest (spec-628), or null. */
function parseAndValidate(skillMd: string): {
  name: string;
  description: string;
  body: string;
  frontmatter: Record<string, unknown> | null;
} {
  const parsed = parseSkillMd(skillMd);
  validateSkill(parsed);
  assertBodyStoredAsSubmitted(skillMd, parsed);
  // validateSkill guarantees non-blank name + description; narrow the optionals.
  return {
    name: parsed.name as string,
    description: parsed.description as string,
    body: parsed.body,
    frontmatter: optionalFrontmatter(parsed.frontmatter),
  };
}

/** Project a manifest row into a TOC entry (path/purpose/type/size only). */
function toTocEntry(f: SkillFile): SkillFileTocEntry {
  return { path: f.path, purpose: f.purpose, contentType: f.contentType, size: f.size };
}

/** Build the persisted manifest values for one input file (bytes handled by
 *  caller for binary; this shapes the row). */
async function buildFileRow(
  skillDocId: string,
  input: SkillFileInput,
): Promise<{
  skillDocId: string;
  path: string;
  purpose: string | null;
  contentType: string;
  size: number;
  checksum: string;
  storageKind: "inline" | "bucket";
  textContent: string | null;
  blobUri: string | null;
}> {
  const path = input.path?.trim();
  if (!path) {
    throw new ValidationError("Each skill file requires a non-empty path");
  }
  const purpose = input.purpose ?? null;

  if (isBinaryFile(input)) {
    const bytes = input.bytes;
    const key = skillBlobKey(skillDocId, path);
    await putSkillBlob(getStorageProvider(), key, bytes, input.contentType);
    return {
      skillDocId,
      path,
      purpose,
      contentType: input.contentType,
      size: bytes.byteLength,
      checksum: checksumOf(bytes),
      storageKind: "bucket",
      textContent: null,
      blobUri: key,
    };
  }

  const bytes = Buffer.from(input.text, "utf8");
  return {
    skillDocId,
    path,
    purpose,
    contentType: input.contentType ?? "text/plain",
    size: bytes.byteLength,
    checksum: checksumOf(bytes),
    storageKind: "inline",
    textContent: input.text,
    blobUri: null,
  };
}

/**
 * Apply auxiliary-file ADD / REPLACE / REMOVE operations against an existing skill's
 * manifest (spec-300 issue-7). Every write flows through mutate() (std-8) as a
 * `skill_file` created/updated/deleted event. Returns the LAST file mutation as a
 * brand witness (or null when there were no ops), so a files-only edit still yields a
 * `Mutated` result for forwardBrand.
 *
 * Semantics:
 *   - REMOVE: delete the manifest row + its blob (if it was a bucket file). Absent
 *     path → no-op (idempotent).
 *   - ADD/REPLACE: an existing path REPLACES (the unique(skillDocId,path) constraint
 *     forbids a bare insert, so it is delete-then-insert). A binary REPLACE at the
 *     same path re-puts the SAME blob key (skillBlobKey is docId+path-derived), so the
 *     bytes are overwritten in place; only a bucket→inline replace orphans an old blob,
 *     which is then deleted.
 *
 * Atomicity: add-file paths are validated by the CALLER before any write, so the common
 * bad-input failure never half-applies. A failure mid-write compensates by deleting any
 * blob THIS call newly wrote (best-effort) before rethrowing, so a failed edit leaves no
 * orphaned bytes — mirroring createSkill's write-then-surface posture.
 */
async function applySkillFileOps(
  memexId: string,
  skillDocId: string,
  addFiles: readonly SkillFileInput[],
  removeFiles: readonly string[],
  ctx: RequestCtx,
  rule: SkillFilePathRule = "add-or-replace",
): Promise<Mutated<SkillFile> | null> {
  if (addFiles.length === 0 && removeFiles.length === 0) return null;

  // spec-300 issue-8: resolve the storage provider LAZILY. A text-only edit (inline
  // files only) touches no blob storage, so it must not require STORAGE_GCS_BUCKET to
  // be configured — getStorageProvider() throws in production when the bucket is
  // unset. Only pay that cost when there is an actual bucket blob to delete; binary
  // WRITES resolve their own provider inside buildFileRow. Eager resolution here is
  // what 500'd every edit (even text-only) on a Memex without GCS configured.
  let cachedProvider: StorageProvider | undefined;
  const provider = (): StorageProvider => (cachedProvider ??= getStorageProvider());
  const existing = await db
    .select()
    .from(skillFiles)
    .where(eq(skillFiles.skillDocId, skillDocId));
  const byPath = new Map(existing.map((r) => [r.path, r]));

  // Blobs this edit newly wrote — compensating cleanup if a later step throws.
  const writtenBlobKeys: string[] = [];
  let witness: Mutated<SkillFile> | null = null;

  try {
    // 1. Removals first, so a same-path remove+add in one edit behaves as a replace.
    for (const rawPath of removeFiles) {
      const path = rawPath.trim();
      const row = byPath.get(path);
      if (!row) continue; // idempotent
      witness = await mutate(
        ctx,
        { memexId, docId: skillDocId, entity: "skill_file", action: "deleted" },
        async () => {
          const [deleted] = await db
            .delete(skillFiles)
            .where(and(eq(skillFiles.skillDocId, skillDocId), eq(skillFiles.path, path)))
            .returning();
          return deleted;
        },
      );
      if (row.storageKind === "bucket" && row.blobUri) {
        await deleteSkillBlob(provider(), row.blobUri);
      }
      byPath.delete(path);
    }

    // 2. Adds / replaces.
    for (const input of addFiles) {
      const value = await buildFileRow(skillDocId, input); // writes the blob for binary
      if (value.storageKind === "bucket" && value.blobUri) {
        writtenBlobKeys.push(value.blobUri);
      }
      // Under `new-only` the path was checked absent before any write. If a concurrent
      // edit adds it in between, the bare insert hits unique(skillDocId, path) and the
      // row is not replaced. A binary file's blob key is derived from its path, so in
      // that window its bytes can still be overwritten; the check makes the window the
      // only way in.
      const prior = rule === "new-only" ? undefined : byPath.get(value.path);
      witness = await mutate(
        ctx,
        {
          memexId,
          docId: skillDocId,
          entity: "skill_file",
          action: prior ? "updated" : "created",
        },
        async () => {
          if (prior) {
            await db
              .delete(skillFiles)
              .where(
                and(eq(skillFiles.skillDocId, skillDocId), eq(skillFiles.path, value.path)),
              );
          }
          const [row] = await db.insert(skillFiles).values(value).returning();
          return row;
        },
      );
      // A bucket→inline (or bucket→different-key) replace orphans the prior blob.
      if (
        prior &&
        prior.storageKind === "bucket" &&
        prior.blobUri &&
        prior.blobUri !== value.blobUri
      ) {
        await deleteSkillBlob(provider(), prior.blobUri);
      }
      byPath.set(value.path, { ...prior, ...value } as SkillFile);
    }
  } catch (err) {
    for (const key of writtenBlobKeys) {
      await deleteSkillBlob(provider(), key).catch(() => {});
    }
    throw err;
  }

  return witness;
}

/**
 * spec-511 dec-3 (option 2): refuse, before any write, a file operation the caller's
 * path rule does not allow. One path named twice in a single `files` (or
 * `removeFiles`) list is refused under every rule: the second entry used to replace
 * the first silently.
 */
async function assertFilePathRule(
  skillDocId: string,
  addFiles: readonly SkillFileInput[],
  removeFiles: readonly string[],
  rule: SkillFilePathRule,
): Promise<void> {
  const addPaths = addFiles.map((f) => f.path.trim());
  const removePaths = removeFiles.map((p) => p.trim());
  const repeated = [addPaths, removePaths].flatMap((list) =>
    list.filter((path, i) => list.indexOf(path) !== i),
  );
  if (repeated.length > 0) {
    throw new ValidationError(
      `Each file path may appear once per call; repeated: ${[...new Set(repeated)].join(", ")}.`,
    );
  }
  if (rule === "add-or-replace") return;
  if (rule === "new-only" && removeFiles.length > 0) {
    throw new ValidationError(
      'Removing a file is irreversible, so `skill(verb: "edit")` does not do it. Use `skill_file(verb: "delete", ref, paths)`. Nothing was changed.',
    );
  }
  const existing = new Set(
    (
      await db
        .select({ path: skillFiles.path })
        .from(skillFiles)
        .where(eq(skillFiles.skillDocId, skillDocId))
    ).map((row) => row.path),
  );
  if (rule === "new-only") {
    const taken = addPaths.filter((path) => existing.has(path));
    if (taken.length > 0) {
      throw new ValidationError(
        `These paths already exist on the Skill: ${taken.join(", ")}. Overwriting a file is irreversible, so \`skill(verb: "edit")\` only adds new paths. Use \`skill_file(verb: "replace", ref, files)\` to overwrite them. Nothing was changed.`,
      );
    }
    return;
  }
  const missing = [...addPaths, ...removePaths].filter((path) => !existing.has(path));
  if (missing.length > 0) {
    throw new ValidationError(
      `These paths do not exist on the Skill: ${missing.join(", ")}. Existing paths: ${[...existing].join(", ") || "none"}. To add a new file, use \`skill(verb: "edit", ref, files)\`. Nothing was changed.`,
    );
  }
}

// ── Public service surface ────────────────────────────────────────────────────

/**
 * Create a Skill. Parses + validates the SKILL.md (t-3), mints a `skill-N`
 * docType='skill' document (title = SKILL.md name, first section = body) via
 * createDocDraft, stamps the `description` + `skill_capabilities` +
 * `skill_frontmatter` columns, and persists any auxiliary `files` into the `skill_files` manifest (text inline,
 * binary to the blob store). Every write flows through mutate() (std-8).
 */
export async function createSkill(
  memexId: string,
  input: CreateSkillInput,
  ctx: RequestCtx = {},
): Promise<Mutated<SkillView>> {
  // ac-9 — reject a non-SKILL.md PRIMARY file before we parse anything.
  assertSkillMdPrimary(input.filename);
  const { name, description, body, frontmatter } = parseAndValidate(input.skillMd);
  const capabilities = normalizeCapabilities(input.capabilities);

  // dec-14 / ac-36 — Skill names are unique within a Memex. Enforced HERE in the
  // service so REST, the React UI, and MCP all get the same guard (the check no
  // longer lives only in the MCP create branch). Case-insensitive against active
  // skills; a collision is a user-visible validation error, not a silent second row.
  const existing = await listSkills(memexId);
  const clash = existing.find((s) => s.name.toLowerCase() === name.toLowerCase());
  if (clash) {
    throw new ValidationError(
      `A skill named "${name}" already exists in this Memex (${clash.ref}). ` +
        `Pick a different name, or edit the existing skill.`,
    );
  }

  // 1. Mint the doc + first section (content = SKILL.md body). createDocDraft
  //    emits document/created through mutate().
  const doc = await createDocDraft(
    memexId,
    name,
    body,
    SKILL_DOC_TYPE,
    undefined,
    undefined,
    ctx.actorUserId,
    ctx,
  );

  // Steps 2-3 run AFTER the doc is committed (step 1), and each mutate() is its
  // own transaction — so a failure here (e.g. a binary blob upload to an
  // unprovisioned store) would orphan a half-created skill: the doc persists
  // while the caller sees a 500 (spec-300 issue-3, observed as skill-2). Wrap
  // them so a failure rolls the create back atomically before rethrowing the
  // real cause.
  try {
    // 2. Stamp the Skill-specific columns on the doc row (document/updated).
    const updated = await mutate(
      ctx,
      { memexId, docId: doc.id, entity: "document", action: "updated" },
      async () => {
        const [row] = await db
          .update(documents)
          .set({ description, skillCapabilities: capabilities, skillFrontmatter: frontmatter })
          .where(and(eq(documents.id, doc.id), eq(documents.memexId, memexId)))
          .returning();
        return row;
      },
    );

    // 3. Persist the auxiliary-file manifest (one skill_file/created event per row).
    let fileRows: SkillFile[] = [];
    const files = input.files ?? [];
    if (files.length > 0) {
      const values = await Promise.all(files.map((f) => buildFileRow(doc.id, f)));
      fileRows = await mutate(
        ctx,
        values.map(() => ({
          memexId,
          docId: doc.id,
          entity: "skill_file" as const,
          action: "created" as const,
        })),
        async () => db.insert(skillFiles).values(values).returning(),
      );
    }

    // createDocDraft doesn't return ns/mx slugs; resolve them so the returned view
    // carries the canonical ref exactly like getSkill does.
    const ref = await resolveSkillRef(memexId, updated.handle);
    const view: SkillView = {
      ref,
      handle: updated.handle,
      name: updated.title,
      description,
      capabilities,
      // From the RETURNING row, not the parsed map, so the create result is built
      // from exactly what getSkill later reads (spec-628).
      skillMd: reconstructSkillMd({
        name: updated.title,
        description,
        body,
        frontmatter: updated.skillFrontmatter ?? undefined,
      }),
      files: fileRows.map(toTocEntry),
      lastUpdatedAt: await lastEditAt(doc.id, updated.statusChangedAt),
    };
    // The doc-column update is a genuine mutate() witness; forward its brand to the
    // composite view (the ONE sanctioned brand transfer, mutate.ts forwardBrand).
    return forwardBrand(updated, view);
  } catch (err) {
    await rollbackPartialSkillCreate(memexId, doc.id, input.files ?? [], ctx);
    throw err;
  }
}

/** Compensating rollback for a createSkill that failed AFTER its doc was
 *  committed (spec-300 issue-3, ac-44). Removes any auxiliary blobs written for
 *  this doc, then hard-deletes the doc through mutate() so the unified bus stays
 *  consistent — step 1's document/created is balanced by a document/deleted, and
 *  FK ON DELETE CASCADE clears the skill_files manifest. Best-effort throughout:
 *  a cleanup failure must never mask the original error the caller is about to
 *  see rethrown. */
async function rollbackPartialSkillCreate(
  memexId: string,
  docId: string,
  files: readonly SkillFileInput[],
  ctx: RequestCtx,
): Promise<void> {
  // Blobs first. getStorageProvider() itself throws when storage is unconfigured
  // — a common cause of the very failure we're rolling back — in which case
  // nothing was uploaded, so skip silently.
  let provider: StorageProvider | null = null;
  try {
    provider = getStorageProvider();
  } catch {
    provider = null;
  }
  if (provider) {
    for (const f of files) {
      const path = f.path?.trim();
      if (isBinaryFile(f) && path) {
        try {
          await deleteSkillBlob(provider, skillBlobKey(docId, path));
        } catch {
          // best-effort — a stranded blob is far less bad than masking the cause
        }
      }
    }
  }
  try {
    await mutate(
      ctx,
      { memexId, docId, entity: "document", action: "deleted" },
      async () => {
        const [row] = await db
          .delete(documents)
          .where(and(eq(documents.id, docId), eq(documents.memexId, memexId)))
          .returning();
        return row;
      },
    );
  } catch {
    // best-effort — if even the compensating delete fails, still rethrow the
    // original cause; an orphan is a lesser evil than swallowing the real error.
  }
}

/** Resolve `<namespace>/<memex>/skills/<handle>` from a memexId + handle. */
async function resolveSkillRef(memexId: string, handle: string): Promise<string> {
  const [row] = await db
    .select({ namespaceSlug: namespaces.slug, memexSlug: memexes.slug })
    .from(memexes)
    .innerJoin(namespaces, eq(memexes.namespaceId, namespaces.id))
    .where(eq(memexes.id, memexId))
    .limit(1);
  return row ? `${row.namespaceSlug}/${row.memexSlug}/skills/${handle}` : handle;
}

/**
 * Edit a Skill's SKILL.md (name/description/body), capability flags, and/or its
 * auxiliary-file manifest (add / replace / remove, spec-300 issue-7). Title,
 * `description`, the first section body, and `skill_capabilities` are updated in one
 * document/updated mutation (only when a doc-column actually changes — a files-only
 * edit issues no empty UPDATE); file operations each flow through mutate() as
 * `skill_file` events (std-8).
 */
export async function editSkill(
  memexId: string,
  ref: string,
  input: EditSkillInput,
  ctx: RequestCtx = {},
): Promise<Mutated<SkillView>> {
  const doc = await loadActiveSkillDoc(memexId, ref);

  const parsed = input.skillMd !== undefined ? parseAndValidate(input.skillMd) : null;
  const capabilities =
    input.capabilities !== undefined ? normalizeCapabilities(input.capabilities) : null;
  const addFiles = input.files ?? [];
  const removeFiles = input.removeFiles ?? [];

  if (!parsed && !capabilities && addFiles.length === 0 && removeFiles.length === 0) {
    throw new ValidationError(
      "editSkill requires at least one of: skillMd, capabilities, files, removeFiles.",
    );
  }

  // Validate add-file paths BEFORE any write, so a bad file op never half-applies the
  // edit (the manifest and blobs stay untouched on a validation failure).
  for (const f of addFiles) {
    if (!f.path?.trim()) {
      throw new ValidationError("Each skill file requires a non-empty path");
    }
  }
  await assertFilePathRule(doc.id, addFiles, removeFiles, input.filePaths ?? "add-or-replace");

  // Doc-column change — only issued when there IS one (avoids an empty UPDATE on a
  // files-only edit).
  let docWitness: Mutated<Doc> | null = null;
  if (parsed || capabilities) {
    docWitness = await mutate(
      ctx,
      { memexId, docId: doc.id, entity: "document", action: "updated" },
      async () => {
        const [row] = await db
          .update(documents)
          .set({
            // A new SKILL.md replaces the optional frontmatter wholesale (NULL when it
            // has none); an edit without one leaves it untouched (spec-628 dec-2).
            ...(parsed
              ? {
                  title: parsed.name,
                  description: parsed.description,
                  skillFrontmatter: parsed.frontmatter,
                }
              : {}),
            ...(capabilities ? { skillCapabilities: capabilities } : {}),
          })
          .where(and(eq(documents.id, doc.id), eq(documents.memexId, memexId)))
          .returning();
        return row;
      },
    );

    // When the SKILL.md changed, rewrite the first section body in the same logical
    // edit (section/updated) so the reconstructed SKILL.md stays verbatim.
    if (parsed) {
      const sectionId = await firstSectionId(doc.id);
      if (sectionId) {
        await mutate(
          ctx,
          { memexId, docId: doc.id, entity: "section", action: "updated" },
          async () => {
            const [row] = await db
              .update(docSections)
              .set({
                content: parsed.body,
                updatedAt: new Date(),
                ...(await resolveActorColumns(ctx)),
              })
              .where(eq(docSections.id, sectionId))
              .returning();
            return row;
          },
        );
      }
    }
  }

  // Auxiliary-file add/replace/remove (spec-300 issue-7).
  const fileWitness = await applySkillFileOps(
    memexId,
    doc.id,
    addFiles,
    removeFiles,
    ctx,
    input.filePaths,
  );

  // The read fields come from the updated doc row when a doc-column changed, else from
  // the already-loaded doc (which carries handle/title/description/caps + ns/mx slugs).
  const src = docWitness ?? doc;
  const body = parsed ? parsed.body : await firstSectionBody(doc.id);
  const description = src.description ?? "";
  const caps = src.skillCapabilities ?? DEFAULT_SKILL_CAPABILITIES;
  const view: SkillView = {
    ref: buildSkillRef({ ...doc, handle: src.handle }),
    handle: src.handle,
    name: src.title,
    description,
    capabilities: caps,
    skillMd: reconstructSkillMd({
      name: src.title,
      description,
      body,
      frontmatter: src.skillFrontmatter ?? undefined,
    }),
    files: await listTocFor(doc.id),
    lastUpdatedAt: await lastEditAt(doc.id, src.statusChangedAt),
  };
  // Forward whichever mutation witnessed the edit (doc-column change wins; else the
  // last file op). One is guaranteed non-null by the guard above.
  return forwardBrand((docWitness ?? fileWitness)!, view);
}

/**
 * Soft-delete a Skill by stamping `archived_at` (consistent with documents).
 * Idempotent: an already-archived Skill succeeds without a second write. Emits
 * document/updated (std-8).
 */
export async function archiveSkill(
  memexId: string,
  ref: string,
  ctx: RequestCtx = {},
): Promise<Mutated<Doc>> {
  const doc = await loadActiveSkillDoc(memexId, ref);
  return mutate(
    ctx,
    { memexId, docId: doc.id, entity: "document", action: "updated" },
    async () => {
      const [row] = await db
        .update(documents)
        .set({ archivedAt: new Date() })
        .where(and(eq(documents.id, doc.id), eq(documents.memexId, memexId)))
        .returning();
      return row;
    },
  );
}

/** Alias — DELETE and archive are the same soft-delete for Skills. */
export const deleteSkill = archiveSkill;

/**
 * Restore (un-archive) a soft-deleted Skill by clearing `archived_at` (ac-10).
 * Archiving is non-destructive: the doc, its section body, capability flags, and
 * `skill_files` manifest were preserved, so a restore simply re-surfaces the Skill
 * in `listSkills`, `getSkill`, and the agent skill catalogue. Loads with
 * `includeArchived` (the one caller allowed to see an archived skill); a
 * cross-Memex / non-skill / unknown ref still 404s (std-7). Idempotent: restoring
 * an already-active Skill succeeds without a second write. Emits document/updated
 * (std-8).
 */
export async function restoreSkill(
  memexId: string,
  ref: string,
  ctx: RequestCtx = {},
): Promise<Mutated<Doc>> {
  const doc = await loadActiveSkillDoc(memexId, ref, { includeArchived: true });
  return mutate(
    ctx,
    { memexId, docId: doc.id, entity: "document", action: "updated" },
    async () => {
      const [row] = await db
        .update(documents)
        .set({ archivedAt: null })
        .where(and(eq(documents.id, doc.id), eq(documents.memexId, memexId)))
        .returning();
      return row;
    },
  );
}

/** Load the TOC (path/purpose/type/size) for a Skill's manifest, sorted by path. */
async function listTocFor(skillDocId: string): Promise<SkillFileTocEntry[]> {
  const rows = await db
    .select()
    .from(skillFiles)
    .where(eq(skillFiles.skillDocId, skillDocId))
    .orderBy(asc(skillFiles.path));
  return rows.map(toTocEntry);
}

/** Options for a Skill body read — carries the metering context (dec-21). */
export interface GetSkillOptions {
  /** The Spec ref this read serves, threaded onto the usage event (the inverse
   *  view's key). Omitted when the caller has no working Spec. */
  readonly workingSpecRef?: string;
}

/**
 * Read one Skill: the verbatim SKILL.md (reconstructed from stored fields, t-3)
 * plus a file TABLE-OF-CONTENTS (path + purpose + content_type + size) — NEVER
 * inline file contents (ac-15). Cross-Memex / archived / non-skill → 404 (std-7).
 *
 * A BODY fetch is the intent-to-use signal (dec-21): on success it emits exactly
 * ONE `skill.used` usage event carrying the skill, the working-Spec ref, the actor,
 * the channel, and the time. `list_skills` emits nothing — an appearance is not a
 * use. The emit is advisory (recordSkillUse swallows its own failures) so metering
 * never breaks a read.
 */
export async function getSkill(
  memexId: string,
  ref: string,
  ctx: RequestCtx = {},
  opts: GetSkillOptions = {},
): Promise<SkillView> {
  const doc = await loadActiveSkillDoc(memexId, ref);
  const body = await firstSectionBody(doc.id);
  const description = doc.description ?? "";
  const capabilities = doc.skillCapabilities ?? DEFAULT_SKILL_CAPABILITIES;
  const view: SkillView = {
    ref: buildSkillRef(doc),
    handle: doc.handle,
    name: doc.title,
    description,
    capabilities,
    skillMd: reconstructSkillMd({
      name: doc.title,
      description,
      body,
      frontmatter: doc.skillFrontmatter ?? undefined,
    }),
    files: await listTocFor(doc.id),
    lastUpdatedAt: await lastEditAt(doc.id, doc.statusChangedAt),
  };

  // dec-21 — one usage event per body fetch (skill, working-Spec ref, actor,
  // channel, time). Advisory; awaited so callers/tests observe the recorded row.
  await recordSkillUse({
    memexId,
    skillDocId: doc.id,
    skillHandle: doc.handle,
    skillRef: view.ref,
    ...(opts.workingSpecRef !== undefined ? { workingSpecRef: opts.workingSpecRef } : {}),
    ctx,
  });

  return view;
}

/**
 * Mint byte access for ONE Skill auxiliary file, AFTER the caller has verified
 * Memex access. Bucket files return a short-TTL signed read URL (t-2, ac-16);
 * inline text files return the text directly. Unknown path / cross-Memex → 404.
 */
export async function getSkillFile(
  memexId: string,
  ref: string,
  path: string,
): Promise<SkillFileAccess> {
  const doc = await loadActiveSkillDoc(memexId, ref);
  const [file] = await db
    .select()
    .from(skillFiles)
    .where(and(eq(skillFiles.skillDocId, doc.id), eq(skillFiles.path, path)))
    .limit(1);
  if (!file) {
    throw new NotFoundError(`Skill file ${path} not found`);
  }
  if (file.storageKind === "inline") {
    return { kind: "inline", contentType: file.contentType, text: file.textContent ?? "" };
  }
  if (!file.blobUri) {
    throw new NotFoundError(`Skill file ${path} not found`);
  }
  const url = await getStorageProvider().getSignedReadUrl(file.blobUri);
  return { kind: "bucket", contentType: file.contentType, url };
}

/**
 * List a Memex's ACTIVE Skills, alphabetical by name, returning metadata only
 * (`name`, `description`, `capabilities`, `ref`) — no body, no allowed-tools.
 */
export async function listSkills(memexId: string): Promise<SkillListItem[]> {
  // Per-doc meaningful last-edit = max section updatedAt, joined in so a card can
  // show "last-updated" without an N+1 (spec-300 t-5).
  const lastEdit = db
    .select({
      docId: docSections.docId,
      lastUpdatedAt: sql<Date>`max(${docSections.updatedAt})`.as("last_updated_at"),
    })
    .from(docSections)
    .groupBy(docSections.docId)
    .as("last_edit");

  const rows = await db
    .select({
      handle: documents.handle,
      title: documents.title,
      description: documents.description,
      skillCapabilities: documents.skillCapabilities,
      namespaceSlug: namespaces.slug,
      memexSlug: memexes.slug,
      statusChangedAt: documents.statusChangedAt,
      lastUpdatedAt: lastEdit.lastUpdatedAt,
    })
    .from(documents)
    .innerJoin(memexes, eq(documents.memexId, memexes.id))
    .innerJoin(namespaces, eq(memexes.namespaceId, namespaces.id))
    .leftJoin(lastEdit, eq(lastEdit.docId, documents.id))
    .where(
      and(
        eq(documents.memexId, memexId),
        eq(documents.docType, SKILL_DOC_TYPE),
        isNull(documents.archivedAt),
      ),
    )
    .orderBy(asc(documents.title));
  return rows.map((r) => ({
    ref: `${r.namespaceSlug}/${r.memexSlug}/skills/${r.handle}`,
    handle: r.handle,
    name: r.title,
    description: r.description ?? "",
    capabilities: r.skillCapabilities ?? DEFAULT_SKILL_CAPABILITIES,
    lastUpdatedAt: r.lastUpdatedAt ?? r.statusChangedAt,
  }));
}

/**
 * List ACTIVE skills across several Memexes at once — the cross-Memex union
 * behind `list_skills({ all_memexes: true })` (spec-300 dec-25). The caller (the
 * ctx layer) has already resolved + AUTHORIZED the set of visible Memexes (std-4);
 * this only fetches skills for exactly those, grouped one bucket per Memex in the
 * given order.
 *
 * RLS (std-36): the restricted runtime role sees a tenant table's rows only when
 * `app.memex_id` matches — there is no single tenant that spans several Memexes, so
 * each Memex is queried under its OWN `runWithMemexId` scope rather than one union
 * query. Sequential (not Promise.all) to stay well inside the small connection pool.
 */
export async function listSkillsForMemexes(
  memexes: readonly AccessibleMemex[],
): Promise<MemexSkillGroup[]> {
  const groups: MemexSkillGroup[] = [];
  for (const m of memexes) {
    const skills = await runWithMemexId(m.memexId, () => listSkills(m.memexId));
    groups.push({
      memexId: m.memexId,
      memexRef: m.ref,
      memexName: m.memexName,
      skills,
    });
  }
  return groups;
}

// ── Skill packages: the read path behind the MCP Skills extension (spec-663) ──
//
// A host speaking the Skills extension (SEP-2640) lists a server's skills with a
// byte-exact file manifest (path, size, sha256), then reads each file it needs.
// These reads are deliberately METERING-FREE: under SEP-2640 a host fetching a
// skill is not the agent using it, so `skill.used` (dec-21) stays the signal of
// the `get_skill` tool alone (spec-663 dec-2).
//
// Tenancy: every function here reads ONE Memex and expects to run inside that
// Memex's `runWithMemexId` scope (std-36); the caller has already decided the
// caller may read it (std-4). Unknown, archived and non-skill all surface as
// NotFoundError (std-7).

/** One file of a Skill package as published in the extension's manifest. */
export interface SkillPackageFile {
  /** Path relative to the skill root, e.g. a `references/` file. */
  readonly path: string;
  readonly contentType: string;
  /** Byte length of the stored bytes. */
  readonly size: number;
  /** sha256 hex of the stored bytes (`skill_files.checksum`). */
  readonly checksum: string;
}

/** A whole Skill as the extension publishes it: SKILL.md bytes + auxiliary manifest. */
export interface SkillPackage {
  /** Canonical std-10 ref, `<ns>/<mx>/skills/<skill-N>`. */
  readonly ref: string;
  readonly handle: string;
  readonly name: string;
  readonly description: string;
  /** SKILL.md frontmatter as reconstructed: name, description, then passthrough keys. */
  readonly frontmatter: Readonly<Record<string, unknown>>;
  /** SKILL.md exactly as served (reconstructSkillMd, t-3 of spec-300). */
  readonly skillMd: string;
  readonly files: readonly SkillPackageFile[];
}

function toPackage(
  doc: { handle: string; title: string; description: string | null; skillFrontmatter: Record<string, unknown> | null; namespaceSlug: string; memexSlug: string },
  body: string,
  files: readonly SkillPackageFile[],
): SkillPackage {
  const description = doc.description ?? "";
  const passthrough = Object.fromEntries(
    Object.entries(doc.skillFrontmatter ?? {}).filter(
      ([k, v]) => k !== "name" && k !== "description" && v !== undefined,
    ),
  );
  return {
    ref: buildSkillRef(doc),
    handle: doc.handle,
    name: doc.title,
    description,
    frontmatter: { name: doc.title, description, ...passthrough },
    skillMd: reconstructSkillMd({
      name: doc.title,
      description,
      body,
      frontmatter: doc.skillFrontmatter ?? undefined,
    }),
    files,
  };
}

const toPackageFile = (f: SkillFile): SkillPackageFile => ({
  path: f.path,
  contentType: f.contentType,
  size: f.size,
  checksum: f.checksum,
});

/**
 * Every ACTIVE Skill of one Memex as a package, in three queries regardless of
 * how many Skills it holds (std-39): the skill documents, their first sections,
 * and their file manifests.
 */
export async function listSkillPackages(memexId: string): Promise<SkillPackage[]> {
  const docs = await db
    .select({ doc: documents, namespaceSlug: namespaces.slug, memexSlug: memexes.slug })
    .from(documents)
    .innerJoin(memexes, eq(documents.memexId, memexes.id))
    .innerJoin(namespaces, eq(memexes.namespaceId, namespaces.id))
    .where(
      and(
        eq(documents.memexId, memexId),
        eq(documents.docType, SKILL_DOC_TYPE),
        isNull(documents.archivedAt),
      ),
    )
    .orderBy(asc(documents.title), asc(documents.handle));
  if (docs.length === 0) return [];
  const ids = docs.map((d) => d.doc.id);

  // First (lowest-seq) section per doc — the Skill body.
  const sections = await db
    .selectDistinctOn([docSections.docId], { docId: docSections.docId, content: docSections.content })
    .from(docSections)
    .where(inArray(docSections.docId, ids))
    .orderBy(docSections.docId, asc(docSections.seq));
  const bodyByDoc = new Map(sections.map((s) => [s.docId, s.content ?? ""]));

  const fileRows = await db
    .select()
    .from(skillFiles)
    .where(inArray(skillFiles.skillDocId, ids))
    .orderBy(asc(skillFiles.path));
  const filesByDoc = new Map<string, SkillPackageFile[]>();
  for (const f of fileRows) {
    const list = filesByDoc.get(f.skillDocId) ?? [];
    list.push(toPackageFile(f));
    filesByDoc.set(f.skillDocId, list);
  }

  return docs.map(({ doc, namespaceSlug, memexSlug }) =>
    toPackage({ ...doc, namespaceSlug, memexSlug }, bodyByDoc.get(doc.id) ?? "", filesByDoc.get(doc.id) ?? []),
  );
}

/** One ACTIVE Skill of one Memex as a package, by `skill-N` handle. */
export async function getSkillPackage(memexId: string, handle: string): Promise<SkillPackage> {
  const doc = await loadActiveSkillDoc(memexId, handle);
  const files = await db
    .select()
    .from(skillFiles)
    .where(eq(skillFiles.skillDocId, doc.id))
    .orderBy(asc(skillFiles.path));
  return toPackage(doc, await firstSectionBody(doc.id), files.map(toPackageFile));
}

/**
 * The stored bytes of one auxiliary file, plus the size and checksum the
 * manifest published for it. Inline text is UTF-8 encoded; bucket files are
 * read server-side. The caller verifies bytes against size/checksum before
 * serving (spec-663 dec-3) — this function does not paper over a mismatch.
 */
export async function readSkillFileBytes(
  memexId: string,
  handle: string,
  path: string,
): Promise<{ bytes: Uint8Array } & SkillPackageFile> {
  const doc = await loadActiveSkillDoc(memexId, handle);
  const [file] = await db
    .select()
    .from(skillFiles)
    .where(and(eq(skillFiles.skillDocId, doc.id), eq(skillFiles.path, path)))
    .limit(1);
  if (!file) throw new NotFoundError(`Skill file ${path} not found`);
  if (file.storageKind === "inline") {
    return { ...toPackageFile(file), bytes: new TextEncoder().encode(file.textContent ?? "") };
  }
  if (!file.blobUri) throw new NotFoundError(`Skill file ${path} not found`);
  return { ...toPackageFile(file), bytes: await getSkillBlob(getStorageProvider(), file.blobUri) };
}
