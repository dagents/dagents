<div align="center">

# Dagents

**Orchestrate your local CLI coding agents into parallel teams — on your own machine, against your own LLM providers.**

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](./LICENSE)
![Node](https://img.shields.io/badge/node-%E2%89%A522-339933)
[![CI](https://github.com/dagents/dagents/actions/workflows/ci.yml/badge.svg)](https://github.com/dagents/dagents/actions/workflows/ci.yml)

Dagents coordinates your local CLI agents (`claude`, `openclaw`): a visual DAG canvas for parallel workflows, streaming execution you can watch node by node, a one-line prompt that compiles into a multi-agent flow and runs it for you, and background workflows — cron schedules, inbound webhooks and a run center. **No API key needed to start — your local CLIs are the engine. Nothing leaves your machine.**

[English](./README.md) · [简体中文](./README.zh-CN.md)

<img src="docs/assets/canvas-demo.gif" alt="Dagents canvas — three analyst nodes run in parallel and stream into a synthesis node" width="860">

*A 5-node product-discovery flow: three analysts fan out in parallel, stream their output live (per-node streaming + run panel), and merge into one verdict. A real run of the local `claude` CLI — ~2 minutes compressed to 25 seconds.*

<img src="docs/assets/flows-home-en.png" alt="Dagents — Flows workbench" width="860">

</div>

---

## Download the desktop app

Dagents also ships as a desktop app (Electron) that starts and supervises the gateway, the console and a local Postgres for you — double-click and it is up. Since v0.3.0 the installers are attached to every [GitHub Release](https://github.com/dagents/dagents/releases/latest):

| Platform | File |
|---|---|
| Windows | `dagents-<version>-setup.exe` |
| macOS (Apple Silicon) | `dagents-<version>-arm64.dmg` |
| macOS (Intel) | `dagents-<version>-x64.dmg` |
| Linux | `dagents-<version>-x86_64.AppImage` |

**The installers are not signed** (there is no certificate), so the first launch needs a nudge:

| Platform | What you see on first launch | What to do |
|---|---|---|
| Windows | SmartScreen — "Windows protected your PC" | "More info" → "Run anyway" |
| macOS | Gatekeeper — "cannot be opened because the developer cannot be verified" | Right-click the app → "Open", or `xattr -dr com.apple.quarantine /Applications/dagents.app` |
| Linux | nothing (the AppImage needs `chmod +x`) | — |

One prerequisite: the desktop app does **not** bundle an agent CLI. Agent (CLI) nodes need `claude` — or `openclaw` — installed and logged in on your computer; LLM nodes run with a provider configured in Settings. Prefer to run from source or in Docker? See [Quick start](#quick-start).

## Why Dagents

Most agent platforms want to be the backend. Dagents is the opposite: **your local CLI agents are the baseline execution engine**, and everything else is optional acceleration.

- **CLI-first execution** — Workflows run by spawning your local CLI agents (`claude` and `openclaw`, the two adapters with real-CLI regression coverage). HTTP LLM providers are an optional fast path, not a dependency. No provider configured? It still runs.
- **Workflow-first workbench** — `/` is your Flows workbench: every flow with its run history, one-click run with input panel, and the canvas at `/workflows/[id]/canvas` — a 10-node DAG engine with parallel waves, condition routing, loops, human-in-the-loop, edited on React Flow.
- **Execution you can actually watch** — nodes badge live (spinning → green/red), edges light up as work flows, and a run panel streams each node's text as it generates. Every run gets a bystander link (`canvas?run=<id>`) you can reopen any time.
- **Background workflows** — give any flow a cron schedule or an inbound webhook; unattended runs go through the same gate as manual ones (permission preflight, topology check, concurrency cap). The `/runs` center lists every run across flows with live updates, and the sidebar shows how many are running.
- **Three ways to assemble an agent team** — pick a ready-made template (11 general + 9 team scenarios), let the Agent Factory design a collaboration plan for the agents you pick, or draw it yourself. **A one-line prompt** goes further — say what you want, it generates the flow, runs it once and takes you to the result (generate-only if you would rather review the flow first).
- **Agent personality library** — Mount any [agency-agents](https://github.com/msitarzewski/agency-agents)-style library (270+ expert personas) from the filesystem; enable personas on demand, sync upstream with drift detection. No bloat — only enabled agents live in the database.
- **Flow template center** — Built-in templates (general + team) and "save canvas as template". Instantiating re-binds personas by name; missing ones degrade to plain LLM nodes so templates always run.
- **Local-first & private** — Postgres on your machine, no telemetry, no accounts, no callbacks home. LLM API keys encrypted at rest (AES-256-GCM).
- **Bilingual UI** — Chinese and English, switchable in Settings.

<img src="docs/assets/canvas-run-done.png" alt="A completed run — per-node results panel with durations and outputs" width="860">

## Why not X

- **vs cloud orchestrators (Dify / n8n / LangFlow / Flowise)** — no API key needed to start, your flows/templates/personas stay on your machine, and execution is your own local CLI.
- **vs one CLI's native multi-agent mode** — orchestrate heterogeneous CLIs from one place with DAG primitives the CLIs don't offer (parallel waves, condition routing, human-in-the-loop), and keep workflows as durable, shareable assets instead of session state.
- **vs single-CLI GUI wrappers** — not locked to one vendor; the canvas and template library are versionable assets.

## Architecture

```
console (Next.js :3000) → gateway (Hono :8080) → @dagents/workflow engine → local CLI agents
                              ↑ schedules · webhooks (background triggers, same run gate)
```

| Piece | Where | Notes |
|---|---|---|
| Console | `apps/console` | Next.js App Router, every backend call goes through the gateway |
| Gateway | `apps/gateway` | Hono. Workflow CRUD + runs, schedules, webhooks, LLM provider CRUD + proxying; optional `GATEWAY_API_KEY` bearer gate |
| Workflow engine | `packages/workflow` | 10 nodes, DB-free DAG executor, variable resolution, topology validator |
| CLI adapters | `packages/agent-adapters` | `claude` and `openclaw` — the two with real-CLI regression coverage (`scripts/real-cli-smoke.sh`) |
| Canvas | `apps/console/src/components/flow-canvas` | Self-built Canvas Kit on `@xyflow/react`; no vendored editor |

Dependency direction is acyclic: `contracts ← {agent-adapters, db} ← gateway`; `workflow ← gateway`; `apps/desktop` has no workspace dependencies.

## Quick start

### Full stack via Docker

```bash
git clone https://github.com/dagents/dagents.git
cd dagents
docker compose pull dagents   # optional: prebuilt multi-arch image instead of a local build
docker compose up             # Postgres + gateway + console
```

Open http://localhost:3000 — migrations run automatically on boot, and every
port binds to `127.0.0.1` only. (The compose file pairs
`image: ghcr.io/dagents/dagents:latest` with `build: .`; without the pull, `up`
builds locally, which takes a few minutes.)

**The image ships with no agent CLI — it needs one of two things before LLM / Agent nodes can run:**

| | Provider mode (default) | CLI mode (optional) |
|---|---|---|
| How nodes run | an HTTP model provider you add in the console | a real `claude` / `openclaw` process inside the container |
| What it takes | nothing to install — add a provider under **Settings → LLM Provider** | network at boot, a one-time CLI login inside the container, mounted project folders |

**Provider mode** is the recommended way to run the containerized stack: add an
LLM provider (base URL + API key) in the console and every node type runs. The
gateway tells the console it is in a container (`deployment: docker`), so the
first-run banner and the **CLI 运行时** page say "no CLI in here is expected"
instead of "nothing is installed".

**CLI mode** runs the actual CLI agents inside the container. In
`docker-compose.yml`, on the `dagents` service:

1. Set `DAGENTS_CLI_INSTALL: claude` (or `openclaw`, or both, comma-separated).
   The entrypoint installs each from npm at boot when its binary is missing
   (bounded to 5 minutes; raise `DAGENTS_CLI_INSTALL_TIMEOUT` on a slow link, or
   set `npm_config_registry` to a mirror). A failed install is logged and the
   stack still boots — CLI nodes then fail at run time, Provider mode is
   unaffected.
2. Keep the `claude-home:/root/.claude` mount so the login survives container
   recreation.
3. Mount your project folders where the container can see them (the example
   mount maps `~/Projects` to `/projects`), then register the **container** path
   (`/projects/foo`) under **Settings → 项目目录**. The native folder picker
   cannot open inside a container, so **添加目录** asks for a path instead.
4. Sign in once inside the container — `docker compose exec dagents claude`,
   then approve in a browser on your host — or pass `ANTHROPIC_API_KEY`.

Two things to know about CLI mode:

- **Your host login does not carry over.** On macOS the CLI keeps its
  credentials in the Keychain, which is not part of `~/.claude` — mounting that
  directory brings settings, agents and memory, not the login.
- **The container runs as root**, and Claude Code refuses root together with
  permission bypass unless `IS_SANDBOX=1` is set (its escape hatch for
  containers) — that is why the compose file lists it under CLI mode.

### Dev mode

```bash
pnpm install                       # .npmrc sets ignore-scripts=true; no dependency needs a build script
cd infra && docker compose up -d   # Postgres :15432 + Langfuse :3001
pnpm --filter @dagents/db migration:run
pnpm --filter @dagents/gateway dev          # :8080
pnpm --filter @dagents/console dev          # :3000
```

Prerequisites: Node ≥ 22, pnpm 10 (`corepack enable`), Docker. With a
`claude` CLI on your PATH, the whole workbench is functional with zero further
configuration. That's the CLI-first baseline.

| Service | Port | Notes |
|---|---|---|
| Gateway | 8080 | binds `127.0.0.1` by default |
| Console | 3000 | |
| Postgres | host **15432** → 5432 | remapped to avoid host collisions |
| Langfuse | 3001 | optional observability profile |

## Security — read before exposing the gateway

By default everything listens on localhost only. If you plan to put the
gateway behind a reverse proxy or on a network, configure authentication first:

| Variable | Purpose | Generate with |
|---|---|---|
| `GATEWAY_API_KEY` | Bearer auth for API routes — **at least 16 characters** | `openssl rand -hex 32` |
| `ENCRYPTION_KEY` | AES-256-GCM for stored LLM API keys and notification secrets | `openssl rand -hex 32` |
| `GATEWAY_ALLOWED_ORIGINS` | Comma-separated browser origins / hosts allowed to call the gateway (see below) | `https://dagents.example.com` |

**A `GATEWAY_API_KEY` shorter than 16 characters refuses to start the gateway.**
Auth only engages for keys of 16+ characters, so a short key used to mean
"configured, but the door is open" with no warning anywhere. Now the process
exits with a message telling you to generate a longer key or to remove the
variable if you meant local mode. Leave the variable unset only when the
gateway is reachable from localhost alone.

Without `ENCRYPTION_KEY`, LLM API keys are stored Base64-reversible and the
gateway logs a warning; the console's **Settings → LLM Provider 管理** page
(the 密钥 / Keys group) shows the same warning next to the form where you
paste keys. Setting the key later only
encrypts providers created or updated afterwards — re-save existing providers
to re-encrypt them. Webhook ingest paths (`/api/v1/hooks/<token>`) stay
reachable with the key configured — the token itself is the credential; disable
or delete a hook to revoke it.

**Browser-origin guards (cross-site and DNS rebinding).** The gateway rejects
requests whose `Origin` is not the request's own host, and — independently —
requests whose `Host` is neither loopback (`127.0.0.1` / `localhost` / `::1`)
nor listed in `GATEWAY_ALLOWED_ORIGINS` (403 `host rejected`). The Host check
is what stops DNS rebinding, where an attacker's page resolves its own domain
to `127.0.0.1`, so Origin and Host agree. Two consequences worth knowing:

- Behind a reverse proxy that forwards a public `Host`, list that host in
  `GATEWAY_ALLOWED_ORIGINS`, otherwise every request is rejected.
- By default any **loopback** origin on any port is accepted, which is what
  lets the console (`:3000`) call the gateway (`:8080`) with zero
  configuration. That also means any other local process (or a page served by
  one) can call the gateway. Set `GATEWAY_STRICT_ORIGIN=1` to require the
  exact origin instead, and `GATEWAY_API_KEY` whenever the gateway is not
  strictly a single-user local tool.
- When the gateway binds a non-loopback address (`GATEWAY_HOST=0.0.0.0`, which
  the Docker image sets), private-range IPs (`192.168.x.x`, `10.x.x.x`,
  `172.16–31.x.x`, `fe80::/10`, `fc00::/7`) are accepted as Host too, so LAN
  devices work unconfigured. Host *names* — `mybox.local`, a reverse proxy's
  public domain — must still be listed in `GATEWAY_ALLOWED_ORIGINS`; otherwise
  the gateway answers 403 `host rejected`.

## Known limitations (honest list)

We'd rather tell you up front:

- **JS nodes are not sandboxed** — `CustomFunction` / tool / loop conditions run via `new Function`. Flows are authored by the machine owner; do not expose flow authoring to untrusted users.
- **CLI agents have no wall-clock cap, only an inactivity watchdog** — long autonomous runs are the norm (a hard 180s cap was removed after it truncated real 4-agent parallel runs into false successes). A CLI that goes silent for `WORKFLOW_CLI_INACTIVITY_TIMEOUT_MS` (default 5 min, reset on every output line) is killed and the node fails honestly with its usage recorded.
- **Plain `LLM` nodes are single-shot** — use `PlatformAgent` nodes when you need tool-calling loops.
- **Human-input waits live in the database** (checkpoint track, 24h answer window by default) — a gateway restart leaves them resumable; an expired wait converges to `failed`.
- Only the `claude` and `openclaw` adapters are supported; agents stored with other kinds are shown as "unsupported" and cannot be created.
- **Schedules are single-gateway** — the in-process ticker is safe against double-firing (atomic cursor claim) but has no leader election; run one scheduler per database. Missed runs while the gateway was down are skipped, not backfilled.

Full trade-off list with upgrade paths: `docs/workflow-engine.md` § 现状与限制.

## Documentation

The doc map lives in [`docs/README.md`](./docs/README.md). Highlights:

- [`docs/workflow-engine.md`](./docs/workflow-engine.md) — engine architecture, execution model, Langfuse setup
- [`docs/skills-registry.md`](./docs/skills-registry.md) — skill discovery and system-prompt injection
- [`docs/agent-library.md`](./docs/agent-library.md) — personality library mounting and drift sync
- [`docs/background-workflows.md`](./docs/background-workflows.md) — schedules, webhooks, the run center
- [`docs/agent-factory.md`](./docs/agent-factory.md) — assembling an agent team from the agents you pick
- [`docs/flow-templates.md`](./docs/flow-templates.md) — the three-layer template center
- [`docs/e2e-test-plan.md`](./docs/e2e-test-plan.md) — execution-state e2e suite and the mock LLM harness
- [`CLAUDE.md`](./CLAUDE.md) · [`AGENTS.md`](./AGENTS.md) — working agreements for AI coding agents (and humans)

## Contributing

PRs welcome — see [CONTRIBUTING.md](./CONTRIBUTING.md) for setup, testing, and
conventions (Chinese version: [CONTRIBUTING.zh-CN.md](./CONTRIBUTING.zh-CN.md)).
By participating you agree to our [Code of Conduct](./CODE_OF_CONDUCT.md).
Security reports follow [SECURITY.md](./SECURITY.md) — private disclosure,
acknowledged within 7 working days.

## License

Apache-2.0 — see [LICENSE](./LICENSE).

