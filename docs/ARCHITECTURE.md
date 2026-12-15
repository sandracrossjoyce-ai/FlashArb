# Architecture

## Goals

1. **Atomic safety.** A failed arb must revert the whole transaction. The borrower must never end a transaction with debt.
2. **One contract, many venues.** Flash-loan provider and swap venue are runtime parameters, not separate contracts.
3. **Paper-first operations.** The exact live calldata can be simulated before broadcast.
4. **Small audit surface.** No upgradability, no arbitrary calls, no custody of user funds, no token approvals left behind.

## Components

```
shared/                  contracts/src/                  bot/src/                      web/src/
├─ types.ts              ├─ FlashArbExecutor.sol        ├─ config.ts                  ├─ app/page.tsx
├─ addresses.ts          ├─ interfaces/                 ├─ engine.ts                  ├─ components/
├─ abis.ts               │  ├─ IAaveV3Pool.sol          ├─ chain/client.ts            │  ├─ pnl-chart.tsx
├─ constants.ts          │  ├─ IMorpho.sol              ├─ chain/blocks.ts            │  ├─ status-panel.tsx
└─ format.ts             │  ├─ IBalancerVault.sol       ├─ chain/discovery.ts         │  ├─ tables
                         │  ├─ IUniswapV3SwapRouter02   ├─ chain/ticks.ts             │  └─ wallet-bar.tsx
                         │  ├─ IUniswapV2Router02      ├─ core/amm.ts                └─ lib/
                         │  └─ IAerodromeRouter        ├─ core/v3.ts                     ├─ api.ts
                         ├─ test/                      ├─ core/v3math.ts                 ├─ use-dashboard.ts
                         └─ script/                    ├─ core/detector.ts               └─ wagmi.ts
                                                       ├─ core/planner.ts
                                                       └─ core/types.ts
                                                       ├─ ai/{features,persistence}.ts
                                                       ├─ ai/{model,scorer,dataset}.ts
                                                       ├─ execution/executor.ts
                                                       ├─ state/{store,risk}.ts
                                                       ├─ api/server.ts
                                                       └─ ops/telegram.ts
```

## Execution flow (live)

```
ArbEngine.scan()
  ├─ BlockSource              WebSocket subscription, polling fallback
  ├─ refreshPools()           multicall slot0 + liquidity for known pools
  ├─ refreshTicks()           ±2 bitmap words around each pool's tick, refresh 30 s
  ├─ getTokenPriceUsd()       per-pair reference quote, cached 30 s
  ├─ for each configured pair
  │    └─ detectOpportunities()  local V3 quote ladder + QuoterV2 fallback
  │         └─ returns Opportunity[] with both legs and expected profit
  ├─ AI feature snapshot        pre-decision only; append JSONL when enabled
  ├─ AI persistence resolver    re-quote last scan's sample at the same size
  ├─ AI scorer                  shadow: log only; enforce: reject/rank candidates
  ├─ risk.canTrade()           daily loss, consecutive failures, manual pause
  ├─ per-route cooldown
  ├─ buildArbPlan()            slippage-adjusted minAmountOut, gas buffer, minProfit
  └─ ExecutionService.execute()
       ├─ simulateContract(execute)         eth_call against the real executor
       ├─ wallet.writeContract(execute)     live only
       ├─ waitForTransactionReceipt()
       ├─ parse ArbExecuted logs
       ├─ record Trade + PnL
       └─ Telegram notify (optional)
```

Everything before `writeContract` is identical in `paper` mode. The only difference is the final broadcast.

## Contract design

`FlashArbExecutor.execute(ArbParams)`:

1. `onlyKeeper` and `nonReentrant`.
2. Reject paused, expired, empty, zero-profit, unknown provider, unknown swap kind, unlisted router, zero `minAmountOut`, or Aerodrome swaps without a factory.
3. Snapshot `_assetBalanceBefore` and set `_active`.
4. Call Aave `flashLoanSimple`, Morpho `flashLoan`, or Balancer `flashLoan` with `abi.encode(params)`.
5. Provider transfers the loan and calls back:
   - Aave: `executeOperation` checks `msg.sender == aavePool`, `initiator == address(this)`, `_active`, asset/amount match.
   - Morpho: `onMorphoFlashLoan` checks `msg.sender == morpho`, `_active`, amount match.
   - Balancer: `receiveFlashLoan` checks `msg.sender == balancerVault`, `_active`, one token/amount/fee, asset/amount match.
