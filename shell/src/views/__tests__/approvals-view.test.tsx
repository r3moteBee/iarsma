/**
 * @vitest-environment jsdom
 *
 * Tests for ApprovalsView (Task — Phase 3b).
 *
 * Covers:
 *   - Renders pending approvals with agent name and tool name.
 *   - Approve button calls onApprove with the correct ID.
 *   - Deny button calls onDeny with the correct ID.
 *   - Tab filtering shows only matching status.
 *   - Pending tab shows count badge.
 *   - Empty state renders correct message.
 *   - Preview toggle expands/collapses.
 *   - Approved/denied items don't show action buttons.
 *   - axe-core baseline.
 */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { runAxe } from '../../__tests__/util/axe.js';
import type { ApprovalCardData } from '../approvals-view.js';
import { ApprovalsView } from '../approvals-view.js';

afterEach(cleanup);

const SAMPLE_APPROVALS: readonly ApprovalCardData[] = [
  {
    id: 'appr-1',
    toolName: 'mail.send',
    agentName: 'CI Bot',
    summary: 'mail.send to alice@example.com — 2 attachments',
    requestedAt: new Date(Date.now() - 3 * 60_000).toISOString(), // 3 min ago
    status: 'pending',
    preview: { to: 'alice@example.com', subject: 'Build report' },
    params: { attachments: 2 },
  },
  {
    id: 'appr-2',
    toolName: 'mail.delete',
    agentName: 'Cleanup Agent',
    summary: 'mail.delete thread #42',
    requestedAt: new Date(Date.now() - 60 * 60_000).toISOString(), // 1 hour ago
    status: 'approved',
    preview: { threadId: '42' },
    params: {},
  },
  {
    id: 'appr-3',
    toolName: 'mail.send',
    agentName: 'Spam Bot',
    summary: 'mail.send to spam@example.com',
    requestedAt: new Date(Date.now() - 2 * 60 * 60_000).toISOString(), // 2 hours ago
    status: 'denied',
    preview: { to: 'spam@example.com' },
    params: {},
  },
  {
    id: 'appr-4',
    toolName: 'mail.draft',
    agentName: 'Draft Agent',
    summary: 'mail.draft for review',
    requestedAt: new Date(Date.now() - 5 * 60_000).toISOString(), // 5 min ago
    status: 'pending',
    preview: { body: 'Draft content' },
    params: {},
  },
];

function noop() {
  return Promise.resolve();
}

