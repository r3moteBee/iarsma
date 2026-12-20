/**
 * useReadHook — the runtime function that powers generated read-style hooks.
 *
 * Generated hooks like `useSessionGet` call this with a typed config; the
 * generic params `<I, O>` carry the contract types so consumers see typed
 * data + errors.
 *
 * Behavior:
 *   - On mount (and whenever input changes by canonical-equality), fetches
 *     via the invoker and writes result into the per-capability atom.
 *   - Components reading the same atom (same capability + same input) share
 *     state.
 *   - `refetch()` clears the atom and re-runs the fetch.
 *
 * Cache invalidation by JMAP push events isn't wired here — the runtime
 * exposes the atom families so a push handler can reset specific keys when
 * relevant `state` tokens change. That lands with Phase 0 work item 5.
 */

import { useAtom, useAtomValue, type PrimitiveAtom } from 'jotai';
import { useCallback, useEffect, useRef } from 'react';
import { makeResultAtomFamily } from './atoms.js';
import { useInvoker } from './invoker.js';
import { canonicalize } from './canonical.js';
import { pushGenerationAtom } from './push-subscription.js';
import { toToolError, type AsyncResult, type ToolConfig, type ToolError } from './types.js';

/**
 * Per-capability atom family registry. We store families type-erased
 * (input/output as `unknown`) and cast at the boundary — TypeScript can't
 * carry generics through a `Map`, so the cast at register/lookup time is
 * the right escape hatch.
 */
type ErasedFamily = (input: unknown) => PrimitiveAtom<AsyncResult<unknown>>;
const FAMILIES = new Map<string, ErasedFamily>();

function familyFor<I, O>(name: string): (input: I) => PrimitiveAtom<AsyncResult<O>> {
  let fam = FAMILIES.get(name);
  if (fam === undefined) {
    fam = makeResultAtomFamily<I, O>() as unknown as ErasedFamily;
    FAMILIES.set(name, fam);
  }
  return fam as unknown as (input: I) => PrimitiveAtom<AsyncResult<O>>;
}

export type UseReadHookOptions<I> = ToolConfig & {
  /** Input parameters for this call. */
  readonly input: I;
  /** If false, don't fetch. Defaults to true. */
  readonly enabled?: boolean;
};

export type UseReadHookResult<O> = {
  readonly data: O | undefined;
  readonly error: ToolError | undefined;
  readonly isLoading: boolean;
  readonly isIdle: boolean;
  readonly refetch: () => Promise<void>;
};

export function useReadHook<I, O>(opts: UseReadHookOptions<I>): UseReadHookResult<O> {
  const invoker = useInvoker();
  const family = familyFor<I, O>(opts.name);
  const [state, setState] = useAtom(family(opts.input));
  const enabled = opts.enabled ?? true;
  const inputKey = canonicalize(opts.input);
  // PR 29 — JMAP push state-change bumps pushGenerationAtom. Folding
  // it into the cache key forces a refetch on the next render after
  // every push tick. Cache-hits via cachedInvoker stay cheap; the
  // stale-while-revalidate path catches up in one round-trip.
  const pushGeneration = useAtomValue(pushGenerationAtom);
  const lastKeyRef = useRef<string | null>(null);

  // Bumped by every fetch, so a background revalidation that lands after
  // a newer fetch has started can't put older data back on screen.
  const fetchSeqRef = useRef(0);

  const fetchOnce = useCallback(
    async (bypassCache = false) => {
      const seq = ++fetchSeqRef.current;
      // PR 57 — preserve a prior `success` value during a background
      // refetch. The earlier code unconditionally set `{ status: 'loading' }`,
      // which made `data` go `undefined` for one render every time
      // `pushGenerationAtom` ticked — flickering every consumer through
      // its skeleton on each state change. With this guard, an initial
      // load still shows `isLoading: true` (no prior data), but a
      // revalidation after a push tick keeps showing the stale data
      // until the new data arrives. Matches the SWR convention.
      setState((prev) => (prev.status === 'success' ? prev : { status: 'loading' }));
      try {
        const result = await invoker.invoke<I, O>(
          opts.name,
          opts.input,
          bypassCache
            ? { bypassCache: true }
            : {
                // A cache hit is shown at once; when its background
                // revalidation lands, show the fresh value too.
                onRevalidated: (fresh) => {
                  if (fetchSeqRef.current === seq) {
                    setState({ status: 'success', data: fresh as O });
                  }
                },
              },
        );
        setState({ status: 'success', data: result as O });
      } catch (e) {
        // A failed background refresh keeps the data already on screen
        // rather than swapping it for an error view.
        setState((prev) =>
          prev.status === 'success' ? prev : { status: 'error', error: toToolError(e) },
        );
      }
    },
    // `inputKey` stands in for `opts.input`, which is a new object each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [invoker, opts.name, inputKey],
  );

  useEffect(() => {
    if (!enabled) return;
    const compositeKey = `${inputKey}#${pushGeneration}`;
    if (lastKeyRef.current === compositeKey) return;
    // PR 58 — distinguish "first fetch (or input changed)" from
    // "pushGeneration ticked". The former is fine to serve from cache
    // for instant first paint; the latter is an explicit "data changed
    // on the server, give me fresh" signal — bypass the cache. Without
    // this, a state change after mail.modify silently revalidated the
    // cache but the UI saw the pre-change stale read on its way
    // through useReadHook and never re-rendered with the fresh value
    // (the auto-mark-on-open never visibly took effect after PR 57).
    const inputChanged =
      lastKeyRef.current === null || !lastKeyRef.current.startsWith(`${inputKey}#`);
    lastKeyRef.current = compositeKey;
    void fetchOnce(!inputChanged);
  }, [enabled, inputKey, pushGeneration, fetchOnce]);

  return {
    data: state.status === 'success' ? state.data : undefined,
    error: state.status === 'error' ? state.error : undefined,
    isLoading: state.status === 'loading',
    isIdle: state.status === 'idle',
    // An explicit refetch (Refresh button) asks for fresh data.
    refetch: () => fetchOnce(true),
  };
}
