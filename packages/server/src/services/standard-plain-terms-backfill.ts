// spec-669 (dec-1): the catch-up for Standards written before their author supplied a
// short name and a plain-language sentence.
//
// For every Standard in one Memex that is missing either, it asks the model for both
// and writes only what is missing. A value already there is never replaced: the write
// is conditional in the database (`keepExisting`), so that holds even against a person
// saving their own words while the backfill runs. Running it again touches nothing
// that already has both.
//
// This is an operator-run engine, not a request path: `scripts/backfill-standard-
// plain-terms.ts` is its only caller. Model access goes through getAnthropicClient()
// (std-30). The prompt lives in the Scaffold home (std-15).

import { z } from "zod";
import { and, asc, eq, isNull, or } from "drizzle-orm";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { STANDARD_PLAIN_TERMS_PROMPT } from "@memex/shared";
import { db } from "../db/connection.js";
import { documents, docSections } from "../db/schema.js";
import { getAnthropicClient } from "../agent/anthropic-client.js";
import { PLAIN_SUMMARY_MAX, SHORT_NAME_MAX, setStandardPlainTerms } from "./standards.js";

// The same model the other prose-writing server calls use (What's New, skill drafts).
const MODEL = "claude-sonnet-4-5-20250929";

// A Standard is sent whole up to this many characters. The name and the sentence come
// from the rule and its scope, which open a Standard; a very long one loses only its tail.
const STANDARD_TEXT_MAX = 16_000;

const PlainTermsSchema = z.object({ shortName: z.string(), plainSummary: z.string() });
type PlainTerms = z.infer<typeof PlainTermsSchema>;

/** The slice of the Anthropic client this uses, so a test can pass a stub. */
export interface PlainTermsModel {
  messages: {
    // `any`: the SDK's parse() argument type is not exported in a usable form.
    parse: (args: any) => Promise<{ parsed_output: PlainTerms | null }>;
  };
}

export interface BackfillPlainTermsOptions {
  /** Injected for tests; defaults to the metered client. */
  client?: PlainTermsModel;
  /** Called after each Standard, written or skipped. */
  onProgress?: (done: number, total: number) => void;
  /** A Standard that could not be written is skipped and reported here; the run goes on. */
  onStandardError?: (handle: string, err: unknown) => void;
}

export interface BackfillPlainTermsResult {
  /** Standards in the Memex, archived ones excluded. */
  standards: number;
  /** Standards that were missing a short name, a sentence, or both. */
  missing: number;
  written: number;
  skipped: number;
}

export async function backfillStandardPlainTerms(
  memexId: string,
  opts: BackfillPlainTermsOptions = {},
): Promise<BackfillPlainTermsResult> {
  const live = and(eq(documents.memexId, memexId), eq(documents.docType, "standard"), isNull(documents.archivedAt));
  const all = await db.select({ id: documents.id }).from(documents).where(live);
  const todo = await db
    .select({
      id: documents.id,
      handle: documents.handle,
      title: documents.title,
      shortName: documents.shortName,
      plainSummary: documents.plainSummary,
    })
    .from(documents)
    .where(and(live, or(isNull(documents.shortName), isNull(documents.plainSummary))))
    .orderBy(asc(documents.createdAt));

  const result: BackfillPlainTermsResult = { standards: all.length, missing: todo.length, written: 0, skipped: 0 };
  if (todo.length === 0) return result;

  // Resolved only when there is work, so a Memex with nothing missing needs no key.
  const client = opts.client ?? (getAnthropicClient() as unknown as PlainTermsModel);

  let done = 0;
  for (const standard of todo) {
    try {
      const sections = await db
        .select({ title: docSections.title, sectionType: docSections.sectionType, content: docSections.content })
        .from(docSections)
        .where(eq(docSections.docId, standard.id))
        .orderBy(asc(docSections.seq));
      const text = sections
        .map((s) => `## ${s.title ?? s.sectionType}\n\n${s.content}`)
        .join("\n\n")
        .slice(0, STANDARD_TEXT_MAX);

      const message = await client.messages.parse({
        model: MODEL,
        max_tokens: 400,
        system: STANDARD_PLAIN_TERMS_PROMPT,
        output_config: { format: zodOutputFormat(PlainTermsSchema) },
        messages: [{ role: "user", content: `Title: ${standard.title}\n\n${text}` }],
      });
      const terms = message.parsed_output;
      if (!terms) throw new Error("the model returned no structured output");

      // Only the missing field is sent, and `keepExisting` guards it again in the
      // database. A value over the limit is refused by the write, not trimmed: a
      // sentence cut mid-word is worse than none, and a re-run tries again.
      const shortName = standard.shortName === null ? oneLine(terms.shortName) : undefined;
      const plainSummary = standard.plainSummary === null ? oneLine(terms.plainSummary) : undefined;
      if (shortName === "" || plainSummary === "") throw new Error("the model returned an empty value");
      if ((shortName?.length ?? 0) > SHORT_NAME_MAX || (plainSummary?.length ?? 0) > PLAIN_SUMMARY_MAX) {
        throw new Error("the model's wording is over the length limit");
      }
      await setStandardPlainTerms(memexId, standard.id, { shortName, plainSummary, keepExisting: true }, { channel: "server" });
      result.written += 1;
    } catch (err) {
      result.skipped += 1;
      opts.onStandardError?.(standard.handle, err);
    }
    done += 1;
    opts.onProgress?.(done, todo.length);
  }
  return result;
}

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();
