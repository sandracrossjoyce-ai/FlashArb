'use client';

import { Fragment, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { DashboardData } from '@fla/shared';

function renderInline(text: string): ReactNode[] {
  const tokens: ReactNode[] = [];
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      tokens.push(<code key={key++}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith('**') && token.endsWith('**')) {
      tokens.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('*') && token.endsWith('*')) {
      tokens.push(<em key={key++}>{token.slice(1, -1)}</em>);
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    tokens.push(text.slice(lastIndex));
  }

  return tokens;
}

function FormattedReply({ content }: { content: string }) {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let blockKey = 0;

  while (i < lines.length) {
    const raw = lines[i] ?? '';
    const trimmed = raw.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      blocks.push(
        <div key={blockKey++} className="ai-md-heading">
          {renderInline(headingMatch[2] ?? '')}
        </div>,
      );
      i++;
      continue;
    }

    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*•]\s+/.test((lines[i] ?? '').trim())) {
        items.push((lines[i] ?? '').trim().replace(/^[-*•]\s+/, ''));
        i++;
      }
      blocks.push(
        <ul key={blockKey++} className="ai-md-list">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test((lines[i] ?? '').trim())) {
        items.push((lines[i] ?? '').trim().replace(/^\d+\.\s+/, ''));
        i++;
      }
      blocks.push(
        <ol key={blockKey++} className="ai-md-list ai-md-ol">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    const paragraphLines: string[] = [];
    while (
      i < lines.length &&
      (lines[i] ?? '').trim() !== '' &&
      !/^(#{1,3}\s+|[-*•]\s+|\d+\.\s+)/.test((lines[i] ?? '').trim())
    ) {
      paragraphLines.push((lines[i] ?? '').trim());
      i++;
    }
    blocks.push(
      <p key={blockKey++} className="ai-md-p">
        {paragraphLines.map((line, idx) => (
          <Fragment key={idx}>
            {idx > 0 ? <br /> : null}
            {renderInline(line)}
          </Fragment>
        ))}
      </p>,
    );
  }

  return <div className="ai-md">{blocks}</div>;
}

interface AnalystStatus {
  configured: boolean;
  provider: string;
  model: string;
}

interface AnalystMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  model?: string;
  botBlock?: string | null;
}

interface QuickPrompt {
  label: string;
  prompt: string;
}

const QUICK_PROMPTS: QuickPrompt[] = [
  {
    label: 'Live Market Briefing',
    prompt:
      'Give me a quick plain-English briefing on the current Base markets, closest routes, and whether anything is near profit right now.',
  },
  {
    label: 'Why Are Trades Reverting?',
    prompt:
      'Analyze the recent reverted trades and skipped opportunities. Explain why they reverted and what patterns stand out.',
  },
  {
    label: 'Top Liquidation Risks',
    prompt:
      'Review the Base Aave V3 liquidation watchlist and highlight the riskiest borrowers closest to Health Factor 1.00.',
  },
  {
    label: 'Bot Health & Strategy Check',
    prompt:
      'Audit the bot status, scan rate, and recent 2-hop vs 3-hop opportunities. What should I monitor next?',
  },
];

interface AiAnalystPanelProps {
  data: DashboardData;
}

