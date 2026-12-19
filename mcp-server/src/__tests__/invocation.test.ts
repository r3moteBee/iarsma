/**
 * Dispatcher tests. Verifies the scope check, missing-tool/missing-handler
 * paths, and dry-run/commit semantics.
 */

import { describe, expect, it } from 'vitest';
import {
  APPROVAL_REQUIRED_TOOLS,
  createDispatcher,
  requiresApproval,
  type ApprovalSinkRequest,
  type ToolHandler,
} from '../invocation.js';
import { makeScopeSet } from '../scope-filter.js';
import type { ToolRegistration } from '../tool-loader.js';

const sessionGet: ToolRegistration = {
  name: 'session.get',
  description: 'Get the session.',
  requiredScopes: ['mail:read'],
  inputSchema: { type: 'object' },
  outputSchema: { type: 'object' },
  isDestructive: false,
  examples: [],
};

const mailSend: ToolRegistration = {
  name: 'mail.send',
  description: 'Send mail.',
  requiredScopes: ['mail:send'],
  inputSchema: { type: 'object' },
  outputSchema: { type: 'object' },
  isDestructive: true,
  examples: [],
};

const APPROVAL_REQUIRED_TOOLS_LIST = [...APPROVAL_REQUIRED_TOOLS];

const tools = new Map([
  [sessionGet.name, sessionGet],
  [mailSend.name, mailSend],
]);

describe('dispatcher', () => {
  it('returns not_found for unknown tool', async () => {
    const d = createDispatcher({ tools });
    const r = await d.invoke('does.not.exist', {}, makeScopeSet([]));
    expect(r).toMatchObject({ kind: 'denied', code: 'not_found' });
  });

  it('returns scope_denied when caller scopes are insufficient', async () => {
    const d = createDispatcher({ tools });
    const r = await d.invoke('session.get', {}, makeScopeSet([]));
    expect(r).toMatchObject({ kind: 'denied', code: 'scope_denied' });
  });

  it('returns not_implemented when a tool has no handler', async () => {
    const d = createDispatcher({ tools });
    const r = await d.invoke('session.get', {}, makeScopeSet(['mail:read']));
    expect(r).toMatchObject({ kind: 'error', code: 'not_implemented' });
  });

  it('dispatches to the handler when scopes match and a handler is registered', async () => {
    const handler: ToolHandler = async (input) => {
      return { echo: input };
    };
    const d = createDispatcher({
      tools,
      handlers: new Map([['session.get', handler]]),
    });
    const r = await d.invoke('session.get', { hello: 'world' }, makeScopeSet(['mail:read']));
    expect(r).toEqual({ kind: 'ok', output: { echo: { hello: 'world' } } });
  });

  it('returns preview kind for dry-run calls', async () => {
    const handler: ToolHandler = async () => ({ would: 'send' });
    const d = createDispatcher({
      tools,
      handlers: new Map([['mail.send', handler]]),
    });
    const r = await d.invoke('mail.send', {}, makeScopeSet(['mail:send']), {
      dryRun: true,
    });
    expect(r).toEqual({ kind: 'preview', preview: { would: 'send' } });
  });

  it('returns ok kind for commit calls', async () => {
    const handler: ToolHandler = async () => ({ sessionId: 'S-1' });
    const d = createDispatcher({
      tools,
      handlers: new Map([['session.get', handler]]),
    });
    const r = await d.invoke('session.get', {}, makeScopeSet(['mail:read']), {
      dryRun: false,
    });
    expect(r).toEqual({ kind: 'ok', output: { sessionId: 'S-1' } });
  });

  it('passes scopes and dryRun flag to the handler', async () => {
    const calls: { input: unknown; dryRun: boolean; scopeCount: number }[] = [];
    const handler: ToolHandler = async (input, ctx) => {
      calls.push({ input, dryRun: ctx.dryRun, scopeCount: ctx.scopes.size });
      return null;
    };
    const d = createDispatcher({
      tools,
      handlers: new Map([['session.get', handler]]),
    });
    await d.invoke('session.get', { x: 1 }, makeScopeSet(['mail:read']));
    expect(calls).toEqual([{ input: { x: 1 }, dryRun: false, scopeCount: 1 }]);
  });

  it('wraps thrown handler errors as error kind', async () => {
    const handler: ToolHandler = async () => {
      throw new Error('boom');
    };
    const d = createDispatcher({
      tools,
      handlers: new Map([['session.get', handler]]),
    });
    const r = await d.invoke('session.get', {}, makeScopeSet(['mail:read']));
    expect(r).toMatchObject({ kind: 'error', code: 'tool_error', message: 'boom' });
  });
});

