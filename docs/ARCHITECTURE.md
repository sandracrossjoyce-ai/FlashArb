# Architecture

## Goals

1. **Atomic safety.** A failed arb must revert the whole transaction. The borrower must never end a transaction with debt.
2. **One contract, many venues.** Flash-loan provider and swap venue are runtime parameters, not separate contracts.
3. **Paper-first operations.** The exact live calldata can be simulated before broadcast.
4. **Small audit surface.** No upgradability, no arbitrary calls, no custody of user funds, no token approvals left behind.

## Components

```
shared/                  contracts/src/                bot/src/                     web/src/
├─ types.ts              ├─ FlashArbExecutor.sol      ├─ config.ts                 ├─ app/page.tsx
├─ addresses.ts          ├─ interfaces/               ├─ engine.ts                 ├─ components/
├─ abis.ts               │  ├─ IAaveV3Pool.sol        ├─ chain/client.ts          │  ├─ pnl-chart.tsx
├─ constants.ts          │  ├─ IMorpho.sol            ├─ chain/discovery.ts       │  ├─ status-panel.tsx
└─ format.ts             │  ├─ IUniswapV3SwapRouter02 │  ├─ core/amm.ts             │  ├─ tables
                         │  ├─ IUniswapV2Router02    │  ├─ core/v3.ts              │  └─ wallet-bar.tsx
                         │  └─ IAerodromeRouter      │  ├─ core/detector.ts       └─ lib/
                         ├─ test/                    │  ├─ core/planner.ts           ├─ api.ts
                         └─ script/                  │  └─ core/types.ts             ├─ use-dashboard.ts
                                                     ├─ ai/{features,persistence}.ts   └─ wagmi.ts
                                                     ├─ ai/{model,scorer,dataset}.ts
                                                     ├─ execution/executor.ts
                                                     ├─ state/{store,risk}.ts
                                                     ├─ api/server.ts
                                                     └─ ops/telegram.ts
```

## Execution flow (live)

```
ArbEngine.scan()
  ├─ getBlockNumber()
  ├─ refreshPools()            multicall slot0 + liquidity for known pools
  ├─ getWethPriceUsd()         QuoterV2 WETH→USDC reference, cached 30 s
  ├─ detectOpportunities()     V3 quote ladder + refinement
  │    └─ returns Opportunity[] with both legs and expected profit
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
4. Call Aave `flashLoanSimple` or Morpho `flashLoan` with `abi.encode(params)`.
5. Provider transfers the loan and calls back:
   - Aave: `executeOperation` checks `msg.sender == aavePool`, `initiator == address(this)`, `_active`, asset/amount match.
   - Morpho: `onMorphoFlashLoan` checks `msg.sender == morpho`, `_active`, amount match.
6. Run swaps in order:
   - `amountIn == 0` means "use the full current balance of `tokenIn`".
   - Approve exact amount, swap, measure the real balance delta, check `received >= minAmountOut`, then reset the approval to zero.
7. `_settle` requires `balance >= balanceBefore + owed + minProfit` and approves the provider for exactly `owed`.
8. Provider pulls repayment; `_sweepProfit` sends everything above `balanceBefore` to `profitRecipient`.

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

`detectOpportunities` is deliberately simple and auditable:

1. Keep pools for the configured pair with non-zero liquidity; take the four deepest.
2. Build a USD loan ladder capped by `MAX_LOAN_USD`.
3. For each ordered pool pair (buy pool ≠ sell pool), quote the full ladder in parallel.
4. Pick the best size by net USD profit (after flash fee).
5. Refine with 50/75/125/150% of the best size.
6. Reject plans where `netProfitUsd <= MIN_PROFIT_USD + GAS_COST_USD`.
7. Keep a bounded candidate set per scan (detector default two; bot default ten for AI scoring).

`quoteV3` uses `QuoterV2.quoteExactInputSingle` via `simulateContract`, batched by viem. This returns exact amounts for the pool state at a block, including fee and tick-crossing effects.

### Why not local V3 math yet

QuoterV2 is exact and trivial to verify. Local tick math is faster but needs tick bitmap traversal, liquidity-net calculations, and careful handling of initialized ticks. That is the first performance upgrade, not the first correctness milestone.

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
2. `AiDataset` appends mode-scoped JSONL to `runtime/ai/`. Demo data is excluded.
3. `PersistenceTracker` samples candidates and re-quotes the same route and loan size on the next scan. The resulting `persisted` label is the first training target; unresolved quotes are not treated as failures.
4. `ai/train_scorer.py` trains logistic regression offline with chronological splits and exports preprocessing statistics plus coefficients to JSON.
5. `AiScorer` evaluates that JSON with pure TypeScript. `shadow` logs scores without changing selection. `enforce` may reject the highest-quoted candidate and fall through to another acceptable candidate.

The scorer cannot alter loan size, slippage, routers, providers, or profit thresholds. The planner, risk manager, and executor contract remain deterministic gates. Model inference has no RPC, LLM, or Python dependency.

Training and rollout details are in [../ai/README.md](../ai/README.md).

## Risk

`RiskManager` pauses on:

- Cumulative daily net PnL below `-DAILY_LOSS_LIMIT_USD` (UTC day rollover resets it).
- `maxConsecutiveFailures` (default 5).
- Manual pause via API.

`ArbEngine` also enforces a per-route cooldown (`COOLDOWN_SECONDS`) and one in-flight scan at a time.

## State

`Store` is an in-memory ring buffer (100 opportunities, 250 trades) with a debounced JSON snapshot at `runtime/store-<mode>.json`. Demo, paper, and live history never mix. It is intentionally not a database:

- Dashboard reads are served from memory.
- A restart loses recent history but preserves totals and the last snapshot.
- The interface (`addOpportunity`, `updateOpportunity`, `recordTrade`, `snapshot`) is small enough to replace with Postgres/Redis.

## Dashboard

Next.js App Router, one client page, server-side proxy:

- `GET /api/dashboard` in Next fetches the bot API with a 4 s timeout and `no-store`.
- The browser polls that route every 4 s via TanStack Query.
- RainbowKit is configured with injected wallets only, so no WalletConnect project ID is required.
- The dashboard is read-only. Pause/resume is an authenticated API call, not a UI button, to keep the browser out of the control path.

## Upgrade path

| Upgrade | Why | Scope |
| --- | --- | --- |
| Local V3 tick math | Remove per-quote RPC latency | `bot/src/core/v3.ts` |
| Balancer flash loans | Fee-free multi-asset loans | New provider branch + interface |
| Private submission | Avoid public mempool MEV | Base sequencer / Flashbots-style relay |
| Postgres + Redis | Durable history, multi-instance bot | `Store` implementation |
| Rust hot path | Microsecond detection | gRPC/Redis boundary, same planner |
| WebSocket block subscription | React to new blocks, not timers | `chain/client.ts`, `engine.ts` |
| Multi-pair configuration | More opportunities | `POOL_TARGETS`, detection loop |
| Price oracle hardening | Manipulation-resistant USD values | Chainlink feeds, TWAP |
| Gradient-boosted scorer | Nonlinear route/regime interactions | Offline trainer + ONNX/tree evaluator, after logistic baseline wins |
| Read-only ops copilot | Explain incidents and daily PnL | Separate LLM sidecar with read-only API tools |
