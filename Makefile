# ──────────────────────────────────────────────────────────────
# Memex App — Task Runner
# ──────────────────────────────────────────────────────────────
# Recipes run under bash, not the platform /bin/sh.
#
# make defaults to /bin/sh, which on Ubuntu (every CI runner) is dash. Several
# recipes source scripts/deploy-config.sh, and that script is bash — it uses
# ${BASH_SOURCE[0]}, `[[ ]]`, and `source`. Under dash all three fail, and the
# failures are NOT fatal, so the recipe carries on with the config unloaded.
#
# Observed in the 2026-08-12 prod deploy (run 31615268013), during the post-deploy
# smoke step:
#     /bin/sh:  62: scripts/deploy-config.sh: Bad substitution
#     /bin/sh: 119: scripts/deploy-config.sh: source: not found
# Line 119 is the one that applies the fetched config, so PUBLIC_HOST was never
# set — while the script had already printed "source=SECRET-MANAGER", making it
# look like the config had been read. The smoke still hit the right host, for
# reasons nobody chose. That is spec-518's own defect one layer down: a config
# that announces itself and applies nothing (spec-518 issue-5).
#
# Deliberately SHELL only — no `.SHELLFLAGS` change. Adding `-o pipefail` was
# tempting and would have been a regression: recipes here pipe into `head`, which
# closes the pipe early and SIGPIPEs the producer, so pipefail would fail recipes
# that work correctly today. Fixing the shell is this change; tightening error
# semantics is a separate decision with its own blast radius.
SHELL := /bin/bash
# ──────────────────────────────────────────────────────────────
# Usage:
#   make test                Run all tests
#   make test-unit           Unit tests only (mocked, fast)
#   make test-integration    Integration tests (needs local Postgres)
#   make test-api            API / E2E tests (needs local Postgres)
#   make test-security       Security hardening tests (needs local Postgres)
#   make test-perf           Performance/concurrency tests (needs local Postgres)
#   make test-regression     Regression guards (URL shape, instructions cap, etc.)
#   make test-server         All server tests
#   make test-ui             UI unit/component tests (vitest)
#   make e2e                 Playwright e2e journeys (boots server + UI itself)
#   make e2e-cold            e2e against a throwaway freshly-migrated DB (CI parity)
#   make smoke               One-line health curl against $SMOKE_URL
#   make smoke-int           Post-deploy smoke suite against https://int.memex.ai (pure HTTP)
#   make smoke-prod          Post-deploy smoke suite against https://memex.ai (pure HTTP)
#   make smoke-int-with-db   Like smoke-int + telemetry tier (cloud-sql-proxy → mcp_tool_calls)
#   make smoke-prod-with-db  Like smoke-prod + telemetry tier
#   make dev                 Start server + UI in parallel
#   make build               Build all packages
#   make db-migrate          Run database migrations
#   make typecheck           TypeScript type checking
# ──────────────────────────────────────────────────────────────

.PHONY: mindset-agents-sync smoke-agents-live test test-unit test-integration test-api test-security test-perf test-regression test-rls \
        test-server test-ui e2e e2e-cold e2e-preflight smoke smoke-int smoke-prod smoke-int-with-db smoke-prod-with-db \
        dev build db-migrate db-seed typecheck lint \
        check check-url-shape check-node check-node-pins standards-check standards-gen standards-sync affected prove-concurrent trigger-check help

# ── Fast offline lane (spec-512) ─────────────────────────────

## The sub-minute guard battery: no database, no network. This is what replaces
## "push and wait for CI" as the tight feedback loop. Everything here is a pure
## static check — anything needing Postgres belongs in `make test`.
check: check-url-shape check-portable-surface check-no-detector check-pg-declaration check-package-coverage check-guard-skips check-node-pins check-comment-citations check-journey-milestone-vocab check-guidance-refs check-isolation check-lazy-sdks check-test-event-latest-reads lint standards-check
	@test -n "$$(node scripts/ci/workspace-alloc.mjs --all)" || \
		{ echo "✗ workspace allocator failed or printed nothing — see scripts/ci/workspace-alloc.mjs"; exit 1; }
	@echo "✓ offline guard battery passed"

