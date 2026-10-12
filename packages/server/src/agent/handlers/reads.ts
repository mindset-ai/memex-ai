// spec-511 t-15 (dec-11): `get(ref, view)` — one read for every ref, folded from
// get_ac, get_issue, get_test_matrix, export_doc, get_prompt and get_spec_roles
// (now retired aliases). Each (view, ref kind) pair delegates to the read it
// replaced, unchanged, so a view answers exactly as its old tool did; content on a
// document, section, decision or task ref is get_doc's own handler (ac-19, ac-26).
// The pair is checked against GET_VIEWS from the ref's SHAPE, before any lookup.
// get_doc, list_docs and search_memex stay named tools (s-1's hybrid).
import { z } from "zod";
import { ValidationError } from "../../types/errors.js";
import { assertRefNotUuid } from "../../mcp/refs.js";
import { type ChildType, type DocType, parseRef } from "../../services/refs.js";
import { acContentView, testsView } from "./acs.js";
import { docsTools, exportView, promptView } from "./docs.js";
import { issueContentView } from "./issues.js";
import { rolesView } from "./roles.js";
import { type ReadView, type ToolSpec, VERBOSE_FIELD } from "./tool-contract.js";

const VIEWS = ["content", "tests", "export", "prompt", "roles"] as const;
type View = (typeof VIEWS)[number];

/** What a ref names, read from its shape alone. */
type RefKind = DocType | ChildType;

const getDoc: ReadView = (() => {
  const spec = docsTools.find((t) => t.name === "get_doc");
  if (!spec) throw new Error("get_doc is missing from docsTools");
  return spec;
})();

const DOC_KINDS: readonly DocType[] = ["specs", "docs", "standards", "execution-plans"];

/** The read each (view, ref kind) pair delegates to. A pair absent here is refused. */
const GET_VIEWS: Readonly<Record<View, Partial<Record<RefKind, ReadView>>>> = {
  content: {
    ...Object.fromEntries(DOC_KINDS.map((kind) => [kind, getDoc])),
    sections: getDoc,
    decisions: getDoc,
    tasks: getDoc,
    acs: acContentView,
    issues: issueContentView,
  },
  tests: { acs: testsView },
  export: Object.fromEntries(DOC_KINDS.map((kind) => [kind, exportView])),
  prompt: { specs: promptView },
  roles: { specs: rolesView },
};

/** How a refusal names each ref kind, article included. */
const KIND_LABEL: Readonly<Record<RefKind, string>> = {
  specs: "a Spec",
  docs: "a document",
  standards: "a Standard",
  "execution-plans": "an execution plan",
  sections: "a section",
  decisions: "a decision",
  tasks: "a task",
  comments: "a comment",
  acs: "an AC",
  issues: "an Issue",
  clauses: "a clause",
};

function viewsFor(kind: RefKind): View[] {
  return VIEWS.filter((view) => GET_VIEWS[view][kind] !== undefined);
}

function refKindOf(ref: string): RefKind {
  assertRefNotUuid(ref); // std-10: the UUID refusal every ref-taking read gives
  const parsed = parseRef(ref);
  if (!parsed.ok) throw new ValidationError(`Invalid ref "${ref}": ${parsed.reason}`);
  return parsed.ref.child?.type ?? parsed.ref.docType;
}

export const readsTools: ToolSpec[] = [
  {
    name: "get",
    annotations: { title: "Get", readOnlyHint: true, destructiveHint: false },
    description:
      "Read anything by canonical ref; `view` chooses what comes back.\n" +
      "  - **content** (default): a document ref returns the whole document; a section, decision or task ref returns that child in full (exactly what `get_doc` returns); an AC or Issue ref returns that AC or Issue.\n" +
      "  - **tests** (AC ref): the per-test_identifier digest — latest status, emission count, PINNING/retired flags. Use it to find which identifier holds an AC red before retiring an orphan.\n" +
      "  - **export** (document ref): the document as lossless markdown with every comment thread expanded inline at its anchor, for pasting into an external LLM or editor.\n" +
      "  - **prompt** (Spec ref): the handoff prompt for the Spec's current phase — the exact text the web UI's copy-prompt button produces. Call it after orienting on a Spec or right after a phase transition.\n" +
      "  - **roles** (Spec ref): the Spec's editors and the caller's own resolved role.\n" +
      "A view that does not apply to the ref is refused, naming the views that do.",
    schema: {
      ref: z
        .string()
        .describe(
          "Canonical ref, e.g. `<ns>/<mx>/specs/spec-N`, `…/specs/spec-N/decisions/dec-M`, `…/acs/ac-M`, `…/issues/issue-M`. NOT a UUID.",
        ),
      view: z
        .enum(VIEWS)
        .optional()
        .describe("content (default) | tests | export | prompt | roles."),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      const view = (input.view ?? "content") as View;
      if (!(VIEWS as readonly string[]).includes(view)) {
        throw new ValidationError(`\`get\` has no view "${String(view)}". Views: ${VIEWS.join(", ")}.`);
      }
      const kind = refKindOf(input.ref as string);
      const read = GET_VIEWS[view][kind];
      if (!read) {
        const valid = viewsFor(kind);
        throw new ValidationError(
          `\`get(view: "${view}")\` does not apply to ${KIND_LABEL[kind]} ref. ` +
            (valid.length > 0
              ? `For ${KIND_LABEL[kind]} ref, the views are: ${valid.join(", ")}.`
              : `No view reads ${KIND_LABEL[kind]} ref; read its parent document with get({ ref }).`),
        );
      }
      // Delegating to get_doc's handler, the response is get_doc's — the envelope
      // gives it get_doc's orient overview, and nothing else (ac-18, ac-26).
      if (read === getDoc) ctx.readAs = "get_doc";
      return read.handler({ ref: input.ref, verbose: input.verbose }, ctx);
    },
  },
];
