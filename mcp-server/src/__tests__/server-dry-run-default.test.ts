/**
 * D-046: a destructive tool called without an explicit mode previews; a
 * read-only tool runs as usual. Committing takes `{mode: 'commit', params}`.
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';
import type { ToolHandler } from '../invocation.js';
import { makeScopeSet } from '../scope-filter.js';
import { createIarsmaMcpServer } from '../server.js';
import type { ToolRegistration } from '../tool-loader.js';

function reg(name: string, scope: string, isDestructive: boolean): ToolRegistration {
  return {
    name,
    description: name,
    requiredScopes: [scope],
    inputSchema: { type: 'object' },
    outputSchema: { type: 'object' },
    isDestructive,
    examples: [],
  };
}

const reportDryRun: ToolHandler = async (_input, ctx) => ({ dryRun: ctx.dryRun });

async function connect(): Promise<Client> {
  const server = createIarsmaMcpServer({
    tools: new Map([
      ['mail.modify', reg('mail.modify', 'mail:modify', true)],
      ['thread.get', reg('thread.get', 'mail:read', false)],
    ]),
    handlers: new Map([
      ['mail.modify', reportDryRun],
      ['thread.get', reportDryRun],
    ]),
    localScopes: makeScopeSet(['mail:modify', 'mail:read']),
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'dry-run-test', version: '0.0.0' });
  await client.connect(clientTransport);
  return client;
}

function body(res: Awaited<ReturnType<Client['callTool']>>): unknown {
  const content = res.content as Array<{ type: string; text?: string }>;
  return JSON.parse(content[0]?.text ?? 'null');
}

describe('dry-run default', () => {
  it('previews a destructive tool called with flat arguments', async () => {
    const client = await connect();
    const res = await client.callTool({
      name: 'mail.modify',
      arguments: { emailIds: ['e1'], patch: { keywords: { $seen: true } } },
    });
    expect(body(res)).toEqual({ preview: { dryRun: true } });
  });

  it('commits a destructive tool only with an explicit commit envelope', async () => {
    const client = await connect();
    const res = await client.callTool({
      name: 'mail.modify',
      arguments: {
        mode: 'commit',
        params: { emailIds: ['e1'], patch: { keywords: { $seen: true } } },
      },
    });
    expect(body(res)).toEqual({ dryRun: false });
  });

  it('runs a read-only tool normally', async () => {
    const client = await connect();
    const res = await client.callTool({ name: 'thread.get', arguments: { threadId: 't1' } });
    expect(body(res)).toEqual({ dryRun: false });
  });
});
