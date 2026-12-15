# Security model

> This code has not been audited. Treat it as a starting point, not a production-ready system. The safest version of this repository is the one you have read end to end.

## Assets at risk

| Secret / asset | Where it lives | Impact if compromised |
| --- | --- | --- |
| Owner key | Cold wallet / multisig | Can pause, rotate keeper, sweep tokens, change allowlist |
| Keeper key | Bot host / `BOT_PRIVATE_KEY` | Can submit any allowlisted plan, but cannot withdraw |
| RPC URL (with API key) | `.env` / host | Read access and tx relay; usually rate-limit abuse |
| Telegram bot token | `.env` | Spam messages, not fund loss |
| `ADMIN_TOKEN` | `.env` | Pause/resume only, if API is reachable |
| `DATABASE_URL` | `.env` / host | Trade history disclosure or tampering; no fund access |
| `REDIS_URL` | `.env` / host | Dashboard cache poisoning or scan-lock disruption; no fund access |

The keeper is the hot key. Fund it with gas only. Never reuse the owner key as the keeper key.

## Contract invariants

1. **Repayment or revert.** `_settle` requires `balance >= balanceBefore + amount + premium + minProfit`, then pushes repayment via `safeTransfer` for Balancer V2 or approves exact `owed` for Aave V3 / Morpho to pull via `transferFrom`. Any failure reverts the whole flash loan.
2. **No residual allowances.** Every swap uses `forceApprove(exact)`, then `forceApprove(0)`. Pull-based repayments approve exact `owed`; Balancer uses direct `safeTransfer` with zero allowance.
3. **Callback authentication.**
   - Aave: `msg.sender == aavePool`, `initiator == address(this)`, `_active`, asset/amount match.
   - Morpho: `msg.sender == morpho`, `_active`, amount match.
   - Balancer: `msg.sender == balancerVault`, `_active`, one token/amount/fee, asset/amount match.
4. **No arbitrary calldata.** Swap targets are typed router interfaces; routers must be allowlisted by the owner.
5. **Slippage floor.** `minAmountOut == 0` is rejected for every swap, and the executor independently verifies the actual balance delta.
6. **Profit isolation.** `_sweepProfit` sends only the delta above the pre-loan balance. Accidental transfers stay sweepable by the owner.
7. **Reentrancy.** `nonReentrant` on `execute` and `sweep`; `_active` narrows callbacks to the flash-loan window.
8. **Pause.** Owner can halt new executions atomically. In-flight transactions either revert or complete atomically.

## Threat model

### Adversarial pool / token

- **Honeypot or transfer-fee token.** Balance-delta checks catch output shortfalls. A token that blocks transfers makes the swap revert.
- **Malicious router.** Routers are owner-allowlisted. A malicious allowlist entry is equivalent to a full compromise; treat `setRouter` as a high-risk operation (multisig, timelock recommended).
- **Reentrancy through a token callback.** `nonReentrant` + `_active` prevents nested execution; callbacks from non-provider addresses revert.

### Adversarial market

- **Slippage / sandwich.** `SLIPPAGE_BPS` bounds the minimum output. A public-mempool sandwich can still make the tx revert (gas cost) or leave less profit, but cannot drain the executor.
- **Quote staleness.** Detection quotes at a block, then simulates at the latest block. If state moved, the simulation fails and nothing is broadcast. In live mode, the tx itself can still land after the opportunity disappears; the on-chain `minProfit` is the backstop.
- **Oracle manipulation.** The bot uses QuoterV2 spot quotes for USD sizing, which is manipulable within a block. Position sizing is capped by `MAX_LOAN_USD`, and the on-chain gate is denominated in the borrowed asset, not USD. For larger size, add Chainlink/TWAP references.
- **MEV competition.** Base has a sequencer with a first-come-first-served mempool, but private order flow and latency still matter. Losing races costs gas, not principal.

### Operational

- **Key on disk.** `.env` is gitignored but unencrypted. Use a dedicated host, disk encryption, and a secrets manager for anything beyond a small keeper float.
- **API exposure.** Default bind is `127.0.0.1`. If you bind to `0.0.0.0`, set `ADMIN_TOKEN`; otherwise pause/resume is guarded only by loopback checks.
- **Dashboard is read-only.** It cannot sign, pause, or deploy. The wallet connection is for observability only.
- **Log leakage.** Logs include pair, profit, hashes, and errors. They do not include the private key. Avoid adding request bodies that might contain secrets.
- **Persistence.** `runtime/store-<mode>.json` is plaintext. Do not put secrets in trade metadata.

### AI scorer

