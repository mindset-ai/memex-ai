// Agent guidance names only calls and topics that exist (spec-598 dec-7, ac-19).
//
//   node scripts/ci/check-guidance-refs.mjs    # offline lane (`make check`)
//
// Why this exists: guidance an agent reads tells it which call to make next. A verb
// renamed in the manifest, or a topic retired, leaves that guidance pointing at
// nothing, and nothing fails: the agent gets a refusal instead of a next step. The
// milestones topic's verb and view lists are rendered from the manifest, so they
// cannot drift; this guards the hand-written calls around them.
//
// What is checked:
//   - the connect-time instructions (MEMEX_AGENT_INSTRUCTIONS, packages/server/src/mcp/tools.ts),
//     always;
//   - for each toolManifest entry setting `guidanceTopic` (only `milestone` today),
//     that topic's text and the guidance lines it owns (TOPIC_EXTRAS: for milestones,
//     the footer blocks, the cadence pointer, the Spec line and the prompt view's
//     outside-Plan line). An entry naming a topic that does not exist fails too.
// What is named in them:
//   - `name(`: a manifest tool, its call read to the matching `)`;
//   - inside that call, `<verbArg>: '<v>'` (`verb`, `view` for get, `of` for list): one
//     of that tool's manifest verbs;
//   - `` `tool verb` `` in backticks (`spec place`): a verb of that tool;
//   - `topic: '<t>'` / `topic='<t>'` anywhere: a JSON file in packages/server/src/guidance
//     or a generated topic (guidance-<phase>, milestones), from the same lists the
//     server's GENERATED_TOPICS is built from.
// A `<placeholder>` value is skipped.
//
// It reads @memex/shared's BUILT dist, which is what the server serves, and refuses a
// stale or partial dist (e2e-preflight's isStaleBuild) rather than check old text.
// Offline by construction: file reads and one dynamic import, no DB, no network.
//
// TWIN-GUARD [per std-2]: `findGuidanceRefProblems` is the whole check, exported so
// the server suite (src/__regression__/guidance-refs.spec-598.regression.test.ts)
// asserts it too, because `make check` runs in no CI job.

import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isStaleBuild } from "./e2e-preflight.mjs";

