import { useEffect, useMemo } from 'react';
import { systemService } from '../services/systemService';
import { useApiResource } from './useApiResource';

const REFRESH_MS = 30_000;

/**
 * Shared API health signal shown in the header. Polls the same endpoint the
 * Diagnostics page uses, so both always agree.
 */
export function useServerStatus() {
  const resource = useApiResource(systemService.health, { immediate: true });
  const { reload } = resource;

  useEffect(() => {
    const timer = setInterval(() => reload(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [reload]);

  return useMemo(() => {
    // Older than the poll interval means the last answer is stale (offline tab,
    // suspended laptop): show it as a warning rather than pretending it is live.
    const isStale =
      resource.fetchedAt != null && Date.now() - resource.fetchedAt.getTime() > REFRESH_MS * 3;

    if (resource.isError) return { ...resource, isStale, status: 'offline', data: null };
    if (!resource.isSuccess) return { ...resource, isStale, status: 'checking', data: null };

    const dbUp = resource.data?.database?.status === 'up';
    return { ...resource, isStale, status: dbUp ? 'online' : 'degraded' };
  }, [resource]);
}
