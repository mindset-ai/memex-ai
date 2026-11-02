// spec-418 t-4 — tag-catalogue curation tools (create / rename / delete).
// spec-511 t-11 — folded into one verb tool, `tag` (create | rename), plus
// `tag_delete`: the hard delete keeps a tool of its own so its destructiveHint
// stays truthful [per std-54 cl-3]. The retired names create_tag / rename_tag /
// delete_tag dispatch here as aliases on MCP (@memex/shared retired-tool-names).
//
// These are THIN wrappers over the SAME services/tags.ts curation functions the
// REST routes (t-3) call (ac-21): createTag / renameTag / deleteTag. The handlers
// resolve the workspace via ctx, parse the tag identity from a `scope::value`/flat
// STRING (parseTagInput — the same convention spec(verb: update)'s tag strings use), and
// for rename/delete resolve the existing catalogue row CASE-INSENSITIVELY (findTagCI;
// NotFoundError if absent). CI resolution is mandatory here (dec-8): the agent names a
// tag from memory in arbitrary casing, and the 0125 CI unique index guarantees exactly
// one canonical row, so a case-sensitive lookup would 404 a tag that demonstrably
// exists — and contradict TAG_ARG_DESC's "Matching is case-insensitive." promise. (REST
// dodges this by identifying the tag via a tagId path param, not a string.) Attribution
// rides the ToolCtx → RequestCtx bridge (reqCtx), so WHO/HOW
// land on the emitted change events (std-8/std-32) exactly as the REST path's
// restCtx does.
//
// The curation set is EXACTLY {create, rename, delete} — no merge, no bulk/array
// delete (dec-2). A blocked rename throws the service's plain-reason ValidationError
// unchanged, so the MCP surface refuses with the SAME message REST returns (ac-21).
//
// std-16: mirrored in the @memex/shared manifest, held in lockstep by the b-67
// parity regression test.

import { z } from "zod";
import { TAG_CARRIED_BY_SPECS_CODE } from "@memex/shared";
import {
  createTag,
  renameTag,
  deleteTag,
  findTagCI,
  formatTag,
  parseTagInput,
} from "../../services/tags.js";
import { NotFoundError, ValidationError } from "../../types/errors.js";
import {
  MEMEX_DESC,
  VERBOSE_FIELD,
  reqCtx,
  type ToolSpec,
} from "./tool-contract.js";

// The tag-identity argument description — one string, shared by both tools so
// the `scope::value`/flat convention reads identically everywhere. Deliberately
// portable (std-22): no repo paths, no language/framework assumptions.
const TAG_ARG_DESC =
  "The tag as a `scope::value` string (e.g. `priority::high`) — a value within a " +
  "named group — or a flat label with no group (e.g. `bug`). Matching is " +
  "case-insensitive.";

type TagHandler = ToolSpec["handler"];

// One function per verb, so each body runs straight through to its single write.
const createVerb: TagHandler = async (input, ctx) => {
  const memexId = await ctx.resolveMemex(input.memex as string | undefined);
  const { scope, value } = parseTagInput(input.tag as string);
  const created = await createTag(reqCtx(ctx), memexId, scope, value);
  return `Created tag ${formatTag(created)}.`;
};

const renameVerb: TagHandler = async (input, ctx) => {
  const tagStr = input.tag as string;
  const newStr = input.newTag as string | undefined;
  if (!newStr) {
    throw new ValidationError("`newTag` is required for verb `rename` — the new name to give the tag.");
  }
  const memexId = await ctx.resolveMemex(input.memex as string | undefined);
  const { scope, value } = parseTagInput(tagStr);
  const existing = await findTagCI(memexId, scope, value);
  if (!existing) {
    throw new NotFoundError(`Tag "${tagStr}" not found in this Memex`);
  }
  const { scope: newScope, value: newValue } = parseTagInput(newStr);
  // renameTag runs the duplicate + per-scope-exclusivity guards and throws the
  // plain-reason ValidationError on a block — propagated unchanged so the MCP
  // refusal matches REST (ac-21). `existing` still holds the pre-rename label.
  const renamed = await renameTag(reqCtx(ctx), memexId, existing.id, newScope, newValue);
  return `Renamed tag ${formatTag(existing)} → ${formatTag(renamed)}.`;
};

