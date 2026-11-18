// spec-585 (dec-7, std-15): Memex's in-app agent definitions — agents as code.
//
// One markdown file per agent in `./agents/<handle>.md`: a small front matter
// (handle, name, llmModel, description) and five level-1 sections that are the
// agent's Mindset prompt fields. The repo is the source of truth; the sync pushes
// these to each Mindset Environment and overwrites console edits.
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MINDSET_AGENTS } from "@memex/shared";

/** The prompt fields, in the order Mindset renders them. */
export const PROMPT_FIELDS = ["purpose", "personality", "background", "policyRules", "outputFormatting"] as const;
export type PromptField = (typeof PROMPT_FIELDS)[number];

/** Mindset's per-field cap (create_agent / update_agent schemas). */
export const FIELD_MAX_CHARS = 2000;

export interface AgentDefinition {
  readonly handle: string;
  readonly name: string;
  readonly llmModel: string;
  /** Catalogue description — shown on cards, NOT prompt text. */
  readonly description: string;
  readonly fields: Readonly<Record<PromptField, string>>;
}

export const AGENTS_DIR = join(dirname(fileURLToPath(import.meta.url)), "agents");

export function parseAgentDefinition(source: string, file: string): AgentDefinition {
  const fm = /^---\n([\s\S]*?)\n---\n/.exec(source);
  if (!fm) throw new Error(`${file}: missing front matter`);
  const meta: Record<string, string> = {};
  for (const line of fm[1].split("\n")) {
    const m = /^(\w+):\s*(.*)$/.exec(line);
    if (m) meta[m[1]] = m[2].trim();
  }
  for (const key of ["handle", "name", "llmModel", "description"]) {
    if (!meta[key]) throw new Error(`${file}: front matter is missing "${key}"`);
  }

  const body = source.slice(fm[0].length);
  const sections = new Map<string, string>();
  const headings = [...body.matchAll(/^# (\w+)\s*$/gm)];
  headings.forEach((h, i) => {
    const start = h.index! + h[0].length;
    const end = i + 1 < headings.length ? headings[i + 1].index! : body.length;
    sections.set(h[1], body.slice(start, end).trim());
  });
  const names = [...sections.keys()];
  if (names.join(",") !== PROMPT_FIELDS.join(",")) {
    throw new Error(`${file}: sections must be exactly ${PROMPT_FIELDS.join(", ")} in that order (found ${names.join(", ")})`);
  }

  const fields = {} as Record<PromptField, string>;
  for (const f of PROMPT_FIELDS) {
    const text = sections.get(f) ?? "";
    if (!text) throw new Error(`${file}: section "${f}" is empty`);
    if (text.length > FIELD_MAX_CHARS) {
      throw new Error(`${file}: section "${f}" is ${text.length} chars; Mindset caps it at ${FIELD_MAX_CHARS}`);
    }
    fields[f] = text;
  }
  return { handle: meta.handle, name: meta.name, llmModel: meta.llmModel, description: meta.description, fields };
}

/** Every definition, validated against the shared handle list: exactly one file
 *  per agent in MINDSET_AGENTS, no strays, names matching (ac-24). */
export function loadAgentDefinitions(dir: string = AGENTS_DIR): AgentDefinition[] {
  const files = readdirSync(dir).filter((f) => f.endsWith(".md")).sort();
  const defs = files.map((f) => {
    const def = parseAgentDefinition(readFileSync(join(dir, f), "utf8"), f);
    if (`${def.handle}.md` !== f) throw new Error(`${f}: front matter handle "${def.handle}" does not match the file name`);
    return def;
  });
  const expected = MINDSET_AGENTS.map((a) => a.handle).sort();
  const actual = defs.map((d) => d.handle).sort();
  if (expected.join(",") !== actual.join(",")) {
    throw new Error(`agent definitions (${actual.join(", ")}) do not match MINDSET_AGENTS (${expected.join(", ")})`);
  }
  for (const def of defs) {
    const entry = MINDSET_AGENTS.find((a) => a.handle === def.handle)!;
    if (entry.name !== def.name) throw new Error(`${def.handle}: name "${def.name}" differs from MINDSET_AGENTS ("${entry.name}")`);
  }
  return defs;
}
