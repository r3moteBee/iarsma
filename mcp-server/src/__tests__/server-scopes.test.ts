/**
 * Call-time scope resolution in `createIarsmaMcpServer`.
 *
 * Scopes must come from the transport (per-agent `authInfo`) or from the
 * operator's `localScopes`, never from the tool arguments. A caller that
 * passes `_iarsmaScopes` must not gain anything by it.
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';
import type { ToolHandler } from '../invocation.js';
import { makeScopeSet, type ScopeSet } from '../scope-filter.js';
import { createIarsmaMcpServer } from '../server.js';
import type { ToolRegistration } from '../tool-loader.js';

// A read-only tool keeps these tests about scope resolution alone, not
// about dry-run defaults or approvals.
const threadGet: ToolRegistration = {
  name: 'thread.get',
  description: 'Get a thread.',
  requiredScopes: ['mail:read'],
  inputSchema: { type: 'object' },
  outputSchema: { type: 'object' },
  isDestructive: false,
  examples: [],
};

const echo: ToolHandler = async (input) => ({ echo: input });

async function connect(localScopes?: ScopeSet): Promise<Client> {
  const server = createIarsmaMcpServer({
    tools: new Map([[threadGet.name, threadGet]]),
    handlers: new Map([['thread.get', echo]]),
    ...(localScopes !== undefined ? { localScopes } : {}),
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'scope-test', version: '0.0.0' });
  await client.connect(clientTransport);
  return client;
}

function text(res: Awaited<ReturnType<Client['callTool']>>): string {
  const content = res.content as Array<{ type: string; text?: string }>;
  return content[0]?.text ?? '';
}

describe('scope resolution without per-agent identity', () => {
  it('ignores _iarsmaScopes in the tool arguments', async () => {
    const client = await connect();
    const res = await client.callTool({
      name: 'thread.get',
      arguments: { threadId: 't1', _iarsmaScopes: ['mail:read'] },
    });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain('scope_denied');
  });

  it('ignores _iarsmaScopes inside a {mode, params} envelope', async () => {
    const client = await connect();
    const res = await client.callTool({
      name: 'thread.get',
      arguments: {
        mode: 'commit',
        params: { threadId: 't1' },
        _iarsmaScopes: ['mail:read'],
      },
    });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain('scope_denied');
  });

  it('denies every tool when no local scopes are configured', async () => {
    const client = await connect();
    const res = await client.callTool({ name: 'thread.get', arguments: { threadId: 't1' } });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain('scope_denied');
  });

  it('applies the operator-configured local scopes', async () => {
    const client = await connect(makeScopeSet(['mail:read']));
    const res = await client.callTool({ name: 'thread.get', arguments: { threadId: 't1' } });
    expect(res.isError).toBeFalsy();
    expect(JSON.parse(text(res))).toEqual({ echo: { threadId: 't1' } });
  });

  it('does not pass _iarsmaScopes through to the handler', async () => {
    const client = await connect(makeScopeSet(['mail:read']));
    const res = await client.callTool({
      name: 'thread.get',
      arguments: { threadId: 't1', _iarsmaScopes: ['admin:*'] },
    });
    expect(JSON.parse(text(res))).toEqual({ echo: { threadId: 't1' } });
  });
});