describe('ApprovalsView', () => {
  describe('rendering', () => {
    it('renders pending approvals with agent name and tool name', () => {
      render(<ApprovalsView approvals={SAMPLE_APPROVALS} onApprove={noop} onDeny={noop} />);

      // Default tab is "Pending", so only pending items show
      expect(screen.getByText('CI Bot')).toBeInTheDocument();
      expect(screen.getByText('mail.send')).toBeInTheDocument();
      expect(screen.getByText('Draft Agent')).toBeInTheDocument();
      expect(screen.getByText('mail.draft')).toBeInTheDocument();
    });

    it('renders summary line', () => {
      render(<ApprovalsView approvals={SAMPLE_APPROVALS} onApprove={noop} onDeny={noop} />);

      // PR 6: PreviewCard renders the actor name and the summary in
      // the same heading ("Agent — summary"). Match the summary as a
      // substring instead of the full element text.
      expect(
        screen.getByText(/mail\.send to alice@example\.com — 2 attachments/),
      ).toBeInTheDocument();
    });

    it('renders relative timestamp', () => {
      render(<ApprovalsView approvals={SAMPLE_APPROVALS} onApprove={noop} onDeny={noop} />);

      expect(screen.getByText('3 min ago')).toBeInTheDocument();
    });
  });

  describe('actions', () => {
    it('approve button calls onApprove with the correct ID', async () => {
      const onApprove = vi.fn(noop);
      render(<ApprovalsView approvals={SAMPLE_APPROVALS} onApprove={onApprove} onDeny={noop} />);

      const approveButtons = screen.getAllByRole('button', { name: /^approve$/i });
      fireEvent.click(approveButtons[0]!);

      await waitFor(() => {
        expect(onApprove).toHaveBeenCalledWith('appr-1');
      });
    });

    it('deny button calls onDeny with the correct ID', async () => {
      const onDeny = vi.fn(noop);
      render(<ApprovalsView approvals={SAMPLE_APPROVALS} onApprove={noop} onDeny={onDeny} />);

      const denyButtons = screen.getAllByRole('button', { name: /^deny$/i });
      fireEvent.click(denyButtons[0]!);

      await waitFor(() => {
        expect(onDeny).toHaveBeenCalledWith('appr-1');
      });
    });

    it('approved/denied items do not show action buttons', () => {
      render(<ApprovalsView approvals={SAMPLE_APPROVALS} onApprove={noop} onDeny={noop} />);

      // Switch to "All" tab
      fireEvent.click(screen.getByRole('button', { name: /all/i }));

      // The approved item (Cleanup Agent) and denied item (Spam Bot) should be visible
      expect(screen.getByText('Cleanup Agent')).toBeInTheDocument();
      expect(screen.getByText('Spam Bot')).toBeInTheDocument();

      // Only 2 approve buttons (for the 2 pending items) and 2 deny buttons
      const approveButtons = screen.getAllByRole('button', { name: /^approve$/i });
      const denyButtons = screen.getAllByRole('button', { name: /^deny$/i });
      expect(approveButtons).toHaveLength(2);
      expect(denyButtons).toHaveLength(2);
    });
  });

  describe('tab filtering', () => {
    it('defaults to pending tab', () => {
      render(<ApprovalsView approvals={SAMPLE_APPROVALS} onApprove={noop} onDeny={noop} />);

      // Pending tab is active
      const pendingTab = screen.getByRole('button', { name: /pending/i });
      expect(pendingTab).toHaveAttribute('aria-current', 'page');

      // Only pending items visible
      expect(screen.getByText('CI Bot')).toBeInTheDocument();
      expect(screen.getByText('Draft Agent')).toBeInTheDocument();
      expect(screen.queryByText('Cleanup Agent')).not.toBeInTheDocument();
      expect(screen.queryByText('Spam Bot')).not.toBeInTheDocument();
    });

    it('approved tab shows only approved items', () => {
      render(<ApprovalsView approvals={SAMPLE_APPROVALS} onApprove={noop} onDeny={noop} />);

      fireEvent.click(screen.getByRole('button', { name: /approved/i }));

      expect(screen.getByText('Cleanup Agent')).toBeInTheDocument();
      expect(screen.queryByText('CI Bot')).not.toBeInTheDocument();
      expect(screen.queryByText('Spam Bot')).not.toBeInTheDocument();
    });

    it('denied tab shows only denied items', () => {
      render(<ApprovalsView approvals={SAMPLE_APPROVALS} onApprove={noop} onDeny={noop} />);

      fireEvent.click(screen.getByRole('button', { name: /denied/i }));

      expect(screen.getByText('Spam Bot')).toBeInTheDocument();
      expect(screen.queryByText('CI Bot')).not.toBeInTheDocument();
      expect(screen.queryByText('Cleanup Agent')).not.toBeInTheDocument();
    });

    it('all tab shows every item', () => {
      render(<ApprovalsView approvals={SAMPLE_APPROVALS} onApprove={noop} onDeny={noop} />);

      fireEvent.click(screen.getByRole('button', { name: /all/i }));

      expect(screen.getByText('CI Bot')).toBeInTheDocument();
      expect(screen.getByText('Cleanup Agent')).toBeInTheDocument();
      expect(screen.getByText('Spam Bot')).toBeInTheDocument();
      expect(screen.getByText('Draft Agent')).toBeInTheDocument();
    });

    it('pending tab shows count badge', () => {
      render(
        <ApprovalsView
          approvals={SAMPLE_APPROVALS}
          onApprove={noop}
          onDeny={noop}
          pendingCount={2}
        />,
      );

      const pendingTab = screen.getByRole('button', { name: /pending/i });
      expect(within(pendingTab).getByText('2')).toBeInTheDocument();
    });
  });

  describe('empty states', () => {
    it('shows correct message when no pending approvals', () => {
      const approvedOnly: readonly ApprovalCardData[] = [
        {
          id: 'appr-2',
          toolName: 'mail.delete',
          agentName: 'Cleanup Agent',
          summary: 'mail.delete thread #42',
          requestedAt: new Date().toISOString(),
          status: 'approved',
          preview: null,
          params: {},
        },
      ];

      render(<ApprovalsView approvals={approvedOnly} onApprove={noop} onDeny={noop} />);

      expect(screen.getByText(/nothing waiting for approval/i)).toBeInTheDocument();
    });

    it('shows correct message when no approvals at all', () => {
      render(<ApprovalsView approvals={[]} onApprove={noop} onDeny={noop} />);

      expect(screen.getByText(/nothing happens until you press/i)).toBeInTheDocument();
    });
  });

  describe('preview toggle', () => {
    it('expands and collapses the raw-preview section', () => {
      render(<ApprovalsView approvals={SAMPLE_APPROVALS} onApprove={noop} onDeny={noop} />);

      // PR 6: SAMPLE_APPROVALS use the `mail.send` tool which doesn't
      // have a structured formatter today — PreviewCard falls back to
      // the "Show raw preview" disclosure (closed by default).
      expect(screen.queryByText(/"to": "alice@example\.com"/)).not.toBeInTheDocument();

      const showButtons = screen.getAllByRole('button', { name: /show raw preview/i });
      fireEvent.click(showButtons[0]!);

      expect(screen.getByText(/"to": "alice@example\.com"/)).toBeInTheDocument();

      const hideButton = screen.getByRole('button', { name: /hide raw preview/i });
      fireEvent.click(hideButton);

      expect(screen.queryByText(/"to": "alice@example\.com"/)).not.toBeInTheDocument();
    });
  });

  describe('mail approvals (D-062)', () => {
    const longBody = 'Hi Alice,\n\n' + 'x'.repeat(400) + '\n\nEND-OF-BODY';
    const MAIL_APPROVALS: readonly ApprovalCardData[] = [
      {
        id: 'send-1',
        toolName: 'mail.send',
        agentName: 'Helper',
        summary: 'Send "Quarterly notes" to alice@example.com',
        requestedAt: new Date().toISOString(),
        status: 'pending',
        preview: { subject: 'Quarterly notes', bodyPreview: 'Hi Alice…' },
        params: {
          sentMailboxId: 'Mb-sent',
          identityId: 'id-1',
          from: { email: 'me@example.com' },
          to: [{ name: 'Alice', email: 'alice@example.com' }],
          cc: [{ email: 'bob@example.com' }],
          subject: 'Quarterly notes',
          bodyText: longBody,
        },
      },
      {
        id: 'del-1',
        toolName: 'mail.delete',
        agentName: 'Helper',
        summary: 'Move 2 emails to Trash',
        requestedAt: new Date().toISOString(),
        status: 'pending',
        preview: {
          affectedCount: 2,
          emails: [
            { id: 'e1', subject: 'Old newsletter', from: 'news@example.com' },
            { id: 'e2', subject: 'Receipt', from: 'shop@example.com' },
          ],
        },
        params: { emailIds: ['e1', 'e2'] },
      },
    ];

    it('shows the full mail.send message from params, not the truncated preview', () => {
      render(<ApprovalsView approvals={MAIL_APPROVALS} onApprove={noop} onDeny={noop} />);
      const fields = screen.getByTestId('approval-mail-send');
      expect(within(fields).getByText('Alice <alice@example.com>')).toBeInTheDocument();
      expect(within(fields).getByText('bob@example.com')).toBeInTheDocument();
      expect(within(fields).getByText('Quarterly notes')).toBeInTheDocument();
      expect(screen.getByTestId('approval-mail-body').textContent).toContain('END-OF-BODY');
    });

    it('lists what mail.delete will move to Trash', () => {
      render(<ApprovalsView approvals={MAIL_APPROVALS} onApprove={noop} onDeny={noop} />);
      expect(screen.getByTestId('approval-mail-delete').textContent).toBe('Move 2 emails to Trash');
      expect(screen.getByText('Old newsletter (news@example.com)')).toBeInTheDocument();
    });

    it('shows the HTML part as source next to the text part', () => {
      const withHtml: ApprovalCardData = {
        ...MAIL_APPROVALS[0]!,
        id: 'send-2',
        params: {
          ...(MAIL_APPROVALS[0]!.params as object),
          bodyHtml: '<p>Different <b>HTML</b> text</p>',
        },
      };
      render(<ApprovalsView approvals={[withHtml]} onApprove={noop} onDeny={noop} />);
      expect(screen.getByTestId('approval-mail-html').textContent).toBe(
        '<p>Different <b>HTML</b> text</p>',
      );
      expect(screen.getByTestId('approval-mail-body').textContent).toContain('END-OF-BODY');
    });

    it('describes a mail.modify folder change', () => {
      const move: ApprovalCardData = {
        id: 'mod-1',
        toolName: 'mail.modify',
        agentName: 'Helper',
        summary: 'Change folders for 1 email',
        requestedAt: new Date().toISOString(),
        status: 'pending',
        preview: {},
        params: {
          emailIds: ['e1'],
          patch: { mailboxIds: { 'Mb-trash': true, 'Mb-inbox': false } },
        },
      };
      render(<ApprovalsView approvals={[move]} onApprove={noop} onDeny={noop} />);
      expect(screen.getByTestId('approval-mail-modify').textContent).toBe(
        'Change the folders of 1 email',
      );
      expect(screen.getByText('Add to an unknown folder (Mb-trash)')).toBeInTheDocument();
      expect(screen.getByText('Remove from an unknown folder (Mb-inbox)')).toBeInTheDocument();
    });

    it('has no axe violations with mail approvals', async () => {
      const { container } = render(
        <ApprovalsView approvals={MAIL_APPROVALS} onApprove={noop} onDeny={noop} />,
      );
      expect(await runAxe(container)).toEqual([]);
    });
  });

  describe('loading state', () => {
    it('shows loading indicator when isLoading is true', () => {
      render(<ApprovalsView approvals={[]} onApprove={noop} onDeny={noop} isLoading={true} />);

      expect(screen.getByText(/loading/i)).toBeInTheDocument();
    });
  });

  describe('accessibility', () => {
    it('has no axe violations', async () => {
      const { container } = render(
        <ApprovalsView approvals={SAMPLE_APPROVALS} onApprove={noop} onDeny={noop} />,
      );

      expect(await runAxe(container)).toEqual([]);
    });
  });
});