## Which suites are worth running for your current diff (advisory — CI still
## runs the full matrix). An unrecognised path widens to everything, never to
## nothing. Server/ui suites narrow to the test files the diff reaches (spec-616 dec-5);
## `ARGS=--whole` keeps whole suites. `make affected ARGS=--json` for machine-readable output.
affected:
	@node scripts/ci/affected-tests.mjs $(ARGS)

## spec-616 t-1 (dec-1, ac-17) — time the local test lanes, median of 3, refusing a
## busy machine unless ARGS=--force. Results in .measurements/ (git-ignored). Slow: a
## full run takes tens of minutes. Lanes and flags: see the script's header.
measure-tests:
	@node scripts/measure-tests.mjs $(ARGS)

## spec-695 t-5 — does a coding agent offer a Spec on feature requests, given what the MCP
## server serves? On demand only: it runs real `claude -p` sessions and costs tokens. Needs
## `pnpm --filter @memex/shared build`. Options: see scripts/onboarding/README.md.
trigger-check:
	@node scripts/onboarding/trigger-check.mjs $(ARGS)

## Prove two working copies run concurrently without collisions (spec-512 ac-1).
## PROVE_E2E=1 adds the two-full-suite tier.
prove-concurrent:
	@bash scripts/ci/prove-concurrent-workspaces.sh

# ── Tests ────────────────────────────────────────────────────

## Run all tests across all packages
test: check-url-shape test-server

## spec-613 t-1 (ac-2) — refuse to run on a Node major other than .nvmrc's.
## Major only: a patch bump on your machine is not drift. Prerequisite of dev,
## the test suites and e2e — NOT of `make check`, which inspects the tree, not
## the Node you happen to run. CI reads .nvmrc itself (node-version-file).
check-node:
	@node scripts/ci/check-node.mjs

## spec-613 t-2 (ac-1, ac-6) — every workflow reads .nvmrc instead of pinning
## `node-version:`, and every Dockerfile `FROM node:N` + engines.node agree with
## its major. Twinned in the @memex/shared suite [per std-2], because `make
## check` runs in no CI job.
check-node-pins:
	node scripts/ci/check-node-pins.mjs

## URL-shape lint (Layer B regression guard per std-2)
check-url-shape:
	node scripts/check-url-shape.mjs

# spec-524 ac-11 — the Postgres server is read, never guessed [per std-50].
check-pg-declaration:
	node scripts/ci/check-pg-server-declaration.mjs

## spec-551 t-7 — std-22's portable surface carries no bare entity handle. Offline by
## measurement, not by hope: the collector reaches the live tool registry (which imports
## the DB module) yet needs no DATABASE_URL, because nothing queries during collection.
## Costs ~1.8s, so it is the heaviest item in this lane — see std-22 cl-66, which asked
## for exactly this guard. Its twin lives in the vitest suite
## (portable-surface.portability.test.ts) so bypassing the hook does not bypass the rule.
check-portable-surface:
	cd packages/server && npx tsx scripts/check-portable-surface.ts

## spec-566 t-10 (dec-8, ac-25) — the done-gate carries no change detector. dec-8 chose
## to close the second door rather than detect changes, and that choice is invisible in
## the code it produced: the gate is simply simple. A later reader adds a diff or a hash
## FOR SAFETY and reintroduces the false-positive class the decision eliminated. Offline
## by construction — pure file reads, no DB, no network. Twinned with
## src/__regression__/no-detector.regression.test.ts [per std-2's pattern]: this lane is
## what a developer meets before a push (pre-push skips `make check`), the suite lane is
## what survives someone bypassing the hook.
check-no-detector:
	cd packages/server && npx tsx scripts/check-no-detector.ts

