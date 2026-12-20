/**
 * Handler for the `identity.list` capability.
 *
 * `mail.send` needs an `identityId`, and before this handler existed an
 * agent had no way to look one up. Two-step JMAP flow like the other
 * handlers: resolve the session, then `Identity/get` with no ids (all
 * identities the account may send as, RFC 8621 §6).
 */

import { session as jmapClientSession } from '@iarsma/wasm-bindings/jmap-client';
import type { ToolHandler } from '../invocation.js';
import { withTimeout } from '../fetch-timeout.js';
import { resolveBearer } from './_resolve-bearer.js';
import type { SessionGetDeps } from './session-get.js';

export type IdentityListDeps = SessionGetDeps;

type EmailAddress = { readonly name?: string; readonly email: string };

export type Identity = {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly replyTo?: readonly EmailAddress[];
  readonly bcc?: readonly EmailAddress[];
  readonly textSignature?: string;
  readonly htmlSignature?: string;
  readonly mayDelete: boolean;
};

const JMAP_USING_SUBMISSION = [
  'urn:ietf:params:jmap:core',
  'urn:ietf:params:jmap:mail',
  'urn:ietf:params:jmap:submission',
];

export function createIdentityListHandler(deps: IdentityListDeps): ToolHandler {
  return async (_input, ctx) => {
    const token = resolveBearer(ctx?.bearerToken, deps.bearerToken);
    const fetchImpl = deps.fetch ?? fetch;

    const sessionUrl = `${deps.jmapBaseUrl.replace(/\/$/, '')}/.well-known/jmap`;
    const sessionResponse = await tryFetch(fetchImpl, sessionUrl, {
      method: 'GET',
      headers: { accept: 'application/json', authorization: `Bearer ${token}` },
    });
    requireOk(sessionResponse, 'JMAP /.well-known/jmap');
    let session;
    try {
      session = jmapClientSession.parseSession(await sessionResponse.text());
    } catch (e) {
      throw new Error(`JMAP session response could not be parsed: ${describe(e)}`);
    }

    const response = await tryFetch(fetchImpl, session.apiUrl, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        using: JMAP_USING_SUBMISSION,
        methodCalls: [['Identity/get', { accountId: session.primaryAccountIdMail }, '0']],
      }),
    });
    requireOk(response, 'JMAP Identity/get');
    return { identities: parseIdentityGetResponse(await response.text()) };
  };
}

export function parseIdentityGetResponse(body: string): Identity[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (e) {
    throw new Error(`Identity/get response could not be parsed: ${describe(e)}`);
  }
  const responses = (parsed as { methodResponses?: unknown } | null)?.methodResponses;
  const first = Array.isArray(responses) ? responses[0] : undefined;
  if (!Array.isArray(first)) {
    throw new Error('Identity/get response missing methodResponses.');
  }
  if (first[0] === 'error') {
    const err = first[1] as { type?: string; description?: string } | undefined;
    const e = new Error(
      `Identity/get failed: ${err?.type ?? 'unknown'}${err?.description !== undefined ? ` — ${err.description}` : ''}`,
    );
    (e as Error & { code?: string }).code = 'jmap_method_error';
    throw e;
  }
  if (first[0] !== 'Identity/get') {
    throw new Error('Identity/get first methodResponse is not Identity/get.');
  }
  const list = (first[1] as { list?: unknown } | undefined)?.list;
  if (!Array.isArray(list)) return [];
  const out: Identity[] = [];
  for (const raw of list) {
    if (raw === null || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    if (typeof r.id !== 'string' || typeof r.email !== 'string') continue;
    const replyTo = addressList(r.replyTo);
    const bcc = addressList(r.bcc);
    out.push({
      id: r.id,
      name: typeof r.name === 'string' ? r.name : '',
      email: r.email,
      ...(replyTo !== undefined ? { replyTo } : {}),
      ...(bcc !== undefined ? { bcc } : {}),
      ...(typeof r.textSignature === 'string' && r.textSignature.length > 0
        ? { textSignature: r.textSignature }
        : {}),
      ...(typeof r.htmlSignature === 'string' && r.htmlSignature.length > 0
        ? { htmlSignature: r.htmlSignature }
        : {}),
      mayDelete: r.mayDelete === true,
    });
  }
  return out;
}

function addressList(v: unknown): EmailAddress[] | undefined {
  if (!Array.isArray(v) || v.length === 0) return undefined;
  const out: EmailAddress[] = [];
  for (const a of v) {
    if (a === null || typeof a !== 'object') continue;
    const o = a as { name?: unknown; email?: unknown };
    if (typeof o.email !== 'string') continue;
    out.push(typeof o.name === 'string' ? { name: o.name, email: o.email } : { email: o.email });
  }
  return out.length > 0 ? out : undefined;
}

async function tryFetch(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
): Promise<Response> {
  try {
    return await fetchImpl(url, withTimeout(init));
  } catch (e) {
    throw new Error(`JMAP fetch failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function requireOk(response: Response, label: string): void {
  if (response.ok) return;
  const code =
    response.status === 401 || response.status === 403 ? 'unauthorized' : 'jmap_http_error';
  const err = new Error(`${label} returned ${response.status} ${response.statusText}`);
  (err as Error & { code?: string }).code = code;
  throw err;
}

function describe(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
