import { context, trace } from '@opentelemetry/api'

/**
 * OTel's `Span` API interface only exposes attribute *writers* (setAttribute /
 * setAttributes), not a reader. SDK Span implementations expose `attributes`
 * at runtime, so we assert to this minimal readable shape to read `run.id`
 * back from the active span.
 */
interface ReadableSpan {
  attributes?: Record<string, unknown>
}

export interface TraceContext { runId: string; traceId: string; parentRunId?: string }

export function getTracer(name = 'dagents') {
  return trace.getTracer(name)
}

export function currentRunId(): string | undefined {
  const span = trace.getSpan(context.active()) as ReadableSpan | undefined
  return span?.attributes?.['run.id'] as string | undefined
}
