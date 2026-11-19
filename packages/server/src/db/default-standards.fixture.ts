/**
 * Default Standards — the seed fixture (spec-184, replaced by spec-634 issue-5).
 * ---------------------------------------------------------------------------
 * The three coding standards seeded into every new Memex: testing, security, and errors and
 * logging. Each is a short set of rules for the codebase the Memex sits on, readable in a
 * minute. Workflow guidance about using Memex itself is not a Standard and lives in the
 * agent's guidance and prompts instead; the six earlier defaults that carried it are kept,
 * for recognition only, in default-standards.legacy.fixture.ts.
 *
 * This file is the SINGLE source of seed content. seedDefaultStandards (services/
 * default-standards.ts) writes each entry clause-first: createDocDraft, then one
 * addSectionWithClauses per section, every clause with the facet verdict listed here.
 *
 * FACETS (spec-634 ac-12): every clause names at least one facet key from the default
 * vocabulary (default-facets.fixture.ts). The seeder refuses a Memex whose vocabulary lacks
 * any key named here, so no default is ever written without its verdicts.
 *
 * PORTABILITY (std-22): these rules are applied to a stranger's codebase, so the text names
 * no file path or layout, language, framework, tool, project symbol or `std-N` handle.
 * default-standards.portability.test.ts enforces it.
 */

import { LEGACY_DEFAULT_STANDARDS } from "./default-standards.legacy.fixture.js";

/** One clause-first section of a default Standard. */
export interface DefaultStandardSection {
  /** Free-form section_type slug — `rule` | `scope`. */
  sectionType: string;
  /** Human-visible section heading. */
  title: string;
  /** One self-contained clause body per element, in display order. */
  clauses: string[];
  /** The facet verdict per clause, parallel to `clauses`; every entry names one or more keys. */
  facets: string[][];
}

/** A default Standard: a docType='standard' document built from these sections. */
export interface DefaultStandard {
  /** Stable slug for logs/tests — NOT written to any row (the std-N handle is minted). */
  key: string;
  /** The Standard's title. */
  title: string;
  /** Ordered sections. */
  sections: DefaultStandardSection[];
}

export const DEFAULT_STANDARDS: readonly DefaultStandard[] = [
  {
    key: "testing",
    title: "Testing — every behaviour change ships with a test that can fail",
    sections: [
      {
        sectionType: "rule",
        title: "Rule",
        clauses: [
          `Every change to behaviour ships with an automated test that fails without the change and passes with it.`,
          `Every bug fix ships with a regression test that reproduces the bug before the fix is applied.`,
          `Tests assert observable behaviour, not internal implementation, so a correct refactor does not break them.`,
          `Tests are deterministic: they give the same result on every run, whatever the order, timing or shared state.`,
          `A failing test is fixed, or the change that broke it is reverted. It is never skipped, silenced or deleted to get a change merged.`,
        ],
        facets: [
          ["test-coverage"],
          ["test-coverage"],
          ["test-coverage"],
          ["test-coverage"],
          ["test-coverage", "ci-pr-process"],
        ],
      },
      {
        sectionType: "scope",
        title: "Scope",
        clauses: [
          `Applies to every change that adds, removes or alters observable behaviour. A change with no behavioural effect, such as formatting, comments or copy, needs no new test.`,
        ],
        facets: [["test-coverage"]],
      },
    ],
  },
  {
    key: "security",
    title: "Security — protect secrets, distrust input, grant least privilege",
    sections: [
      {
        sectionType: "rule",
        title: "Rule",
        clauses: [
          `Never commit a secret, such as a password, key, token or connection string, to source control. Load secrets at run time from the environment or a secret store.`,
          `Treat a secret that has been committed or exposed as compromised: rotate it, do not only remove it from the code.`,
          `Treat all external input as untrusted, including requests, files, messages and responses from other services. Validate it where it enters the system and reject what does not conform.`,
          `Never build a query, command, page or file path by joining untrusted input into it. Use parameterised or escaping interfaces.`,
          `Give every user, service and credential the least privilege it needs, and check authorisation on the server for every request to a protected resource.`,
          `Do not reveal that a protected resource exists to a caller who may not see it. Answer as if it were not there.`,
        ],
        facets: [["security"], ["security"], ["security"], ["security"], ["security"], ["security"]],
      },
    ],
  },
  {
    key: "errors-and-logging",
    title: "Errors and logging — never hide a failure, never leak a secret",
    sections: [
      {
        sectionType: "rule",
        title: "Rule",
        clauses: [
          `Never swallow an error. Handle it, or let it reach a layer that can; an empty error handler or an ignored error result is a defect.`,
          `A fallback or degraded path is logged when it is taken, never taken silently.`,
          `Log each unexpected failure once, with the context needed to diagnose it: what was attempted, the identifiers involved, and the original error with its cause.`,
          `Never write secrets, credentials or personal data to a log. Redact them before they reach it.`,
          `Tell a caller or user what failed in plain terms, without stack traces or internal details.`,
          `Use log levels consistently: an error means something failed and needs attention, and routine activity is not logged as an error.`,
        ],
        facets: [
          ["observability"],
          ["observability"],
          ["observability"],
          ["observability", "security"],
          ["observability", "security"],
          ["observability"],
        ],
      },
    ],
  },
] as const;

/** The number of default Standards seeded into every new Memex (spec-634: three). */
export const DEFAULT_STANDARDS_COUNT = DEFAULT_STANDARDS.length;

/** Every facet key the defaults name. The seeder requires each in the Memex's vocabulary. */
export const DEFAULT_STANDARD_FACET_KEYS: readonly string[] = [
  ...new Set(DEFAULT_STANDARDS.flatMap((std) => std.sections.flatMap((s) => s.facets.flat()))),
];

const DEFAULT_TITLES = new Set([
  ...DEFAULT_STANDARDS.map((std) => std.title),
  ...LEGACY_DEFAULT_STANDARDS.map((std) => std.title),
]);

/**
 * spec-634 ac-14: whether a document is a Standard Memex seeded, so it can be shown as a
 * "Memex default" rather than "unattributed". Defaults carry no marker column (spec-184
 * dec-3), so this reads two facts already on the row: no person created it, and its title is
 * one Memex seeds, now or before spec-634. A Standard someone created keeps its creator, so
 * it never matches, whatever its title.
 */
export function isMemexDefaultStandard(doc: {
  docType: string;
  title: string;
  hasCreator: boolean;
}): boolean {
  return doc.docType === "standard" && !doc.hasCreator && DEFAULT_TITLES.has(doc.title);
}