- **No authority over funds.** The scorer receives numeric features and returns a probability. It has no key, signer, RPC credentials, or network client. In `enforce` mode it can only reject/rank candidates; the planner, risk limits, slippage floors, and contract `minProfit` remain mandatory.
- **Model artifact is trusted input.** `AI_MODEL_PATH` is parsed as data, never executed. Still treat it like configuration: review its version and validation metrics, keep it on a trusted local path, and do not load models supplied by untrusted parties.
- **Fail closed for enforcement.** A missing or malformed model disables shadow scoring and prevents startup in enforce mode. Do not bypass this by silently reverting to live execution without the policy you intended to run.
- **Training is offline.** Never auto-train and auto-enforce a model on the live host. Validate chronologically, run in shadow mode, and compare against the deterministic baseline first.
- **Data leakage and selection bias.** Features must precede outcomes. Keep future quotes, eventual trade status, and post-decision route statistics out of feature rows. The trainer excludes unresolved labels rather than calling them failures.
- **Dataset privacy.** `runtime/ai/*.jsonl` contains route, pool, profit, and timing metadata in plaintext. It contains no private keys by design; do not add credentials, RPC URLs with API keys, or Telegram tokens to feature/label records.

## Dependency audit

Snapshot from 2026-12-12 (`npm audit`): **0 critical**, 15 high, 15 moderate, 1 low.

- The high/moderate findings are transitive dependencies of the **optional dashboard wallet stack** (RainbowKit, WalletConnect/Reown, MetaMask SDK, `ws`, `zod`). npm reports no patched version for most of them. They are not imported by the bot's execution path. The bot connects to a trusted RPC over HTTP; `ws` is only used if you set `WS_URL`.
- `postcss` has a high advisory whose only offered fix is a **Next.js 16 major upgrade**. This project builds its own trusted CSS, so the practical exposure is limited to build-time processing of untrusted CSS, which does not happen here. Upgrade when you can re-test the dashboard.
- Vitest was upgraded to v5 to clear a critical dev-only prototype-pollution/RCE advisory in `tinypool`.
- The bot's runtime dependencies are `viem`, `fastify`, `pino`, `pg`, `redis`, and `dotenv`. An audit scoped to the bot workspace reports only the hoisted `postcss` build-time finding.

Do not run `npm audit fix --force` blindly; it performs semver-major upgrades. If you do not need wallet connection, remove RainbowKit and the wallet UI, which eliminates most of the advisory surface.

## Pre-deployment checklist

- [ ] `npm run contracts:test` passes.
- [ ] `forge build` has no errors (warnings reviewed).
- [ ] Every address in `shared/src/addresses.ts` verified against official docs and `npm run verify:addresses`.
- [ ] Aave pool address matches the Aave V3 Base deployment; Morpho address matches Morpho Blue Base; Balancer Vault matches the Balancer V2 Base deployment.
- [ ] Routers are the canonical Uniswap V3 SwapRouter02, Sushi V2 router, and Aerodrome router.
- [ ] Owner is a multisig or hardware wallet, not a hot key.
- [ ] Keeper is a fresh key with limited ETH.
- [ ] `profitRecipient` is the intended treasury.
- [ ] `MIN_PROFIT_USD`, `MAX_LOAN_USD`, `SLIPPAGE_BPS`, `DAILY_LOSS_LIMIT_USD` reviewed.
- [ ] `CONFIRM_LIVE` is `NO` until the paper run is clean.
- [ ] Postgres and Redis are bound to a private network, not the public internet, and their passwords are rotated from the compose defaults.
- [ ] Every additional live bot instance shares the same `REDIS_URL`; the scan lock is the duplicate-trade guard.
- [ ] A test transaction on a fork (`anvil --fork-url`) has been simulated end to end.

## Recommended hardening

1. **Timelock or multisig for admin functions.** `setRouter`, `setKeeper`, `setProfitRecipient`, and `sweep` are powerful. A 2-of-3 Safe with a 24 h timelock is a reasonable target.
2. **Pause guardian.** A separate address that can only pause, not unpause, reduces response time.
3. **Per-asset and per-router caps.** Add `maxLoanPerAsset` and a global daily notional cap inside the contract if you scale beyond one pair.
4. **Invariant/fuzz tests.** Add Foundry invariant tests for "balance never below pre-loan balance" and "no allowance survives".
5. **Fork tests.** Pin a Base block and test real Aave/Morpho/Balancer/Uniswap addresses with `vm.createSelectFork`.
6. **Private submission.** On Base, use the sequencer RPC directly. If you add an L1 relay, keep the executor's `minProfit` gate regardless.
7. **Monitoring.** Alert on pause, repeated reverts, RPC errors, and keeper balance below a threshold.
8. **Audit.** Get an independent review before meaningful size. No amount of tests replaces one.

## Incident response

1. Pause the bot: `POST /api/control/pause` with `X-Admin-Token`.
2. Pause the contract: `setPaused(true)` from the owner.
3. Rotate the keeper if the key is suspected compromised.
4. Sweep any tokens left in the executor to the treasury.
5. Preserve logs and the runtime store before restarting.
6. Do not resume until the root cause is understood and a regression test exists.

See [RUNBOOK.md](RUNBOOK.md) for commands.