const IDENT = "[a-z][a-z0-9_]*";
const QUOTED = /(['"])([^'"]*)\1/.source;

const isPlaceholder = (value) => /^<.*>$/.test(value);
const snippetOf = (text, start, end) => text.slice(start, Math.min(end, start + 80)).replace(/\s+/g, " ");

/** Index of the `)` closing the `(` at `open`, quotes respected; -1 when unclosed. */
function closingParen(text, open) {
  let depth = 0;
  let quote = null;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    else if (ch === "(") depth += 1;
    else if (ch === ")" && (depth -= 1) === 0) return i;
  }
  return -1;
}

/**
 * Every call and topic one text names, checked against the manifest and the topic
 * list. Pure. Returns the problems, each naming where, what, and the text around it,
 * plus how many references were checked (a scan that finds nothing proves nothing).
 */
export function scanGuidanceText(where, text, { manifest, topics }) {
  const tools = new Map(manifest.map((entry) => [entry.name, entry]));
  const problems = [];
  let calls = 0;
  let topicRefs = 0;

  const verbProblem = (entry, verb, snippet) =>
    `${where}: ${entry.name} has no ${entry.verbArg ?? "verb"} "${verb}" (verbs: ${Object.keys(entry.verbs).join(", ")}) in \`${snippet}\``;

  for (const match of text.matchAll(new RegExp(`(?<![A-Za-z0-9_.])(${IDENT})\\(`, "g"))) {
    const name = match[1];
    const open = match.index + name.length;
    const close = closingParen(text, open);
    const snippet = snippetOf(text, match.index, close === -1 ? text.length : close + 1);
    calls += 1;
    const entry = tools.get(name);
    if (!entry) {
      problems.push(`${where}: no tool "${name}" in toolManifest, in \`${snippet}\``);
      continue;
    }
    const args = close === -1 ? "" : text.slice(open + 1, close);
    const verbArg = entry.verbArg ?? "verb";
    for (const v of args.matchAll(new RegExp(`(?<![A-Za-z0-9_])${verbArg}\\s*:\\s*${QUOTED}`, "g"))) {
      if (!isPlaceholder(v[2]) && !(v[2] in entry.verbs)) problems.push(verbProblem(entry, v[2], snippet));
    }
  }

  for (const match of text.matchAll(new RegExp(`\`(${IDENT}) ([a-z][a-z-]*)\``, "g"))) {
    const entry = tools.get(match[1]);
    if (!entry) continue; // two plain words in backticks, not a call
    calls += 1;
    if (!(match[2] in entry.verbs)) problems.push(verbProblem(entry, match[2], match[0]));
  }

  for (const match of text.matchAll(new RegExp(`(?<![A-Za-z0-9_])topic\\s*[:=]\\s*${QUOTED}`, "g"))) {
    const topic = match[2];
    if (isPlaceholder(topic)) continue;
    topicRefs += 1;
    if (!topics.has(topic)) {
      problems.push(`${where}: no get_information topic "${topic}" in \`${snippetOf(text, match.index, match.index + match[0].length)}\``);
    }
  }
  return { problems, calls, topics: topicRefs };
}

/** The topics get_information serves: the guidance JSON files plus the generated ones,
 *  derived from the same shared lists services/guidance.ts builds GENERATED_TOPICS from. */
export function knownTopics({ shared, topicFiles }) {
  return new Set([
    ...topicFiles,
    ...shared.BASE_SCAFFOLD.phases.map((p) => shared.guidanceRecoverySlug(p.phase)),
    shared.MILESTONES_TOPIC_SLUG,
  ]);
}

/** The generated topics' text and the guidance lines each owns, by slug. A topic opted
 *  into with `guidanceTopic` and found nowhere here is read from its JSON file. */
const TOPIC_EXTRAS = {
  milestones: (shared, manifest) => {
    const entry = manifest.find((e) => e.guidanceTopic === "milestones");
    const get = manifest.find((e) => e.name === "get");
    const handle = "ms-1";
    const msRef = `<ns>/<mx>/milestones/${handle}`;
    return [
      {
        where: "milestones topic (toMilestonesTopic)",
        text: shared.toMilestonesTopic({ verbs: Object.keys(entry.verbs), views: Object.keys(get.verbs) }),
      },
      ...shared.MILESTONE_GUIDANCE_BLOCKS.map((block) => ({ where: `guidance block ${block.id}`, text: block.text })),
      { where: "milestone cadence pointer", text: shared.milestoneCadencePointer() },
      { where: "Spec line (renderSpecInMilestoneLine)", text: shared.renderSpecInMilestoneLine(handle, "Plan", msRef) },
      ...shared.MILESTONE_STAGES.map((s) => ({
        where: `prompt view outside Plan (${s.key})`,
        text: shared.MILESTONE_PROMPT_PROSE.notInPlan(handle, s.label, shared.MILESTONE_NEXT_STEP_PROSE[s.key]),
      })),
    ];
  },
};

/** Every text the check reads, with where it comes from. */
export function guidanceSources({ shared, manifest, instructions, topics, readTopicFile }) {
  const sources = [{ where: "MEMEX_AGENT_INSTRUCTIONS (packages/server/src/mcp/tools.ts)", text: instructions }];
  const missing = [];
  for (const entry of manifest) {
    const slug = entry.guidanceTopic;
    if (slug === undefined) continue;
    const extras = TOPIC_EXTRAS[slug];
    if (extras) sources.push(...extras(shared, manifest));
    else if (topics.has(slug)) sources.push({ where: `topic ${slug}`, text: readTopicFile(slug) });
    else missing.push(`toolManifest ${entry.name}: guidanceTopic "${slug}" is no get_information topic`);
  }
  return { sources, missing };
}

/** The whole check. Pure apart from `readTopicFile`, which reads one guidance JSON. */
export function findGuidanceRefProblems({ shared, manifest, instructions, topicFiles, readTopicFile }) {
  const topics = knownTopics({ shared, topicFiles });
  const { sources, missing } = guidanceSources({ shared, manifest, instructions, topics, readTopicFile });
  const problems = [...missing];
  let calls = 0;
  let topicRefs = 0;
  for (const { where, text } of sources) {
    const scanned = scanGuidanceText(where, text, { manifest, topics });
    problems.push(...scanned.problems);
    calls += scanned.calls;
    topicRefs += scanned.topics;
  }
  return { problems, sources: sources.length, calls, topics: topicRefs };
}

/** MEMEX_AGENT_INSTRUCTIONS's value, read from tools.ts's source: a template literal
 *  with escapes and no interpolation (a `${` would make the source text not the value).
 *  A CRLF checkout reads as LF, as JavaScript reads a template literal's line breaks. */
export function readInstructions(source) {
  const marker = "MEMEX_AGENT_INSTRUCTIONS = `";
  const start = source.indexOf(marker);
  if (start === -1) throw new Error("MEMEX_AGENT_INSTRUCTIONS = `…` not found in packages/server/src/mcp/tools.ts");
  let out = "";
  for (let i = start + marker.length; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === "\r") {
      out += "\n";
      if (source[i + 1] === "\n") i += 1;
    } else if (ch === "\\") {
      out += source[i + 1];
      i += 1;
    } else if (ch === "`") {
      return out;
    } else if (ch === "$" && source[i + 1] === "{") {
      throw new Error("MEMEX_AGENT_INSTRUCTIONS interpolates a value; this check reads it as plain text");
    } else {
      out += ch;
    }
  }
  throw new Error("MEMEX_AGENT_INSTRUCTIONS has no closing backtick");
}

