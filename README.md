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
- 🔌 **MCP-native** — `npx memex-ai` wires Claude Code & Desktop to your workspace in one command.
- 🏢 **Multi-tenant by design** — clean namespace / org / memex model with path-based routing (`memex.ai/<namespace>/<memex>`).
- ⚡ **Real-time** — every change streams over SSE to every viewer instantly.
- 🛠️ **Self-hostable & Fair Source**: run the whole thing yourself; read and audit every line.

> **Naming:** the user-facing nouns are **Spec** and **Standard**; under the hood the code uses generic `doc` handles (`spec-1`, `std-1`, `doc-1`).

## 🚀 Quickstart

Get a local instance running. **Prerequisites:** Node.js 22+, pnpm, PostgreSQL 16.

```bash
pnpm install                                          # 1. install deps
brew services start postgresql@16                     # 2. start Postgres
cp packages/server/.env.example packages/server/.env  # 3. (optional) add MINDSET_* for in-app agents
pnpm --filter @memex/server db:migrate                # 4. run migrations
make dev                                              # 5. API :8080 + React UI :5173
```

Open **http://localhost:5173**. With no auth env vars set, the server logs you in as a local dev user — zero OAuth/email setup needed to start.

Full setup (DB roles, every env var, Docker/OrbStack, seeding) lives in **[DEVELOPMENT.md](DEVELOPMENT.md)**.

## 🤖 Use it with Claude (MCP)

Point Claude Code or Claude Desktop at your Memex in one command — it opens your browser once to authorize, then writes the config for you:

```bash
# macOS / Linux
curl -fsSL https://memex.ai/install.sh | sh
# Windows (PowerShell)
irm https://memex.ai/install.ps1 | iex
```

Or run it directly with `npx -y memex-ai`. Now Claude can `list_memexes`, read and write Specs, resolve decisions, manage tasks, and `search_memex` across your workspace — see the [full tool catalogue](DEVELOPMENT.md#available-mcp-tools).

## 🏗️ How it works

```
  React UI  ──REST + SSE (JWT)──┐        ┌──Streamable HTTP (mxt_ token)──  Claude Code / Desktop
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

A deployed instance is configured through environment variables. The full list lives in **[DEVELOPMENT.md](DEVELOPMENT.md)**.

**In-app agents run on [Mindset](https://www.mindset.ai).** Memex's assistants — on the Spec page, the New Spec flow, and the Drift, Scaffold, Standards, Issues and Skills pages — are Mindset agents embedded with Mindset's `<mindset-agent>` element. To run them, a self-hoster brings their own Mindset org:

1. Create a Mindset org and an Environment, add a model key for the agents' model provider (Settings → Model keys), and mint an org API key in that Environment.
2. Set all four of `MINDSET_HOST` (e.g. `eu.mindset.ai`), `MINDSET_ORG`, `MINDSET_ENV` and `MINDSET_ORG_API_KEY` on the server.
3. Push the agent definitions: `MINDSET_ORG_API_KEY=… MINDSET_ENV=… make mindset-agents-sync` (dry run), then again with `APPLY=1`.

With none of the four set, Memex runs with in-app agents off — every agent surface says the assistant is unavailable and everything else works. Setting only some of them refuses to boot. The MCP server for coding agents needs none of this.

For Mindset's own deploys the per-env value (and the rest of the deploy config) is resolved by **[`scripts/deploy-config.sh`](scripts/deploy-config.sh)** from a single canonical source — a Secret Manager secret `memex-<env>-deploy-env` fetched at deploy time, so every deployer ships identical config with no per-machine drift (a local `scripts/deploy.<env>.env` stays available as an opt-in override). See **[`scripts/deploy.env.example`](scripts/deploy.env.example)** for the template; self-hosters set these however they manage their own environment.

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