6. Run swaps in order:
   - `amountIn == 0` means "use the full current balance of `tokenIn`".
   - Approve exact amount, swap, measure the real balance delta, check `received >= minAmountOut`, then reset the approval to zero.
7. `_settle` requires `balance >= balanceBefore + owed + minProfit`, then pushes `owed` via `safeTransfer` for Balancer V2 or approves `owed` for Aave V3 / Morpho.
8. Aave and Morpho pull repayment via `transferFrom` while Balancer verifies its post-loan balance delta; `_sweepProfit` then sends everything above `balanceBefore` to `profitRecipient`.

### Invariants

- I1: A transaction either repays `owed` and leaves `minProfit` or reverts.
- I2: No allowance survives a successful swap.
- I3: The keeper cannot transfer tokens out; only the owner can `sweep`.
- I4: `_active` is only true between the flash-loan call and its return.
- I5: Profit accounting uses the pre-loan balance, so pre-existing dust is not counted as profit.

### Known limitations

- The owner is trusted. A compromised owner key can pause, rotate the keeper, and sweep tokens. Use a multisig for production.
- The contract only supports two-hop paths (`tokenIn → tokenOut` per swap). Multi-hop is expressed as multiple `SwapCall`s but must still start and end in the borrowed asset.
- Aerodrome routes are single-hop in this MVP.
- No callback authentication beyond provider address + `_active`. This matches the providers' documented interfaces.
- `block.timestamp` is used for deadlines; validators can drift it by seconds. Deadlines are short (90 s), so this is acceptable.

## Detection

For each configured pair (`PAIRS`), `detectOpportunities`:

1. Keep active pools for that pair: up to the four deepest Uniswap V3 pools by liquidity plus all active Sushi V2 and Aerodrome V2 pools (non-zero reserves).
2. Build a USD loan ladder capped by `MAX_LOAN_USD`.
3. For each ordered pool pair (buy pool ≠ sell pool), quote the full ladder in parallel.
4. Pick the best size by net USD profit (after flash fee).
5. Refine with 50/75/125/150% of the best size.
6. Reject plans where `netProfitUsd <= MIN_PROFIT_USD + GAS_COST_USD`.
7. Keep a bounded candidate set per scan (detector default two; bot default ten for AI scoring).

The engine scans every configured pair, then executes only the best candidate across all of them.

`makeQuotePool` first tries local math (`quotePoolLocal`: tick-window math for Uniswap V3, exact constant-product math for Sushi V2 and Aerodrome volatile) and falls back to `QuoterV2.quoteExactInputSingle` (V3) or `pool.getAmountOut` (Aerodrome stable) when needed.

### Local V3 quoting

`chain/ticks.ts` loads ±2 bitmap words around each pool's current tick (five words total), reads `liquidityNet` for every initialized tick, and refreshes every 30 s or when the price approaches the window edge. Bitmap positions use compressed ticks (`tick / tickSpacing`), which matters for 1% pools with spacing 200. Loads are capped at 2,048 initialized ticks and run two pools at a time to stay within public-RPC limits. A failed refresh keeps the previous window.

`core/v3math.ts` is a direct port of v3-core `TickMath`, `SqrtPriceMath`, and the exact-input `SwapMath` path. It steps one bitmap word at a time, matching the pool's per-step rounding, rather than jumping straight to the next initialized tick. The quote returns `null` when state is incomplete, the swap leaves the loaded window, or liquidity is exhausted; the caller then uses QuoterV2.

`npm run verify:quotes` compares local and canonical quotes at the same block across all registered pools and sizes. The expected result is zero mismatches for in-window quotes; quotes that leave the window are reported as skipped.

## Planning

`buildArbPlan` converts an `Opportunity` into the on-chain tuple:

- First leg: `base → quote`, second leg: `quote → base`.
- `minAmountOut = quotedOut * (1 - SLIPPAGE_BPS/10000)`.
- `minProfit = minOutFinal - owed - gasBufferRaw`.
- `amount = loanAmount`, `provider` from the shared index, `deadline = now + 90s`.
- Returns `null` if any check would produce an unenforceable plan.

The planner uses the quoted amounts from detection, not a fresh quote. The simulation is the final gate.

## AI opportunity scorer

The AI path is deliberately outside the trusted execution core:

1. `buildAiFeatures` captures only information known before execution: quote amounts, pool state, loan/gas economics, rolling prior route statistics, and time features. Bigints are serialized as strings.
2. `AiDataset` appends mode-scoped JSONL to `runtime/ai/`. Every row comes from a real chain scan in paper or live mode.
3. `PersistenceTracker` samples candidates and re-quotes the same route and loan size on the next scan. The resulting `persisted` label is the first training target; unresolved quotes are not treated as failures.
4. `ai/train_scorer.py` trains offline with chronological splits. It exports either L2 logistic regression (schema v1) or a flattened gradient-boosted tree ensemble (schema v2), with preprocessing statistics and optional Platt calibration.
5. `AiScorer` evaluates either schema with pure TypeScript. The loader rejects malformed trees, cycles, and out-of-range feature indexes before inference. `shadow` logs scores without changing selection. `enforce` may reject the highest-quoted candidate and fall through to another acceptable candidate.

The scorer cannot alter loan size, slippage, routers, providers, or profit thresholds. The planner, risk manager, and executor contract remain deterministic gates. Model inference has no RPC, LLM, or Python dependency.

Training and rollout details are in [../ai/README.md](../ai/README.md).

## Risk

`RiskManager` pauses on:

- Cumulative daily net PnL below `-DAILY_LOSS_LIMIT_USD` (UTC day rollover resets it).
- `maxConsecutiveFailures` (default 5).
- Manual pause via API.

`ArbEngine` also enforces a per-route cooldown (`COOLDOWN_SECONDS`) and one in-flight scan at a time.

## State

`Store` keeps an in-memory ring buffer (100 opportunities, 250 trades) for the dashboard. Paper and live history never mix: every row and every Redis key is mode-scoped.

- **Default:** debounced JSON snapshot at `runtime/store-<mode>.json`. A restart reloads the snapshot.
- **`DATABASE_URL`:** Postgres becomes authoritative. `fla_opportunities` and `fla_trades` store the JSON payload plus indexed `(mode, created_at)` columns; `fla_store_meta` keeps monotonic totals. Writes are queued and drained off the request path; `flush()`/`close()` awaits the queue on shutdown. Schema creation is automatic.
- **`REDIS_URL`:** adds `fla:dashboard:<mode>` (5 min TTL, refreshed after every scan) and `fla:scan-lock:<mode>` (120 s TTL, random token, Lua compare-and-delete). Only the lock-holding instance publishes the snapshot; passive instances read it so any replica can serve the dashboard. The lock fails closed when Redis is configured but unavailable.
- With Postgres configured, the JSON mirror is intentionally not written, so a later JSON-mode run cannot mistake stale data for current history.

## Dashboard

Next.js App Router, one client page, server-side proxy:

- `GET /api/dashboard` in Next fetches the bot API with a 4 s timeout and `no-store`.
- The browser polls that route every 4 s via TanStack Query.
- RainbowKit is configured with injected wallets only, so no WalletConnect project ID is required.
- The dashboard is read-only. Pause/resume is an authenticated API call, not a UI button, to keep the browser out of the control path.

## Upgrade path

| Upgrade | Status | Why | Scope |
| --- | --- | --- | --- |
| Local V3 tick math | Implemented | Remove per-quote RPC latency | `bot/src/core/v3math.ts`, `chain/ticks.ts` |
| WebSocket block subscription | Implemented | React to new blocks, not timers | `chain/client.ts`, `chain/blocks.ts`, `engine.ts` |
| Multi-pair configuration | Implemented | More opportunities | `shared/src/addresses.ts`, `config.ts`, per-pair scan contexts |
| Balancer flash loans | Implemented | Fee-free multi-asset loans | `IBalancerVault.sol`, executor callback |
| Postgres + Redis | Implemented | Durable history, multi-instance bot | `state/store.ts`, `infra/docker-compose.yml` |
| Gradient-boosted scorer | Implemented | Nonlinear route/regime interactions | `ai/train_scorer.py --algo gbdt`, schema v2 tree evaluator |
| Price oracle hardening | Planned | Manipulation-resistant USD values | Chainlink feeds, TWAP |
| Read-only ops copilot | Later | Explain incidents and daily PnL | Separate LLM sidecar with read-only API tools |
| Private submission | Out of scope | Avoid public mempool MEV | Base sequencer / Flashbots-style relay |
| Rust hot path | Out of scope | Microsecond detection | gRPC/Redis boundary, same planner |