## spec-570 (dec-3, ac-11/ac-13/ac-14) — every workspace package with a `test`
## script is accounted for, and "runs somewhere" stays distinct from "gates".
## @memex/shared (876 tests) and @memex/extractor (62) ran in no CI job and no
## git hook for three and a half months; the b-67 gate inside shared's suite had
## never passed in the repository's history. Wiring those two fixed today —
## nothing asserted the NEXT package would be reachable from CI, which was the
## actual root cause. Offline by construction: reads package.json files, no DB,
## no network. Twinned with src/__regression__/package-test-coverage.regression
## .test.ts [per std-2's pattern]: this lane is what a developer meets before a
## push (pre-push skips `make check`), the suite lane is what survives someone
## bypassing the hook.
check-package-coverage:
	node scripts/ci/package-test-coverage.mjs

## spec-511 t-4 (dec-5, ac-15) — no tool-surface guard carries a skip/todo/only
## marker. spec-14's count guard died as an `it.skip`; the twin runs in the
## @memex/shared suite, because `make check` runs in no CI job.
check-guard-skips:
	node scripts/ci/check-guard-skips.mjs

## spec-581 — a comment that cites a file must point at a file that exists
## (existence only: nothing checks the file says what the comment claims). The
## twin runs in the @memex/shared suite and as its own step in the CI shared job.
check-comment-citations:
	node scripts/ci/check-comment-citations.mjs

## spec-582 (ac-4) — "milestone" means a delivery Milestone; the onboarding journey
## says journeyMilestone. Fails on the journey-specific forms anywhere under
## packages/ (`milestones.` + a journey key, getUserMilestones, milestoneStepIds,
## *_MILESTONE_STEP_IDS) and on any bare milestone(s) under the journey, onboarding
## and Home paths, allowing only the named exceptions (by path + pattern). Offline by
## construction: `git ls-files` + file reads. The twin runs in the @memex/shared
## suite (journey-milestone-vocab.spec-582.test.ts), because `make check` runs in no
## CI job.
check-journey-milestone-vocab:
	node scripts/ci/check-journey-milestone-vocab.mjs

## spec-598 (dec-7, ac-19) — agent guidance names only calls and topics that exist. For
## each manifest entry setting `guidanceTopic` (only `milestone` today) it reads that topic,
## the milestone footer blocks, the Spec line and the outside-Plan prompt line, plus the
## connect-time instructions, and fails on a tool, verb, view or `of` missing from
## toolManifest, or a topic get_information does not serve. Reads @memex/shared's built
## dist (it refuses a stale one) and tools.ts's source: offline, no DB, no network. The
## twin runs in the server suite (guidance-refs.spec-598.regression.test.ts), because
## `make check` runs in no CI job.
check-guidance-refs:
	node scripts/ci/check-guidance-refs.mjs

## spec-616 t-4 (dec-3, ac-11) — per-file module isolation stays on: no vitest
## config or command turns it off (forms listed in the script). The twin runs in
## the @memex/shared suite, because `make check` runs in no CI job.
check-isolation:
	node scripts/ci/check-isolation.mjs

## spec-616 t-9 (dec-3 part A, ac-9) — openai, cohere-ai, @slack/web-api and
## @google-cloud/kms load at first use, never statically. Twin in @memex/shared.
check-lazy-sdks:
	node scripts/ci/check-lazy-sdks.mjs

## spec-676 (ac-5) — no server read returns per-test rows of test_event_latest scoped
## by memex_id only; it fails if a known reader is not found. Twin in @memex/shared.
check-test-event-latest-reads:
	node scripts/ci/check-test-event-latest-reads.mjs

## Server: unit tests only (mocked, no DB required)
test-unit:
	pnpm --filter @memex/server test:unit

