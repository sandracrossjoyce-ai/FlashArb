import type { ReactNode } from 'react';

interface StatCardProps {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  helpText?: string;
  tone?: 'neutral' | 'positive' | 'negative' | 'accent';
}

export function StatCard({
  label,
  value,
  hint,
  helpText,
  tone = 'neutral',
}: StatCardProps) {
  return (
    <div className={`stat-card tone-${tone}`}>
      <div className="stat-head">
        <span className="stat-label">{label}</span>
        {helpText ? (
          <span className="help-badge" title={helpText} aria-label={helpText}>
            ?
          </span>
        ) : null}
      </div>
      <span className="stat-value">{value}</span>
      {hint ? <span className="stat-hint">{hint}</span> : null}
    </div>
  );
}
