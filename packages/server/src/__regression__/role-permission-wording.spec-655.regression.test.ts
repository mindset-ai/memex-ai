// spec-655 — no agent-facing text may say a role is needed to act.
//
// spec-651 removed per-Spec roles: everyone in a Memex can accept, reject or file
// anything, and a cross-Spec supersession accept needs only its authorising decision to
// be resolved. Text that still names an owner, editor, reviewer or role as a
// precondition sends an agent looking for a person who does not need to exist, and the
// `get` tool advertising a `roles` view points it at a view the input enum rejects.
//
// Modelled on stale-pause-wording.spec-589: production source in server/shared/ui plus
// the Claude Code plugin (packages/cli/plugin), across .ts/.tsx/.json/.md, so it reaches
// handler descriptions, the Scaffold, guidance JSON, the phase prompts and the Mindset
// agent prompts. Test files are skipped (they quote these phrasings, this one does).
// A phrase can wrap onto the next `//`, ` *` or `"…" +` line, so each line is also read
// joined to its continuation, and a line is reported once.
//
// Legitimate uses stay: "reviewer" for the QA Report reader, a careful reviewer, the seed
// reviewer account, the Memex admin "View only" badge and Org/namespace roles never match
// the patterns below. A comment recording that the roles were REMOVED is allow-listed by
// file and content, one entry each, below.

import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";
import { readsTools } from "../agent/handlers/reads.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-655";
const AC1 = `${SPEC}/acs/ac-1`;
const AC2 = `${SPEC}/acs/ac-2`;
const AC4 = `${SPEC}/acs/ac-4`;
const AC5 = `${SPEC}/acs/ac-5`;

const PACKAGES = join(__dirname, "..", "..", "..");
const ROOTS = ["server/src", "shared/src", "ui/src", "cli/plugin"].map((r) => join(PACKAGES, r));

const ROLE_WORDING: ReadonlyArray<{ label: string; re: RegExp }> = [
  { label: "owner/editor as a precondition", re: /\bowner\s+or\s+(?:an\s+)?editor\b/i },
  { label: "owner/editor as a precondition", re: /\badmins\s+(?:if|when)\s+(?:it\s+has\s+)?neither\b/i },
  { label: "a role on a Spec", re: /\brole\s+on\s+(?:the|this|its|that|a)\s+(?:\w+'s\s+)?Spec\b/i },
  { label: "a role on a Spec", re: /\bneeds?\s+a\s+role\b/i },
  { label: "a per-Spec role", re: /\b(?:editor|reviewer)\s+role\b/i },
  // The `get` tool's removed view: description bullet, schema list, Scaffold rationale.
  { label: "roles as a get view", re: /\*\*roles\*\*/ },
  { label: "roles as a get view", re: /\|\s*roles\s*\|/ },
  { label: "roles as a get view", re: /\broles\s+lists\b/i },
  { label: "roles as a get view", re: /\bcaller's\s+own\s+(?:resolved\s+)?role\b/i },
];

// A hit on one of these lines is a record of the removal, not a claim about today.
const ALLOWED: ReadonlyArray<{ file: string; re: RegExp }> = [
  { file: "server/src/db/schema.ts", re: /spec-651 dropped doc_members/ },
];

const SOURCE_EXT = /\.(ts|tsx|mts|cts|js|mjs|json|md)$/;
const TEST_FILE = /\.(test|spec)\.(ts|tsx|mts|js|mjs)$/;
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "coverage", ".logs"]);

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (SKIP_DIRS.has(name)) return [];
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return walk(full);
    return SOURCE_EXT.test(name) && !TEST_FILE.test(name) ? [full] : [];
  });
}

