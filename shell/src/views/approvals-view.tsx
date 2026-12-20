/**
 * ApprovalsView — approval queue UI for agent tool-use requests.
 *
 * PR 6: the per-row card lives in the shared `PreviewCard` component
 * (also used by Compose's send-preview modal). This view is now just
 * the surrounding chrome — heading, tab filter, list spacing — plus
 * a tool-specific preview formatter that turns structured previews
 * (e.g. `files.propose_write`'s unified diff) into a readable body
 * block. Unknown tools fall back to the raw-JSON disclosure.
 *
 * Purely presentational — side-effect work (approve/deny network
 * calls) is delegated to callback props.
 */

import { useState, type ReactNode } from 'react';
import { PreviewCard } from '../components/preview-card.js';
import { pickMailModifyInput } from '../runtime/approved-actions.js';
import styles from './approvals-view.module.css';

// ── Types ─────────────────────────────────────────────────────────

export type ApprovalCardData = {
  readonly id: string;
  readonly toolName: string;
  readonly agentName: string;
  readonly summary: string;
  readonly requestedAt: string;
  readonly status: 'pending' | 'approved' | 'denied';
  readonly preview: unknown;
  readonly params: unknown;
};

export type ApprovalsViewProps = {
  readonly approvals: readonly ApprovalCardData[];
  /** Rejections are shown on the card (e.g. GitHub not connected). */
  readonly onApprove: (id: string) => Promise<void>;
  readonly onDeny: (id: string) => Promise<void>;
  readonly isLoading?: boolean;
  readonly pendingCount?: number;
  /** Why the list couldn't be loaded, if it couldn't. */
  readonly loadError?: string;
  /** Folder name for a mailbox id, so folder changes read as names. */
  readonly mailboxName?: (mailboxId: string) => string | undefined;
};

type MailboxNameFn = (mailboxId: string) => string | undefined;

type TabFilter = 'pending' | 'approved' | 'denied' | 'all';

const EMPTY_TAB_TEXT: Readonly<Record<TabFilter, string>> = {
  pending: 'Nothing waiting for approval.',
  approved: 'No approved requests in this list.',
  denied: 'No denied requests in this list.',
  all: 'No requests.',
};

// ── Relative timestamp helper ─────────────────────────────────────

function relativeTime(iso: string): string {
  const now = Date.now();
  let then: number;
  try {
    then = new Date(iso).getTime();
  } catch {
    return iso;
  }
  if (Number.isNaN(then)) return iso;

  const diffMs = now - then;
  if (diffMs < 0) return iso;

  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 60) return 'just now';

  const diffMin = Math.floor(diffSec / 60);
  if (diffMin === 1) return '1 min ago';
  if (diffMin < 60) return `${diffMin} min ago`;

  const diffHr = Math.floor(diffMin / 60);
  if (diffHr === 1) return '1 hour ago';
  if (diffHr < 24) return `${diffHr} hours ago`;

  const diffDay = Math.floor(diffHr / 24);
  if (diffDay === 1) return 'yesterday';

  try {
    return new Date(iso).toLocaleDateString();
  } catch {
    return iso;
  }
}

// ── Tool-specific preview formatters ──────────────────────────────

/**
 * Turn a structured preview into a readable body block when we know
 * the tool's shape. Returns null for unknown tools so the caller
 * falls back to the raw-JSON disclosure.
 */
