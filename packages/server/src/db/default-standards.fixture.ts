/**
 * Default Standards — the seed fixture (spec-184, replaced by spec-634 issue-5).
 * ---------------------------------------------------------------------------
 * The coding standards seeded into every new Memex: testing, security, and errors and
 * logging (spec-634), plus design & UX, end-to-end testing, architecture and database
 * migrations (spec-654). Each is a short set of rules for the codebase the Memex sits on, readable in a
 * minute. Workflow guidance about using Memex itself is not a Standard and lives in the
 * agent's guidance and prompts instead; the six earlier defaults that carried it are kept,
 * for recognition only, in default-standards.legacy.fixture.ts.
 *
 * This file is the SINGLE source of seed content. seedMissingDefaultStandards (services/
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
  // spec-654 dec-4: four more defaults, so a new Memex has Standards for the disciplines
  // teams reach for first. Same rules as above: portable (std-22), every clause tagged.
  {
    key: "design-ux",
    title: "Design & UX — consistent, clear interfaces that work for everyone",
    sections: [
      {
        sectionType: "rule",
        title: "Rule",
        clauses: [
          `Build interfaces from the shared design system and its components. A new one-off component or style needs a reason the existing ones cannot serve.`,
          `Every screen that shows data is designed in all its states: loading, empty, error and populated, not only the populated one.`,
          `Every action gives visible feedback, so a person can tell that it is in progress, has finished, or has failed.`,
          `Interface copy is plain and specific: name each thing the same way everywhere, and say what happened and what to do next.`,
          `Layouts work at every supported screen size, with no content cut off, overlapping or reachable only by scrolling sideways.`,
          `Every interactive element can be reached and used with a keyboard alone, shows where focus is, and has a name assistive technology can announce.`,
          `Text and essential graphics meet contrast requirements, and colour is never the only way information is conveyed.`,
        ],
        facets: [
          ["design-ux"],
          ["design-ux"],
          ["design-ux"],
          ["design-ux"],
          ["design-ux"],
          ["accessibility", "design-ux"],
          ["accessibility", "design-ux"],
        ],
      },
    ],
  },
  {
    key: "e2e-testing",
    title: "End-to-end testing — every user-facing flow is proven the way a person uses it",
    sections: [
      {
        sectionType: "rule",
        title: "Rule",
        clauses: [
          `Every change that adds or alters a user-facing flow adds or extends an end-to-end test that drives that flow the way a person would.`,
          `An end-to-end test asserts what the person sees and can do, not the system's internal state.`,
          `End-to-end tests start from a freshly prepared environment and create the data they need through the product or a sanctioned test setup, never by relying on state left behind.`,
          `End-to-end tests are independent and deterministic: each can run alone and in any order, and waits for a condition rather than for a fixed time.`,
          `The end-to-end suite passes before a change is merged. A failing journey is fixed, not skipped or deleted.`,
        ],
        facets: [["e2e-testing"], ["e2e-testing"], ["e2e-testing"], ["e2e-testing"], ["e2e-testing", "ci-pr-process"]],
      },
      {
        sectionType: "scope",
        title: "Scope",
        clauses: [
          `Applies to every change a user can see or do differently. A change with no user-facing effect is covered by lower-level tests instead.`,
        ],
        facets: [["e2e-testing"]],
      },
    ],
  },
  {
    key: "architecture",
    title: "Architecture — small interfaces, clear ownership, deliberate structure",
    sections: [
      {
        sectionType: "rule",
        title: "Rule",
        clauses: [
          `Prefer modules with a small interface over a lot of behaviour. A module that only passes calls through to another is a candidate for removal.`,
          `A module exposes only what has a caller outside it. Nothing is made public just so a test can reach it; tests exercise a module through its interface.`,
          `Logic lives with the data or concept it works on, and code with a single caller lives with that caller.`,
          `Name a module for what it does. Catch-all modules named for being shared, such as utilities, helpers, common or misc, are not created.`,
          `Dependencies point one way: lower layers never depend on higher ones, and modules do not depend on each other in a cycle.`,
          `Adding a new external service, data store, queue or major component is agreed and written down with its reasons first, never slipped in as a side effect of another change.`,
        ],
        facets: [
          ["architecture"],
          ["architecture", "test-coverage"],
          ["architecture"],
          ["architecture", "code-style"],
          ["architecture"],
          ["architecture", "dependencies"],
        ],
      },
    ],
  },
  {
    key: "db-migrations",
    title: "Database migrations — versioned, reversible in practice, safe on live data",
    sections: [
      {
        sectionType: "rule",
        title: "Rule",
        clauses: [
          `Every schema change is a versioned migration kept in source control and applied the same way in every environment. Nobody changes a shared schema by hand.`,
          `A migration that has been applied anywhere shared is never edited. A correction is a new migration.`,
          `Migrations are safe on a live database: a column or table is removed only after no running code reads it, and a change that rewrites or locks a large table is split into steps.`,
          `A migration that changes existing data can be run again safely and is tried against realistic data before it reaches production.`,
          `Every new query on a large or growing table is served by an index, and its cost and locking are considered, not only its correctness.`,
          `Data that grows without bound has a retention or archiving plan.`,
        ],
        facets: [
          ["db-migrations"],
          ["db-migrations"],
          ["db-migrations", "performance"],
          ["db-migrations"],
          ["db-migrations", "performance"],
          ["db-migrations", "performance"],
        ],
      },
    ],
  },
] as const;

/** The number of default Standards seeded into every new Memex (spec-634: three; spec-654: seven). */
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
