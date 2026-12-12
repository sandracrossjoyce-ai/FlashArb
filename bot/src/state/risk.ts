export interface RiskDecision {
  ok: boolean;
  reason?: string;
}

export class RiskManager {
  private dailyNetUsd = 0;
  private dayKey: string;
  private paused = false;
  private pauseReason?: string;
  private consecutiveFailures = 0;

  constructor(
    private readonly dailyLossLimitUsd: number,
    private readonly maxConsecutiveFailures = 5,
    private readonly now: () => number = Date.now,
  ) {
    this.dayKey = this.dayKeyFor(this.now());
  }

  canTrade(): RiskDecision {
    this.rollDay();
    if (this.paused) return { ok: false, reason: this.pauseReason };
    return { ok: true };
  }

  recordResult(pnlUsd: number, success: boolean): RiskDecision {
    this.rollDay();
    this.dailyNetUsd += pnlUsd;

    if (success) {
      this.consecutiveFailures = 0;
    } else {
      this.consecutiveFailures++;
    }

    if (this.dailyLossLimitUsd > 0 && this.dailyNetUsd <= -this.dailyLossLimitUsd) {
      return this.pause('daily-loss');
    }
    if (this.consecutiveFailures >= this.maxConsecutiveFailures) {
      return this.pause('consecutive-failures');
    }

    return this.canTrade();
  }

  pause(reason: string): RiskDecision {
    this.paused = true;
    this.pauseReason = reason;
    return { ok: false, reason };
  }

  resume(): RiskDecision {
    this.paused = false;
    this.pauseReason = undefined;
    this.consecutiveFailures = 0;
    return { ok: true };
  }

  snapshot(): {
    paused: boolean;
    reason?: string;
    dailyNetUsd: number;
    consecutiveFailures: number;
  } {
    return {
      paused: this.paused,
      reason: this.pauseReason,
      dailyNetUsd: this.dailyNetUsd,
      consecutiveFailures: this.consecutiveFailures,
    };
  }

  private rollDay(): void {
    const current = this.dayKeyFor(this.now());
    if (current === this.dayKey) return;

    this.dayKey = current;
    this.dailyNetUsd = 0;
    if (this.pauseReason === 'daily-loss') {
      this.paused = false;
      this.pauseReason = undefined;
    }
  }

  private dayKeyFor(timestamp: number): string {
    const date = new Date(timestamp);
    return `${date.getUTCFullYear()}-${date.getUTCMonth() + 1}-${date.getUTCDate()}`;
  }
}
