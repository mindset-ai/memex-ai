# Self-hosting Memex (Community edition)

Memex is Fair Source. The **Community edition** is the whole core product, free to run on your own infrastructure for your own organisation: unlimited users, your own LLM keys, community support. This guide takes you from nothing to a running instance, then covers configuration, upgrades, backups and what to expect when Mindset's hosted services are not part of the picture.

If you would rather not run it yourself, the hosted plans at [memex.ai](https://memex.ai) need no setup.

## Contents

- [What you get](#what-you-get)
- [Requirements](#requirements)
- [Quick start](#quick-start)
- [Putting it on a real domain](#putting-it-on-a-real-domain)
- [Configuration reference](#configuration-reference)
- [Signing in and email](#signing-in-and-email)
- [What needs outside services](#what-needs-outside-services)
- [Connecting coding agents](#connecting-coding-agents)
- [Upgrading](#upgrading)
- [Backups and restore](#backups-and-restore)
- [Running without Docker Compose](#running-without-docker-compose)
- [Troubleshooting](#troubleshooting)
- [Licensing](#licensing)
- [Getting help](#getting-help)

## What you get

`docker-compose.selfhost.yml` runs four services from one image, `ghcr.io/mindset-ai/memex`:

| Service | What it does |
|---|---|
| `db` | Postgres 16 with the pgvector extension. Data lives in the `memex-selfhost-pgdata` volume. |
| `migrate` | Runs on every start and exits: applies database migrations, sets up the restricted `memex_app` runtime role, and prepares the test-result partitions. Idempotent. |
| `memex` | The Memex server: web app, REST API and the MCP endpoint for coding agents, all on one port (8080). It connects as `memex_app`, which is bound by row-level security, the same way hosted Memex runs. |
| `maintenance` | Once a day, keeps the `test_events` table's daily partitions ahead of time and drops old ones. Required: test results posted by your CI land in these partitions. |

Defaults are chosen so nothing leaves your network unless you configure it: files are stored on a local volume, product analytics are recorded only in your own database and never forwarded, Mindset in-app agents are off, and email is printed to the server log until you configure a mail provider.

## Requirements

- Docker Engine 24 or newer with Docker Compose v2.20 or newer.
- A machine with at least 2 vCPUs and 4 GB of RAM (8 GB if you build the image from source on the same machine). Linux on amd64 or arm64; Docker Desktop on macOS and Windows works for trying it out.
- A few GB of disk for the database, plus whatever your teams upload.
- For real use: a DNS name and a TLS-terminating reverse proxy (an example is below).
- Optional: an Anthropic API key for Memex's own LLM features and an OpenAI API key for semantic search embeddings. See [What needs outside services](#what-needs-outside-services).

## Quick start

From a checkout of [github.com/mindset-ai/memex-ai](https://github.com/mindset-ai/memex-ai):

```bash
cp .env.selfhost.example .env.selfhost
```

Open `.env.selfhost` and set the three secrets. Generate each one with:

```bash
openssl rand -base64 48 | tr -d '/+=' | cut -c1-48
```

```dotenv
POSTGRES_PASSWORD=<generated>
MEMEX_APP_DB_PASSWORD=<generated>
AUTH_JWT_SECRET=<generated>
APP_BASE_URL=http://localhost:8080
```

Then start the stack:

```bash
docker compose -f docker-compose.selfhost.yml --env-file .env.selfhost up -d --build
```

`--build` builds the image from your checkout. Once a published image is available you can skip the build: set `MEMEX_IMAGE=ghcr.io/mindset-ai/memex:<version>` in `.env.selfhost` and run `up -d` without `--build`.

Check it came up:

```bash
docker compose -f docker-compose.selfhost.yml --env-file .env.selfhost ps
curl http://localhost:8080/api/health
```

`migrate` should show `Exited (0)` and `memex` should show `healthy`. Open <http://localhost:8080>, enter your email and choose **create an account**. The confirmation email is printed to the server log until you configure email:

```bash
docker compose -f docker-compose.selfhost.yml --env-file .env.selfhost logs memex | grep verify-email
```

Open that link in the same browser, then set up your organisation and first Memex.

To save typing, the rest of this guide uses an alias:

```bash
alias memex-compose='docker compose -f docker-compose.selfhost.yml --env-file .env.selfhost'
```

## Putting it on a real domain

Memex answers only on the host in `APP_BASE_URL` (plus `localhost` and any extra names in `MEMEX_ALLOWED_HOSTS`); any other `Host` header gets a 404. Put a TLS proxy in front and point `APP_BASE_URL` at the public address:

```dotenv
APP_BASE_URL=https://memex.example.com
```

A minimal [Caddy](https://caddyserver.com) configuration, which also obtains the certificate:

```caddyfile
memex.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

With nginx, proxy everything to `127.0.0.1:8080`, pass the `Host` header through, and turn off response buffering for `/api/` so live updates (server-sent events) stream:

```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    proxy_read_timeout 1h;
}
```

If the proxy runs on the same machine, publish the port on loopback only by setting `MEMEX_PORT=127.0.0.1:8080` in `.env.selfhost`.

Restart after changing `.env.selfhost`:

```bash
memex-compose up -d
```

## Configuration reference

Everything is set in `.env.selfhost`. The compose file passes these to the right services.

### Required

| Variable | What it is |
|---|---|
| `POSTGRES_PASSWORD` | Password of the database owner (`postgres`). Used only by `migrate` and `maintenance`. |
| `MEMEX_APP_DB_PASSWORD` | Password of the restricted `memex_app` role the server runs as. `migrate` applies it on every start, so you can rotate it by changing it and running `up -d`. |
| `AUTH_JWT_SECRET` | Signs session tokens and local file URLs. At least 32 characters. Changing it signs everyone out. |
| `APP_BASE_URL` | The address people use, without a trailing slash. Drives links in emails, the allowed host, and the MCP address shown in the app. |

### Optional

| Variable | Default | What it does |
|---|---|---|
| `MEMEX_PORT` | `8080` | Host port (or `ip:port`) the web app and API are published on. |
| `MEMEX_ALLOWED_HOSTS` | empty | Extra host names to answer on, comma-separated. |
| `SIGNUP_DOMAIN_ALLOWLIST` | empty | Only emails at these domains (comma-separated) may create accounts. Empty means anyone who can reach the instance can sign up. |
| `ANTHROPIC_API_KEY` | empty | Enables Memex's own LLM features (see below). |
| `OPENAI_API_KEY` | empty | Enables embeddings for semantic search. |
| `EMBEDDING_DISABLED` | empty | Set to `1` to run without embeddings. |
| `POSTMARK_SERVER_TOKEN`, `EMAIL_FROM` | empty | Send real email through [Postmark](https://postmarkapp.com). Both must be set. |
| `GOOGLE_CLIENT_ID` | empty | Adds Google sign-in. Needs a Google OAuth web client for `APP_BASE_URL`, and an image rebuild (`memex-compose build`) because the value is built into the web app. |
| `MINDSET_HOST`, `MINDSET_ORG`, `MINDSET_ENV`, `MINDSET_ORG_API_KEY` | empty | Turns on the in-app agents. Set all four or none; a partial set refuses to start. |
| `MEMEX_IMAGE` | `ghcr.io/mindset-ai/memex:latest` | The image to run. Pin a version in production. |

### Fixed by the stack

These are set in `docker-compose.selfhost.yml` and baked into the image. You normally leave them alone.

| Variable | Value | Why |
|---|---|---|
| `MEMEX_SELF_HOSTED` | `1` | Self-hosted mode: the developer auto-login can never switch on, and email falls back to the log. |
| `NODE_ENV` | `production` | Production behaviour and safety checks. |
| `MEMEX_UI_DIR` | `/app/ui` | The server serves the web app from the image. |
| `STORAGE_PROVIDER`, `STORAGE_LOCAL_DIR` | `local`, `/data/storage` | Uploaded files (for example images attached to Specs) go to the `memex-selfhost-storage` volume. |
| `MEMEX_RLS_GUARD_THROW` | `1` | Refuses any database query that is not scoped to a Memex, as hosted Memex does. |
| `MEMEX_INGEST_WORKER` | `1` | Processes test results posted by your CI in the same server process. |

## Signing in and email

People sign in with an email and password, or a one-time email link. Google sign-in is optional (see `GOOGLE_CLIENT_ID`).

New accounts confirm their email address before they can set up a workspace, and password resets and sign-in links also arrive by email. Without a mail provider these messages are written to the server log instead of being sent:

```bash
memex-compose logs memex | grep -A8 "\[email\]"
```

That is fine for a first account or a single operator. For a team, configure Postmark (`POSTMARK_SERVER_TOKEN` and `EMAIL_FROM`). Treat the server log as sensitive while email is in log mode: it contains one-time sign-in links.

To keep sign-ups to your own people, set `SIGNUP_DOMAIN_ALLOWLIST`, and do not expose the instance to the internet before you have.

## What needs outside services

A self-hosted Memex makes no outbound calls for its core features. Your Specs, decisions, Standards and test results stay in your Postgres. The only outbound calls are the ones you turn on:

| Capability | Needs | Without it |
|---|---|---|
| Specs, decisions, tasks, acceptance criteria, Standards, Issues, the web app, the MCP server for coding agents, test-result ingestion | Nothing | Works. |
| Memex's own LLM features (for example classifying content against your Standards' topics, translating Standards clauses, drafting Skills) | `ANTHROPIC_API_KEY` (your key, billed to you) | Those features report they are unavailable; everything else works. |
| Semantic search | `OPENAI_API_KEY` (your key), or `EMBEDDING_DISABLED=1` | Semantic matching is off; full-text search still works. |
| Real email delivery | Postmark (`POSTMARK_SERVER_TOKEN`, `EMAIL_FROM`) | Emails are printed to the server log. |
| Google sign-in | A Google OAuth client | Email and password sign-in only. |
| **In-app agents** (the assistants on the Spec page, the New Spec flow, and the Drift, Scaffold, Standards, Issues and Skills pages) | **Your own Mindset org** | The assistants are unavailable and say so; everything else works. |

The in-app agents run on [Mindset](https://www.mindset.ai), not inside the Memex server. To use them you need your own Mindset org:

1. Create a Mindset org and an Environment, add a model key for the agents' model provider (Settings, then Model keys), and mint an org API key in that Environment.
2. Set all four of `MINDSET_HOST` (for example `eu.mindset.ai`), `MINDSET_ORG`, `MINDSET_ENV` and `MINDSET_ORG_API_KEY` in `.env.selfhost`.
3. From a source checkout with Node and pnpm installed, push the agent definitions: `MINDSET_ORG_API_KEY=... MINDSET_ENV=... make mindset-agents-sync` (a dry run), then again with `APPLY=1`.
4. `memex-compose up -d`.

The coding-agent MCP server needs none of this.

Features that exist only on hosted Memex (billing and plan upgrades) are not active on a self-hosted instance. The Slack and Discord integrations are Enterprise features (see [Licensing](#licensing)); the Slack integration also needs a Google Cloud KMS key (`KMS_KEY_NAME`) to encrypt tokens and is unavailable without one.

## Connecting coding agents

Each person connects their coding agent from **Home** in the web app, which shows the exact commands with your instance's address (`APP_BASE_URL` plus `/mcp`). The installer script is served by your instance at `/install.sh` and `/install.ps1`.

## Upgrading

Every start runs `migrate` first, and the server only starts once migrations succeed, so upgrading is: get the new version, then `up -d`.

With a published image, change the pinned version and pull:

```bash
# .env.selfhost: MEMEX_IMAGE=ghcr.io/mindset-ai/memex:<new version>
memex-compose pull
memex-compose up -d
```

From source:

```bash
git pull
memex-compose up -d --build
```

Take a backup first (below). Migrations only move forward; to go back to an older version, restore the backup you took before upgrading.

## Backups and restore

Two things hold state: the database and the file storage volume.

Back up the database (a compressed custom-format dump):

```bash
memex-compose exec -T db pg_dump -U postgres -d memex -Fc > memex-$(date +%F).dump
```

Back up uploaded files:

```bash
docker run --rm -v memex_memex-selfhost-storage:/data -v "$PWD":/backup alpine \
  tar czf /backup/memex-storage-$(date +%F).tgz -C /data .
```

The volume name is prefixed with the Compose project name (`memex` by default); `docker volume ls` shows it.

Restore into a fresh stack:

```bash
memex-compose up -d db
memex-compose exec -T db pg_restore -U postgres -d memex --clean --if-exists < memex-YYYY-MM-DD.dump
docker run --rm -v memex_memex-selfhost-storage:/data -v "$PWD":/backup alpine \
  tar xzf /backup/memex-storage-YYYY-MM-DD.tgz -C /data
memex-compose up -d
```

Schedule both backups (for example nightly with cron) and copy them off the machine.

## Running without Docker Compose

The image runs anywhere containers do. What the compose file does, you do:

1. Postgres 16 or newer with the `vector` (pgvector) extension available, and an owner role allowed to create roles and extensions.
2. Run the image once with `node scripts/selfhost-migrate.mjs` as the command, `DATABASE_URL` set to the owner role and `MEMEX_APP_DB_PASSWORD` set. Do this before every start of a new version.
3. Run the server (the image's default command) with `DATABASE_URL` set to `postgresql://memex_app:<MEMEX_APP_DB_PASSWORD>@<host>:5432/<db>`, plus `APP_BASE_URL`, `AUTH_JWT_SECRET`, `MEMEX_RLS_GUARD_THROW=1`, `MEMEX_INGEST_WORKER=1` and a persistent volume at `/data/storage`.
4. Run `node scripts/maintain-test-events-partitions.mjs` and then `node scripts/prune-stale-test-names.mjs` against the owner role at least daily (a cron job or a scheduled container). The first keeps the test-result log to its three-day window. The second forgets test names that have not reported for 30 days while their acceptance criterion still does; add `--dry-run` to see what it would remove.

Run one server process per database. Several replicas behind a load balancer work only if they share storage, so keep to one unless you move file storage off the local volume.

## Troubleshooting

- **`memex` never starts and `migrate` shows `Exited (1)`.** Read `memex-compose logs migrate`. The usual causes are a database password that changed after the volume was created (the owner password is fixed at first start) or a database image without pgvector.
- **The app loads but sign-in and every API call fail with 404.** The host you used is not allowed: the UI is still served, but its `/api` calls return `{"error":"Not found"}`. Set `APP_BASE_URL` to the address in the browser, or add it to `MEMEX_ALLOWED_HOSTS`, then `memex-compose up -d`.
- **No confirmation email arrives.** Without Postmark it is in the log: `memex-compose logs memex | grep verify-email`.
- **"Mindset is partly configured" at start.** Set all four `MINDSET_*` values, or clear all four.
- **Health check:** `curl http://localhost:8080/api/health` returns `{"status":"ok", ...}` when the server and database are reachable.

## Licensing

Memex is **Fair Source**. The Community edition (everything outside Enterprise files) is licensed under the **Functional Source License, Version 1.1, with Apache 2.0 as the future license (FSL-1.1-ALv2)**, licensor Mindset AI Ltd; see [`LICENSE.md`](../LICENSE.md). You may run it, modify it and use it for free for any purpose other than a competing use, that is, offering it as a commercial product or service that competes with Memex. Each release becomes open source under Apache 2.0 two years after it ships.

Files with `.ee.` in their name or under a `.ee/` directory are **Enterprise features** (for example SSO, the Slack and Discord integrations, and priority support) and are licensed under the Memex Enterprise License in [`LICENSE_EE.md`](../LICENSE_EE.md), which does not convert. Using Enterprise features in production needs an **Enterprise licence**: Enterprise self-hosted is **$6,000 a year with unlimited users**. Email [support@memex.ai](mailto:support@memex.ai) to buy one. Nothing in the Community edition checks for a licence key; the licence terms are what apply.

## Getting help

Community edition support happens in the open: ask questions in [GitHub Discussions](https://github.com/mindset-ai/memex-ai/discussions) and report bugs in [GitHub Issues](https://github.com/mindset-ai/memex-ai/issues). Enterprise customers get priority support at [support@memex.ai](mailto:support@memex.ai).
