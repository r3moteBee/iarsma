/**
 * `stalwart-app.json`, the manifest Stalwart 1.x requires at the root of a
 * Web Application bundle: without it the bundle is rejected and the prefix
 * returns 404. Stalwart 0.16 serves it as an ordinary file. Written by the
 * Vite build (vite.config.ts) so every way of packaging `dist/` includes it.
 */

export const STALWART_MANIFEST_FILE = 'stalwart-app.json';

/** Stalwart rejects a bundle whose version isn't `X.Y.Z[-pre][+build]`. */
const VERSION = /^\d+\.\d+\.\d+(?:[-+].*)?$/;

export function stalwartAppManifest(version: string | undefined): string {
  const bare = (version ?? '').trim().replace(/^v/, '');
  return JSON.stringify({ id: 'iarsma', version: VERSION.test(bare) ? bare : '0.0.0' });
}
