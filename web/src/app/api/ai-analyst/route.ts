import { NextRequest, NextResponse } from 'next/server';
import type { DashboardData } from '@fla/shared';

export const dynamic = 'force-dynamic';

const BOT_API = process.env.BOT_API_URL ?? 'http://127.0.0.1:8787';
const DEFAULT_NVIDIA_BASE_URL = 'https://integrate.api.nvidia.com/v1';
const DEFAULT_NVIDIA_MODEL = 'nvidia/nemotron-3.5-lightning-30b-a3b';

const MAX_MESSAGE_CHARS = 1_500;
const MAX_HISTORY_ITEMS = 6;
const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1_000;
const RATE_LIMIT_MAX_REQUESTS = 20;

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

interface AnalystRequestBody {
  message?: unknown;
  history?: unknown;
}

interface NvidiaChoice {
  message?: {
    content?: string | null;
    reasoning_content?: string | null;
  };
}

interface NvidiaResponse {
  model?: string;
  choices?: NvidiaChoice[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
  error?: {
    message?: string;
  };
  detail?: string;
}

// Lightweight per-IP sliding-window limiter to protect API quota on public deployments.
const rateLimitBuckets = new Map<string, number[]>();

function checkRateLimit(clientKey: string): { allowed: boolean; retryAfterSec?: number } {
  const now = Date.now();
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  const recent = (rateLimitBuckets.get(clientKey) ?? []).filter((ts) => ts > cutoff);

  if (recent.length >= RATE_LIMIT_MAX_REQUESTS) {
    const oldest = recent[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - now) / 1_000));
    rateLimitBuckets.set(clientKey, recent);
    return { allowed: false, retryAfterSec };
  }

  recent.push(now);
  rateLimitBuckets.set(clientKey, recent);

  if (rateLimitBuckets.size > 500) {
    for (const [key, timestamps] of rateLimitBuckets.entries()) {
      const pruned = timestamps.filter((ts) => ts > cutoff);
      if (pruned.length === 0) {
        rateLimitBuckets.delete(key);
      } else {
        rateLimitBuckets.set(key, pruned);
      }
    }
  }

  return { allowed: true };
}

function getNvidiaConfig(): {
  apiKey: string;
  baseUrl: string;
  model: string;
} {
  const apiKey = (process.env.NVIDIA_API_KEY ?? '').trim();
  const baseUrl = (process.env.NVIDIA_BASE_URL ?? DEFAULT_NVIDIA_BASE_URL)
    .trim()
    .replace(/\/+$/, '');
  const model = (process.env.NVIDIA_MODEL ?? DEFAULT_NVIDIA_MODEL).trim() || DEFAULT_NVIDIA_MODEL;
  return { apiKey, baseUrl, model };
}

function sanitizeHistory(raw: unknown): ChatMessage[] {
  if (!Array.isArray(raw)) return [];
  const clean: ChatMessage[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as { role?: unknown; content?: unknown };
    if (record.role !== 'user' && record.role !== 'assistant') continue;
    if (typeof record.content !== 'string') continue;
    const content = record.content.trim().slice(0, MAX_MESSAGE_CHARS);
    if (!content) continue;
    clean.push({ role: record.role, content });
  }
  return clean.slice(-MAX_HISTORY_ITEMS);
}

async function fetchLiveDashboard(): Promise<DashboardData | null> {
  try {
    const response = await fetch(`${BOT_API}/api/dashboard`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(4_000),
      headers: { accept: 'application/json' },
    });
    if (!response.ok) return null;
    return (await response.json()) as DashboardData;
  } catch {
    return null;
  }
}

