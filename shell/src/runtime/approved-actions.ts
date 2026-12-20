/**
 * Running an approved agent request in the browser (Phase 5b, D-053;
 * mail tools D-062). Moved out of App.tsx so it can be tested directly.
 */

import type { ApprovalRequest } from './approval-store.js';
import { assertRepoRelativePath, type githubClient } from './github-client.js';
import type { Invoker } from './invoker.js';
import type { MailModifyInput, MailSendInput } from './jmap-client.js';

/**
 * Validate an approved action and return the function that runs it
 * (Phase 5b, D-053; mail tools D-062).
 *
 * The MCP server appends pending approvals but never executes them — the
 * browser holds the credentials (the user's GitHub PAT, the user's JMAP
 * session). When the human approves, the caller validates the action here,
 * flips the approval keyword to `$approval_approved`, and only then runs
 * the returned function, so a failed keyword write can't lead to a second
 * run of the same approval.
 *
 * Per-tool dispatch is intentionally explicit (no registry of executors)
 * so the auth posture for each new approve-able tool is reviewed
 * individually before it lands.
 */
export type ApprovedActionDeps = {
  readonly gh: ReturnType<typeof githubClient> | null;
  /** The repo the browser's GitHub settings point at (null when unset). */
  readonly ghRepo: {
    readonly owner: string;
    readonly repo: string;
    readonly branch: string;
  } | null;
  readonly invoker: Invoker;
  /** Queue an approved send behind the user's send delay so it can be
   *  undone like any other send. Absent (or a zero delay) sends at once. */
  readonly sendLater?: (input: MailSendInput) => void;
};

export function prepareApprovedAction(
  approval: ApprovalRequest,
  deps: ApprovedActionDeps,
): () => Promise<void> {
  const { gh, invoker } = deps;
  switch (approval.toolName) {
    case 'mail.send': {
      // D-062: an agent's send runs as the user's own commit, through the
      // logging invoker, with only the fields the Approvals card showed.
      const input = pickMailSendInput(approval.params);
      if (input === null) {
        throw new Error('mail.send approval is missing recipients, subject, identity or body.');
      }
      const { sendLater } = deps;
      if (sendLater !== undefined) {
        // Same undo window as the user's own sends (Settings → Sending).
        return async () => {
          sendLater(input);
        };
      }
      return async () => {
        await invoker.invoke('mail.send', input);
      };
    }
    case 'mail.delete': {
      const params = approval.params as { emailIds?: unknown } | null;
      const ids = params?.emailIds;
      if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) {
        throw new Error('mail.delete approval is missing emailIds.');
      }
      const emailIds = ids as string[];
      return async () => {
        await invoker.invoke('mail.delete', { emailIds });
      };
    }
    case 'mail.modify': {
      const input = pickMailModifyInput(approval.params);
      if (input === null) {
        throw new Error('mail.modify approval is missing emailIds or a change to make.');
      }
      return async () => {
        await invoker.invoke('mail.modify', input);
      };
    }
    case 'files.propose_write': {
      if (gh === null) {
        throw new Error(
          'Cannot execute files.propose_write — GitHub is not connected in the browser. ' +
            'Connect it under Settings → Files before approving.',
        );
      }
      const params = approval.params as {
        path?: unknown;
        content?: unknown;
        message?: unknown;
        encoding?: unknown;
      };
      const preview = approval.preview as {
        repo?: { owner?: unknown; repo?: unknown; branch?: unknown };
        diff?: { baseSha?: unknown; isCreate?: unknown };
      };
      if (
        typeof params.path !== 'string' ||
        typeof params.content !== 'string' ||
        typeof params.message !== 'string'
      ) {
        throw new Error('files.propose_write approval is missing path/content/message.');
      }
      const { path, content, message } = params;
      assertRepoRelativePath(path);
      const encoding = params.encoding === 'base64' ? 'base64' : 'utf-8';
      // The diff was made by the MCP server against its own GitHub
      // settings; commit only if the browser points at the same repo and
      // branch, or the approved change would land somewhere else.
      const proposed = preview.repo;
      const here = deps.ghRepo;
      if (
        proposed === undefined ||
        here === null ||
        proposed.owner !== here.owner ||
        proposed.repo !== here.repo ||
        proposed.branch !== here.branch
      ) {
        const where =
          proposed !== undefined &&
          typeof proposed.owner === 'string' &&
          typeof proposed.repo === 'string'
            ? `${proposed.owner}/${proposed.repo}@${String(proposed.branch)}`
            : 'an unknown repo (proposed by an older server)';
        const mine = here !== null ? `${here.owner}/${here.repo}@${here.branch}` : 'no repo';
        throw new Error(
          `This change was proposed against ${where}, but Settings → Files points at ${mine}. ` +
            'Nothing was committed. Ask the agent to propose it again, or deny it.',
        );
      }
      const baseSha =
        typeof preview.diff?.baseSha === 'string' && preview.diff.baseSha.length > 0
          ? preview.diff.baseSha
          : undefined;
      return async () => {
        await gh.write(path, content, message, baseSha, encoding);
      };
    }
    default:
      throw new Error(
        `Approval execution for tool '${approval.toolName}' is not wired in this browser build.`,
      );
  }
}