## Server: integration tests (requires local Postgres)
test-integration:
	pnpm --filter @memex/server test:integration

## Server: API / E2E tests (requires local Postgres)
test-api:
	pnpm --filter @memex/server test:api

## Server: security hardening tests (auth, cross-account, injection, tokens)
test-security:
	pnpm --filter @memex/server test:security

## Server: performance/concurrency tests (requires local Postgres)
test-perf:
	pnpm --filter @memex/server test:perf

## Server: regression guards (e.g. URL shape, instructions cap, mutate coverage)
test-regression:
	pnpm --filter @memex/server test:regression

## Server: restricted-role RLS suite (spec-440) — connects the singleton AS the
## non-owner `memex_app` role so tenancy/seed writes are SUBJECT to RLS, making a
## missing app.memex_id fail in CI instead of only in prod. Requires local Postgres.
test-rls:
	pnpm --filter @memex/server test:rls

## Server: all test types
test-server: check-node
	pnpm --filter @memex/server test

## UI: unit/component tests (vitest)
test-ui: check-node
	pnpm --filter @memex/ui test

## UI: Playwright e2e journeys — the PR-gate tier (spec-172). Boots server (8090) + UI
## (5173) itself via the Playwright webServer block; needs local Postgres running.
## Runs against your dev DB; use e2e-cold for the CI posture. Extra args via ARGS,
## e.g. `make e2e ARGS="journey-18 --headed"`.
##
## spec-512 C1: this target gets the SAME workspace arming as e2e-cold. It was
## originally left bare, and adversarial review reproduced the original incident on
## it end-to-end: with no MEMEX_WORKSPACE_ID, playwright.config.ts falls back to the
## literal 5173/8090 AND e2e/global-setup.ts's guard early-returns (it has nothing to
## compare against), so a second worktree silently adopts the first's servers and the
## shared dev database — reporting PASS. It is the command developers run while
## iterating, so it was the most exposed target, not the least.
## E2E_API_URL / E2E_BASE_URL must be set ALONGSIDE the ports. Journeys read the
## API host two different ways — some as `E2E_SERVER_PORT ?? 8090`, others as
## `E2E_API_URL ?? "http://localhost:8090"` — so setting only the ports leaves the
## second group pointing at the OLD hardcoded 8090 while the server listens on the
## derived port. Caught by journey-45 failing `ECONNREFUSED ::1:8090`; a defect
## this Spec's own port derivation introduced.
e2e: e2e-preflight
	MEMEX_WORKSPACE_ID="$(E2E_WS_ID)" \
		E2E_SERVER_PORT="$(E2E_API_PORT)" E2E_UI_PORT="$(E2E_UI_PORT_)" \
		E2E_API_URL="http://localhost:$(E2E_API_PORT)" \
		E2E_BASE_URL="http://localhost:$(E2E_UI_PORT_)" \
		pnpm --filter @memex/ui test:e2e $(ARGS)

