/**
 * Gateway config.
 *
 * Server-only reads of `GATEWAY_URL`. The console never dials backend services
 * directly: every request goes through the gateway (`apps/gateway`, default
 * :8080), which threads `x-run-id` end-to-end (see gateway `app.ts`). The
 * browser hits the Next API route proxies (`/api/workflows`, `/api/runs`, …)
 * so the gateway URL stays server-side.
 */

/** Server-side gateway base URL. Defaults to the local gateway on :8080. */
export function gatewayUrl(): string {
  return (process.env.GATEWAY_URL ?? 'http://localhost:8080').replace(/\/+$/, '')
}
