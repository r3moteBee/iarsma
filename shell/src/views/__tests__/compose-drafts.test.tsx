/**
 * @vitest-environment jsdom
 *
 * ComposeView draft handling (December 2026 bug sweep):
 *   - an unchanged form doesn't save another copy;
 *   - a newer save removes the copy it replaces;
 *   - Cancel saves pending edits like closing does;
 *   - a plain-text draft reopens with its text;
 *   - the identity signature reaches the editor, escaped.
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Provider as JotaiProvider, useSetAtom } from 'jotai';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@iarsma/wasm-bindings/jmap-client', () => ({
  session: { parseSession: vi.fn() },
  mailbox: { parseMailboxGetResponse: vi.fn() },
  email: { parseEmailQueryResponse: vi.fn(), parseThreadGetResponse: vi.fn() },
}));
vi.mock('@iarsma/wasm-bindings/action-log', () => ({
  chain: { canonicalize: vi.fn(), verifyLinks: vi.fn() },
}));
vi.mock('@iarsma/wasm-bindings/html-sanitizer', () => ({
  sanitize: { sanitize: (html: string) => html },
}));

import { composeStateAtom, type ComposePrefill } from '../../compose-state.js';
import { IarsmaProvider, mockInvoker } from '../../runtime/index.js';
import { ComposeView } from '../compose-view.js';

const MAILBOXES = [
  {
    id: 'Mb-drafts',
    name: 'Drafts',
    role: 'drafts',
    sortOrder: 2,
    totalEmails: 0,
    unreadEmails: 0,
    totalThreads: 0,
    unreadThreads: 0,
    isSubscribed: true,
    myRights: {
      mayReadItems: true,
      mayAddItems: true,
      mayRemoveItems: true,
      maySetSeen: true,
      maySetKeywords: true,
      mayCreateChild: false,
      mayRename: false,
      mayDelete: false,
      maySubmit: false,
    },
  },
  {
    id: 'Mb-sent',
    name: 'Sent',
    role: 'sent',
    sortOrder: 3,
    totalEmails: 0,
    unreadEmails: 0,
    totalThreads: 0,
    unreadThreads: 0,
    isSubscribed: true,
    myRights: {
      mayReadItems: true,
      mayAddItems: true,
      mayRemoveItems: true,
      maySetSeen: true,
      maySetKeywords: true,
      mayCreateChild: false,
      mayRename: false,
      mayDelete: false,
      maySubmit: true,
    },
  },
];

afterEach(cleanup);
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
});

function Open({ prefill, children }: { prefill: ComposePrefill; children: React.ReactNode }) {
  const setState = useSetAtom(composeStateAtom);
  useEffect(() => {
    setState({ kind: 'open', prefill });
  }, [setState, prefill]);
  return <>{children}</>;
}

function setup(
  prefill: ComposePrefill = {},
  identities: ReadonlyArray<Record<string, unknown>> = [
    { id: 'I-1', name: 'Brent', email: 'brent@example.net', mayDelete: false },
  ],
) {
  const drafts: unknown[] = [];
  const purged: string[][] = [];
  let next = 1;
  const invoker = mockInvoker({
    'mailbox.list': async () => MAILBOXES,
    'identity.list': async () => ({ identities }),
    'mail.draft': async (input) => {
      drafts.push(input);
      return { emailId: `E-draft-${next++}`, blobId: 'B', threadId: 'T', size: 1 };
    },
    'mail.purge': async (input) => {
      purged.push([...(input as { emailIds: string[] }).emailIds]);
      return { purgedCount: 1 };
    },
  });
  render(
    <JotaiProvider>
      <IarsmaProvider value={invoker}>
        <Open prefill={prefill}>
          <ComposeView />
        </Open>
      </IarsmaProvider>
    </JotaiProvider>,
  );
  return { drafts, purged };
}

async function blurSubjectAndWait(): Promise<void> {
  fireEvent.blur(screen.getByLabelText('Subject'));
  await vi.advanceTimersByTimeAsync(500);
}

describe('ComposeView drafts', () => {
  it('saves once per change and removes the copy each save replaces', async () => {
    const { drafts, purged } = setup();
    fireEvent.change(screen.getByLabelText('To'), { target: { value: 'alice@example.net' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send…' })).toBeEnabled());
    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'one' } });
    await blurSubjectAndWait();
    await waitFor(() => expect(drafts).toHaveLength(1));

    // Blur again with nothing changed: no new copy.
    await blurSubjectAndWait();
    expect(drafts).toHaveLength(1);

    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'two' } });
    await blurSubjectAndWait();
    await waitFor(() => expect(drafts).toHaveLength(2));
    await waitFor(() => expect(purged).toEqual([['E-draft-1']]));
  });

  it('replaces a reopened draft on its first save', async () => {
    const { drafts, purged } = setup({
      draftEmailId: 'E-old',
      to: [{ email: 'alice@example.net' }],
      subject: 'old',
      bodyHtml: '<p>x</p>',
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send…' })).toBeEnabled());
    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'new' } });
    await blurSubjectAndWait();
    await waitFor(() => expect(drafts).toHaveLength(1));
    await waitFor(() => expect(purged).toEqual([['E-old']]));
  });

  it('Cancel saves pending edits before closing', async () => {
    const { drafts } = setup();
    fireEvent.change(screen.getByLabelText('To'), { target: { value: 'alice@example.net' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send…' })).toBeEnabled());
    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'keep me' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(drafts).toHaveLength(1));
    expect((drafts[0] as { subject: string }).subject).toBe('keep me');
  });

  it('reopens a plain-text draft with its text', async () => {
    setup({ bodyText: 'Hi <bob>\nSecond line' });
    const body = await screen.findByRole('textbox', { name: 'Message body' });
    await waitFor(() => expect(body.textContent).toContain('Hi <bob>'));
    expect(body.textContent).toContain('Second line');
  });

  it('puts the identity signature into the editor, escaped', async () => {
    setup({}, [
      {
        id: 'I-1',
        name: 'Brent',
        email: 'brent@example.net',
        mayDelete: false,
        textSignature: '-- \nBrent <b@x>',
      },
    ]);
    // The editor remounts with the signature, so query it afresh.
    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'Message body' }).textContent).toContain(
        'Brent <b@x>',
      ),
    );
  });

  it('Cancel on an unwritten message does not save a signature-only draft', async () => {
    const { drafts } = setup({}, [
      {
        id: 'I-1',
        name: 'Brent',
        email: 'brent@example.net',
        mayDelete: false,
        textSignature: 'Brent',
      },
    ]);
    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'Message body' }).textContent).toContain('Brent'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await vi.advanceTimersByTimeAsync(600);
    expect(drafts).toHaveLength(0);
  });
});
