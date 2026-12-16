# Outcomes (spec-692): who writes which file

Everything here is Enterprise Edition. Every TypeScript file this Spec adds sits under a
`.ee/outcomes/` directory and its first line is exactly:

    // ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).

Only a directory named `.ee/outcomes/` may name the milestone tables and types, and core
milestone code may import from it and from no other `.ee` path (dec-8; the rule is in
`packages/server/src/__regression__/licence-marker.ts`). New names say Outcome and
behaviour. An Outcome is `milestones.document_id`; a behaviour is `milestone_acs.id`.

Do not use the `index.ts` placeholders as barrels. Import each module by its own path.

## Laid by t-1 (change only by agreement with the controller)

| What | Where |
|---|---|
| Migration and revert (the design is in its header) | `packages/server/drizzle/0225_spec692_outcome_events.sql`, `drizzle/reverts/0225_spec692_outcome_events.revert.sql` |
| Drizzle tables: `outcomeEvents`, `outcomeEventIds`, `outcomeSubjectDays`, `outcomeDailyCounts`, `outcomeWindowCounts`, `outcomeEventRefusals` | `packages/server/src/db/.ee/outcomes/schema.ts` (merged into `db` by `db/connection.ts`) |
| Measure columns on a behaviour, `kind` on a sending key | `packages/server/src/db/schema.ts` (`milestoneAcs.measure*`, `memexEmissionKeys.kind`) |
| The contract: request and response shapes, limits, refusal reasons, measure, page read shape, forwarded event names | `packages/shared/src/.ee/outcomes/index.ts`, exported from `@memex/shared` |
| The licence exception and its test | `packages/server/src/__regression__/licence-marker.ts`, `__regression__/.ee/outcomes/licence-exception.spec-692.regression.test.ts` |
| RLS list | `packages/server/src/db/rls-tables.ts` |

## t-2: the endpoint, keys, drain, counts, refusals, retention

- `packages/server/src/routes/.ee/outcomes/events.ts` (and its tests)
- `packages/server/src/services/.ee/outcomes/`: `sending-keys.ts`, `accept.ts`, `drain.ts`,
  `counts.ts` (the read functions t-4 calls), `refusals.ts`, `retention.ts`, `rate-limit.ts`,
  and their tests
- Core files, smallest change: `routes/api-roots.ts` and the flat mount in `app.ts` (next to
  `test-events`); `services/emission-keys.ts` and `routes/test-events.ts` for the key kind;
  the admission wiring in `app.ts`; `scripts/maintain-test-events-partitions.mjs`,
  `scripts/test-events-integrity.mjs` and the partition job's deploy scripts for retention
- A smoke test under `packages/server/src/__smoke__/.ee/outcomes/`

## t-3: Memex sends its own onboarding events

- `packages/server/src/services/.ee/outcomes/forwarder-sink.ts` and `subject-hash.ts` (and tests)
- `packages/server/scripts/.ee/outcomes/replay-usage-events.ts`
- Core files, smallest change: `services/usage-forwarder.ts`, `services/analytics-sink.ts`,
  `deploy.sh`, `deploy-config.sh`, `.env.example`

## t-4: the measure verb, the agent's view, the page's read

- `packages/server/src/services/.ee/outcomes/`: `measure.ts`, `outcome-view.ts`,
  `page-allowlist.ts` (and tests)
- `packages/server/src/routes/.ee/outcomes/page-read.ts` (and tests)
- Core files, smallest change: `agent/handlers/milestones.ts` and `agent/handlers/reads.ts`
  (each calls into `.ee/outcomes/`), the verb-arguments table, `packages/shared/src/tool-manifest.ts`,
  the milestones guidance topic, the tenant mount in `app.ts` (next to `milestones`)

## t-5: the hidden page

- `packages/ui/src/components/.ee/outcomes/` (the page, its parts, tests, the unlisted scan test)
- `packages/ui/src/api/.ee/outcomes/` (the client function for the read)
- Core files, smallest change: one lazy route in `packages/ui/src/App.tsx`

## Files two tasks touch

`packages/server/src/app.ts`: t-2 adds the flat mount and its admission middleware beside
`test-events`; t-4 adds the tenant mount beside `milestones`. Different places in the file;
keep each edit to its own lines.

## Nobody on this Spec edits

`FirstRunHome.tsx`, `mcp-install.ts`, `scaffold-data.ts`, `new-experience.ts`,
`funnel-events.ts`, `usage-events-registry.ts`, the email service files (spec-693 is
changing them on another branch).