function buildLiveContext(snapshot: DashboardData | null): string {
  if (!snapshot) {
    return JSON.stringify({
      botOnline: false,
      note: 'Live bot API did not respond; advise the user to check the bot container.',
    });
  }

  const compact = {
    generatedAtIso: new Date(snapshot.generatedAt).toISOString(),
    status: {
      online: snapshot.status.online,
      mode: snapshot.status.mode,
      dryRun: snapshot.status.dryRun,
      chainName: snapshot.status.chainName,
      chainId: snapshot.status.chainId,
      lastBlock: snapshot.status.lastBlock,
      uptimeSec: snapshot.status.uptimeSec,
      scans: snapshot.status.scans,
      poolCount: snapshot.status.poolCount,
      pairs: snapshot.status.pairs,
      paused: snapshot.status.paused,
      lastError: snapshot.status.lastError,
      aiFilter: snapshot.status.ai,
    },
    stats: {
      ...snapshot.stats,
      note:
        snapshot.status.dryRun
          ? 'In Practice Mode, netProfitUsd reflects verified Practice OK simulations minus est. gas; detectedPotentialUsd reflects de-duplicated best-1-per-scan-burst spreads.'
          : 'Live Mode realized on-chain metrics.',
    },
    topRoutes: (snapshot.topRoutes ?? []).slice(0, 8).map((r) => ({
      pair: r.pair,
      route: r.routeLabel ?? `${r.buyVenue} → ${r.sellVenue}`,
      hops: r.hops ?? 2,
      provider: r.provider,
      loanAmountUsd: Number(r.loanAmountUsd.toFixed(2)),
      spreadBps: Number(r.spreadBps.toFixed(2)),
      netProfitUsd: Number(r.netProfitUsd.toFixed(4)),
      gasCostUsd: Number(r.gasCostUsd.toFixed(4)),
    })),
    recentOpportunities: (snapshot.opportunities ?? []).slice(0, 12).map((o) => ({
      ageMin: Math.max(0, Math.round((snapshot.generatedAt - o.createdAt) / 60_000)),
      pair: o.pair,
      direction: o.direction,
      provider: o.provider,
      loanAmountUsd: Number(o.loanAmountUsd.toFixed(2)),
      spreadBps: Number(o.spreadBps.toFixed(2)),
      expectedProfitUsd: Number(o.expectedProfitUsd.toFixed(4)),
      status: o.status,
      reason: o.reason,
    })),
    recentTrades: (snapshot.trades ?? []).slice(0, 10).map((t) => ({
      ageMin: Math.max(0, Math.round((snapshot.generatedAt - t.createdAt) / 60_000)),
      pair: t.pair,
      provider: t.provider,
      loanAmountUsd: Number(t.loanAmountUsd.toFixed(2)),
      profitUsd: Number(t.profitUsd.toFixed(4)),
      gasCostUsd: Number(t.gasCostUsd.toFixed(4)),
      status: t.status,
      error: t.error,
    })),
    liquidations: snapshot.liquidations
      ? {
          enabled: snapshot.liquidations.enabled,
          protocol: snapshot.liquidations.protocol,
          trackedBorrowers: snapshot.liquidations.trackedBorrowers,
          liquidatableCount: snapshot.liquidations.liquidatableCount,
          atRiskCount: snapshot.liquidations.atRiskCount,
          totalDebtMonitoredUsd: Number(snapshot.liquidations.totalDebtMonitoredUsd.toFixed(2)),
          totalPotentialBonusUsd: Number(snapshot.liquidations.totalPotentialBonusUsd.toFixed(2)),
          riskiestBorrowers: snapshot.liquidations.candidates.slice(0, 8).map((c) => ({
            borrower: `${c.borrower.slice(0, 6)}…${c.borrower.slice(-4)}`,
            healthFactor: Number(c.healthFactor.toFixed(4)),
            bufferPct: Number(c.bufferPct.toFixed(2)),
            totalCollateralUsd: Number(c.totalCollateralUsd.toFixed(2)),
            totalDebtUsd: Number(c.totalDebtUsd.toFixed(2)),
            estBonusUsd: Number(c.estBonusUsd.toFixed(2)),
            status: c.status,
          })),
        }
      : null,
  };

  return JSON.stringify(compact);
}

