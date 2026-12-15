import type {
  DashboardData,
  SimulateQuoteRequest,
  SimulateQuoteResponse,
} from '@fla/shared';

export interface DashboardResponse {
  data: DashboardData | null;
  error: string | null;
}

export interface SimulateQuoteApiResponse {
  data: SimulateQuoteResponse | null;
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

export async function requestSimulatedQuote(
  input: SimulateQuoteRequest,
): Promise<SimulateQuoteApiResponse> {
  try {
    const response = await fetch('/api/simulate-quote', {
      method: 'POST',
      cache: 'no-store',
      signal: AbortSignal.timeout(6_000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
    const payload = (await response.json()) as SimulateQuoteApiResponse;
    return payload;
  } catch (error) {
    return {
      data: null,
      error: error instanceof Error ? error.message : 'Simulator unavailable',
    };
  }
}
