# Changelog

All notable changes to this project are documented here. The format is loosely based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

### Added

- **MCP-led onboarding (spec-693).** Getting Started is one command to copy and four things to say. The setup token in the command is minted only when the person clicks Copy (`POST /api/getting-started/setup-command`) and expires if it is never used (`mcp_tokens.unused_expires_at`, migration `0224`). Once the agent connects, the MCP server tells it the person is new and how to guide them. One email tells a person who connected and made nothing what to say to their agent, and another follows up a copied command that never connected. The Getting Started goal cards and their Scaffold prompts are removed. `getting-started` is now a reserved `/api` root, so it cannot be a namespace slug.
- **Outcomes, Unit 1 (spec-692, Enterprise Edition).** An agent can give a milestone criterion (a behaviour) a measure, an event key, a target and a window, with `milestone(verb: "measure")`, and read the numbers with `get({ view: "measures" })`. A server sends events with one call to `POST /api/outcome-events` (or `/batch`) and an Outcome events sending key (`POST /api/:ns/:mx/outcome-sending-keys`; a test-results key is refused there and an Outcome key is refused by `/api/test-events`). Events are counted once per event id, refusals are stored per hour with a reason the sender can act on, raw events are kept 90 days in daily partitions and the daily and window counts outlive them. A hidden page, `/:ns/:mx/measured-outcomes/ms-N`, shows each measured behaviour as a step with its people and events against its target and a line by day; it is linked from nowhere, shown only in the Memexes named in `OUTCOME_PAGE_MEMEXES` (default none) and only to members. Memex's own server forwards its onboarding steps for external people to its Outcome events address when `OUTCOME_EVENTS_URL` and two secrets are set, and a one-off replay sends the period since 18 November 2026. Migrations `0225`, `0226` and `0228` (no `0227`); `0228` needs an index built by hand first. `outcome-events` is now a reserved `/api` root. The milestone licence guards allow `.ee/outcomes/` only (dec-8).

Deploy steps for both, in order: [`docs/migrations/spec-692-693-outcomes-unit-1.md`](docs/migrations/spec-692-693-outcomes-unit-1.md).

### Breaking changes

- **Phase renamed: `plan` → `specify` (spec-181).** The second Spec pipeline phase is now `specify` at every surface — DB `documents.status`, `org_scaffold_additions.target_phase`/`target_transition`, shared types, MCP tools, agent prompts, and the React UI. The pipeline reads `draft → specify → build → verify → done`. **Hard break, no alias:** MCP calls passing `status:"plan"` (e.g. `update_doc`, `publish_spec`, `assess_spec({target:"plan"})`, `list_docs({statusIn:["plan"]})`) now return a structured error naming the rename — re-read `tools/list` and send `specify` instead. `publish_spec` defaults to landing on `specify`. Live rows are migrated by `packages/server/drizzle/0078_plan_to_specify.sql` (tested revert in `drizzle/reverts/`). Section prose/bodies are untouched, and the `plan` / `plan_revision` comment types and the `execution_plan` docType are unaffected. Standards std-11, std-15, std-18, std-19, std-20, std-21, std-25, std-28 amended.

## 3.0.0 - TBD

### Breaking changes

- **MCP tools renamed:** `assess_brief` → `assess_spec`, `publish_brief` → `publish_spec`. Old names return JSON-RPC "tool not found".
- **URL paths migrated:** `/<ns>/<mx>/briefs/b-N` → `/<ns>/<mx>/specs/spec-N`. Old URLs return HTTP 301 Permanent Redirect.
- **`memex-ai` CLI bumped to 3.0.0** to reflect the MCP tool-name change.
- **Schema:** `documents.doc_type='brief'` rows migrated to `doc_type='spec'` by `packages/server/drizzle/0065_brief_to_spec.sql`.
- **Standards:** std-19 added ("Specs are spec-driven development's canonical artifact"). std-1, std-10, std-15 amended.

See the operator runbook for upgrade/rollback steps and verification: [`docs/migrations/b-105-brief-to-spec.md`](docs/migrations/b-105-brief-to-spec.md).
