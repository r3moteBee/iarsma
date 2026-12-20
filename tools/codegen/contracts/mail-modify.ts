/**
 * Capability: mail.modify
 *
 * Move emails between mailboxes or toggle keywords ($seen, $flagged, etc.).
 * JMAP: `Email/set` with an `update` map using path-based patch syntax
 * (RFC 8621 §4.4).
 *
 * Destructive contract — dry-run returns a preview of the patch that would
 * be applied without touching the JMAP server; commit issues the real
 * Email/set update request.
 *
 * Scope is `mail:modify` — distinct from `mail:draft` and `mail:send`.
 *
 * Wire-up note: this contract was the plain `contract = {...}` shape until
 * PR 42, which is why the codegen walker (which only picks up `capability()`
 * exports) silently skipped it and the tool never reached agents.
 */

import { z } from 'zod';
import { capability } from '../src/index.js';

const EmailKeywordsPatch = z
  .object({
    mailboxIds: z
      .string()
      .optional()
      .describe(
        'Folder changes as `{mailboxId: boolean}`: `true` adds the email to ' +
          'that mailbox, `false` removes it; mailboxes not listed are left ' +
          'alone. Send it as an object, or as that object in JSON text ' +
          '(`"{\\"Mb-1\\":true}"`) if your client enforces the string type. ' +
          'Get ids from mailbox.list. Any folder change by an agent waits for approval.',
      ),
    keywords: z
      .string()
      .optional()
      .describe(
        'Keyword changes as `{keyword: boolean}`, as an object or JSON text. ' +
          'Standard keywords include `$seen`, `$flagged`, `$answered`; custom ' +
          'labels (no `$`) work too. Keyword changes run without approval, ' +
          'except clearing or setting `$draft`, which waits for approval. ' +
          '`$approval_*` keywords are refused.',
      ),
  })
  .describe('Changes to apply. Set `mailboxIds`, `keywords`, or both.');

export const mailModify = capability({
  name: 'mail.modify',
  version: '0.0.1',
  scopes: ['mail:modify'],
  description:
    'Move emails between mailboxes or set keywords (`$seen`, `$flagged`, ' +
    'labels). Preview returns the patch and changes nothing. Commit applies ' +
    'keyword changes at once; for an agent, any folder change (including a ' +
    'move to Trash) is queued for the account owner to approve in Approvals. ' +
    'JMAP: Email/set update.',
  isDestructive: true,
  input: z.object({
    emailIds: z
      .array(z.string())
      .min(1)
      .describe(
        'One or more JMAP Email ids to update. Resolve via thread.list / ' +
          'thread.get / thread.search.',
      ),
    patch: EmailKeywordsPatch,
  }),
  output: z.object({
    modifiedCount: z
      .number()
      .int()
      .describe('Number of emails the server reports as successfully updated.'),
  }),
  dryRun: {
    preview: z.object({
      affectedCount: z
        .number()
        .int()
        .describe('Number of emails the patch would touch (= emailIds.length).'),
      changes: z
        .array(
          z.object({
            emailId: z.string(),
            patchApplied: EmailKeywordsPatch,
          }),
        )
        .describe(
          'Per-email expansion of the patch. The handler echoes back what ' +
            'WOULD be sent so agents can confirm before committing.',
        ),
    }),
  },
  examples: [
    {
      title: 'Mark a thread as read',
      input: {
        emailIds: ['E-001', 'E-002'],
        patch: { keywords: '{"$seen":true}' },
      },
      output: { modifiedCount: 2 },
    },
    {
      title: 'Move a message from Inbox to a project mailbox',
      input: {
        emailIds: ['E-001'],
        patch: { mailboxIds: '{"Mb-inbox":false,"Mb-project":true}' },
      },
      output: { modifiedCount: 1 },
    },
  ],
});
