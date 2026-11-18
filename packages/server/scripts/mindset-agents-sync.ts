// spec-585 (dec-7): `make mindset-agents-sync ENV=<int|prod> [APPLY=1]`
//
// Pushes the repo's in-app agent definitions (src/mindset/agents/*.md) to one Mindset
// Environment through the Mindset-Admin MCP, then proves every agent is live.
//
//   Dry run (default): prints what WOULD change, writes nothing.
//   --apply:           creates/updates/activates, then reads every agent back.
//
// Reads the org API key ONLY from MINDSET_ORG_API_KEY and never prints it. The
// Environment comes from MINDSET_ENV (a key reaches only the Environment it was
// minted in); host and org default to eu.mindset.ai / memex-ai.
import "dotenv/config";
import { loadAgentDefinitions } from "../src/mindset/agent-definitions.js";
import { createAdminMcpClient } from "../src/mindset/admin-mcp.js";
import { syncAgents } from "../src/mindset/agent-sync.js";

async function main(): Promise<number> {
  const apply = process.argv.includes("--apply");
  const apiKey = process.env.MINDSET_ORG_API_KEY?.trim();
  const env = process.env.MINDSET_ENV?.trim();
  const host = (process.env.MINDSET_HOST?.trim() || "eu.mindset.ai").replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const org = process.env.MINDSET_ORG?.trim() || "memex-ai";

  if (!apiKey) {
    console.error("MINDSET_ORG_API_KEY is not set. Export the org API key for the target Environment (it is never printed).");
    return 2;
  }
  if (!env) {
    console.error("MINDSET_ENV is not set. Name the Mindset Environment the key was minted in (e.g. original).");
    return 2;
  }

  const definitions = loadAgentDefinitions();
  const client = createAdminMcpClient({ host, org, env, apiKey });
  console.log(`Mindset agent sync → ${host}/${org}/${env} (${apply ? "APPLY" : "dry run"})`);

  const report = await syncAgents({ client, env, definitions, apply });
  for (const a of report.actions) {
    const detail = a.kind === "update" ? ` [${a.changed.join(", ") || "activate"}]${a.activate ? " → activate" : ""}` : "";
    console.log(`  ${a.handle.padEnd(18)} ${a.kind}${detail}`);
  }
  for (const h of report.humanSteps) console.log(`  ⚑ ${h.handle}: needs a human org admin in the Mindset console — ${h.step}`);
  for (const f of report.failures) console.error(`  ✗ ${f.handle}: ${f.reason}`);

  if (!apply) {
    const pending = report.actions.filter((a) => a.kind !== "unchanged").length;
    console.log(pending === 0 ? "Nothing to do." : `${pending} agent(s) would change. Re-run with --apply to write.`);
    return 0;
  }
  if (report.failures.length > 0 || report.humanSteps.length > 0) return 1;
  console.log(`All ${definitions.length} agents are live and embeddable.`);
  // An org key cannot read org settings, so this is the one readiness fact the sync
  // cannot check: without a model key for the agents' provider, every turn is refused
  // (runtime_not_configured). The live smoke (std-17) catches it.
  console.log("Reminder: the org needs a model key for the agents' model provider (Mindset console → Settings → Model keys).");
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    // Never echo the environment; the client's errors carry no key.
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  },
);