export function AiAnalystPanel({ data }: AiAnalystPanelProps) {
  const [status, setStatus] = useState<AnalystStatus | null>(null);
  const [messages, setMessages] = useState<AnalystMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const threadEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let active = true;
    fetch('/api/ai-analyst', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: AnalystStatus | null) => {
        if (active && json) setStatus(json);
      })
      .catch(() => {
        if (active) {
          setStatus({
            configured: false,
            provider: 'NVIDIA NIM',
            model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
          });
        }
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [messages, loading]);

  const askAnalyst = async (rawPrompt: string): Promise<void> => {
    const prompt = rawPrompt.trim();
    if (!prompt || loading) return;

    const userMsg: AnalystMessage = {
      id: `user-${Date.now()}`,
      role: 'user',
      content: prompt,
      createdAt: Date.now(),
    };

    const historyPayload = messages.slice(-6).map((m) => ({
      role: m.role,
      content: m.content,
    }));

    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setError(null);
    setLoading(true);

    try {
      const response = await fetch('/api/ai-analyst', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          message: prompt,
          history: historyPayload,
        }),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        reply?: string;
        model?: string;
        generatedAt?: number;
        botBlock?: string | null;
        error?: string;
      };

      if (!response.ok || !payload.reply) {
        throw new Error(payload.error || `Request failed (${response.status})`);
      }

      const assistantMsg: AnalystMessage = {
        id: `ai-${Date.now()}`,
        role: 'assistant',
        content: payload.reply,
        createdAt: payload.generatedAt ?? Date.now(),
        model: payload.model,
        botBlock: payload.botBlock,
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach AI Analyst.');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void askAnalyst(input);
  };

  const configured = status?.configured ?? false;
  const activeModel = status?.model ?? 'nvidia/nemotron-3.5-lightning-30b-a3b';

  return (
    <div className="stack">
      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>AI Market Analyst</h2>
            <span className="muted small">
              Powered by NVIDIA NIM · reads live Base pools, reverts, and Aave V3 liquidations
            </span>
          </div>
          <div className="hero-badges">
            <span className={`pill ${configured ? 'mode-ok' : 'mode-paper'}`}>
              <span className={`dot ${configured ? 'online' : 'offline'}`} />
              {status === null
                ? 'Checking NVIDIA API…'
                : configured
                  ? 'NVIDIA Connected'
                  : 'API Key Needed'}
            </span>
            <span className="pill mono">{activeModel}</span>
          </div>
        </div>

        <div className="ai-context-strip">
          <span className="muted small">
            Live context attached automatically:{' '}
            <strong className="mono">Block #{data.status.lastBlock ?? '—'}</strong> ·{' '}
            {data.status.poolCount} pools · {data.opportunities.length} opportunities ·{' '}
            {data.liquidations?.trackedBorrowers ?? 0} Aave borrowers
          </span>
          {messages.length > 0 ? (
            <button
              type="button"
              className="sim-btn"
              onClick={() => {
                setMessages([]);
                setError(null);
              }}
              disabled={loading}
            >
              Clear Chat
            </button>
          ) : null}
        </div>

        {status !== null && !configured ? (
          <div className="alert">
            <strong>NVIDIA API key not configured yet</strong>
            <span>
              Add <code>NVIDIA_API_KEY=nvapi-...</code> to your server <code>.env</code> file (from{' '}
              <code>build.nvidia.com</code>) and restart the <code>web</code> container. Your key
              stays strictly on the server and is never sent to the browser.
            </span>
          </div>
        ) : null}

        <div className="ai-prompts">
          <span className="stat-label">Quick Analysis</span>
          <div className="chip-row">
            {QUICK_PROMPTS.map((item) => (
              <button
                key={item.label}
                type="button"
                className="sim-chip"
                disabled={loading || !configured}
                onClick={() => void askAnalyst(item.prompt)}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        <div className="ai-thread" aria-live="polite">
          {messages.length === 0 ? (
            <div className="ai-empty">
              <strong>Ask anything about your live Base markets</strong>
              <span className="muted small">
                Click a quick analysis button above or type a question below. The AI sees your
                latest Base routes, simulated trades, and Aave V3 health factors, and is strictly
                read-only for safety.
              </span>
            </div>
          ) : (
            messages.map((msg) => (
              <article
                key={msg.id}
                className={`ai-bubble ${msg.role === 'user' ? 'ai-bubble-user' : 'ai-bubble-assistant'}`}
              >
                <div className="ai-bubble-meta">
                  <strong>{msg.role === 'user' ? 'You' : 'NVIDIA AI Analyst'}</strong>
                  <span className="muted small mono">
                    {msg.botBlock ? `Block #${msg.botBlock}` : ''}
                    {msg.model ? `${msg.botBlock ? ' · ' : ''}${msg.model}` : ''}
                  </span>
                </div>
                <div className="ai-bubble-body">
                  {msg.role === 'assistant' ? (
                    <FormattedReply content={msg.content} />
                  ) : (
                    msg.content
                  )}
                </div>
              </article>
            ))
          )}

          {loading ? (
            <div className="ai-bubble ai-bubble-assistant ai-thinking">
              <div className="ai-bubble-meta">
                <strong>NVIDIA AI Analyst</strong>
                <span className="muted small">Reading live Base telemetry…</span>
              </div>
              <div className="ai-bubble-body muted">Analyzing pools, routes, and health factors…</div>
            </div>
          ) : null}
          <div ref={threadEndRef} />
        </div>

        {error ? (
          <div className="alert banner">
            <strong>AI Request Error</strong>
            <span>{error}</span>
          </div>
        ) : null}

        <form className="ai-form" onSubmit={handleSubmit}>
          <input
            type="text"
            className="ai-input"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            placeholder={
              configured
                ? 'Ask about closest spreads, recent reverts, or risky Aave borrowers…'
                : 'Add NVIDIA_API_KEY in .env to enable chat…'
            }
            maxLength={1500}
            disabled={loading || !configured}
            aria-label="Ask the NVIDIA AI Analyst"
          />
          <button
            type="submit"
            className="ai-send-btn"
            disabled={loading || !configured || input.trim().length === 0}
          >
            {loading ? 'Analyzing…' : 'Ask AI'}
          </button>
        </form>
      </section>
    </div>
  );
}