const COMMENT_LEAD = /^\s*(?:\/\/+|\*(?!\/)|#)\s*/;
const STRING_TAIL = /["'`]\s*\+\s*$/;
const STRING_LEAD = /^\s*["'`]/;

function continuation(line: string, next: string | undefined): string | null {
  if (next === undefined) return null;
  if (COMMENT_LEAD.test(line) && COMMENT_LEAD.test(next)) return next.replace(COMMENT_LEAD, "");
  if (STRING_TAIL.test(line) && STRING_LEAD.test(next)) return next.replace(STRING_LEAD, "");
  return null;
}

/** One report per offending line: `rel:line (labels): text`. */
function scanText(text: string, rel: string): string[] {
  const lines = text.split(/\r?\n/);
  return lines.flatMap((line, i) => {
    if (ALLOWED.some((a) => a.file === rel && a.re.test(line))) return [];
    const next = continuation(line, lines[i + 1]);
    const joined = next === null ? line : `${line.replace(STRING_TAIL, "")} ${next}`;
    const nextAlone = next ?? "";
    const labels = new Set(
      ROLE_WORDING.filter(({ re }) => re.test(line) || (re.test(joined) && !re.test(nextAlone))).map(
        ({ label }) => label,
      ),
    );
    return labels.size === 0
      ? []
      : [`${rel}:${i + 1} (${[...labels].join("; ")}): ${line.trim().slice(0, 160)}`];
  });
}

const relOf = (file: string) => relative(PACKAGES, file).split(sep).join("/");

describe("spec-655 — no agent-facing text names a role as a precondition", () => {
  it("scans a real source tree, including the plugin and the drift agent prompt", () => {
    tagAc(AC2);
    tagAc(AC5);
    const files = ROOTS.flatMap(walk).map(relOf);
    expect(files.length).toBeGreaterThan(500);
    for (const key of [
      "server/src/agent/handlers/acs.ts",
      "server/src/agent/handlers/reads.ts",
      "server/src/agent/context-builder.ts",
      "server/src/mindset/agents/memex-drift.md",
      "server/src/guidance/phases.json",
      "shared/src/scaffold-data.ts",
      "cli/plugin/skills/build-a-spec/SKILL.md",
    ]) {
      expect(files, key).toContain(key);
    }
  });

  it("every pattern catches the phrasing it names, and legitimate uses pass", () => {
    tagAc(AC2);
    tagAc(AC5);
    const stale = [
      "only spec-7's owner or an editor can accept it.",
      "until their owner or an editor decides",
      "only the criterion's Spec owner or editor may accept",
      "(Memex admins if neither) may accept",
      "the Memex admins when it has neither",
      "needs a role on the criterion's Spec",
      "a cross-Spec accept needs a role, read from the actor",
      "Independent of editor/reviewer role.",
      "only someone with the editor role can resolve it",
      "  - **roles** (Spec ref): the Spec's editors.",
      "content (default) | tests | export | prompt | roles | history | burnup.",
      "roles lists a Spec's editors and the caller's own role.",
    ];
    for (const s of stale) expect(scanText(s, "sample"), s).toHaveLength(1);
    const fine = [
      "Anyone in the Memex can accept it; the decision must still be resolved.",
      "Write the QA Report for a careful reviewer.",
      "the seed reviewer account",
      'the Memex admin "View only" badge',
      "/** Role on the Org. Per t-11 the legacy `'user'` value is now `'member'`. */",
      "currentNamespaceRole on the request",
      'it faithfully means "I saved my role on the triangle" (spec-307).',
      "the owner of the namespace",
    ];
    for (const s of fine) expect(scanText(s, "sample"), s).toEqual([]);
    // The one allow-list entry holds for its own file only.
    const removalNote = "// spec-651 dropped doc_members (the per-Spec editor/reviewer role table, spec-118";
    expect(scanText(removalNote, "server/src/db/schema.ts")).toEqual([]);
    expect(scanText(removalNote, "server/src/db/other.ts")).toHaveLength(1);
  });

  it("catches a phrasing that wraps across string lines, and reports it once", () => {
    tagAc(AC2);
    tagAc(AC5);
    const wrapped = ['  "accept needs only the criterion\'s owner or an " +', '  "editor to say yes."'].join("\n");
    expect(scanText(wrapped, "w")).toEqual([expect.stringMatching(/^w:1 /)]);
  });

  it("no production source in server, shared, ui or the plugin uses role-as-permission wording", () => {
    tagAc(AC1);
    tagAc(AC2);
    const hits = ROOTS.flatMap(walk).flatMap((f) => scanText(readFileSync(f, "utf8"), relOf(f)));
    expect(hits).toEqual([]);
  });
});

describe("spec-655 ac-4 — the get tool offers no roles view", () => {
  const get = readsTools.find((t) => t.name === "get");

  it("neither the description nor the view schema names a roles view", () => {
    tagAc(AC4);
    expect(get).toBeDefined();
    expect(get!.description).not.toMatch(/\broles\b/);
    const view = get!.schema.view as unknown as {
      description?: string;
      unwrap: () => { options: readonly string[] };
    };
    expect(view.unwrap().options).not.toContain("roles");
    expect(view.description ?? "").not.toMatch(/\broles\b/);
  });
});