describe('ApprovalsView — December 2026 fixes', () => {
  it('shows why an approval failed', async () => {
    const onApprove = vi.fn(async () => {
      throw new Error('GitHub is not connected in the browser.');
    });
    render(
      <ApprovalsView approvals={[SAMPLE_APPROVALS[0]!]} onApprove={onApprove} onDeny={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Approve failed: GitHub is not connected in the browser.',
    );
  });

  it('names folders in a mail.modify card, and lists keyword changes', () => {
    render(
      <ApprovalsView
        approvals={[
          {
            id: 'm1',
            toolName: 'mail.modify',
            agentName: 'Agent',
            summary: 'Move',
            requestedAt: new Date().toISOString(),
            status: 'pending',
            preview: {},
            params: {
              emailIds: ['e1'],
              patch: { mailboxIds: '{"Mb-inbox":false,"Mb-x":true}', keywords: { $seen: true } },
            },
          },
        ]}
        onApprove={vi.fn()}
        onDeny={vi.fn()}
        mailboxName={(id) => (id === 'Mb-inbox' ? 'Inbox' : undefined)}
      />,
    );
    expect(screen.getByText('Remove from "Inbox"')).toBeTruthy();
    expect(screen.getByText('Add to an unknown folder (Mb-x)')).toBeTruthy();
    expect(screen.getByText('Set $seen')).toBeTruthy();
  });

  it('shows a load error', () => {
    render(
      <ApprovalsView approvals={[]} onApprove={vi.fn()} onDeny={vi.fn()} loadError="JMAP 500" />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load approvals: JMAP 500");
  });
});
