import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Minimal data-fetching hook for GET endpoints.
 *
 * The app is small enough that a query-cache library would be overkill, but we
 * still need the same three things everywhere: loading flag, normalised error,
 * and a way to retry. `fetcher` is any async function; components pass a
 * service call so this hook stays free of axios and of app-specific URLs.
 */
export function useApiResource(fetcher, { immediate = true, deps = [] } = {}) {
  // 'idle' only survives when the caller opted out of the automatic first
  // fetch; with `immediate` the very first render must already read as loading,
  // otherwise consumers render `data` before the first response exists.
  const [state, setState] = useState(() => ({
    status: immediate ? 'loading' : 'idle',
    data: null,
    error: null,
    fetchedAt: null,
  }));

  // Guards against a slow request overwriting a newer one after unmount.
  const requestId = useRef(0);
  const mounted = useRef(true);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const run = useCallback(async () => {
    const id = requestId.current + 1;
    requestId.current = id;
    setState((prev) => ({ ...prev, status: prev.data ? 'refreshing' : 'loading' }));

    try {
      const data = await fetcherRef.current();
      if (!mounted.current || requestId.current !== id) return null;
      setState({ status: 'success', data, error: null, fetchedAt: new Date() });
      return data;
    } catch (error) {
      if (!mounted.current || requestId.current !== id) return null;
      setState({ status: 'error', data: null, error, fetchedAt: new Date() });
      return null;
    }
  }, []);

  useEffect(() => {
    if (immediate) run();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- callers control refresh via deps
  }, [immediate, run, ...deps]);

  return {
    ...state,
    isLoading: state.status === 'loading' || state.status === 'idle',
    isRefreshing: state.status === 'refreshing',
    isSuccess: state.status === 'success',
    isError: state.status === 'error',
    reload: run,
  };
}