/**
 * Copy only the `MailSendInput` fields the Approvals card renders, so an
 * agent can't slip an unseen field into an approved send.
 */
export function pickMailSendInput(raw: unknown): MailSendInput | null {
  if (raw === null || typeof raw !== 'object') return null;
  const p = raw as Partial<MailSendInput>;
  if (
    typeof p.sentMailboxId !== 'string' ||
    typeof p.identityId !== 'string' ||
    p.from === undefined ||
    !Array.isArray(p.to) ||
    typeof p.subject !== 'string' ||
    (p.bodyText === undefined && p.bodyHtml === undefined)
  ) {
    return null;
  }
  return {
    sentMailboxId: p.sentMailboxId,
    identityId: p.identityId,
    from: p.from,
    to: p.to,
    subject: p.subject,
    ...(p.cc !== undefined ? { cc: p.cc } : {}),
    ...(p.bcc !== undefined ? { bcc: p.bcc } : {}),
    ...(p.bodyText !== undefined ? { bodyText: p.bodyText } : {}),
    ...(p.bodyHtml !== undefined ? { bodyHtml: p.bodyHtml } : {}),
    ...(p.inReplyTo !== undefined ? { inReplyTo: p.inReplyTo } : {}),
    ...(p.references !== undefined ? { references: p.references } : {}),
    ...(p.sendAt !== undefined ? { sendAt: p.sendAt } : {}),
    ...(p.attachments !== undefined ? { attachments: p.attachments } : {}),
  };
}

export function pickMailModifyInput(raw: unknown): MailModifyInput | null {
  if (raw === null || typeof raw !== 'object') return null;
  const p = raw as { emailIds?: unknown; patch?: unknown };
  const ids = p.emailIds;
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every((id) => typeof id === 'string')) {
    return null;
  }
  const patch = p.patch as { mailboxIds?: unknown; keywords?: unknown } | null | undefined;
  if (patch === null || typeof patch !== 'object') return null;
  // Older MCP servers queued the patch exactly as the agent sent it, which
  // the published schema made JSON text; accept both forms.
  const mailboxIds = booleanMap(patch.mailboxIds);
  const keywords = booleanMap(patch.keywords);
  if (mailboxIds === null || keywords === null) return null;
  // A folder change, or a keyword change that still needs approval
  // (setting or clearing $draft), or both.
  if (mailboxIds === undefined && keywords === undefined) return null;
  return {
    emailIds: ids as string[],
    patch: {
      ...(mailboxIds !== undefined ? { mailboxIds } : {}),
      // JMAP removes a keyword by patching it to null, not false.
      ...(keywords !== undefined
        ? {
            keywords: Object.fromEntries(
              Object.entries(keywords).map(([k, v]) => [k, v ? true : null]),
            ),
          }
        : {}),
    },
  };
}

/** `undefined` when absent, `null` when malformed. */
function booleanMap(raw: unknown): Record<string, boolean> | null | undefined {
  if (raw === undefined) return undefined;
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw) as unknown;
    } catch {
      return null;
    }
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v !== 'boolean') return null;
    out[k] = v;
  }
  return out;
}
