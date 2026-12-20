import { describe, expect, it, vi } from 'vitest';
import { assertRepoRelativePath, githubClient } from '../github-client.js';

describe('GitHub client paths', () => {
  it.each(['../../other/contents/x', 'a/../b', './a', '%2e%2e/a', '/a', 'a\\b', 'a//b'])(
    'refuses %s before any request',
    async (path) => {
      const fetchImpl = vi.fn();
      const gh = githubClient(
        { token: 't', owner: 'o', repo: 'r' },
        { fetchImpl: fetchImpl as unknown as typeof fetch },
      );
      await expect(gh.read(path)).rejects.toThrow(/not allowed/);
      await expect(gh.write(path, 'x', 'm')).rejects.toThrow(/not allowed/);
      expect(fetchImpl).not.toHaveBeenCalled();
    },
  );

  it('allows the repo root for list only', () => {
    expect(() => assertRepoRelativePath('', true)).not.toThrow();
    expect(() => assertRepoRelativePath('')).toThrow();
    expect(() => assertRepoRelativePath('docs/a.md')).not.toThrow();
  });
});
