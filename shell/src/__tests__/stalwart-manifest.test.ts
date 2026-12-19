import { describe, expect, it } from 'vitest';
import { stalwartAppManifest } from '../bundle/stalwart-manifest.js';

describe('stalwartAppManifest', () => {
  it('identifies the bundle with the release version', () => {
    expect(JSON.parse(stalwartAppManifest('0.17.0'))).toEqual({
      id: 'iarsma',
      version: '0.17.0',
    });
  });

  it('keeps pre-release and build suffixes, and drops a leading v', () => {
    expect(JSON.parse(stalwartAppManifest('0.17.0-rc.1')).version).toBe('0.17.0-rc.1');
    expect(JSON.parse(stalwartAppManifest('v0.17.0+abc')).version).toBe('0.17.0+abc');
  });

  it.each([undefined, '', 'dev', '1.2', 'feature-x'])(
    'falls back to a version Stalwart can parse for %j',
    (version) => {
      expect(JSON.parse(stalwartAppManifest(version)).version).toBe('0.0.0');
    },
  );
});
