/**
 * Regression tests for the December 2026 bug sweep (MCP server side).
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it, vi } from 'vitest';
import { assertRepoRelativePath } from '../github-read.js';
import type { GithubConfigStore } from '../github-config.js';
import { createFilesListHandler } from '../handlers/files-list.js';
import { createFilesProposeWriteHandler, unifiedDiff } from '../handlers/files-propose-write.js';
import { createFilesReadHandler } from '../handlers/files-read.js';
import { createIdentityListHandler } from '../handlers/identity-list.js';
import { normalizeMailModifyInput } from '../handlers/mail-modify-input.js';
import {
  createDispatcher,
  requiresApproval,
  type ApprovalSinkRequest,
  type ToolHandler,
} from '../invocation.js';
import { makeScopeSet } from '../scope-filter.js';
import { createIarsmaMcpServer } from '../server.js';
import {
  MAX_CACHE_ENTRIES,
  stalwartIntrospectionTokenStore,
} from '../stalwart-introspection-token-store.js';
import type { ToolRegistration } from '../tool-loader.js';

const SESSION_BODY = readFileSync(
  resolve(__dirname, '../../../components/jmap-client/tests/fixtures/session.json'),
  'utf8',
);

function staticStore(): GithubConfigStore {
  return {
    current: () => ({ token: 't', owner: 'o', repo: 'r', branch: 'main' }),
    reload: () => {},
  };
}

function reg(name: string, scope: string, isDestructive = false): ToolRegistration {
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

describe('files.* path traversal', () => {
  it.each([
    '../../other-repo/contents/secrets.env',
    'docs/../../x',
    './README.md',
    '%2e%2e/x',
    '/etc/passwd',
    'a//b',
    'a\\b',
    'a%2Fb',
  ])('refuses %s without calling GitHub', async (path) => {
    const fetchSpy = vi.fn() as unknown as typeof fetch;
    const read = createFilesReadHandler(staticStore(), { fetch: fetchSpy });
    await expect(read({ path }, { dryRun: false, scopes: makeScopeSet([]) })).rejects.toMatchObject(
      { code: 'invalid_input' },
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('lets files.list read the repo root and a directory with a trailing slash', () => {
    expect(() => assertRepoRelativePath('', true)).not.toThrow();
    expect(() => assertRepoRelativePath('docs/', true)).not.toThrow();
    expect(() => assertRepoRelativePath('docs/guide.md')).not.toThrow();
  });

  it('refuses traversal in files.list too', async () => {
    const fetchSpy = vi.fn() as unknown as typeof fetch;
    const list = createFilesListHandler(staticStore(), { fetch: fetchSpy });
    await expect(
      list({ path: '../../../../user/repos' }, { dryRun: false, scopes: makeScopeSet([]) }),
    ).rejects.toMatchObject({ code: 'invalid_input' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('files.read large files', () => {
  it('reports too_large rather than returning empty content', async () => {
    const fetchSpy = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            path: 'big.txt',
            sha: 's',
            size: 2_000_000,
            content: '',
            encoding: 'none',
          }),
          { status: 200 },
        ),
    ) as unknown as typeof fetch;
    const read = createFilesReadHandler(staticStore(), { fetch: fetchSpy });
    await expect(
      read({ path: 'big.txt' }, { dryRun: false, scopes: makeScopeSet([]) }),
    ).rejects.toMatchObject({ code: 'too_large' });
  });
});

describe('files.propose_write diff', () => {
  const twenty = Array.from({ length: 20 }, (_, i) => `L${i + 1}`);

  it('does not repeat lines when two changes are exactly 6 lines apart', () => {
    const changed = [...twenty];
    changed[1] = 'X2';
    changed[8] = 'X9';
    const out = unifiedDiff('f.txt', twenty.join('\n'), changed.join('\n'), false);
    const hunks = out.split('\n').filter((l) => l.startsWith('@@'));
    expect(hunks).toHaveLength(1);
    expect(out.split('\n').filter((l) => l === ' L5')).toHaveLength(1);
  });

  it('summarizes instead of building a huge LCS table', () => {
    const out = unifiedDiff('f.txt', twenty.join('\n'), '\n'.repeat(1_000_000), false);
    expect(out).toContain('diff too large to show');
  });

  it('diffs base64 content of a text file as text and records the repo', async () => {
    const fetchSpy = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            path: 'a.md',
            sha: 'base',
            size: 4,
            content: Buffer.from('one\ntwo').toString('base64'),
            encoding: 'base64',
          }),
          { status: 200 },
        ),
    ) as unknown as typeof fetch;
    const handler = createFilesProposeWriteHandler({
      configStore: staticStore(),
      jmapBaseUrl: 'https://x',
      fetch: fetchSpy,
    });
    const preview = (await handler(
      {
        path: 'a.md',
        content: Buffer.from('one\nTWO').toString('base64'),
        encoding: 'base64',
        message: 'edit',
      },
      { dryRun: true, scopes: makeScopeSet([]) },
    )) as { diff: { unified: string }; repo: unknown };
    expect(preview.diff.unified).toContain('-two');
    expect(preview.diff.unified).toContain('+TWO');
    expect(preview.diff.unified).toContain(' one');
    expect(preview.repo).toEqual({ owner: 'o', repo: 'r', branch: 'main' });
  });

  it('rejects content marked base64 that is not base64', async () => {
    const handler = createFilesProposeWriteHandler({
      configStore: staticStore(),
      jmapBaseUrl: 'https://x',
      fetch: vi.fn() as unknown as typeof fetch,
    });
    await expect(
      handler(
        { path: 'a.md', content: 'not base64!', encoding: 'base64', message: 'm' },
        { dryRun: true, scopes: makeScopeSet([]) },
      ),
    ).rejects.toMatchObject({ code: 'invalid_input' });
  });
});

describe('mail.modify input', () => {
  it('accepts the schema form (JSON text) and the object form alike', () => {
    const asText = normalizeMailModifyInput({
      emailIds: ['e1'],
      patch: { mailboxIds: '{"Mb-a":false,"Mb-b":true}', keywords: '{"$seen":true}' },
    });
    const asObject = normalizeMailModifyInput({
      emailIds: ['e1'],
      patch: { mailboxIds: { 'Mb-a': false, 'Mb-b': true }, keywords: { $seen: true } },
    });
    expect(asText).toEqual(asObject);
    expect(asText.patch.mailboxIds).toEqual({ 'Mb-a': false, 'Mb-b': true });
  });

  it.each([
    [{ keywords: { $approval_approved: true } }],
    [{ keywords: '{"$Approval_denied":true}' }],
    [{ keywords: { $seen: 'yes' } }],
    [{ mailboxIds: '{not json' }],
    [{ mailboxIds: { 'a/b': true } }],
  ])('rejects %j', (patch) => {
    expect(() => normalizeMailModifyInput({ emailIds: ['e1'], patch })).toThrow();
  });

  it('sends clearing $draft through approval', () => {
    expect(requiresApproval('mail.modify', { patch: { keywords: { $draft: false } } })).toBe(true);
    expect(requiresApproval('mail.modify', { patch: { keywords: { $seen: true } } })).toBe(false);
  });

  it('queues the normalized object form for approval, not the JSON text', async () => {
    const sink = vi.fn(async (_req: ApprovalSinkRequest) => 'approval-1');
    const d = createDispatcher({
      tools: new Map([['mail.modify', reg('mail.modify', 'mail:modify', true)]]),
      handlers: new Map<string, ToolHandler>([['mail.modify', async (i) => i]]),
      approvalSink: sink,
    });
    const r = await d.invoke(
      'mail.modify',
      { emailIds: ['e1'], patch: { mailboxIds: '{"Mb-b":true}' } },
      makeScopeSet(['mail:modify']),
      { dryRun: false, bearerToken: 'k' },
    );
    expect(r).toMatchObject({ kind: 'require_approval', approvalId: 'approval-1' });
    expect(sink.mock.calls[0]![0]).toMatchObject({
      params: { emailIds: ['e1'], patch: { mailboxIds: { 'Mb-b': true } } },
    });
  });
});

describe('dispatcher error codes', () => {
  const tools = new Map([['session.get', reg('session.get', 'mail:read')]]);
  const scopes = makeScopeSet(['mail:read']);

  it('passes a handler error code through', async () => {
    const d = createDispatcher({
      tools,
      handlers: new Map<string, ToolHandler>([
        [
          'session.get',
          async () => {
            throw Object.assign(new Error('bad'), { code: 'invalid_input' });
          },
        ],
      ]),
    });
    expect(await d.invoke('session.get', {}, scopes)).toEqual({
      kind: 'error',
      code: 'invalid_input',
      message: 'bad',
    });
  });

  it('reports unauthorized as denied', async () => {
    const d = createDispatcher({
      tools,
      handlers: new Map<string, ToolHandler>([
        [
          'session.get',
          async () => {
            throw Object.assign(new Error('401'), { code: 'unauthorized' });
          },
        ],
      ]),
    });
    expect(await d.invoke('session.get', {}, scopes)).toMatchObject({
      kind: 'denied',
      code: 'unauthorized',
    });
  });
});

describe('identity.list', () => {
  it('returns the identities from Identity/get', async () => {
    let call = 0;
    const fetchSpy = vi.fn(async () => {
      call += 1;
      if (call === 1) return new Response(SESSION_BODY, { status: 200 });
      return new Response(
        JSON.stringify({
          methodResponses: [
            [
              'Identity/get',
              {
                accountId: 'c',
                list: [
                  { id: 'I-1', name: 'Brent', email: 'b@example.net', mayDelete: false },
                  { id: 'I-2', name: '', email: 'alias@example.net', replyTo: null },
                ],
              },
              '0',
            ],
          ],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const handler = createIdentityListHandler({
      jmapBaseUrl: 'https://x',
      bearerToken: 'tok',
      fetch: fetchSpy,
    });
    const out = await handler({}, { dryRun: false, scopes: makeScopeSet(['mail:read']) });
    expect(out).toEqual({
      identities: [
        { id: 'I-1', name: 'Brent', email: 'b@example.net', mayDelete: false },
        { id: 'I-2', name: '', email: 'alias@example.net', mayDelete: false },
      ],
    });
    const body = JSON.parse(
      String(
        (fetchSpy as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[1]![1]
          .body,
      ),
    );
    expect(body.methodCalls[0][0]).toBe('Identity/get');
    expect(body.using).toContain('urn:ietf:params:jmap:submission');
  });
});

describe('tools/list', () => {
  async function listFor(opts: Parameters<typeof createIarsmaMcpServer>[0]): Promise<string[]> {
    const server = createIarsmaMcpServer(opts);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: 't', version: '0' });
    await client.connect(clientTransport);
    return (await client.listTools()).tools.map((t) => t.name).sort();
  }

  const tools = new Map([
    ['thread.get', reg('thread.get', 'mail:read')],
    ['files.read', reg('files.read', 'files:read')],
    ['calendar.list', reg('calendar.list', 'calendar:read')],
  ]);
  const noop: ToolHandler = async () => ({});

  it('lists only implemented tools the caller has scopes for', async () => {
    const names = await listFor({
      tools,
      handlers: new Map([
        ['thread.get', noop],
        ['files.read', noop],
      ]),
      localScopes: makeScopeSet(['mail:read', 'calendar:read']),
    });
    expect(names).toEqual(['thread.get']);
  });
});

describe('introspection token store cache', () => {
  it('stays bounded when many distinct bearers are presented', async () => {
    const fetchFn = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      if (url.endsWith('/.well-known/openid-configuration')) {
        return new Response(JSON.stringify({ introspection_endpoint: 'https://i/introspect' }));
      }
      return new Response(JSON.stringify({ active: false }));
    }) as unknown as typeof fetch;
    const store = stalwartIntrospectionTokenStore({
      issuerUrl: 'https://i',
      adminToken: 'a',
      fetch: fetchFn,
    });
    for (let i = 0; i < MAX_CACHE_ENTRIES + 50; i++) {
      await store.resolve(`junk-${i}`);
    }
    // The newest bearer is still cached (no new introspection call)...
    const calls = (fetchFn as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
    await store.resolve(`junk-${MAX_CACHE_ENTRIES + 49}`);
    expect((fetchFn as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(calls);
    // ...and the oldest was evicted (introspected again).
    await store.resolve('junk-0');
    expect((fetchFn as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(
      calls + 1,
    );
  });
});
