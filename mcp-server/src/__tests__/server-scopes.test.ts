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

const mailSend: ToolRegistration = {
  name: 'mail.send',
  description: 'Send mail.',
  requiredScopes: ['mail:send'],
  inputSchema: { type: 'object' },
  outputSchema: { type: 'object' },
  isDestructive: true,
  examples: [],
};

const echo: ToolHandler = async (input) => ({ echo: input });

async function connect(localScopes?: ScopeSet): Promise<Client> {
  const server = createIarsmaMcpServer({
    tools: new Map([[mailSend.name, mailSend]]),
    handlers: new Map([['mail.send', echo]]),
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
      name: 'mail.send',
      arguments: { to: 'a@example.com', _iarsmaScopes: ['mail:send'] },
    });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain('scope_denied');
  });

  it('ignores _iarsmaScopes inside a {mode, params} envelope', async () => {
    const client = await connect();
    const res = await client.callTool({
      name: 'mail.send',
      arguments: {
        mode: 'commit',
        params: { to: 'a@example.com' },
        _iarsmaScopes: ['mail:send'],
      },
    });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain('scope_denied');
  });

  it('denies every tool when no local scopes are configured', async () => {
    const client = await connect();
    const res = await client.callTool({ name: 'mail.send', arguments: { to: 'a@example.com' } });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain('scope_denied');
  });

  it('applies the operator-configured local scopes', async () => {
    const client = await connect(makeScopeSet(['mail:send']));
    const res = await client.callTool({ name: 'mail.send', arguments: { to: 'a@example.com' } });
    expect(res.isError).toBeFalsy();
    expect(JSON.parse(text(res))).toEqual({ echo: { to: 'a@example.com' } });
  });

  it('does not pass _iarsmaScopes through to the handler', async () => {
    const client = await connect(makeScopeSet(['mail:send']));
    const res = await client.callTool({
      name: 'mail.send',
      arguments: { to: 'a@example.com', _iarsmaScopes: ['admin:*'] },
    });
    expect(JSON.parse(text(res))).toEqual({ echo: { to: 'a@example.com' } });
  });
});
