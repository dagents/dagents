# Security Policy

## Supported versions

Dagents is pre-1.0. Security fixes land on `main` and ship with the next
release tag; there are no backport branches yet.

| Version | Supported |
|---|---|
| `main` / latest tag | ✅ |
| older tags | ❌ |

## Reporting a vulnerability

**Please do not open public issues for security problems.**

- Prefer GitHub's [private vulnerability reporting](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-reviewing/privately-reporting-a-security-vulnerability)
  on this repository (Settings → Security → "Report a vulnerability").
- Alternatively, contact a maintainer directly via GitHub private message.

We aim to acknowledge reports within **7 working days**. Please include
reproduction steps, affected routes/components, and your assessment of impact.
Responsible disclosure is appreciated — we're happy to credit reporters in the
advisory.

## Scope

In scope:

- Authentication / authorization bypasses on the gateway (`GATEWAY_API_KEY`
  bearer mode; the cross-origin / Host guards in `auth.ts`)
- SSRF or secret exfiltration via the LLM provider proxy or HTTP nodes
- Permission-declaration bypasses (`allowedDomains` / `allowedCommands`, the
  fail-closed ladder) and sandbox escape from `customFunction` nodes
- Webhook token handling (`/api/v1/hooks/<token>`), rate limits, idempotency
- Path traversal in directory / skill / agent-library / run-file handling
- Secret leakage in logs, traces, audit rows, or error responses

Out of scope (documented design trade-offs, see `docs/workflow-engine.md`
「现状与限制」):

- `CustomFunction` / tool / loop-condition JS runs via `new Function` — **not a
  hard sandbox**. Flows are authored by the machine owner, not by anonymous
  end users. Do not expose flow authoring to untrusted parties.
- Ordinary `LLM` nodes are single-shot; `PlatformAgent` nodes do run tool
  loops with the privileges of the configured CLI agent (no wall-clock cap,
  only an inactivity watchdog).
- Inbound Webhook requests are **not signature-verified** — the token in the
  URL is the only credential. Do not put secrets in the request body.

## Privacy

- **No telemetry, no analytics, no accounts, no callbacks home.** The only
  outbound network calls are to LLM providers you configure and to CLI agents
  you run.
- All state lives in your local Postgres.
- LLM API keys and notification secrets are encrypted at rest with
  AES-256-GCM when `ENCRYPTION_KEY` is set. Without it they are only
  Base64-encoded — reversible by anyone with the database or a backup. The
  gateway logs a warning and the console's provider settings page shows one
  next to the key form. Adding the key later only encrypts secrets written
  afterwards; re-save existing providers to migrate them.

## Deployment hardening

The gateway binds `127.0.0.1` by default and has no authentication in that
mode ("local mode"). Before exposing it beyond localhost, read the security
section in `README.md`. The short version:

- `GATEWAY_API_KEY` must be **at least 16 characters**; a shorter value makes
  the gateway refuse to start (it would otherwise silently disable auth).
- `ENCRYPTION_KEY` for secrets at rest.
- Browser requests are guarded twice: `Origin` must match the request host,
  and `Host` must be loopback or listed in `GATEWAY_ALLOWED_ORIGINS` (DNS
  rebinding defence; 403 `host rejected`). Behind a reverse proxy list the
  public host there. Loopback origins on any port are accepted by default so
  the console works with zero configuration — `GATEWAY_STRICT_ORIGIN=1` turns
  that off. When bound to a non-loopback address (Docker sets `0.0.0.0`),
  private-range IPs are accepted as Host so LAN devices work; host names must
  still be allowlisted. Set the key there regardless.
- User-facing name fields (flow / node / agent / schedule / template /
  provider / directory names) have Unicode bidi control characters and C0/C1
  control characters stripped at the gateway's write boundary, so a name
  cannot be made to render as a different name.

## History note

The full git history was audited for leaked secrets before the repository was
made public (2026-08-20); no real credentials were found.
