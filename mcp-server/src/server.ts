/**
 * MCP server setup. Wires the request handlers from `@modelcontextprotocol/sdk`
 * to our tool-loader + dispatcher.
 *
 * The SDK is intentionally a thin wrapper here. We want our domain logic
 * (loading, auth, scopes, dispatch) testable without the SDK in the way,
 * which is why server.ts is small and the modules it composes are not.
 *
 * ─────────────────────────────────────────────────────────────────────────
 *  Tool listing (ListToolsRequest)
 * ─────────────────────────────────────────────────────────────────────────
 *
 * ListTools returns only tools that have a handler and that the caller's
 * scopes permit (TOOL_SCOPES), resolved the same way as for calls below:
 * a `getAgentScopes` resolver if given, else the per-agent key's scopes
 * from `authInfo`, else `localScopes`. With none of these (tests), every
 * implemented tool is listed; the dispatch layer still enforces scopes.
 *
 * ─────────────────────────────────────────────────────────────────────────
 *  Tool calls (CallToolRequest)
 * ─────────────────────────────────────────────────────────────────────────
 *
 * Scopes come only from the transport, never from the tool arguments:
 *   - HTTP with a per-agent token: the token store's scopes, attached to
 *     the request as `authInfo` before this handler runs.
 *   - stdio, or HTTP with the legacy shared secret: there is no per-agent
 *     identity, so the operator-configured `localScopes` apply
 *     (`IARSMA_LOCAL_SCOPES`, empty by default, which denies every tool).
 *
 * An earlier version read an `_iarsmaScopes` argument when no `authInfo`
 * was present. That let any caller, or any prompt-injected argument,
 * claim whatever scopes it liked. It is now stripped and ignored.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import {
  AGENT_CONTEXT_URN,
  agentContextCapability,
  type AgentContextUrn,
} from './agent-context.js';
import { createDispatcher, type DispatcherDeps } from './invocation.js';
import { hasAllScopes, makeScopeSet, type ScopeSet } from './scope-filter.js';
import { requiredScope } from './tool-scopes.js';
import type { ToolRegistration } from './tool-loader.js';

const NO_SCOPES: ScopeSet = makeScopeSet([]);

export type IarsmaServerOptions = {
  /** Loaded tool registrations, keyed by name. */
  readonly tools: ReadonlyMap<string, ToolRegistration>;
  /** Optional handler map for the dispatcher. */
  readonly handlers?: DispatcherDeps['handlers'];
  /** Server name reported in MCP handshake. */
  readonly name?: string;
  /** Server version reported in MCP handshake. */
  readonly version?: string;
  /**
   * Discovery URN value (D-032 / Phase 0 work item 14). When provided, the
   * server advertises `urn:iarsma:agent-context` alongside `tools` in its
   * MCP capability map. Omit to skip advertisement (dev/test default).
   */
  readonly agentContext?: AgentContextUrn;
  /**
   * Agent scope resolver. When provided, the ListTools handler filters the
   * tool list to only tools the agent's scope set permits. When absent (dev
   * mode / stdio transport), all tools are returned unfiltered.
   *
   * The HTTP/SSE transport sets this from the Authorization header; the
   * stdio transport leaves it undefined for backward compatibility.
   */
  readonly getAgentScopes?: () => ScopeSet | undefined;
  /**
   * Scopes for callers with no per-agent identity: the stdio transport and
   * HTTP requests authenticated by the legacy shared secret. Set by the
   * operator (`IARSMA_LOCAL_SCOPES`). Absent means an empty set, so every
   * tool is denied until the operator grants scopes explicitly.
   */
  readonly localScopes?: ScopeSet;
  /** Pending-approval writer for `APPROVAL_REQUIRED_TOOLS` (D-062). */
  readonly approvalSink?: DispatcherDeps['approvalSink'];
};

