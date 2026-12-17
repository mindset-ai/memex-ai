<div align="center">

# Memex

### The specification and verification layer for AI-native software teams

**Memex turns the docs your team already argues over — decisions, open questions, the tasks that fall out of them — into living *Specs* that a human and Claude edit side by side, then *verifies* the shipped code actually does what the Spec says.** Write a Spec in the web UI; let Claude Code read and update the very same Spec over MCP. One source of truth, two kinds of author — and verification, not vibes.

[![Fair Source](https://img.shields.io/badge/license-Fair%20Source%20(FSL--1.1--ALv2)-FF6D5A.svg)](LICENSE.md)
[![GitHub Discussions](https://img.shields.io/badge/GitHub-Discussions-24292f?logo=github&logoColor=white)](https://github.com/mindset-ai/memex-ai/discussions)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-22c55e.svg)](CONTRIBUTING.md)
[![Built with TypeScript](https://img.shields.io/badge/built%20with-TypeScript-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

[**🌐 Website**](https://www.memex.ai) &nbsp;·&nbsp; [**🚀 Quickstart**](#-quickstart) &nbsp;·&nbsp; [**🤖 Use with Claude**](#-use-it-with-claude-mcp) &nbsp;·&nbsp; [**📖 Docs**](#-documentation) &nbsp;·&nbsp; [**💬 Discussions**](https://github.com/mindset-ai/memex-ai/discussions)

<img src=".github/assets/screenshot.jpg" alt="Memex dashboard with green indicating fully Verified specs" width="820">

</div>

---

## What is Memex?

Software teams keep their real thinking in scattered places — a doc here, a ticket there, a decision buried in a thread. The moment code changes, all of it drifts out of date.

Memex makes that thinking a first-class, living artifact called a **Spec**: purpose, decisions, open questions, and tasks in one node that stays current. But a Spec isn't just written — it's **verified**: every Spec moves through an explicit pipeline (`draft → specify → build → verify → done`), and acceptance criteria are checked against real test runs, so "done" is a claim the system can back up. Underneath the Specs sit your **Standards** — the codified rules of how your system works — and Memex **monitors them for drift**, flagging when the code and the Standards stop agreeing. A Claude-powered agent works *inside* each Spec — in the web chat panel, and through the **Model Context Protocol (MCP)** so tools like Claude Code and Claude Desktop edit the same Spec you do.

- 🧩 **Specs, not stale docs** — decisions, tasks, and comments live together and evolve as the work does.
- ✅ **Verification, not vibes** — Specs carry acceptance criteria verified by real test runs; green means *proven*, and closing a Spec is always a human call.
- 📏 **Standards, watched for drift** — codify how your system works once; when code and Standards diverge, Memex surfaces the drift instead of letting the docs quietly rot.
- 🤝 **Human + agent, one document** — edit in the React UI or via Claude over MCP; same Spec, same source of truth.
- 🔌 **MCP-native**: point any coding agent at `/mcp` and sign in in your browser; for Claude Code that's `claude mcp add --scope user --transport http memex https://memex.ai/mcp`.
- 🏢 **Multi-tenant by design** — clean namespace / org / memex model with path-based routing (`memex.ai/<namespace>/<memex>`).
- ⚡ **Real-time** — every change streams over SSE to every viewer instantly.
- 🛠️ **Self-hostable & Fair Source**: run the whole thing yourself; read and audit every line.

> **Naming:** the user-facing nouns are **Spec** and **Standard**; under the hood the code uses generic `doc` handles (`spec-1`, `std-1`, `doc-1`).

## 🚀 Quickstart

Get a local development instance running. **Prerequisites:** Node.js 24 (the repo pins 24.22.2 in `.nvmrc`; `package.json` requires `>=24 <25`), pnpm 10.33.0 (pinned by `packageManager`, run `corepack enable` once and corepack picks it up), and Docker with Compose (we use [OrbStack](https://orbstack.dev/) on macOS) for Postgres.

```bash
corepack enable                                       # 1. use the pinned pnpm
pnpm install                                          # 2. install deps
docker compose up -d                                  # 3. Postgres 16 + pgvector on localhost:5432
cp packages/server/.env.example packages/server/.env  # 4. local env (works as is)
make db-migrate                                       # 5. run migrations
make dev                                              # 6. API + React UI
```

`make dev` prints two URLs, the API and the React UI. Open the **dev UI** one. The ports are derived from your checkout's path so several worktrees can run side by side; to pin them, run `PORT=8080 VITE_PORT=5173 make dev`. The API answers on `<api-url>/api/health`. With no auth env vars set (the copied `.env` leaves them unset), the server signs you in as a local dev user, so there is no OAuth or email setup to start.

Postgres must have the pgvector extension (migration 0023 needs it), which is why the quickstart uses the `pgvector/pgvector:pg16` container rather than a plain Homebrew `postgresql@16`. If something else already listens on port 5432, point `DATABASE_URL` in `packages/server/.env` at wherever your pgvector-capable Postgres runs.

Full setup (every env var, seeding, the test tiers) lives in **[DEVELOPMENT.md](DEVELOPMENT.md)**. To run Memex for real rather than develop it, use the self-hosting setup below instead.

## 🤖 Use it with Claude (MCP)

Point your coding agent at your Memex's `/mcp` endpoint and sign in in your browser. For Claude Code:

```bash
claude mcp add --scope user --transport http memex https://memex.ai/mcp
```

Then run `/mcp` in Claude Code to sign in. `--scope user` makes Memex available in every project on your machine. Codex, GitHub Copilot, Cursor, Claude and any other MCP client take the same URL; Settings → Integrations in the app shows the steps for each, and a Claude Code command that signs you in as it installs. For a self-hosted or local instance, use that instance's own `/mcp` address. On a machine with no browser, `npx -y memex-ai install` plants a long-lived token instead, after you approve it from another device (add `--api-base https://memex.example.com` for your own instance).

Now Claude can `list_memexes`, read and write Specs, resolve decisions, manage tasks, and `search_memex` across your workspace; see the [full tool catalogue](DEVELOPMENT.md#available-mcp-tools). To point an MCP client at a local dev instance, see [docs/local-mcp-client.md](docs/local-mcp-client.md).

## 🏗️ How it works

```
  React UI  ──REST + SSE (JWT)──┐        ┌──Streamable HTTP (OAuth)──  Claude Code, Claude, Cursor, …
                                ▼        ▼
                    ┌─────────────────────────────────┐
                    │  Hono API  ·  Drizzle ORM        │
                    │  native auth · agent tools · MCP │
                    └─────────────────────────────────┘
                                    │
                            PostgreSQL (Cloud SQL)
```

Hono API + Drizzle ORM, a React 19 UI, native auth (hand-rolled JWT + scrypt), and in-app agents that run on Mindset — exposing the same data to humans (REST/SSE) and to Claude (MCP). The full architecture, design decisions, and data model are in **[DEVELOPMENT.md](DEVELOPMENT.md)**.

## ⚙️ Self-hosting configuration

Memex is Fair Source, and the **Community edition** (the whole core product, unlimited users, your own LLM keys) is free to self-host. This is a different path from the [Quickstart](#-quickstart): it runs the prebuilt production image rather than the dev servers, and has its own Postgres. One command brings up Postgres with pgvector, runs the migrations, and serves the web app, API and MCP endpoint on one port (8080 by default, `MEMEX_PORT` to change it):

```bash
cp .env.selfhost.example .env.selfhost   # set the three secrets
docker compose -f docker-compose.selfhost.yml --env-file .env.selfhost up -d --build
```

**[docs/self-hosting.md](docs/self-hosting.md)** is the full guide: requirements, the configuration reference, putting it behind TLS on your own domain, upgrading, backups, and what needs outside services. In short, nothing leaves your network unless you configure it; the in-app agents run on [Mindset](https://www.mindset.ai) and need your own Mindset org: set all four of `MINDSET_HOST`, `MINDSET_ORG`, `MINDSET_ENV` and `MINDSET_ORG_API_KEY` and push the agent definitions with `make mindset-agents-sync` (with none of the four set, every agent surface says the assistant is unavailable and everything else works). The MCP server for coding agents needs none of this.

Enterprise features (files named `*.ee.*` or under `.ee/`, licensed under [LICENSE_EE.md](LICENSE_EE.md)) need an Enterprise licence for production use: $6,000 a year, unlimited users, from [support@memex.ai](mailto:support@memex.ai).

Mindset's own hosted deploys are configured differently, through [`scripts/deploy-config.sh`](scripts/deploy-config.sh); see [`scripts/deploy.env.example`](scripts/deploy.env.example).

## 📖 Documentation

| Doc | What's in it |
|---|---|
| [DEVELOPMENT.md](DEVELOPMENT.md) | Architecture, design decisions, local setup, env vars, testing, deployment |
| [CONTRIBUTING.md](CONTRIBUTING.md) | How to contribute, dev workflow, DCO sign-off, the `.ee` rule |
| [SDD.md](SDD.md) | Spec-Driven Development — the workflow Memex is built with |
| [docs/local-mcp-client.md](docs/local-mcp-client.md) | Point an MCP client at a fully local Memex |
| [docs/connectors-claude.md](docs/connectors-claude.md) | Connecting Memex to Claude |

## 🤝 Contributing

We'd love your help. Trivial fixes can go straight to a PR (sign-off required); larger changes start with an issue so we can shape them together. Memex is itself built with the Spec-driven workflow in [SDD.md](SDD.md), so contributions are reviewed against the same Standards.

Read **[CONTRIBUTING.md](CONTRIBUTING.md)** to get started, and please follow our [Code of Conduct](CODE_OF_CONDUCT.md). We don't accept external contributions to `.ee` files (see below).

## 💬 Community & support

Community support happens on GitHub, in the open:

- 💡 **[GitHub Discussions](https://github.com/mindset-ai/memex-ai/discussions)**: questions, ideas, show-and-tell and open-ended proposals
- 🐛 **[GitHub Issues](https://github.com/mindset-ai/memex-ai/issues)**: bugs and feature requests

## 🔒 Security

Found a vulnerability? Please **don't** open a public issue — see **[SECURITY.md](SECURITY.md)** for private disclosure instructions.

## 📄 License

Memex is **[Fair Source](https://fair.io/)**: the source is public, you can use, modify and self-host it, and the one thing you can't do is offer it to others as a competing commercial product. Concretely:

- The core is licensed under the **[Functional Source License, Version 1.1, ALv2 Future License (FSL-1.1-ALv2)](LICENSE.md)**, with Mindset AI Ltd as the licensor. Any purpose other than a Competing Use is permitted, including internal business use, non-commercial education and research, and professional services for a licensee.
- Each release becomes open source (Apache 2.0) two years after it ships.
- Files with **`.ee.` in the filename** or **`.ee` as a directory name** are **[Memex Enterprise License](LICENSE_EE.md)** code and require a valid Memex Enterprise license for *production* use. They never convert to Apache 2.0. EE code lives in this same repo, so **the file path is the license marker** and there's no private fork. Dev and testing are always free.
- Third-party components keep their original licenses; branches other than `main` are not licensed.

Enterprise licensing enquiries: **[support@memex.ai](mailto:support@memex.ai)**.

---

<div align="center">

Built by **[Mindset AI](https://mindset.ai)**. If Memex is useful to you, please ⭐ the repo and [join the conversation on GitHub Discussions](https://github.com/mindset-ai/memex-ai/discussions).

</div>