export const tagsTools: ToolSpec[] = [
  {
    name: "tag",
    annotations: { title: "Curate tags", readOnlyHint: false, destructiveHint: false },
    description:
      "Curate a workspace's shared tag vocabulary (verb one of create, rename). Give a tag as a " +
      "`scope::value` label (a value within a named group, e.g. `priority::high`) or a flat label " +
      "(e.g. `bug`); names are case-insensitive.\n" +
      "- create: coin a new tag, e.g. tag({ verb: 'create', tag: 'priority::high' }). Refuses, " +
      "naming the existing tag, rather than minting a near-duplicate. This only coins the tag in the " +
      "catalogue; attaching a tag to a Spec is a separate action (spec(verb: \"update\"), tags).\n" +
      "- rename: supply `newTag`, e.g. tag({ verb: 'rename', tag: 'bug', newTag: 'kind::bug' }). The " +
      "new name is reflected on every Spec that carried the tag, in one operation. It refuses WITHOUT " +
      "changing anything when the new name would duplicate another tag, or would leave any Spec " +
      "holding two values of the same scope; the refusal states the plain reason.\n" +
      "Deleting a tag is a separate tool, tag_delete.",
    schema: {
      verb: z.enum(["create", "rename"]).describe("create | rename — the tag operation."),
      memex: z.string().optional().describe(MEMEX_DESC),
      tag: z
        .string()
        .describe(`${TAG_ARG_DESC} For create, the tag to create; for rename, its current name.`),
      newTag: z
        .string()
        .optional()
        .describe(`${TAG_ARG_DESC} rename only: the new name to give it.`),
      verbose: VERBOSE_FIELD,
    },
    // Dispatch on the verb explicitly, so no fall-through branch is a write. Both
    // surfaces run the zod schema first (spec-511 issue-5); this is the second line.
    handler: async (input, ctx) => {
      if (input.verb === "create") return createVerb(input, ctx);
      if (input.verb === "rename") return renameVerb(input, ctx);
      throw new ValidationError(
        `Unknown verb ${JSON.stringify(input.verb)} for \`tag\` — use "create" or "rename" (deleting is tag_delete).`,
      );
    },
  },
  {
    name: "tag_delete",
    annotations: { title: "Delete tag", readOnlyHint: false, destructiveHint: true },
    description:
      "Delete a tag from the catalogue: for a tag no Spec carries and no milestone holds, such as a typo. " +
      "Identify it by its `scope::value` or flat string. This is irreversible. It deletes exactly one tag — " +
      "there is no bulk form. A tag any Spec carries is refused with how many carry it: archive it instead, " +
      "which takes it out of pickers while those Specs keep it. A tag bound to a milestone is refused, " +
      "naming the milestone: a milestone's tag is archived with its milestone.",
    schema: {
      memex: z.string().optional().describe(MEMEX_DESC),
      tag: z.string().describe(`${TAG_ARG_DESC} This is the tag to delete.`),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      const memex = input.memex as string | undefined;
      const tagStr = input.tag as string;
      const memexId = await ctx.resolveMemex(memex);
      const { scope, value } = parseTagInput(tagStr);
      const existing = await findTagCI(memexId, scope, value);
      if (!existing) {
        throw new NotFoundError(`Tag "${tagStr}" not found in this Memex`);
      }
      try {
        await deleteTag(reqCtx(ctx), memexId, existing.id);
      } catch (err) {
        // spec-599 dec-3: over MCP the carried-tag refusal also names the agent's next step.
        if (err instanceof ValidationError && err.code === TAG_CARRIED_BY_SPECS_CODE) {
          throw new ValidationError(
            `${err.message} Next step: archive "${formatTag(existing)}" with the tag tool's archive verb.`,
            TAG_CARRIED_BY_SPECS_CODE,
          );
        }
        throw err;
      }
      return `Deleted tag ${formatTag(existing)}.`;
    },
  },
];
