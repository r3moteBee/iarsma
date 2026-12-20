/**
 * @vitest-environment jsdom
 *
 * useReadHook freshness fixes (December 2026 bug sweep):
 *   - an explicit refetch bypasses the cache;
 *   - a cache hit's background revalidation reaches the screen;
 *   - a failed background refresh keeps the data on screen.
 */

import { act, cleanup, render, waitFor } from '@testing-library/react';
import { Provider as JotaiProvider, useSetAtom } from 'jotai';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@iarsma/wasm-bindings/jmap-client', () => ({ mailbox: {}, email: {}, identity: {} }));
vi.mock('@iarsma/wasm-bindings/action-log', () => ({
  chain: { canonicalize: () => new Uint8Array(0), verifyLinks: () => undefined },
}));

import { IarsmaProvider, type InvocationOptions, type Invoker } from '../invoker.js';
import { pushGenerationAtom } from '../push-subscription.js';
import { useReadHook, type UseReadHookResult } from '../read-hook.js';

afterEach(cleanup);

let latest: UseReadHookResult<{ v: string }> | null = null;

function Consumer({ name }: { name: string }) {
  latest = useReadHook<Record<string, never>, { v: string }>({ name, scopes: [], input: {} });
  return (
    <span data-testid="v">{latest.data?.v ?? (latest.error !== undefined ? 'error' : '-')}</span>
  );
}

function Bumper() {
  const bump = useSetAtom(pushGenerationAtom);
  return <button type="button" data-testid="bump" onClick={() => bump((n) => n + 1)} />;
}

function mount(invoker: Invoker, name: string) {
  return render(
    <JotaiProvider>
      <IarsmaProvider value={invoker}>
        <Consumer name={name} />
        <Bumper />
      </IarsmaProvider>
    </JotaiProvider>,
  );
}

describe('useReadHook freshness', () => {
  it('refetch() asks for fresh data, bypassing the cache', async () => {
    const seen: InvocationOptions[] = [];
    const invoker: Invoker = {
      async invoke<I, O>(_n: string, _i: I, options: InvocationOptions = {}): Promise<O> {
        seen.push(options);
        return { v: 'x' } as O;
      },
    };
    const { getByTestId } = mount(invoker, 'fresh.refetch');
    await waitFor(() => expect(getByTestId('v').textContent).toBe('x'));
    await act(async () => {
      await latest!.refetch();
    });
    expect(seen.at(-1)).toEqual({ bypassCache: true });
  });

  it('shows the revalidated value after serving a cached one', async () => {
    const invoker: Invoker = {
      async invoke<I, O>(_n: string, _i: I, options: InvocationOptions = {}): Promise<O> {
        setTimeout(() => options.onRevalidated?.({ v: 'fresh' }), 0);
        return { v: 'cached' } as O;
      },
    };
    const { getByTestId } = mount(invoker, 'fresh.revalidate');
    await waitFor(() => expect(getByTestId('v').textContent).toBe('fresh'));
  });

  it('keeps showing data when a background refresh fails', async () => {
    let call = 0;
    const invoker: Invoker = {
      async invoke<O>(): Promise<O> {
        call += 1;
        if (call === 1) return { v: 'good' } as O;
        throw { code: 'network_error', message: 'offline' };
      },
    };
    const { getByTestId } = mount(invoker, 'fresh.error');
    await waitFor(() => expect(getByTestId('v').textContent).toBe('good'));
    await act(async () => {
      getByTestId('bump').click();
    });
    await waitFor(() => expect(call).toBe(2));
    expect(getByTestId('v').textContent).toBe('good');
  });
});