/** The guidance JSON slugs, as services/guidance.ts lists them. */
export function guidanceTopicFiles(guidanceDir) {
  return readdirSync(guidanceDir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -".json".length));
}

async function main() {
  const root = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..");
  const sharedDir = join(root, "packages", "shared");
  const verdict = isStaleBuild(join(sharedDir, "dist"), join(sharedDir, "src"));
  if (verdict.stale) {
    console.error(`✗ packages/shared/dist is ${verdict.reason}; this check reads the built guidance.`);
    console.error("  Fix: pnpm --filter @memex/shared build");
    return 1;
  }
  const shared = await import(pathToFileURL(join(sharedDir, "dist", "index.js")).href);
  const guidanceDir = join(root, "packages", "server", "src", "guidance");
  const result = findGuidanceRefProblems({
    shared,
    manifest: shared.toolManifest,
    instructions: readInstructions(readFileSync(join(root, "packages", "server", "src", "mcp", "tools.ts"), "utf8")),
    topicFiles: guidanceTopicFiles(guidanceDir),
    readTopicFile: (slug) => {
      const path = join(guidanceDir, `${slug}.json`);
      return existsSync(path) ? readFileSync(path, "utf8") : "";
    },
  });
  if (result.problems.length > 0) {
    console.error("✗ agent guidance names a call or topic that does not exist (spec-598 dec-7):");
    for (const problem of result.problems) console.error(`  - ${problem}`);
    console.error("Fix the guidance, or the manifest entry or topic it means.");
    return 1;
  }
  console.log(
    `✓ agent guidance references resolve — ${result.calls} calls and ${result.topics} topics across ${result.sources} texts`,
  );
  return 0;
}

// Resolved on both sides, as e2e-preflight does: a bare compare misses Windows paths.
function invokedDirectly() {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  main().then((code) => process.exit(code));
}
