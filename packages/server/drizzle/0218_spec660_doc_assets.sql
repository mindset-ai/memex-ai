-- spec-660 t-1 (dec-1, dec-6; ac-8, ac-9, ac-10, ac-17) — assets on a document.
--
-- One new table, doc_assets: the links, diagrams and stored images connected to a
-- document that are not its prose. Keyed by document (dec-6), so any document type can
-- carry assets; the page shows them on Specs first. Handle `asset-N` is a per-document
-- seq, independent of every other handle space (UNIQUE (doc_id, seq)).
--
--   kind     link | diagram | image (inferred by the service, never named by the caller)
--   status   pending (an image whose upload has not been seen) | ready | missing (an
--            upload that never arrived within a day) | removed (a soft detach; attaching
--            the same ref restores it)
--   url           link only — https, never fetched server-side (no SSRF)
--   text_content  diagram only — Mermaid / SVG source, capped at 64 KB by the service
--   blob_key      image only — a StorageProvider key; bytes NEVER live in Postgres
--   section_id    optional: the section the asset belongs to (ON DELETE SET NULL)
--
-- ── STD-39, LOCK PROFILE ──
--   A CREATE TABLE plus its indexes. The FKs take SHARE ROW EXCLUSIVE on documents,
--   doc_sections, memexes and users for the milliseconds the file runs: writes to those
--   tables wait, reads never do. lock_timeout bounds the wait; on a timeout the file
--   rolls back whole and the next deploy retries it. No existing table is altered.
--
-- ── WRITE-PATH COST AND GROWTH (std-39) ──
--   Every row is a deliberate act by an agent or a person: a handful per Spec. Rows are
--   kept (removed is soft). Reads are one indexed query per document on
--   (doc_id, seq) via the UNIQUE index, which also serves the documents ON DELETE CASCADE.
--   A plain index on section_id serves the doc_sections ON DELETE SET NULL.
--
-- ── RLS (std-36) ──
--   ENABLE, never FORCE, with the `<table>_memex_isolation` policy (the nullif guard
--   makes an unset tenant a deny), GRANTs to memex_app, and listed in RLS_TENANT_TABLES
--   (db/rls-tables.ts), which the pg-policy parity test checks.
--
-- Revert: drizzle/reverts/0218_spec660_doc_assets.revert.sql

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "doc_assets" (
  "id"            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "memex_id"      uuid NOT NULL,
  "doc_id"        uuid NOT NULL,
  "seq"           integer NOT NULL,
  "kind"          text NOT NULL,
  "status"        text NOT NULL,
  "title"         text NOT NULL,
  "purpose"       text,
  "section_id"    uuid,
  "url"           text,
  "text_content"  text,
  "blob_key"      text,
  "content_type"  text,
  "size"          integer,
  "checksum"      text,
  "at"            timestamptz NOT NULL DEFAULT now(),
  "updated_at"    timestamptz NOT NULL DEFAULT now(),
  "actor_user_id" uuid,
  "actor_name"    text,
  "channel"       text NOT NULL,
  CONSTRAINT "doc_assets_memex_id_memexes_id_fk"
    FOREIGN KEY ("memex_id") REFERENCES "memexes"("id") ON DELETE CASCADE,
  CONSTRAINT "doc_assets_doc_id_documents_id_fk"
    FOREIGN KEY ("doc_id") REFERENCES "documents"("id") ON DELETE CASCADE,
  CONSTRAINT "doc_assets_section_id_doc_sections_id_fk"
    FOREIGN KEY ("section_id") REFERENCES "doc_sections"("id") ON DELETE SET NULL,
  CONSTRAINT "doc_assets_actor_user_id_users_id_fk"
    FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL,
  CONSTRAINT "doc_assets_doc_id_seq_unique" UNIQUE ("doc_id", "seq"),
  CONSTRAINT "doc_assets_kind_valid" CHECK ("kind" IN ('link', 'diagram', 'image')),
  CONSTRAINT "doc_assets_status_valid"
    CHECK ("status" IN ('pending', 'ready', 'missing', 'removed')),
  CONSTRAINT "doc_assets_title_valid"
    CHECK (length(btrim("title")) > 0 AND char_length("title") <= 200),
  CONSTRAINT "doc_assets_source_matches_kind" CHECK (
    ("kind" = 'link' AND "url" IS NOT NULL AND "text_content" IS NULL AND "blob_key" IS NULL)
    OR ("kind" = 'diagram' AND "text_content" IS NOT NULL AND "url" IS NULL AND "blob_key" IS NULL)
    OR ("kind" = 'image' AND "blob_key" IS NOT NULL AND "url" IS NULL AND "text_content" IS NULL)
  ),
  CONSTRAINT "doc_assets_channel_valid"
    CHECK ("channel" IN ('rest_ui', 'mcp', 'in_app_agent', 'server'))
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "doc_assets_section_id_idx" ON "doc_assets" ("section_id");
--> statement-breakpoint

-- std-36: ENABLE, never FORCE.
ALTER TABLE "doc_assets" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint

DROP POLICY IF EXISTS "doc_assets_memex_isolation" ON "doc_assets";
--> statement-breakpoint
CREATE POLICY "doc_assets_memex_isolation" ON "doc_assets"
  USING (
    nullif(current_setting('app.memex_id', true), '') IS NOT NULL
    AND "memex_id" = current_setting('app.memex_id', true)::uuid
  )
  WITH CHECK (
    nullif(current_setting('app.memex_id', true), '') IS NOT NULL
    AND "memex_id" = current_setting('app.memex_id', true)::uuid
  );
--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON "doc_assets" TO memex_app;
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
