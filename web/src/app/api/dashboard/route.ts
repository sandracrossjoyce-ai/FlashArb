import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

const BOT_API = process.env.BOT_API_URL ?? 'http://127.0.0.1:8787';

export async function GET(): Promise<NextResponse> {
  try {
    const response = await fetch(`${BOT_API}/api/dashboard`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(4_000),
      headers: { accept: 'application/json' },
    });

    if (!response.ok) {
      return NextResponse.json({
        data: null,
        error: `Bot API returned ${response.status}`,
      });
    }

    const data: unknown = await response.json();
    return NextResponse.json({ data, error: null });
  } catch (error) {
    return NextResponse.json({
      data: null,
      error:
        error instanceof Error
          ? `Bot API unavailable: ${error.message}`
          : 'Bot API unavailable',
    });
  }
}
