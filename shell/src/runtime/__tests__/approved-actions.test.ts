/**
 * Running approved agent requests (December 2026 bug sweep).
 */

import { describe, expect, it, vi } from 'vitest';
import type { ApprovalRequest } from '../approval-store.js';
import { pickMailModifyInput, prepareApprovedAction } from '../approved-actions.js';
import { githubClient } from '../github-client.js';
import type { Invoker } from '../invoker.js';

function approval(toolName: string, params: unknown, preview: unknown = {}): ApprovalRequest {
  return {
    id: 'a1',
    schemaVersion: 1,
    toolName,
    requestingAgentId: 'agent',
    requestingAgentName: 'Agent',
    params,
    preview,
    previewHashHex: '',
    requestedAt: '2026-12-20T00:00:00Z',
    status: 'pending',
  };
}

const SEND_PARAMS = {
  sentMailboxId: 'Mb-sent',
  identityId: 'I-1',
  from: { email: 'me@x.test' },
  to: [{ email: 'you@x.test' }],
  subject: 'hi',
  bodyText: 'body',
};

function fakeInvoker() {
  const invoke = vi.fn(async () => ({}));
  return { invoker: { invoke } as unknown as Invoker, invoke };
}

describe('prepareApprovedAction — mail.send', () => {
  it('queues behind the send delay when sendLater is given', async () => {
    const { invoker, invoke } = fakeInvoker();
    const sendLater = vi.fn();
    const run = prepareApprovedAction(approval('mail.send', SEND_PARAMS), {
      gh: null,
      ghRepo: null,
      invoker,
      sendLater,
    });
    await run();
    expect(sendLater).toHaveBeenCalledWith(SEND_PARAMS);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('sends at once with no send delay', async () => {
    const { invoker, invoke } = fakeInvoker();
    const run = prepareApprovedAction(approval('mail.send', SEND_PARAMS), {
      gh: null,
      ghRepo: null,
      invoker,
    });
    await run();
    expect(invoke).toHaveBeenCalledWith('mail.send', SEND_PARAMS);
  });
});

describe('prepareApprovedAction — files.propose_write', () => {
  const repo = { owner: 'o', repo: 'r', branch: 'main' };

  function ghWithFetch() {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ commit: { sha: 'c', html_url: 'u' } })),
    );
    const gh = githubClient(
      { token: 't', ...repo },
      { fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    return { gh, fetchImpl };
  }

  it('refuses to commit when the proposal was made against another repo', () => {
    const { gh } = ghWithFetch();
    expect(() =>
      prepareApprovedAction(
        approval(
          'files.propose_write',
          { path: 'a.md', content: 'x', message: 'm', encoding: 'utf-8' },
          { repo: { owner: 'o', repo: 'other', branch: 'main' }, diff: { baseSha: 's' } },
        ),
        { gh, ghRepo: repo, invoker: fakeInvoker().invoker },
      ),
    ).toThrow(/proposed against o\/other@main/);
  });

  it('refuses an older proposal that does not say which repo it was for', () => {
    const { gh } = ghWithFetch();
    expect(() =>
      prepareApprovedAction(
        approval(
          'files.propose_write',
          { path: 'a.md', content: 'x', message: 'm' },
          { diff: { baseSha: 's' } },
        ),
        { gh, ghRepo: repo, invoker: fakeInvoker().invoker },
      ),
    ).toThrow(/unknown repo/);
  });

  it('refuses a path that leaves the repo', () => {
    const { gh } = ghWithFetch();
    expect(() =>
      prepareApprovedAction(
        approval(
          'files.propose_write',
          { path: '../../x/contents/y', content: 'x', message: 'm' },
          { repo, diff: { baseSha: 's' } },
        ),
        { gh, ghRepo: repo, invoker: fakeInvoker().invoker },
      ),
    ).toThrow(/not allowed/);
  });

  it('uploads base64 content as-is instead of encoding it again', async () => {
    const { gh, fetchImpl } = ghWithFetch();
    const b64 = Buffer.from('hello').toString('base64');
    const run = prepareApprovedAction(
      approval(
        'files.propose_write',
        { path: 'a.md', content: b64, message: 'm', encoding: 'base64' },
        { repo, diff: { baseSha: 's' } },
      ),
      { gh, ghRepo: repo, invoker: fakeInvoker().invoker },
    );
    await run();
    const init = (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1];
    const body = JSON.parse(String(init.body)) as { content: string; sha: string };
    expect(body.content).toBe(b64);
    expect(body.sha).toBe('s');
  });
});

describe('pickMailModifyInput', () => {
  it('accepts a patch queued as JSON text by an older MCP server', () => {
    expect(
      pickMailModifyInput({
        emailIds: ['e1'],
        patch: { mailboxIds: '{"Mb-a":false,"Mb-b":true}', keywords: '{"$seen":true}' },
      }),
    ).toEqual({
      emailIds: ['e1'],
      patch: { mailboxIds: { 'Mb-a': false, 'Mb-b': true }, keywords: { $seen: true } },
    });
  });

  it('accepts a keyword-only change (a $draft change waits for approval) and removes with null', () => {
    expect(
      pickMailModifyInput({ emailIds: ['e1'], patch: { keywords: { $draft: false } } }),
    ).toEqual({ emailIds: ['e1'], patch: { keywords: { $draft: null } } });
  });

  it('rejects a patch with nothing to change', () => {
    expect(pickMailModifyInput({ emailIds: ['e1'], patch: {} })).toBeNull();
  });

  it('rejects a malformed patch', () => {
    expect(pickMailModifyInput({ emailIds: ['e1'], patch: { mailboxIds: '{bad' } })).toBeNull();
  });
});