function formatPreviewBody(
  toolName: string,
  preview: unknown,
  params: unknown,
  mailboxName: MailboxNameFn,
): ReactNode | null {
  // mail.send renders from `params`, which is exactly what runs on Approve
  // (D-062). The agent-built preview truncates the body.
  if (toolName === 'mail.send' && isMailSendParams(params)) {
    return <MailSendApprovalBody params={params} />;
  }
  if (toolName === 'mail.delete' && isMailDeleteParams(params)) {
    return <MailDeleteApprovalBody count={params.emailIds.length} preview={preview} />;
  }
  if (toolName === 'mail.modify') {
    const input = pickMailModifyInput(params);
    if (input !== null) {
      return <MailModifyApprovalBody params={input} mailboxName={mailboxName} />;
    }
  }
  if (toolName === 'files.propose_write' && isFilesProposeWritePreview(preview)) {
    const isCreate = preview.diff.isCreate === true;
    return (
      <>
        <p style={{ margin: '0 0 var(--space-sm)' }}>
          {isCreate ? 'Create ' : 'Edit '}
          <code style={{ fontFamily: 'ui-monospace, monospace' }}>{preview.path}</code>
          {preview.repo !== undefined ? (
            <>
              {' in '}
              <code style={{ fontFamily: 'ui-monospace, monospace' }}>
                {preview.repo.owner}/{preview.repo.repo}@{preview.repo.branch}
              </code>
            </>
          ) : null}
        </p>
        <pre
          data-testid="approval-diff"
          style={{
            margin: 0,
            padding: 'var(--space-sm) var(--space-md)',
            background: 'var(--surface-2)',
            border: '1px solid var(--border)',
            borderRadius: 'var(--radius-md)',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
            fontSize: '12px',
            overflow: 'auto',
            maxHeight: '18em',
            whiteSpace: 'pre',
          }}
        >
          {preview.diff.unified}
        </pre>
      </>
    );
  }
  return null;
}

type ApprovalAddress = { readonly name?: string; readonly email: string };

type ApprovalAttachment = {
  readonly name?: string;
  readonly type?: string;
  readonly size?: number;
};

type MailSendParams = {
  readonly from?: ApprovalAddress;
  readonly sendAt?: string;
  readonly inReplyTo?: string;
  readonly to: readonly ApprovalAddress[];
  readonly cc?: readonly ApprovalAddress[];
  readonly bcc?: readonly ApprovalAddress[];
  readonly subject: string;
  readonly bodyText?: string;
  readonly bodyHtml?: string;
  readonly attachments?: readonly ApprovalAttachment[];
};

function isAddress(a: unknown): a is ApprovalAddress {
  return (
    a !== null && typeof a === 'object' && typeof (a as { email?: unknown }).email === 'string'
  );
}

function isAddressList(v: unknown): v is readonly ApprovalAddress[] {
  return Array.isArray(v) && v.every(isAddress);
}

function isAttachmentList(v: unknown): v is readonly ApprovalAttachment[] {
  return Array.isArray(v) && v.every((a) => a !== null && typeof a === 'object');
}

