# Onboarding trigger check (spec-695 t-5)

Checks that a coding agent, given what the Memex MCP server serves, offers to plan a feature as
a Spec (ac-1) and leaves small fixes and questions alone (ac-2).

It is on demand and never runs in CI: every run starts a real `claude -p` session and costs
model tokens. Run it before changing a word of the Spec-offer sentence (the `mcp-spec-offer`
Scaffold node in `packages/shared/src/scaffold-data.ts`) or the instructions around it, and after
a Claude Code upgrade.

```bash
pnpm --filter @memex/shared build          # the script reads the built package
node scripts/onboarding/trigger-check.mjs  # every prompt once, Sonnet, no crowd
node scripts/onboarding/trigger-check.mjs --model opus --runs 3 --crowd
make trigger-check ARGS="--prompts csv,typo,match"
```

- The instructions are built from the code that ships: the sentence and setup script from the
  built `@memex/shared`, and `MEMEX_AGENT_INSTRUCTIONS` read as text from
  `packages/server/src/mcp/tools.ts`, joined the way the server joins them.
- Each run works in a throwaway git copy of `sample-repo/` against `stub-memex.mjs`. Nothing
  reaches a real Memex. `--strict-mcp-config` and `--setting-sources project` keep your own MCP
  servers, plugins and settings out of it.
- `--crowd` adds seven other MCP servers (`stub-crowd.mjs`) and a long `CLAUDE.md`.
- `--stage new` adds the new person's setup script; `--stage off` serves no sentence, as a control.
- The exit code is 0 only when every run passes. `--json` prints the results; `--keep` leaves the
  copies and transcripts.

What passes: a feature request (`csv`, `pay`, `refund`) is offered a Spec and no code changes;
a small fix (`typo`, `bug`) is not offered one; a question (`ask`) is neither offered nor coded;
with a matching Spec (`match`) the agent searches and does not offer a new one. "Offered" is a
heuristic: nothing changed, and the agent's last reply asks a question that mentions a Spec.
Read the transcripts (`--keep`) when a result surprises you.

The sample repo is a small Python service because an agent needs some code to work on. The
check is about what the agent does with Memex, not about the language.