describe('approval routing for agent send and delete (D-062)', () => {
  const mailDelete: ToolRegistration = {
    name: 'mail.delete',
    description: 'Delete mail.',
    requiredScopes: ['mail:delete'],
    inputSchema: { type: 'object' },
    outputSchema: { type: 'object' },
    isDestructive: true,
    examples: [],
  };
  const approvalTools = new Map([
    [mailSend.name, mailSend],
    [mailDelete.name, mailDelete],
  ]);

  function recordingHandler(calls: boolean[], output: unknown): ToolHandler {
    return async (_input, ctx) => {
      calls.push(ctx.dryRun);
      return output;
    };
  }

  it.each(APPROVAL_REQUIRED_TOOLS_LIST)(
    '%s commit becomes a pending approval and never runs the commit',
    async (name) => {
      const handlerCalls: boolean[] = [];
      const sinkCalls: ApprovalSinkRequest[] = [];
      const d = createDispatcher({
        tools: approvalTools,
        handlers: new Map([[name, recordingHandler(handlerCalls, { preview: name })]]),
        approvalSink: async (req) => {
          sinkCalls.push(req);
          return 'appr-1';
        },
      });
      const r = await d.invoke(name, { x: 1 }, makeScopeSet(['mail:send', 'mail:delete']), {
        dryRun: false,
        bearerToken: 'agent-key',
        agentId: 'agent-1',
        agentName: 'Helper',
      });
      expect(r).toMatchObject({ kind: 'require_approval', approvalId: 'appr-1' });
      expect(handlerCalls).toEqual([true]);
      expect(sinkCalls).toEqual([
        {
          toolName: name,
          params: { x: 1 },
          preview: { preview: name },
          bearerToken: 'agent-key',
          agentId: 'agent-1',
          agentName: 'Helper',
        },
      ]);
    },
  );

  it('refuses the commit when no approval sink is configured', async () => {
    const handlerCalls: boolean[] = [];
    const d = createDispatcher({
      tools: approvalTools,
      handlers: new Map([['mail.send', recordingHandler(handlerCalls, {})]]),
    });
    const r = await d.invoke('mail.send', {}, makeScopeSet(['mail:send']), {
      dryRun: false,
      bearerToken: 'agent-key',
    });
    expect(r).toMatchObject({ kind: 'denied', code: 'forbidden' });
    expect(handlerCalls).toEqual([]);
  });

  it('refuses the commit when the caller has no per-agent key', async () => {
    const handlerCalls: boolean[] = [];
    const d = createDispatcher({
      tools: approvalTools,
      handlers: new Map([['mail.delete', recordingHandler(handlerCalls, {})]]),
      approvalSink: async () => 'appr-1',
    });
    const r = await d.invoke('mail.delete', {}, makeScopeSet(['mail:delete']), {
      dryRun: false,
    });
    expect(r).toMatchObject({ kind: 'denied', code: 'forbidden' });
    expect(handlerCalls).toEqual([]);
  });

  it('still previews without queueing an approval', async () => {
    let sinkCalled = false;
    const d = createDispatcher({
      tools: approvalTools,
      handlers: new Map([['mail.send', async () => ({ would: 'send' })]]),
      approvalSink: async () => {
        sinkCalled = true;
        return 'appr-1';
      },
    });
    const r = await d.invoke('mail.send', {}, makeScopeSet(['mail:send']), {
      dryRun: true,
      bearerToken: 'agent-key',
    });
    expect(r).toEqual({ kind: 'preview', preview: { would: 'send' } });
    expect(sinkCalled).toBe(false);
  });

  it('reports a failed approval write as an error, not a send', async () => {
    const d = createDispatcher({
      tools: approvalTools,
      handlers: new Map([['mail.send', async () => ({})]]),
      approvalSink: async () => {
        throw new Error('Approval Email/set returned 403');
      },
    });
    const r = await d.invoke('mail.send', {}, makeScopeSet(['mail:send']), {
      dryRun: false,
      bearerToken: 'agent-key',
    });
    expect(r).toMatchObject({ kind: 'error', code: 'tool_error' });
  });
});

describe('requiresApproval (D-062)', () => {
  it('gates send and delete commits', () => {
    expect(requiresApproval('mail.send', {})).toBe(true);
    expect(requiresApproval('mail.delete', { emailIds: ['e1'] })).toBe(true);
  });

  it('gates a mail.modify that changes mailbox membership', () => {
    const input = { emailIds: ['e1'], patch: { mailboxIds: { trash: true, inbox: false } } };
    expect(requiresApproval('mail.modify', input)).toBe(true);
  });

  it('lets keyword-only mail.modify patches through', () => {
    const input = { emailIds: ['e1'], patch: { keywords: { $seen: true } } };
    expect(requiresApproval('mail.modify', input)).toBe(false);
  });

  it('leaves other tools alone', () => {
    expect(requiresApproval('mail.draft', {})).toBe(false);
    expect(requiresApproval('files.propose_write', {})).toBe(false);
  });
});
