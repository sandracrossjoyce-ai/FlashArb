'use client';

import { useQuery } from '@tanstack/react-query';
import type { DashboardData } from '@fla/shared';
import { fetchDashboard } from './api';

export function useDashboard() {
  return useQuery<DashboardData | null>({
    queryKey: ['dashboard'],
    queryFn: async () => {
      const response = await fetchDashboard();
      if (response.error !== null || response.data === null) {
        throw new Error(response.error ?? 'Empty dashboard response');
      }
      return response.data;
    },
    refetchInterval: 4_000,
    retry: 1,
    staleTime: 0,
  });
}