export function createIarsmaMcpServer(opts: IarsmaServerOptions): Server {
  // Conditional spread: with exactOptionalPropertyTypes, an explicit
  // `handlers: undefined` is not assignable to `handlers?: Map`.
  // Only include the field when we have a real value.
  const dispatcher = createDispatcher({
    tools: opts.tools,
    ...(opts.handlers !== undefined ? { handlers: opts.handlers } : {}),
    ...(opts.approvalSink !== undefined ? { approvalSink: opts.approvalSink } : {}),
  });

  const capabilities: Record<string, unknown> = { tools: {} };
  if (opts.agentContext !== undefined) {
    Object.assign(capabilities, agentContextCapability(opts.agentContext));
  }

  const server = new Server(
    {
      name: opts.name ?? '@iarsma/mcp-server',
      version: opts.version ?? '0.0.0',
    },
    { capabilities },
  );

  server.setRequestHandler(ListToolsRequestSchema, async (_req, extra) => {
    // Only list tools this server can run: codegen emits a registration
    // for every capability (calendar, contacts, labels...), and listing
    // the ones with no handler just gives agents `not_implemented`.
    const allTools = [...opts.tools.values()].filter(
      (t) => opts.handlers === undefined || opts.handlers.has(t.name),
    );

    // List-time scope filtering, with the same scope resolution CallTool
    // uses: the per-agent key's scopes, else the operator's localScopes.
    const authInfo = extra.authInfo as { scopes?: ScopeSet } | undefined;
    const agentScopes = opts.getAgentScopes?.() ?? authInfo?.scopes ?? opts.localScopes;
    const filtered =
      agentScopes !== undefined ? filterToolsByScope(allTools, agentScopes) : allTools;

    return {
      tools: filtered.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
      })),
    };
  });

  server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
    const rawArgs = (req.params.arguments ?? {}) as Record<string, unknown>;

    // PR 42 — destructive tools (mail.draft, mail.send, files.propose_write)
    // publish a `{mode: 'preview'|'commit', params: {...}}` envelope in their
    // input schema, but the handlers' parseInput functions expect the params
    // at the top level. Agents following the documented schema were getting
    // "input.xxx must be a non-empty string" errors before this normalize ran.
    //
    // The shell's invoker calls tools with flat input + `_iarsmaDryRun`
    // (its internal back-channel), so we preserve that path too.
    const { args, envelopeDryRun } = normalizeEnvelope(rawArgs);
    const dryRunArg = args['_iarsmaDryRun'];

    // Scope resolution: per-agent tokens on the HTTP transport carry their
    // scopes in authInfo. Callers without one (stdio, legacy shared secret)
    // get the operator's localScopes. Scopes are never read from the tool
    // arguments; any `_iarsma*` key there is stripped below.
    const authInfo = extra.authInfo as
      | { scopes?: ScopeSet; stalwartApiKey?: string; id?: string; name?: string }
      | undefined;
    const scopes = authInfo?.scopes ?? opts.localScopes ?? NO_SCOPES;
    const cleanInput = stripIarsmaArgs(args);
    // D-046: a destructive tool called without an explicit mode previews.
    // Committing takes `{mode: 'commit', params}` (or the flat
    // `_iarsmaDryRun: false`). Read-only tools have nothing to preview.
    const isDestructive = opts.tools.get(req.params.name)?.isDestructive === true;
    const dryRun =
      envelopeDryRun !== undefined
        ? envelopeDryRun
        : typeof dryRunArg === 'boolean'
          ? dryRunArg
          : isDestructive;

    const result = await dispatcher.invoke(req.params.name, cleanInput, scopes, {
      dryRun,
      ...(authInfo?.stalwartApiKey !== undefined ? { bearerToken: authInfo.stalwartApiKey } : {}),
      ...(authInfo?.id !== undefined ? { agentId: authInfo.id } : {}),
      ...(authInfo?.name !== undefined ? { agentName: authInfo.name } : {}),
    });

    switch (result.kind) {
      case 'ok':
        return {
          content: [{ type: 'text', text: JSON.stringify(result.output) }],
        };
      case 'preview':
        return {
          content: [{ type: 'text', text: JSON.stringify({ preview: result.preview }) }],
        };
      case 'denied':
        return {
          content: [{ type: 'text', text: `denied: ${result.code} — ${result.message}` }],
          isError: true,
        };
      case 'error':
        return {
          content: [{ type: 'text', text: `error: ${result.code} — ${result.message}` }],
          isError: true,
        };
      case 'require_approval':
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                status: 'pending_approval',
                approvalId: result.approvalId,
                message: result.reason,
              }),
            },
          ],
        };
    }
  });

  return server;
}

/** Re-export for callers wiring up server options. */
export { AGENT_CONTEXT_URN };

/**
 * Detect + unwrap the `{mode, params}` input envelope used by destructive
 * tools (PR 42). When the raw arguments are `{mode: 'preview'|'commit', params: {...}}`
 * — the public schema contract — return the inner `params` plus an explicit
 * `envelopeDryRun` derived from `mode`. Otherwise pass the args through
 * unchanged so flat callers (the shell's invoker) keep working.
 *
 * The envelope detection is intentionally narrow: requires `params` to be a
 * plain object AND `mode` to be one of the two enum values. Stray top-level
 * keys named `mode` or `params` on a non-envelope tool won't trip it.
 */
export function normalizeEnvelope(raw: Record<string, unknown>): {
  readonly args: Record<string, unknown>;
  readonly envelopeDryRun?: boolean;
} {
  const mode = raw['mode'];
  const params = raw['params'];
  const isEnvelope =
    (mode === 'preview' || mode === 'commit') &&
    params !== null &&
    typeof params === 'object' &&
    !Array.isArray(params);
  if (!isEnvelope) return { args: raw };
  // Preserve any `_iarsma*` back-channel keys that may have been set at the
  // envelope level alongside `mode`/`params` — paranoia, no current caller
  // does this, but the strip path below would otherwise lose them silently.
  const backChannel: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k.startsWith('_iarsma')) backChannel[k] = v;
  }
  return {
    args: { ...(params as Record<string, unknown>), ...backChannel },
    envelopeDryRun: mode === 'preview',
  };
}

function stripIarsmaArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (k.startsWith('_iarsma')) continue;
    out[k] = v;
  }
  return out;
}

/**
 * Filter tool registrations by scope using the centralized TOOL_SCOPES map.
 * Falls back to the tool's own `requiredScopes` when the tool is not in
 * TOOL_SCOPES (future/third-party tools).
 */
function filterToolsByScope(
  tools: readonly ToolRegistration[],
  agentScopes: ScopeSet,
): ToolRegistration[] {
  return tools.filter((t) => {
    const scope = requiredScope(t.name);
    const scopesToCheck = scope !== undefined ? [scope] : t.requiredScopes;
    return hasAllScopes(agentScopes, scopesToCheck);
  });
}
