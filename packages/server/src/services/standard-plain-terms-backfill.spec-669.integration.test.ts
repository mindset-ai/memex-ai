// spec-669 ac-8: the backfill leaves every existing Standard with a short name and a
// plain-language sentence, reaches the model only through the metering wrapper, and
// never replaces a value already set.
//
// DB-backed: "does not overwrite" is a claim about a conditional UPDATE, which only a
// real Postgres can show. The model is a stub handed out by the wrapper's own factory.

import { describe, it, expect, afterAll, beforeEach, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { eq, inArray } from "drizzle-orm";

const { parse, getAnthropicClient } = vi.hoisted(() => {
  const parse = vi.fn();
  return { parse, getAnthropicClient: vi.fn(() => ({ messages: { parse } })) };
});
vi.mock("../agent/anthropic-client.js", () => ({ getAnthropicClient }));

import { db } from "../db/connection.js";
import { documents } from "../db/schema.js";
import { makeTestMemex } from "./test-helpers.js";
import { archiveDoc } from "./documents.js";
import { createStandard, setStandardPlainTerms } from "./standards.js";
import { backfillStandardPlainTerms } from "./standard-plain-terms-backfill.js";

const AC8 = "mindset-prod/memex-building-itself/specs/spec-669/acs/ac-8";
const docs: string[] = [];

afterAll(async () => {
  if (docs.length) await db.delete(documents).where(inArray(documents.id, docs)).catch(() => {});
});

beforeEach(() => {
  vi.clearAllMocks();
  parse.mockImplementation(async (args: { messages: Array<{ content: string }> }) => {
    const title = /^Title: (.*)$/m.exec(args.messages[0].content)?.[1] ?? "";
    return { parsed_output: { shortName: `Name of ${title}`, plainSummary: `What ${title} asks.` } };
  });
});

async function seed(memexId: string, title: string) {
  const standard = await createStandard(memexId, {
    title,
    sections: [{ sectionType: "rule", content: `The rule of ${title}.` }],
  });
  docs.push(standard.id);
  return standard.id;
}

const read = async (id: string) => {
  const [row] = await db
    .select({ shortName: documents.shortName, plainSummary: documents.plainSummary })
    .from(documents)
    .where(eq(documents.id, id));
  return row;
};

describe("spec-669 ac-8: backfilling short names and plain sentences", () => {
  it("leaves every Standard with both, through the metering wrapper, one call per Standard", async () => {
    tagAc(AC8);
    const memexId = await makeTestMemex("s669bf");
    const a = await seed(memexId, "Alpha");
    const b = await seed(memexId, "Beta");

    const result = await backfillStandardPlainTerms(memexId);

    expect(result).toEqual({ standards: 2, missing: 2, written: 2, skipped: 0 });
    expect(await read(a)).toEqual({ shortName: "Name of Alpha", plainSummary: "What Alpha asks." });
    expect(await read(b)).toEqual({ shortName: "Name of Beta", plainSummary: "What Beta asks." });
    // The only way to the model is the wrapper's client.
    expect(getAnthropicClient).toHaveBeenCalled();
    expect(parse).toHaveBeenCalledTimes(2);
    // The Standard's own text is what the model is given.
    expect(parse.mock.calls[0][0].messages[0].content).toContain("The rule of Alpha.");
  });

  it("does not replace a value already set, and fills only what is missing", async () => {
    tagAc(AC8);
    const memexId = await makeTestMemex("s669bf");
    const both = await seed(memexId, "Has both");
    const nameOnly = await seed(memexId, "Has a name");
    await setStandardPlainTerms(memexId, both, { shortName: "A person's name", plainSummary: "A person's sentence." });
    await setStandardPlainTerms(memexId, nameOnly, { shortName: "Kept name" });

    const result = await backfillStandardPlainTerms(memexId);

    expect(result).toEqual({ standards: 2, missing: 1, written: 1, skipped: 0 });
    expect(await read(both)).toEqual({ shortName: "A person's name", plainSummary: "A person's sentence." });
    expect(await read(nameOnly)).toEqual({ shortName: "Kept name", plainSummary: "What Has a name asks." });
    // A Standard with both costs no model call.
    expect(parse).toHaveBeenCalledTimes(1);
  });

  it("keeps a value a person saves while the model is answering", async () => {
    tagAc(AC8);
    const memexId = await makeTestMemex("s669bf");
    const id = await seed(memexId, "Raced");
    parse.mockImplementationOnce(async () => {
      await setStandardPlainTerms(memexId, id, { shortName: "Saved meanwhile" });
      return { parsed_output: { shortName: "From the model", plainSummary: "The model's sentence." } };
    });

    await backfillStandardPlainTerms(memexId);

    expect(await read(id)).toEqual({ shortName: "Saved meanwhile", plainSummary: "The model's sentence." });
  });

  it("running it again makes no model call and changes nothing", async () => {
    tagAc(AC8);
    const memexId = await makeTestMemex("s669bf");
    const id = await seed(memexId, "Twice");
    await backfillStandardPlainTerms(memexId);
    const first = await read(id);
    vi.clearAllMocks();

    const again = await backfillStandardPlainTerms(memexId);

    expect(again).toEqual({ standards: 1, missing: 0, written: 0, skipped: 0 });
    expect(parse).not.toHaveBeenCalled();
    expect(getAnthropicClient).not.toHaveBeenCalled();
    expect(await read(id)).toEqual(first);
  });

  it("skips a Standard whose wording comes back too long or missing, reports it, and carries on", async () => {
    tagAc(AC8);
    const memexId = await makeTestMemex("s669bf");
    const tooLong = await seed(memexId, "Too long");
    const none = await seed(memexId, "No output");
    const fine = await seed(memexId, "Fine");
    parse
      .mockResolvedValueOnce({ parsed_output: { shortName: "x".repeat(61), plainSummary: "Short enough." } })
      .mockResolvedValueOnce({ parsed_output: null });
    const errors: string[] = [];

    const result = await backfillStandardPlainTerms(memexId, { onStandardError: (handle) => errors.push(handle) });

    expect(result).toMatchObject({ missing: 3, written: 1, skipped: 2 });
    expect(errors).toHaveLength(2);
    // Nothing is written for a skipped Standard, not even the half that was fine.
    expect(await read(tooLong)).toEqual({ shortName: null, plainSummary: null });
    expect(await read(none)).toEqual({ shortName: null, plainSummary: null });
    expect(await read(fine)).toEqual({ shortName: "Name of Fine", plainSummary: "What Fine asks." });
  });

  it("leaves an archived Standard and another Memex's Standards alone", async () => {
    tagAc(AC8);
    const memexId = await makeTestMemex("s669bf");
    const otherMemex = await makeTestMemex("s669bf");
    const archived = await seed(memexId, "Archived");
    const foreign = await seed(otherMemex, "Foreign");
    await archiveDoc(memexId, archived, {});

    const result = await backfillStandardPlainTerms(memexId);

    expect(result).toEqual({ standards: 0, missing: 0, written: 0, skipped: 0 });
    expect(await read(archived)).toEqual({ shortName: null, plainSummary: null });
    expect(await read(foreign)).toEqual({ shortName: null, plainSummary: null });
  });
});
