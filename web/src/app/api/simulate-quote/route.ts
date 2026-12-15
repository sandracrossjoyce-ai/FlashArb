import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

const BOT_API = process.env.BOT_API_URL ?? 'http://127.0.0.1:8787';

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const body = await request.text();
    const response = await fetch(`${BOT_API}/api/simulate-quote`, {
      method: 'POST',
      cache: 'no-store',
      signal: AbortSignal.timeout(6_000),
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body,
    });

    const payload: unknown = await response.json();
    return NextResponse.json(payload, { status: response.status });
  } catch (error) {
    return NextResponse.json(
      {
        data: null,
        error:
          error instanceof Error
            ? `Bot simulator unavailable: ${error.message}`
            : 'Bot simulator unavailable',
      },
      { status: 502 },
    );
  }
}