const SYSTEM_INSTRUCTIONS = `You are the Flash Arb AI Analyst embedded inside a read-only Base mainnet flash-loan arbitrage and Aave V3 liquidation monitoring dashboard.

Rules:
- Base every number, pair, pool, revert reason, and borrower metric strictly on the LIVE_TELEMETRY JSON below. Never invent prices, profits, or transactions.
- Be honest, clear, and concise. Use short paragraphs or bullet points with concrete figures.
- Never promise or exaggerate guaranteed profits; arbitrage on Base is highly competitive and reverted simulations ("Too little received") usually mean a faster bot closed the spread or slippage exceeded the gap.
- Remember this dashboard and AI are strictly read-only — you cannot execute trades, move funds, or change contract settings.
- Keep responses focused and practical (under ~250 words unless the user asks for a deeper breakdown).`;

export async function GET(): Promise<NextResponse> {
  const { apiKey, model } = getNvidiaConfig();
  return NextResponse.json({
    configured: apiKey.length > 0,
    provider: 'NVIDIA NIM',
    model,
  });
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const { apiKey, baseUrl, model } = getNvidiaConfig();

  if (!apiKey) {
    return NextResponse.json(
      {
        error:
          'NVIDIA_API_KEY is not configured on the server. Add NVIDIA_API_KEY=nvapi-... to your .env file and recreate the web container.',
      },
      { status: 503 },
    );
  }

  const forwardedFor = request.headers.get('x-forwarded-for');
  const clientIp = forwardedFor?.split(',')[0]?.trim() || request.headers.get('x-real-ip') || 'local';
  const rateCheck = checkRateLimit(clientIp);
  if (!rateCheck.allowed) {
    return NextResponse.json(
      {
        error: `Rate limit reached. Please wait ${rateCheck.retryAfterSec ?? 60}s before asking another question.`,
      },
      { status: 429 },
    );
  }

  let body: AnalystRequestBody;
  try {
    body = (await request.json()) as AnalystRequestBody;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (!message) {
    return NextResponse.json({ error: 'Please enter a question for the AI Analyst.' }, { status: 400 });
  }
  if (message.length > MAX_MESSAGE_CHARS) {
    return NextResponse.json(
      { error: `Message is too long (max ${MAX_MESSAGE_CHARS} characters).` },
      { status: 400 },
    );
  }

  const history = sanitizeHistory(body.history);
  const snapshot = await fetchLiveDashboard();
  const liveTelemetry = buildLiveContext(snapshot);

  try {
    const upstream = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      signal: AbortSignal.timeout(30_000),
      body: JSON.stringify({
        model,
        temperature: 0.2,
        top_p: 0.8,
        max_tokens: 1_000,
        stream: false,
        chat_template_kwargs: { enable_thinking: false },
        messages: [
          {
            role: 'system',
            content: `${SYSTEM_INSTRUCTIONS}\n\nLIVE_TELEMETRY:\n${liveTelemetry}`,
          },
          ...history,
          { role: 'user', content: message },
        ],
      }),
    });

    const payload = (await upstream.json().catch(() => ({}))) as NvidiaResponse;

    if (!upstream.ok) {
      const upstreamMsg =
        payload.error?.message || payload.detail || `NVIDIA API returned HTTP ${upstream.status}`;
      // Return JSON over HTTP 200 so reverse proxies / Cloudflare do not replace
      // our diagnostic error body with a generic 502 HTML page.
      return NextResponse.json({
        reply: null,
        error: `NVIDIA API error (${upstream.status}): ${upstreamMsg}`,
      });
    }

    const messageObj = payload.choices?.[0]?.message;
    const reply = (messageObj?.content ?? messageObj?.reasoning_content ?? '').trim();
    if (!reply) {
      return NextResponse.json({
        reply: null,
        error: 'NVIDIA API returned an empty response. Please try again.',
      });
    }

    return NextResponse.json({
      reply,
      model: payload.model ?? model,
      generatedAt: Date.now(),
      botBlock: snapshot?.status.lastBlock ?? null,
      usage: payload.usage ?? null,
    });
  } catch (error) {
    const detail =
      error instanceof Error && error.name === 'TimeoutError'
        ? 'NVIDIA API timed out after 30 seconds. Try again in a moment.'
        : error instanceof Error
          ? `Could not reach NVIDIA API: ${error.message}`
          : 'Could not reach NVIDIA API.';
    return NextResponse.json({ reply: null, error: detail });
  }
}
