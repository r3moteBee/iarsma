/**
 * Upper bound on any single outbound HTTP call the MCP server makes
 * (Stalwart JMAP, GitHub). Without it a stalled upstream leaves the
 * tool call, and the agent waiting on it, hanging forever.
 */
export const OUTBOUND_FETCH_TIMEOUT_MS = 15_000;

/** Add a timeout signal to `init` unless the caller already set one. */
export function withTimeout(init: RequestInit = {}): RequestInit {
  if (init.signal !== undefined && init.signal !== null) return init;
  return { ...init, signal: AbortSignal.timeout(OUTBOUND_FETCH_TIMEOUT_MS) };
}
