/**
 * Input validation for `mail.modify`, kept apart from the handler so the
 * dispatcher can normalize an agent's input before queueing it for
 * approval without loading the JMAP client.
 */

export type MailModifyPatch = {
  readonly mailboxIds?: Readonly<Record<string, boolean>>;
  readonly keywords?: Readonly<Record<string, boolean>>;
};

export type MailModifyInput = {
  readonly emailIds: readonly string[];
  readonly patch: MailModifyPatch;
};

/**
 * Validate and normalize a `mail.modify` input.
 *
 * The published schema types `patch.mailboxIds` and `patch.keywords` as
 * strings (codegen can't express an open `{id: boolean}` map), so an agent
 * that follows the schema sends JSON text, while one that follows the
 * description sends an object. Both are accepted and turned into objects
 * here, before the input is previewed, queued for approval or committed.
 *
 * Keywords that start with `$approval_` are refused: they hold the state
 * of the Approvals queue, and an agent must not be able to mark requests
 * approved or denied.
 */
export function normalizeMailModifyInput(input: unknown): MailModifyInput {
  if (input === null || typeof input !== 'object') {
    throw badInput('mail.modify input must be an object');
  }
  const i = input as Record<string, unknown>;
  if (!Array.isArray(i.emailIds) || i.emailIds.length === 0) {
    throw badInput('mail.modify input.emailIds must be a non-empty array of strings');
  }
  for (const id of i.emailIds) {
    if (typeof id !== 'string' || id.length === 0) {
      throw badInput('mail.modify input.emailIds must contain only non-empty strings');
    }
  }
  if (i.patch === null || typeof i.patch !== 'object') {
    throw badInput('mail.modify input.patch must be an object');
  }
  const patch = i.patch as Record<string, unknown>;
  const mailboxIds = parseBooleanMap(patch.mailboxIds, 'mailboxIds');
  const keywords = parseBooleanMap(patch.keywords, 'keywords');
  if (mailboxIds === undefined && keywords === undefined) {
    throw badInput('mail.modify input.patch must contain at least one of mailboxIds or keywords');
  }
  if (keywords !== undefined) {
    for (const k of Object.keys(keywords)) {
      if (k.toLowerCase().startsWith('$approval_')) {
        throw badInput(
          `mail.modify cannot change the ${k} keyword; it belongs to the Approvals queue`,
        );
      }
    }
  }
  return {
    emailIds: i.emailIds as string[],
    patch: {
      ...(mailboxIds !== undefined ? { mailboxIds } : {}),
      ...(keywords !== undefined ? { keywords } : {}),
    },
  };
}

function parseBooleanMap(
  raw: unknown,
  field: 'mailboxIds' | 'keywords',
): Record<string, boolean> | undefined {
  if (raw === undefined || raw === null) return undefined;
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      throw badInput(
        `mail.modify input.patch.${field} must be an object like {"id": true} (or that object as JSON text)`,
      );
    }
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw badInput(`mail.modify input.patch.${field} must be an object of {key: boolean}`);
  }
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k.length === 0 || k.includes('/') || k.includes('~')) {
      throw badInput(`mail.modify input.patch.${field} has an invalid key ${JSON.stringify(k)}`);
    }
    if (typeof v !== 'boolean') {
      throw badInput(`mail.modify input.patch.${field}.${k} must be true or false`);
    }
    out[k] = v;
  }
  if (Object.keys(out).length === 0) return undefined;
  return out;
}

function badInput(message: string): Error {
  const err = new Error(message);
  (err as Error & { code?: string }).code = 'invalid_input';
  return err;
}
