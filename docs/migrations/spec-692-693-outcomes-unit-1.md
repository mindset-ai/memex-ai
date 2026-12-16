# Deploy runbook: spec-693 (MCP-led onboarding) and spec-692 (Outcomes, Unit 1)

One release carries both Specs. This page is the owner's list of what to do around that
release, in order, for int first and then prod. It sits beside the general deploy runbook
(std-26) and does not replace it: the normal int → prod sequence, smoke and approval gates
still apply. The matching entry is under `## Unreleased` in [`CHANGELOG.md`](../../CHANGELOG.md).

Nothing below needs a secret written into this repo. Every key goes straight into Secret
Manager.

## What ships

| Migration | Spec | What it does |
|---|---|---|
| `0224_spec693_setup_token_unused_expiry` | spec-693 | `mcp_tokens.unused_expires_at`: a setup token minted on Copy expires if it is never used |
| `0225_spec692_outcome_events` | spec-692 | the Outcome events tables, a measure on a milestone criterion (`milestone_acs.measure_*`), `memex_emission_keys.kind` |
| `0226_spec692_outcome_events_retention` | spec-692 | the `outcome_events_owner` role, the `outcome_events_partitions` schema, the 90-day prune |
| `0228_spec692_outcome_forwarder_cursor` | spec-692 | the forwarder's own cursor, and the forwarder's partial index on `usage_events` |

There is no 0227. The number was planned for a migration that turned out not to be needed;
every runner applies `drizzle/*.sql` in filename order, so the gap changes nothing
(`packages/server/src/db/.ee/outcomes/migration-chain.spec-692.integration.test.ts`). Each
has a revert in `drizzle/reverts/`; to roll back, run them newest first: 0228, 0226, 0225, 0224.

## Before the release

### 1. Build the forwarder's index by hand (int, then prod)

0228 refuses to build `usage_events_outcome_forward_idx` inside the migration on a table of
more than about 50,000 rows, because a plain `CREATE INDEX` would lock `usage_events` for the
whole build [per std-39 cl-20]. Build it first, outside the release, with `CONCURRENTLY`
(blocks no reads or writes). Through the Cloud SQL proxy, as the migration user:

```sh
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f packages/server/drizzle/out-of-band/0228_spec692_outcome_forward_index_prep.sql
```

The last row it prints must read `valid = t`. If it reads `f`, run
`DROP INDEX CONCURRENTLY usage_events_outcome_forward_idx;` and run the file again. It is safe
to re-run. Do int, then prod, each before that environment's deploy.

### 2. Check spec-693's settings

- `getting-started` (spec-693) and `outcome-events` (spec-692) become reserved `/api` roots,
  so neither can be a namespace slug. Before deploying, check no namespace already uses one:
  `SELECT id, slug FROM namespaces WHERE slug IN ('getting-started', 'outcome-events');`
  returns no rows.
- spec-693's emails send only with `ACTIVATION_EMAILS_ENABLED` on. In prod, set it in the
  `memex-prod-deploy-env` secret if it is not already on (it rides deploy-config.sh).

## The release

### 3. Deploy, with migration 0224 first

Deploy as usual. The deploy runs the pending migrations in order, so 0224 (spec-693) goes
first and then 0225, 0226 and 0228. Nothing in spec-692 is visible or sends anything yet:
the page's allow-list is empty and the forwarder has no key.

## After the release

### 4. Let the partition job own the Outcome events partitions

`scripts/partition-maintenance/deploy-partition-job.sh` prints the grant. Run it as the
migration user, once per environment, after 0226 has shipped:

```sql
GRANT outcome_events_owner TO "<partition job login>" WITH INHERIT FALSE, SET TRUE;
```

Until it is granted, every run of the partition job fails with
`outcomeEvents.reason "role_not_settable"` and the job alerts. That is by design: retention
must not lapse silently. Expect that alert between the deploy and this step.

### 5. Turn on the forwarder: a sending key, two secrets, one address

1. **Create an Outcome events sending key** in the Memex that holds ms-11
   (`mindset-prod/memex-building-itself`). There is no screen for it in this release; a member
   of that Memex calls the REST route with their signed-in session:
   `POST /api/mindset-prod/memex-building-itself/outcome-sending-keys` with body
   `{"name": "memex <env> forwarder"}`. The response holds the key (`mxk_…`) once and never
   again. Paste it straight into the next command.
2. **Create the two secrets** in the environment's project and grant the runtime service
   account `roles/secretmanager.secretAccessor` on each (the same steps as the Mixpanel
   secret; the commands are in the comment in `packages/server/deploy.sh`):
   - `memex-outcome-events-sending-key`: the key from step 1;
   - `memex-outcome-subject-hash-key`: a fresh random value (`openssl rand -hex 32`). It keys
     the hash of the user id. It is never the sending key.
3. **Set `OUTCOME_EVENTS_URL`** in the `memex-<env>-deploy-env` secret, to the origin of the
   Memex that receives the events (prod: `https://memex.ai`).

The server sends only when all three are present; deploy.sh wires the two secrets only when
both exist. Redeploy so the services pick them up. The deploy prints
`✓ Outcome events secrets present`.

Int and prod each send their own onboarding steps. Point int at a Memex you are content to
fill with int's test signups, or leave int without the secrets.

### 6. Open the hidden page for that Memex

Set `OUTCOME_PAGE_MEMEXES` in the `memex-<env>-deploy-env` secret to
`mindset-prod/memex-building-itself` and redeploy. Unset or empty means no Memex: the page
answers not-found everywhere. The page is
`/mindset-prod/memex-building-itself/measured-outcomes/ms-11`. Nothing links to it.

### 7. Set the eight measures on ms-11

Each forwarded event name becomes one behaviour's measure, through the agent:
`milestone(verb: "measure", ref: "…/milestones/ms-11/acs/ac-N", measure: { eventKey, target, windowDays })`.
The eight event keys are `account.created`, `auth.email_verified`, `setup.completed`,
`connect.install_action`, `mcp.connected`, `mcp.tool_called`, `activation.first_agent_result`
and `task.created` (`OUTCOME_FORWARDED_USAGE_EVENT_NAMES`). One behaviour per event key, so
ms-11 needs eight criteria; it has four today. Add the missing criteria first
(`milestone(verb: "ac")`).

Until an event key is some behaviour's measure, the endpoint refuses its events as
`unknown_event_key`, and the live forwarder moves on. That is why the replay comes next.

### 8. Then run the replay

Once the eight measures are set, send everything recorded since 18 November 2026, in the
same environment as the server (the three Outcome values set):

```sh
pnpm --filter @memex/server exec tsx scripts/.ee/outcomes/replay-usage-events.ts
```

It goes through the same sink as the live forwarder and never moves the live cursor. The
endpoint counts an event id once, so running it twice, or again after it stopped part-way,
changes no count. Re-run it after adding a measure later to pick up events refused before.
With a value missing it sends nothing and says which.

## Later

### 9. Move `/api/outcome-events*` to memex-ingest at the load balancer

Today memex-api serves `/api/outcome-events` and `/api/outcome-events/batch`, and memex-ingest
runs the drain (`MEMEX_INGEST_WORKER=1`). Route both paths to memex-ingest at the load
balancer, as `/api/test-events` is, when the volume justifies it. No code change is needed.

## Known limits

- The per-minute rate limit (600 accepted events per Memex per minute) is counted per server
  instance. With N instances serving the route, a Memex can get up to N times that through.
- The replay paces itself to stay under that limit on one instance (`--pause-ms`).
