// spec-585 (std-14): the Mindset domain logger — `packages/server/.logs/mindset.log`,
// gated by DEBUG_MINDSET (on by default in dev, `DEBUG_MINDSET=0` silences it).
//
// It records what Memex can observe of the embed: agent-session mint outcomes and
// boot-time configuration. Inference and prompts are observed in Mindset, not here.
// NEVER pass it the org API key or a session credential — log the HTTP status only
// (std-14 never-log list).
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ENABLED = process.env.DEBUG_MINDSET !== "0";
const LOG_FILE = resolve(dirname(fileURLToPath(import.meta.url)), "../../.logs/mindset.log");

export function logMindset(event: string, fields: Readonly<Record<string, string | number | boolean>> = {}): void {
  if (!ENABLED) return;
  const line = `[mindset] ${new Date().toISOString()} ${event} ${Object.entries(fields)
    .map(([k, v]) => `${k}=${v}`)
    .join(" ")}`.trimEnd();
  console.log(line);
  try {
    mkdirSync(dirname(LOG_FILE), { recursive: true });
    appendFileSync(LOG_FILE, line + "\n");
  } catch {
    // best-effort: stdout still has it
  }
}