## UI: e2e against a throwaway, freshly-migrated database — exact CI parity (std-28).
## Fast path: migrations are replayed ONCE into memex_e2e_template (rebuilt only when
## the drizzle/*.sql set changes — detected via a hash stored as the template DB's
## COMMENT), then memex_e2e is cloned from it with `createdb -T` (near-instant).
## Never touches the dev `memex` database.
## spec-512 dec-3: every e2e resource name and port is DERIVED from a hash of this
## workspace's path by the single allocator (scripts/ci/workspace-alloc.mjs), so two
## worktrees can run e2e at the same time. These used to be the literals `memex_e2e`
## and `memex_e2e_template`, which meant a second worktree's `dropdb` destroyed the
## first one's database mid-run. Overrides (E2E_DATABASE_URL, E2E_SERVER_PORT,
## E2E_UI_PORT) still win — the allocator honours them.
# ── The local Postgres server, declared once (spec-524 dec-2 / dec-7) ─────────
# PGHOST / PGPORT / PGPASSWORD are libpq's OWN variables, which is the whole
# reason dec-2 chose them: exporting them here steers the allocator, the server
# tier's resolver, AND the bare psql/dropdb/createdb calls below — those last
# ones without being edited at all, because libpq reads them itself.
#
# The values live in the repo-root .env (gitignored, template in .env.example),
# so the declaration is bound to THIS repository. It is deliberately not a line
# in a shell profile: an exported PGPORT would steer every psql the developer
# runs all day, including one aimed at something that matters (ac-19).
#
# `?=` keeps precedence honest — a value already in the environment wins, and
# .env only fills the gap. Only non-empty values are exported, so an absent
# declaration leaves libpq and postgres-js on their own defaults rather than
# being handed an empty string (spec-524 ac-9: unset must behave exactly as CI).
#
# Read line-by-line rather than `-include .env`: that file holds arbitrary
# secrets, and make would try to parse every one of them as a make variable.
PGHOST     ?= $(shell sed -n -E 's/^[[:space:]]*PGHOST=//p'     .env 2>/dev/null | tail -1)
PGPORT     ?= $(shell sed -n -E 's/^[[:space:]]*PGPORT=//p'     .env 2>/dev/null | tail -1)
PGPASSWORD ?= $(shell sed -n -E 's/^[[:space:]]*PGPASSWORD=//p' .env 2>/dev/null | tail -1)
ifneq ($(strip $(PGHOST)),)
export PGHOST
endif
ifneq ($(strip $(PGPORT)),)
export PGPORT
endif
ifneq ($(strip $(PGPASSWORD)),)
export PGPASSWORD
endif

# The host the e2e-cold recipe's psql/dropdb/createdb calls connect to. An explicit
# `-h localhost` there OVERRIDES libpq's PGHOST, so a declared PGHOST was read by
# the allocator and the server but silently ignored by these six calls. Defaults
# to localhost (CI's TCP posture) only when nothing is declared. Seen on Windows +
# Docker Desktop, where `localhost` resolves to ::1 first and the connection hangs
# with no output; PGHOST=127.0.0.1 in .env is the fix, and it has to be honoured.
E2E_PGHOST := $(or $(strip $(PGHOST)),localhost)

# $(shell) turns a failed or silent allocator into an empty string, and an empty
# port or database name sends Playwright back to its literal defaults: the
# spec-512 false pass, where a run tests another workspace's servers and reports
# green. So every recipe that uses these values first refuses an empty one.
# Usage, as a recipe line: $(call require-alloc,name=$(VALUE) name2=$(VALUE2))
define require-alloc
@for v in $(1); do case "$$v" in *=) printf '%s\n' "✗ workspace allocator printed nothing for $${v%=} — refusing to fall back to a default." "  Run: node scripts/ci/workspace-alloc.mjs --all" "  Check: scripts/ci/workspace-alloc.mjs" >&2; exit 1;; esac; done
endef

E2E_DB_NAME  := $(shell node scripts/ci/workspace-alloc.mjs e2e-database-name)
E2E_TPL_NAME := $(shell node scripts/ci/workspace-alloc.mjs e2e-template-name)
E2E_COLD_DB  := $(shell node scripts/ci/workspace-alloc.mjs e2e-database-url)
E2E_TPL_DB   := $(shell node scripts/ci/workspace-alloc.mjs e2e-template-url)
E2E_WS_ID    := $(shell node scripts/ci/workspace-alloc.mjs workspace-id)
E2E_API_PORT := $(shell node scripts/ci/workspace-alloc.mjs e2e-api-port)
E2E_UI_PORT_ := $(shell node scripts/ci/workspace-alloc.mjs e2e-ui-port)

