import { describe, expect, it } from 'vitest';
import { evaluateAaveAccount } from '../src/liquidations/aave';

const BORROWER = '0x1111111111111111111111111111111111111111';

describe('evaluateAaveAccount', () => {
  it('ignores zero-debt and dust accounts', () => {
    expect(
      evaluateAaveAccount({
        borrower: BORROWER,
        totalCollateralBase: 1_000n * 10n ** 8n,
        totalDebtBase: 0n,
        currentLiquidationThreshold: 8_400n,
        healthFactorRaw: 10n ** 25n,
        updatedAt: 1_700_000_000_000,
      }),
    ).toBeNull();

    expect(
      evaluateAaveAccount({
        borrower: BORROWER,
        totalCollateralBase: 50n * 10n ** 8n,
        totalDebtBase: 10n * 10n ** 8n,
        currentLiquidationThreshold: 8_400n,
        healthFactorRaw: 95n * 10n ** 16n,
        updatedAt: 1_700_000_000_000,
      }),
    ).toBeNull();
  });

  it('classifies liquidatable accounts with 50% vs 100% close factors', () => {
    // HF = 0.98 with $40,000 debt => 50% close factor = $20,000 closeable => 5% bonus ~$999.85
    const halfClose = evaluateAaveAccount({
      borrower: BORROWER,
      totalCollateralBase: 46_000n * 10n ** 8n,
      totalDebtBase: 40_000n * 10n ** 8n,
      currentLiquidationThreshold: 8_400n,
      healthFactorRaw: 98n * 10n ** 16n,
      updatedAt: 1_700_000_000_000,
    });
    expect(halfClose).not.toBeNull();
    expect(halfClose!.status).toBe('liquidatable');
    expect(halfClose!.healthFactor).toBeCloseTo(0.98, 4);
    expect(halfClose!.bufferPct).toBeCloseTo(-2, 4);
    expect(halfClose!.maxCloseableDebtUsd).toBeCloseTo(20_000, 2);
    expect(halfClose!.estBonusUsd).toBeCloseTo(999.85, 2);

    // HF = 0.90 with $40,000 debt => 100% close factor, capped by collateral / 1.05
    const fullClose = evaluateAaveAccount({
      borrower: BORROWER,
      totalCollateralBase: 42_000n * 10n ** 8n,
      totalDebtBase: 40_000n * 10n ** 8n,
      currentLiquidationThreshold: 8_400n,
      healthFactorRaw: 90n * 10n ** 16n,
      updatedAt: 1_700_000_000_000,
    });
    expect(fullClose).not.toBeNull();
    expect(fullClose!.status).toBe('liquidatable');
    expect(fullClose!.maxCloseableDebtUsd).toBeCloseTo(40_000, 2);
    expect(fullClose!.estBonusUsd).toBeCloseTo(1_999.85, 2);
  });

  it('classifies at_risk (< 1.15) and watch (>= 1.15) positions', () => {
    const atRisk = evaluateAaveAccount({
      borrower: BORROWER,
      totalCollateralBase: 54_000n * 10n ** 8n,
      totalDebtBase: 41_500n * 10n ** 8n,
      currentLiquidationThreshold: 8_400n,
      healthFactorRaw: 109n * 10n ** 16n,
      updatedAt: 1_700_000_000_000,
    });
    expect(atRisk!.status).toBe('at_risk');
    expect(atRisk!.bufferPct).toBeCloseTo(9, 4);

    const safe = evaluateAaveAccount({
      borrower: BORROWER,
      totalCollateralBase: 54_000n * 10n ** 8n,
      totalDebtBase: 20_000n * 10n ** 8n,
      currentLiquidationThreshold: 8_400n,
      healthFactorRaw: 220n * 10n ** 16n,
      updatedAt: 1_700_000_000_000,
    });
    expect(safe!.status).toBe('watch');
  });
});
