/**
 * Server-side read-only GitHub client (Phase 5b).
 *
 * Mirrors the read surface of `shell/src/runtime/github-client.ts`, minus
 * write/delete/history. The MCP server is intentionally read-only against
 * GitHub: writes happen browser-side after human approval (D-053). Sharing
 * the contract — same fields, same encoding rules — keeps proposal previews
 * binary-compatible with the eventual browser commit.
 *
 * Reuses the browser client's path-encoding and base64 rules; Node 20+ has
 * `atob`, `TextDecoder`, and `fetch` as globals.
 */
import { withTimeout } from './fetch-timeout.js';
import type { GithubConfig } from './github-config.js';

export type FileEntry = {
  readonly path: string;
  readonly name: string;
  readonly type: 'file' | 'dir';
  readonly sha?: string;
  readonly size?: number;
};

export type FileContent = {
  readonly path: string;
  readonly sha: string;
  readonly size: number;
  readonly content: string;
  readonly encoding: 'utf-8' | 'base64';
};

export interface GithubReadClient {
  list(path: string): Promise<readonly FileEntry[]>;
  read(path: string): Promise<FileContent>;
}

export function isBinaryPath(path: string): boolean {
  return /\.(png|jpg|jpeg|gif|webp|svg|ico|pdf|zip|tar|gz|bz2|7z|wasm|bin|exe|dll|so|dylib|mp3|mp4|mov|avi|woff|woff2|ttf|otf)$/i.test(
    path,
  );
}

/**
 * Reject a path that could leave the configured repo's `contents/` tree.
 * Each segment is URL-encoded, but `fetch` still resolves `.` and `..`
 * segments, so `../../other-repo/contents/x` would reach another repo
 * (or any other GitHub API endpoint) with the operator's token.
 * `''` (the repo root) is allowed when `allowRoot` is set.
 */
export function assertRepoRelativePath(path: string, allowRoot = false): void {
  if (path === '' && allowRoot) return;
  const bad = (why: string): never => {
    const err = new Error(`path ${JSON.stringify(path)} is not allowed: ${why}`);
    (err as Error & { code?: string }).code = 'invalid_input';
    throw err;
  };
  if (path === '') bad('it is empty');
  if (path.startsWith('/')) bad('it must be relative to the repo root (no leading "/")');
  if (path.includes('\\')) bad('it contains a backslash');
  // One trailing slash (`docs/`) is harmless; strip it before checking.
  for (const segment of path.replace(/\/$/, '').split('/')) {
    let decoded = segment;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      // Not valid percent-encoding; the raw segment is checked below.
    }
    if (segment === '' || decoded === '') bad('it contains an empty segment');
    if (segment === '.' || segment === '..' || decoded === '.' || decoded === '..') {
      bad('it contains "." or ".." segments');
    }
    if (decoded.includes('/') || decoded.includes('\\')) bad('it contains an encoded separator');
  }
}

function encodeContentsPath(path: string): string {
  return path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function stripBase64Whitespace(s: string): string {
  return s.replace(/\s+/g, '');
}

function decodeBase64Utf8(b64: string): string {
  const binary = Buffer.from(stripBase64Whitespace(b64), 'base64');
  return binary.toString('utf-8');
}

type ContentsItemResponse = {
  readonly path: string;
  readonly name: string;
  readonly type: string;
  readonly sha?: string;
  readonly size?: number;
};

type FileGetResponse = {
  readonly path: string;
  readonly sha: string;
  readonly size: number;
  readonly content: string;
  readonly encoding: string;
};

export type GithubReadClientOptions = {
  readonly fetchImpl?: typeof fetch;
  readonly baseUrl?: string;
};

export function githubReadClient(
  config: GithubConfig,
  opts?: GithubReadClientOptions,
): GithubReadClient {
  const base = opts?.baseUrl ?? 'https://api.github.com';
  const branch = config.branch ?? 'main';
  const doFetch: typeof fetch = opts?.fetchImpl ?? fetch;

  async function api(p: string): Promise<Response> {
    return doFetch(
      `${base}${p}`,
      withTimeout({
        headers: {
          Authorization: `Bearer ${config.token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
      }),
    );
  }

  function contentsUrl(p: string, allowRoot: boolean): string {
    assertRepoRelativePath(p, allowRoot);
    const encoded = encodeContentsPath(p.replace(/\/$/, ''));
    return `/repos/${config.owner}/${config.repo}/contents/${encoded}?ref=${encodeURIComponent(branch)}`;
  }

  async function errorText(resp: Response): Promise<string> {
    try {
      return await resp.text();
    } catch {
      return '';
    }
  }

  return {
    async list(p) {
      const resp = await api(contentsUrl(p, true));
      if (!resp.ok) {
        throw makeError(resp.status, `github list ${p}: ${resp.status} ${await errorText(resp)}`);
      }
      const data = (await resp.json()) as ContentsItemResponse | readonly ContentsItemResponse[];
      const arr: readonly ContentsItemResponse[] = Array.isArray(data) ? data : [data];
      return arr.map((e) => {
        const entry: FileEntry = {
          path: e.path,
          name: e.name,
          type: e.type === 'dir' ? 'dir' : 'file',
          ...(e.sha !== undefined ? { sha: e.sha } : {}),
          ...(e.size !== undefined ? { size: e.size } : {}),
        };
        return entry;
      });
    },

    async read(p) {
      const resp = await api(contentsUrl(p, false));
      if (!resp.ok) {
        throw makeError(resp.status, `github read ${p}: ${resp.status} ${await errorText(resp)}`);
      }
      const data = (await resp.json()) as FileGetResponse | readonly unknown[];
      if (Array.isArray(data)) {
        throw makeCodedError('invalid_input', `github read ${p}: is a directory; use files.list`);
      }
      const file = data as FileGetResponse;
      if (file.encoding !== 'base64' || typeof file.content !== 'string') {
        // GitHub returns `encoding: "none"` and empty content for files over
        // 1 MB, and no content at all for symlinks/submodules. Treating that
        // as an empty file would make a later propose_write diff show the
        // whole file as new.
        throw makeCodedError(
          'too_large',
          `github read ${p}: GitHub did not return the file's content ` +
            `(encoding ${JSON.stringify(file.encoding ?? null)}, size ${file.size ?? 'unknown'}). ` +
            'Files over 1 MB, symlinks and submodules cannot be read through files.read.',
        );
      }
      const treatAsText = !isBinaryPath(p);
      const content = treatAsText
        ? decodeBase64Utf8(file.content)
        : stripBase64Whitespace(file.content);
      return {
        path: file.path,
        sha: file.sha,
        size: file.size,
        content,
        encoding: treatAsText ? 'utf-8' : 'base64',
      };
    },
  };
}

function makeCodedError(code: string, message: string): Error {
  const err = new Error(message);
  (err as Error & { code?: string }).code = code;
  return err;
}

function makeError(status: number, message: string): Error {
  const err = new Error(message);
  const code =
    status === 401 || status === 403
      ? 'unauthorized'
      : status === 404
        ? 'not_found'
        : 'github_http_error';
  (err as Error & { code?: string }).code = code;
  return err;
}
