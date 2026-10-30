// Every surface runs the Node major `.nvmrc` declares (spec-613 t-2, ac-1, ac-6).
//
//   node scripts/ci/check-node-pins.mjs    # offline lane (`make check`)
//
// Why this exists: before spec-613 the Node version was copy-pasted 18 times —
// `node-version: 22` in every setup-node step, plus `node:22-alpine` in three
// Dockerfile stages — and declared nowhere. Moving it meant finding every copy,
// and the next copy-pasted job would have reintroduced the drift unseen.
//
// The rules:
//   - a workflow under .github/workflows/ never hard-codes `node-version:`; it
//     reads `node-version-file: .nvmrc`.
//   - a composite action under .github/actions/ MAY pin a literal, because it can
//     run in another repository's checkout (standards-index serves memex-clients,
//     which has no .nvmrc) — but only to the `.nvmrc` major.
//   - every `FROM node:<tag>` in a Dockerfile names the exact `.nvmrc` release,
//     and root `engines.node` bounds its major.
//
// Line-based on purpose: YAML and Dockerfile pins are one-line facts, and a full
// parser would add a root dependency to answer a regex-sized question.
//
// TWIN-GUARD [per std-2]: `findNodePinDrift` is the whole check, exported so the
// `@memex/shared` vitest suite (offline, a required CI job) asserts the same thing.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { majorOf } from "./check-node.mjs";

const PIN = /^\s*node-version\s*:\s*["']?([^"'\s#]+)/;
const FROM_NODE = /^\s*FROM\s+node:(\S+)/i;

function yamlFiles(root, dir) {
  const abs = join(root, dir);
  if (!existsSync(abs)) return [];
  return readdirSync(abs, { recursive: true })
    .map(String)
    .filter((file) => /\.ya?ml$/.test(file))
    .map((file) => join(dir, file));
}

function dockerfiles(root) {
  const candidates = ["Dockerfile"];
  const packages = join(root, "packages");
  if (existsSync(packages)) {
    for (const pkg of readdirSync(packages)) candidates.push(join("packages", pkg, "Dockerfile"));
  }
  return candidates.filter((file) => existsSync(join(root, file)));
}

function lines(root, file) {
  return readFileSync(join(root, file), "utf8").split("\n");
}

/** Every surface that disagrees with `.nvmrc`, as human-readable findings. */
export function findNodePinDrift(root) {
  const nvmrcPath = join(root, ".nvmrc");
  if (!existsSync(nvmrcPath)) return [".nvmrc is missing — it is the one declaration every surface reads"];
  const nvmrc = readFileSync(nvmrcPath, "utf8").trim();
  const major = majorOf(nvmrc);
  if (major === null) return [`.nvmrc must hold an exact release (e.g. 24.20.0), found "${nvmrc}"`];

  const findings = [];
  for (const file of yamlFiles(root, ".github/workflows")) {
    lines(root, file).forEach((line, i) => {
      if (PIN.test(line)) findings.push(`${file}:${i + 1}: hard-coded node-version — use \`node-version-file: .nvmrc\``);
    });
  }
  for (const file of yamlFiles(root, ".github/actions")) {
    lines(root, file).forEach((line, i) => {
      const pin = PIN.exec(line);
      if (pin && Number.parseInt(pin[1], 10) !== major) {
        findings.push(`${file}:${i + 1}: node-version ${pin[1]} — .nvmrc declares Node ${major}`);
      }
    });
  }
  // Exact release, not just the major: `node:24-alpine` floats to whatever 24.x
  // was pushed last (it ran v24.22.2 while .nvmrc said 24.20.0), so the image
  // would not run the release CI tested.
  for (const file of dockerfiles(root)) {
    lines(root, file).forEach((line, i) => {
      const from = FROM_NODE.exec(line);
      if (from && from[1].split("-")[0] !== nvmrc) {
        findings.push(`${file}:${i + 1}: FROM node:${from[1]} — .nvmrc declares ${nvmrc}, use node:${nvmrc}-<variant>`);
      }
    });
  }
  const expectedEngines = `>=${major} <${major + 1}`;
  const engines = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).engines?.node;
  if (engines !== expectedEngines) {
    findings.push(`package.json engines.node is "${engines}" — .nvmrc declares Node ${major}, expected "${expectedEngines}"`);
  }
  return findings;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const findings = findNodePinDrift(fileURLToPath(new URL("../..", import.meta.url)));
  if (findings.length > 0) {
    console.error(`✗ Node version drift from .nvmrc:\n${findings.map((f) => `  ${f}`).join("\n")}`);
    process.exit(1);
  }
}
