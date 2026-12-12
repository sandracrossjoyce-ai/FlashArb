import type { DashboardData } from '@fla/shared';

export interface DashboardResponse {
  data: DashboardData | null;
  error: string | null;
}

export async function fetchDashboard(): Promise<DashboardResponse> {
  try {
    const response = await fetch('/api/dashboard', {
      cache: 'no-store',
      signal: AbortSignal.timeout(6_000),
    });
    if (!response.ok) {
      return { data: null, error: `Dashboard proxy returned ${response.status}` };
    }
    const payload = (await response.json()) as DashboardResponse;
    return payload;
  } catch (error) {
    return {
      data: null,
      error: error instanceof Error ? error.message : 'Dashboard unavailable',
    };
  }
}