e2e-cold: e2e-preflight
	@HASH=$$(cat packages/server/drizzle/*.sql | shasum -a 256 | cut -d' ' -f1); \
	CUR=$$(psql -h '$(E2E_PGHOST)' -U postgres -At -c \
		"SELECT shobj_description(oid, 'pg_database') FROM pg_database WHERE datname = '$(E2E_TPL_NAME)'" \
		postgres 2>/dev/null); \
	if [ "$$CUR" != "$$HASH" ]; then \
		echo "⏳ (Re)building e2e template DB $(E2E_TPL_NAME) — migration set changed"; \
		dropdb --if-exists -h '$(E2E_PGHOST)' -U postgres $(E2E_TPL_NAME) || exit 1; \
		createdb -h '$(E2E_PGHOST)' -U postgres $(E2E_TPL_NAME) || exit 1; \
		for f in packages/server/drizzle/*.sql; do \
			psql -v ON_ERROR_STOP=1 "$(E2E_TPL_DB)" -f "$$f" > /dev/null || exit 1; \
		done; \
		psql -h '$(E2E_PGHOST)' -U postgres -c "COMMENT ON DATABASE $(E2E_TPL_NAME) IS '$$HASH'" postgres > /dev/null || exit 1; \
	else \
		echo "✓ e2e template DB $(E2E_TPL_NAME) up to date"; \
	fi
	@# --force (spec-512): a lingering e2e server from an interrupted run holds the
	@# database and blocks a plain dropdb, aborting the whole run. The vitest tier
	@# already does this (vitest.global-setup.ts uses DROP DATABASE ... WITH FORCE);
	@# the e2e tier had not inherited it.
	dropdb --if-exists --force -h '$(E2E_PGHOST)' -U postgres $(E2E_DB_NAME)
	createdb -h '$(E2E_PGHOST)' -U postgres -T $(E2E_TPL_NAME) $(E2E_DB_NAME)
	DATABASE_URL="$(E2E_COLD_DB)" E2E_DATABASE_URL="$(E2E_COLD_DB)" \
		MEMEX_WORKSPACE_ID="$(E2E_WS_ID)" \
		E2E_SERVER_PORT="$(E2E_API_PORT)" E2E_UI_PORT="$(E2E_UI_PORT_)" \
		E2E_API_URL="http://localhost:$(E2E_API_PORT)" \
		E2E_BASE_URL="http://localhost:$(E2E_UI_PORT_)" \
		pnpm --filter @memex/ui test:e2e $(ARGS)

## Refuse to start an e2e run that would silently test the wrong code (spec-512).
## Checks: foreign server holding our port, PGPASSWORD hang, stale @memex/shared
## build, and where AC emission would land.
e2e-preflight: check-node
	$(call require-alloc,workspace-id=$(E2E_WS_ID) e2e-api-port=$(E2E_API_PORT) e2e-ui-port=$(E2E_UI_PORT_) e2e-database-name=$(E2E_DB_NAME) e2e-template-name=$(E2E_TPL_NAME) e2e-database-url=$(E2E_COLD_DB) e2e-template-url=$(E2E_TPL_DB))
	@node scripts/ci/e2e-preflight.mjs

## Smoke test — verify a running server responds (one-line health curl)
smoke:
	@echo "Smoke testing against $${SMOKE_URL:-http://localhost:8080}..."
	@curl -sf "$${SMOKE_URL:-http://localhost:8080}/api/health" | grep -q '"status":"ok"' \
		&& echo "✓ Health check passed" \
		|| (echo "✗ Health check failed" && exit 1)

## Post-deploy smoke suite vs https://int.memex.ai (b-70 — public tier always
## runs; authed tier runs only when SMOKE_MCP_TOKEN is set, else skips clean).
smoke-int:
	@set -a; ENV=int . scripts/deploy-config.sh >/dev/null; set +a; \
		SMOKE_ENV=int SMOKE_BASE_URL="https://$$PUBLIC_HOST" \
		SMOKE_API_SERVICE="$$SERVICE" SMOKE_INGEST_SERVICE="$$INGEST_SERVICE" SMOKE_INGEST_ROUTE="$${INGEST_ROUTE:-}" \
		pnpm --filter @memex/server smoke

## Post-deploy smoke suite vs https://memex.ai (prod). Same two-tier behaviour.
smoke-prod:
	@set -a; ENV=prod . scripts/deploy-config.sh >/dev/null; set +a; \
		SMOKE_ENV=prod SMOKE_BASE_URL="https://$$PUBLIC_HOST" \
		SMOKE_API_SERVICE="$$SERVICE" SMOKE_INGEST_SERVICE="$$INGEST_SERVICE" SMOKE_INGEST_ROUTE="$${INGEST_ROUTE:-}" \
		pnpm --filter @memex/server smoke

## spec-585 (std-17, ac-38): the in-app agents' BROWSER tier — one real read-only turn
## through the real <mindset-agent> on the env's smoke Memex. Needs the smoke user's
## session JWT in SMOKE_SESSION_TOKEN (the authed tier's own). Costs one real inference.
## Run after smoke-<env>: `make smoke-agents-live ENV=int`.
smoke-agents-live:
	@set -a; ENV=$${ENV:-int} . scripts/deploy-config.sh >/dev/null; set +a; \
		LIVE_BASE_URL="https://$$PUBLIC_HOST" LIVE_NAMESPACE="$${SMOKE_NAMESPACE:-zzz-smoke/main}" \
		LIVE_SESSION_TOKEN="$$SMOKE_SESSION_TOKEN" pnpm --filter @memex/ui test:e2e:live

## Like smoke-int + the telemetry tier. Spins up cloud-sql-proxy so the suite
## can query mcp_tool_calls to verify telemetry actually landed for each MCP
## call. Requires the same PAM grant as `make deploy-server`.
smoke-int-with-db:
	bash packages/server/scripts/smoke-with-db.sh int

## Like smoke-prod + the telemetry tier (proxy → mcp-ai-prod Cloud SQL).
smoke-prod-with-db:
	bash packages/server/scripts/smoke-with-db.sh prod

# ── Dev ──────────────────────────────────────────────────────

## Start server + UI dev servers on this workspace's derived ports (spec-512), so
## two worktrees can run `make dev` at once. Previously hardcoded 8080/5173 with
## Vite's strictPort: true, so the second worktree's dev server exited EADDRINUSE.
## PORT / VITE_PORT still override.
## spec-665: the dev server also runs the test-event drain worker (MEMEX_INGEST_WORKER=1),
## because accepted test events only reach their AC's verdict once a worker applies them.
## In deployed environments only memex-ingest runs it. `MEMEX_INGEST_WORKER=0 make dev`
## turns it off.
DEV_API_PORT := $(shell node scripts/ci/workspace-alloc.mjs dev-api-port)
DEV_UI_PORT  := $(shell node scripts/ci/workspace-alloc.mjs dev-ui-port)
MEMEX_INGEST_WORKER ?= 1
dev: check-node
	$(call require-alloc,workspace-id=$(E2E_WS_ID) dev-api-port=$(DEV_API_PORT) dev-ui-port=$(DEV_UI_PORT))
	@echo "▶ dev server  http://localhost:$(DEV_API_PORT)"
	@echo "▶ dev UI      http://localhost:$(DEV_UI_PORT)"
	MEMEX_INGEST_WORKER=$(MEMEX_INGEST_WORKER) MEMEX_WORKSPACE_ID="$(E2E_WS_ID)" PORT=$(DEV_API_PORT) pnpm dev:server & \
		VITE_PORT=$(DEV_UI_PORT) VITE_API_PROXY="http://localhost:$(DEV_API_PORT)" pnpm dev:ui & \
		wait

## Build all packages
build:
	pnpm build

## TypeScript type checking (no emit)
##
## spec-512: the UI half MUST use `tsc -b`, not `tsc --noEmit`.
## packages/ui/tsconfig.json is a solution-style config — `{"files": [], "references":
## [./tsconfig.app.json]}`. Plain `tsc --noEmit` honours `files: []` and therefore
## type-checks ZERO UI files, exiting 0 no matter what. Proven by planting
## `const x: number = "not a number"` in packages/ui/src/main.tsx: `tsc --noEmit`
## reported nothing; `tsc -b` caught TS2322 + TS6133 immediately.
##
## That made .husky/pre-push's "superset of the deploy's build-config type gate"
## claim false for the UI, and is the direct cause of commit 5b930ff
## ("drop unused imports the voice removal orphaned (production-build gate)").
## `tsc -b` follows the reference into tsconfig.app.json, which carries
## noUnusedLocals/noUnusedParameters — matching what CI's `build` job runs.
##
## The checker is TypeScript 7 (native, the root `typescript-native` alias), called
## by path: this recipe went 161s → 46s on 6.0.3 vs 7.0.2 (peak RSS 2.1 → 2.9 GB),
## with identical diagnostics on planted errors. Everything else stays on 6.0.3 —
## TS7 drops the `import ts from "typescript"` API the spec-511 guards load — so
## CI's `build` job (`pnpm build`, TS 6) still cross-checks PRODUCTION sources.
## Server test files are excluded from tsconfig.build.json: TS7 is their only checker.
typecheck:
	pnpm --filter @memex/server exec ../../node_modules/typescript-native/bin/tsc --noEmit
	pnpm --filter @memex/ui exec ../../node_modules/typescript-native/bin/tsc -b

## Lint (Biome — curated baseline per spec-356; no reformat)
lint:
	pnpm lint

# ── Database ─────────────────────────────────────────────────

## Run database migrations
db-migrate:
	pnpm --filter @memex/server db:migrate

## Seed the database
db-seed:
	pnpm --filter @memex/server db:seed

# ── Deploy ────────────────────────────────────────────────────

## Deploy everything (server + UI) to production
deploy:
	bash deploy.sh

## Deploy server only (migrations + Cloud Run)
deploy-server:
	cd packages/server && bash deploy.sh

## Deploy UI only (build + GCS + CDN)
deploy-ui:
	cd packages/ui && bash deploy.sh

# ── Help ─────────────────────────────────────────────────────

## Show available targets
help:
	@echo "Available targets:"
	@echo ""
	@grep -E '^## ' $(MAKEFILE_LIST) | sed 's/^## /  /'
	@echo ""
	@echo "Run 'make <target>' to execute."

# ── Standards index (spec-512 dec-4) ─────────────────────────────────────────

## Fail if the CLAUDE.md standards index has drifted from the manifest.
standards-check:
	@node scripts/ci/standards-index.mjs --check --repo memex-ai

## Regenerate the CLAUDE.md standards index from standards.manifest.json.
standards-gen:
	@node scripts/ci/standards-index.mjs --write --repo memex-ai

## Refresh the manifest from the LIVE Standard list, then regenerate the index
## (spec-544 dec-3). Online, and deliberately NOT part of `make check` — the
## offline lane must never need the network. Needs no credential: the Memex is
## public, so this is a plain unauthenticated GET. A Standard the manifest has
## never seen is SEEDED from its live title and reported as a placeholder; the
## rule becomes visible immediately rather than waiting on prose.
standards-sync:
	@node scripts/ci/standards-index.mjs --sync --repo memex-ai

## spec-585: push the in-app agent definitions (packages/server/src/mindset/agents)
## to a Mindset Environment over the admin MCP. Dry run unless APPLY=1. Needs
## MINDSET_ORG_API_KEY + MINDSET_ENV in the environment (the key is never printed).
mindset-agents-sync:
	@cd packages/server && pnpm exec tsx scripts/mindset-agents-sync.ts $(if $(APPLY),--apply,)
