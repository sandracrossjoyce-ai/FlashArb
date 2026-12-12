import { describe, expect, it } from 'vitest';
import { RiskManager } from '../src/state/risk';

describe('RiskManager', () => {
  it('pauses after the daily loss limit', () => {
    let now = Date.UTC(2026, 0, 2, 12);
    const risk = new RiskManager(25, 5, () => now);

    expect(risk.recordResult(-10, true).ok).toBe(true);
    const decision = risk.recordResult(-20, true);
    expect(decision.ok).toBe(false);
    expect(decision.reason).toBe('daily-loss');
    expect(risk.canTrade().ok).toBe(false);
  });

  it('can be resumed manually', () => {
    const risk = new RiskManager(25);
    risk.pause('manual');
    expect(risk.canTrade().ok).toBe(false);
    risk.resume();
    expect(risk.canTrade().ok).toBe(true);
  });

  it('pauses after consecutive failures', () => {
    const risk = new RiskManager(1_000, 3);
    expect(risk.recordResult(0, false).ok).toBe(true);
    expect(risk.recordResult(0, false).ok).toBe(true);
    const decision = risk.recordResult(0, false);
    expect(decision.ok).toBe(false);
    expect(decision.reason).toBe('consecutive-failures');
  });

  it('auto-clears a daily-loss pause on the next UTC day', () => {
    let now = Date.UTC(2026, 0, 2, 23, 59);
    const risk = new RiskManager(25, 5, () => now);
    risk.recordResult(-30, true);
    expect(risk.canTrade().ok).toBe(false);

    now = Date.UTC(2026, 0, 3, 0, 1);
    expect(risk.canTrade().ok).toBe(true);
  });

  it('resets consecutive failures after a success', () => {
    const risk = new RiskManager(1_000, 3);
    risk.recordResult(0, false);
    risk.recordResult(0, false);
    risk.recordResult(1, true);
    risk.recordResult(0, false);
    risk.recordResult(0, false);
    expect(risk.canTrade().ok).toBe(true);
  });
});