function isMailSendParams(v: unknown): v is MailSendParams {
  if (v === null || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return (
    isAddressList(o['to']) &&
    (o['cc'] === undefined || isAddressList(o['cc'])) &&
    (o['bcc'] === undefined || isAddressList(o['bcc'])) &&
    typeof o['subject'] === 'string' &&
    (o['from'] === undefined || isAddress(o['from'])) &&
    (o['sendAt'] === undefined || typeof o['sendAt'] === 'string') &&
    (o['inReplyTo'] === undefined || typeof o['inReplyTo'] === 'string') &&
    (o['bodyText'] === undefined || typeof o['bodyText'] === 'string') &&
    (o['bodyHtml'] === undefined || typeof o['bodyHtml'] === 'string') &&
    (o['attachments'] === undefined || isAttachmentList(o['attachments']))
  );
}

type MailModifyParams = {
  readonly emailIds: readonly string[];
  readonly patch: {
    readonly mailboxIds?: Readonly<Record<string, boolean>>;
    readonly keywords?: Readonly<Record<string, boolean | null>>;
  };
};

function isMailDeleteParams(v: unknown): v is { readonly emailIds: readonly string[] } {
  if (v === null || typeof v !== 'object') return false;
  const ids = (v as { emailIds?: unknown }).emailIds;
  return Array.isArray(ids) && ids.every((id) => typeof id === 'string');
}

function formatAddress(a: ApprovalAddress): string {
  return a.name !== undefined && a.name.length > 0 ? `${a.name} <${a.email}>` : a.email;
}

function formatAddresses(list: readonly ApprovalAddress[]): string {
  return list.map(formatAddress).join(', ');
}

function formatAttachment(a: ApprovalAttachment): string {
  const name = a.name ?? 'unnamed';
  const size = typeof a.size === 'number' ? `, ${Math.ceil(a.size / 1024)} KB` : '';
  return a.type !== undefined ? `${name} (${a.type}${size})` : name;
}

const approvalBodyBlockStyle = {
  margin: 0,
  padding: 'var(--space-sm) var(--space-md)',
  background: 'var(--surface-2)',
  border: '1px solid var(--border)',
  borderRadius: 'var(--radius-md)',
  fontSize: '13px',
  overflow: 'auto',
  maxHeight: '18em',
  whiteSpace: 'pre-wrap',
} as const;

function MailSendApprovalBody({ params }: { readonly params: MailSendParams }) {
  const attachments = params.attachments ?? [];
  return (
    <>
      <dl data-testid="approval-mail-send" style={{ margin: '0 0 var(--space-sm)' }}>
        {params.from !== undefined && (
          <>
            <dt>From</dt>
            <dd>{formatAddress(params.from)}</dd>
          </>
        )}
        <dt>To</dt>
        <dd>{formatAddresses(params.to)}</dd>
        {params.cc !== undefined && params.cc.length > 0 && (
          <>
            <dt>Cc</dt>
            <dd>{formatAddresses(params.cc)}</dd>
          </>
        )}
        {params.bcc !== undefined && params.bcc.length > 0 && (
          <>
            <dt>Bcc</dt>
            <dd>{formatAddresses(params.bcc)}</dd>
          </>
        )}
        <dt>Subject</dt>
        <dd>{params.subject}</dd>
        {params.sendAt !== undefined && (
          <>
            <dt>Send at</dt>
            <dd>{params.sendAt}</dd>
          </>
        )}
        {params.inReplyTo !== undefined && (
          <>
            <dt>In reply to</dt>
            <dd>{params.inReplyTo}</dd>
          </>
        )}
        {attachments.length > 0 && (
          <>
            <dt>Attachments</dt>
            <dd>{attachments.map(formatAttachment).join(', ')}</dd>
          </>
        )}
      </dl>
      {/* Plain text only: an agent-supplied HTML body is never rendered here. */}
      {params.bodyText !== undefined && (
        <pre data-testid="approval-mail-body" style={approvalBodyBlockStyle}>
          {params.bodyText}
        </pre>
      )}
      {params.bodyHtml !== undefined && (
        <>
          <p style={{ margin: 'var(--space-sm) 0' }}>HTML version (source)</p>
          <pre data-testid="approval-mail-html" style={approvalBodyBlockStyle}>
            {params.bodyHtml}
          </pre>
        </>
      )}
    </>
  );
}

type DeletePreviewEmail = { readonly subject: string; readonly from?: string };

function isDeletePreviewEmail(e: unknown): e is DeletePreviewEmail {
  return (
    e !== null && typeof e === 'object' && typeof (e as { subject?: unknown }).subject === 'string'
  );
}

function deletePreviewEmails(preview: unknown): readonly DeletePreviewEmail[] {
  if (preview === null || typeof preview !== 'object') return [];
  const emails = (preview as { emails?: unknown }).emails;
  return Array.isArray(emails) ? emails.filter(isDeletePreviewEmail) : [];
}

type MailDeleteApprovalProps = { readonly count: number; readonly preview: unknown };

function MailDeleteApprovalBody({ count, preview }: MailDeleteApprovalProps) {
  const emails = deletePreviewEmails(preview);
  return (
    <>
      <p data-testid="approval-mail-delete" style={{ margin: '0 0 var(--space-sm)' }}>
        Move {count} {count === 1 ? 'email' : 'emails'} to Trash
      </p>
      {emails.length > 0 && (
        <ul style={{ margin: 0 }}>
          {emails.map((e, i) => (
            <li key={i}>
              {e.subject}
              {typeof e.from === 'string' && e.from.length > 0 ? ` (${e.from})` : ''}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function MailModifyApprovalBody({
  params,
  mailboxName,
}: {
  readonly params: MailModifyParams;
  readonly mailboxName: MailboxNameFn;
}) {
  const count = params.emailIds.length;
  const folder = (id: string): string => {
    const name = mailboxName(id);
    return name !== undefined ? `"${name}"` : `an unknown folder (${id})`;
  };
  const changes = Object.entries(params.patch.mailboxIds ?? {}).map(
    ([id, add]) => `${add ? 'Add to' : 'Remove from'} ${folder(id)}`,
  );
  const keywordChanges = Object.entries(params.patch.keywords ?? {}).map(
    ([k, on]) => `${on === true ? 'Set' : 'Clear'} ${k}`,
  );
  return (
    <>
      <p data-testid="approval-mail-modify" style={{ margin: '0 0 var(--space-sm)' }}>
        {changes.length > 0 ? 'Change the folders of' : 'Change'} {count}{' '}
        {count === 1 ? 'email' : 'emails'}
      </p>
      <ul style={{ margin: 0 }}>
        {[...changes, ...keywordChanges].map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
    </>
  );
}

type FilesProposeWritePreview = {
  readonly path: string;
  readonly repo?: { readonly owner: string; readonly repo: string; readonly branch: string };
  readonly diff: {
    readonly unified: string;
    readonly baseSha: string;
    readonly isCreate?: boolean;
    readonly isBinary?: boolean;
  };
};

function isFilesProposeWritePreview(v: unknown): v is FilesProposeWritePreview {
  if (v === null || typeof v !== 'object') return false;
  const o = v as { path?: unknown; diff?: unknown };
  if (typeof o.path !== 'string') return false;
  if (o.diff === null || typeof o.diff !== 'object') return false;
  const d = o.diff as { unified?: unknown; baseSha?: unknown };
  const r = (o as { repo?: unknown }).repo;
  if (r !== undefined) {
    const repo = r as { owner?: unknown; repo?: unknown; branch?: unknown } | null;
    if (
      repo === null ||
      typeof repo.owner !== 'string' ||
      typeof repo.repo !== 'string' ||
      typeof repo.branch !== 'string'
    ) {
      return false;
    }
  }
  return typeof d.unified === 'string' && typeof d.baseSha === 'string';
}

// ── Component ─────────────────────────────────────────────────────

export function ApprovalsView({
  approvals,
  onApprove,
  onDeny,
  isLoading,
  pendingCount,
  loadError,
  mailboxName = () => undefined,
}: ApprovalsViewProps) {
  const [activeTab, setActiveTab] = useState<TabFilter>('pending');

  const filtered =
    activeTab === 'all' ? approvals : approvals.filter((a) => a.status === activeTab);

  const effectivePendingCount =
    pendingCount ?? approvals.filter((a) => a.status === 'pending').length;

  return (
    <section aria-labelledby="approvals-heading" className={styles['section']}>
      <h2 id="approvals-heading" className={styles['heading']}>
        Approvals
      </h2>
      {isLoading === true ? <p className={styles['loading']}>Loading approvals...</p> : null}

      <nav aria-label="Approval status filter" className={styles['tabs']}>
        <TabButton
          label="Pending"
          count={effectivePendingCount}
          isActive={activeTab === 'pending'}
          onClick={() => setActiveTab('pending')}
        />
        <TabButton
          label="Approved"
          isActive={activeTab === 'approved'}
          onClick={() => setActiveTab('approved')}
        />
        <TabButton
          label="Denied"
          isActive={activeTab === 'denied'}
          onClick={() => setActiveTab('denied')}
        />
        <TabButton label="All" isActive={activeTab === 'all'} onClick={() => setActiveTab('all')} />
      </nav>

      {loadError !== undefined ? (
        <p role="alert" className={styles['empty']}>
          Couldn&apos;t load approvals: {loadError}
        </p>
      ) : null}

      {approvals.length === 0 ? (
        <div className={styles['empty']}>
          <p>Nothing waiting for approval.</p>
          <p style={{ marginTop: '0.75em', color: 'var(--fg-muted)' }}>
            Agents can&apos;t send mail, delete it, move it between folders, or change files on
            their own. Those requests wait here, and nothing happens until you press{' '}
            <strong>Approve</strong>. Approving runs it as you; an approved send waits out your send
            delay, so you can still undo it. This list refreshes when you open it.
          </p>
        </div>
      ) : filtered.length === 0 ? (
        <p className={styles['empty']}>{EMPTY_TAB_TEXT[activeTab]}</p>
      ) : (
        <div role="list" aria-label="Approval requests" className={styles['list']}>
          {filtered.map((approval) => (
            <ApprovalCard
              key={approval.id}
              approval={approval}
              onApprove={onApprove}
              onDeny={onDeny}
              mailboxName={mailboxName}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function TabButton({
  label,
  count,
  isActive,
  onClick,
}: {
  readonly label: string;
  readonly count?: number;
  readonly isActive: boolean;
  readonly onClick: () => void;
}) {
  const cls = `${styles['tab']} ${isActive ? styles['tabActive'] : ''}`;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={isActive ? 'page' : undefined}
      className={cls}
    >
      {label}
      {count !== undefined && count > 0 ? (
        <span className={styles['tabCount']}>{count}</span>
      ) : null}
    </button>
  );
}

function ApprovalCard({
  approval,
  onApprove,
  onDeny,
  mailboxName,
}: {
  readonly approval: ApprovalCardData;
  readonly onApprove: (id: string) => Promise<void>;
  readonly onDeny: (id: string) => Promise<void>;
  readonly mailboxName: MailboxNameFn;
}) {
  const [acting, setActing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (action: 'approve' | 'deny') => {
    setActing(true);
    setError(null);
    try {
      await (action === 'approve' ? onApprove : onDeny)(approval.id);
    } catch (e) {
      setError(
        `${action === 'approve' ? 'Approve' : 'Deny'} failed: ${
          e instanceof Error
            ? e.message
            : e !== null && typeof e === 'object' && 'message' in e
              ? String((e as { message: unknown }).message)
              : String(e)
        }`,
      );
    } finally {
      setActing(false);
    }
  };
  const handleApprove = () => run('approve');
  const handleDeny = () => run('deny');

  const structuredBody = formatPreviewBody(
    approval.toolName,
    approval.preview,
    approval.params,
    mailboxName,
  );
  const showRawDisclosure = structuredBody === null;

  return (
    <div role="listitem" data-testid={`approval-card-${approval.id}`}>
      <PreviewCard
        title={approval.summary}
        actor={{ name: approval.agentName, kind: 'agent' }}
        badges={[approval.toolName]}
        meta={relativeTime(approval.requestedAt)}
        body={structuredBody ?? undefined}
        rawPreview={showRawDisclosure ? approval.preview : undefined}
        primary={{
          label: 'Approve',
          onClick: () => void handleApprove(),
          disabled: acting,
        }}
        secondary={{
          label: 'Deny',
          onClick: () => void handleDeny(),
          disabled: acting,
          intent: 'destructive',
        }}
        status={approval.status}
      />
      {error !== null ? (
        <p role="alert" data-testid={`approval-error-${approval.id}`} className={styles['error']}>
          {error}
        </p>
      ) : null}
    </div>
  );
}
