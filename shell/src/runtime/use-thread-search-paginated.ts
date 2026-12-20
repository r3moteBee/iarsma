/**
 * useThreadSearchPaginated — accumulator hook for `thread.search`
 * (PR 53 / CoWork #15).
 *
 * The generated `useThreadSearch` is single-page and re-fetches on
 * input change. Infinite scroll needs the opposite contract: keep the
 * pages we've already loaded around, and let the caller ask for the
 * next page when the user scrolls near the bottom. This hook does
 * exactly that — it owns `threads[]`, `total`, `hasMore`, `loadMore()`.
 *
 * Reset rules:
 *   - Query changes (after canonicalization) → discard all pages and
 *     refetch from position 0.
 *   - `pushGenerationAtom` ticks (push-state token changed) → for
 *     consistency with `useReadHook`, also clear & refetch first page.
 *
 * Errors don't poison the accumulator — a failed page keeps the
 * already-loaded threads visible so the user isn't stranded.
 */

import { useAtomValue } from 'jotai';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useInvoker } from './invoker.js';
import { pushGenerationAtom } from './push-subscription.js';
import { toToolError, type ToolError } from './types.js';

const DEFAULT_PAGE_SIZE = 50;

export type ThreadSummary = import('./jmap-client.js').ThreadSummary;

type SearchPageInput = {
  readonly query: string;
  readonly position: number;
  readonly limit: number;
};

type SearchPageOutput = {
  readonly threads: ReadonlyArray<ThreadSummary>;
  readonly position: number;
  readonly total?: number;
};

export type UseThreadSearchPaginatedOptions = {
  readonly query: string;
  /** Page size — defaults to 50 (matches the contract default). */
  readonly pageSize?: number;
};

export type UseThreadSearchPaginatedResult = {
  readonly threads: ReadonlyArray<ThreadSummary>;
  readonly total: number | undefined;
  readonly isLoading: boolean;
  readonly isLoadingMore: boolean;
  readonly error: ToolError | undefined;
  readonly hasMore: boolean;
  readonly loadMore: () => void;
  readonly refetch: () => void;
};

/** thread.search's page cap (jmap-client MAX_LIMIT). */
const REFRESH_MAX = 200;

export function useThreadSearchPaginated(
  opts: UseThreadSearchPaginatedOptions,
): UseThreadSearchPaginatedResult {
  const { query, pageSize = DEFAULT_PAGE_SIZE } = opts;
  const invoker = useInvoker();
  const pushGen = useAtomValue(pushGenerationAtom);

  const [threads, setThreads] = useState<ReadonlyArray<ThreadSummary>>([]);
  const [total, setTotal] = useState<number | undefined>(undefined);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isLoadingMore, setIsLoadingMore] = useState<boolean>(false);
  const [error, setError] = useState<ToolError | undefined>(undefined);
  // `lastPageWasFull` covers the case where the server omits `total`
  // (Stalwart does this on expensive queries). When unknown, we treat
  // any non-full page as the last one — at worst the user has to
  // refresh to see results that arrived after the search.
  const [lastPageWasFull, setLastPageWasFull] = useState<boolean>(true);

  const reqIdRef = useRef(0);
  // How many rows are loaded, readable from the push-refresh effect
  // without making it depend on `threads`.
  const loadedCountRef = useRef(0);
  loadedCountRef.current = threads.length;
  // Rows a refresh wanted to re-read (before the cap below).
  const requestedRef = useRef(0);

  const trimmed = query.trim();

  /**
   * - `first`: a new query; replaces the list.
   * - `more`: the next page; appends.
   * - `refresh`: a push tick for the same query; re-reads everything
   *   already loaded from the server and swaps it in, so the list
   *   doesn't blank, jump to the top and drop loaded pages.
   */
  const fetchPage = useCallback(
    async (position: number, mode: 'first' | 'more' | 'refresh', limit = pageSize) => {
      const myReq = ++reqIdRef.current;
      if (mode === 'more') {
        setIsLoadingMore(true);
      } else {
        // This request supersedes any load-more in flight, whose own
        // `finally` will skip clearing its spinner.
        setIsLoadingMore(false);
        if (mode === 'first') setIsLoading(true);
      }
      try {
        const result = (await invoker.invoke<SearchPageInput, SearchPageOutput>(
          'thread.search',
          { query: trimmed, position, limit },
          mode === 'first' ? {} : { bypassCache: true },
        )) as SearchPageOutput;
        if (reqIdRef.current !== myReq) return;
        const pageThreads = result.threads;
        // A refresh re-reads at most REFRESH_MAX rows (the server caps a
        // page); rows loaded beyond that are kept rather than dropped.
        const partialRefresh = mode === 'refresh' && limit < requestedRef.current;
        setThreads((prev) => {
          if (mode === 'more') return [...prev, ...pageThreads];
          if (!partialRefresh) return pageThreads;
          const fresh = new Set(pageThreads.map((t) => t.id));
          return [...pageThreads, ...prev.slice(limit).filter((t) => !fresh.has(t.id))];
        });
        if (result.total !== undefined) setTotal(result.total);
        if (!partialRefresh) setLastPageWasFull(pageThreads.length >= limit);
        setError(undefined);
      } catch (e) {
        if (reqIdRef.current !== myReq) return;
        setError(toToolError(e));
      } finally {
        // A superseded request must not clear the newer one's loading state.
        if (reqIdRef.current === myReq) {
          if (mode === 'first') setIsLoading(false);
          if (mode === 'more') setIsLoadingMore(false);
        }
      }
    },
    [invoker, trimmed, pageSize],
  );

  // First-page load on query change; in-place refresh on push ticks.
  const lastQueryRef = useRef<string | null>(null);
  useEffect(() => {
    if (trimmed === '') {
      setThreads([]);
      setTotal(undefined);
      setError(undefined);
      setIsLoading(false);
      setIsLoadingMore(false);
      setLastPageWasFull(true);
      lastQueryRef.current = trimmed;
      reqIdRef.current += 1; // cancel any in-flight request
      return;
    }
    if (lastQueryRef.current === trimmed && loadedCountRef.current > 0) {
      requestedRef.current = Math.max(pageSize, loadedCountRef.current);
      void fetchPage(0, 'refresh', Math.min(requestedRef.current, REFRESH_MAX));
      return;
    }
    lastQueryRef.current = trimmed;
    // Clear before refetching so the stale rows don't flash from the
    // previous query — search rows are interpreted in the context of
    // the highlighted tokens, so showing old subjects with new tokens
    // looks broken.
    setThreads([]);
    setTotal(undefined);
    setLastPageWasFull(true);
    void fetchPage(0, 'first');
  }, [trimmed, pushGen, fetchPage, pageSize]);

  const hasMore =
    error === undefined &&
    !isLoading &&
    !isLoadingMore &&
    threads.length > 0 &&
    (total !== undefined ? threads.length < total : lastPageWasFull);

  const loadMore = useCallback((): void => {
    if (!hasMore) return;
    void fetchPage(threads.length, 'more');
  }, [hasMore, fetchPage, threads.length]);

  // An explicit refresh asks the server again (not the cache) for
  // everything already loaded, keeping the list on screen meanwhile.
  const refetch = useCallback((): void => {
    if (trimmed === '') return;
    requestedRef.current = Math.max(pageSize, loadedCountRef.current);
    void fetchPage(0, 'refresh', Math.min(requestedRef.current, REFRESH_MAX));
  }, [trimmed, fetchPage, pageSize]);

  return {
    threads,
    total,
    isLoading,
    isLoadingMore,
    error,
    hasMore,
    loadMore,
    refetch,
  };
}
