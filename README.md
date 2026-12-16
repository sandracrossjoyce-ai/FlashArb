# Flash Loan Arbitrage — Base

A Base-first flash-loan arbitrage monorepo: a Foundry atomic executor contract, a TypeScript multi-DEX arbitrage bot, an offline Python ML opportunity scorer, and a Next.js 15 read-only dashboard.

> **This is research software, not a money printer.** Flash-loan arbitrage is competitive, latency-sensitive, and can lose money on gas, slippage, and adverse selection. Nothing here is audited. Live mode is the default and broadcasts real transactions. Run `paper` mode until you have read every line and verified every address on-chain. See [docs/SECURITY.md](docs/SECURITY.md).

## Verification snapshot (2026-12-16)

| Check | Result |
| --- | --- |
| `forge test` | 23 passing (including Slipstream CL; plus optional live Base fork suite gated by `RUN_FORK_TESTS=true`) |
| `npm test` | 105 passing (19 Vitest suites) |
| `npm run typecheck` | clean (`@fla/bot` + `@fla/web`) |
| `npm run build` | clean (`tsup` + `next build`) |
| Base address bytecode | 34/34 verified on Base mainnet |
| `npm run verify:quotes` | 98 canonical WETH/USDC quotes across UniV3, Slipstream CL, PancakeV3, AeroV2 — 0 wei mismatches |
| GBDT export parity | 40 rows; max Python ↔ TypeScript probability diff 5.6e-17 |
| Postgres + Redis round-trip | totals reload, shared snapshot, and scan-lock handoff verified |
| Docker Compose stack | verified end-to-end (`bot`, `web`, `postgres`, `redis`) |
| `npm audit` | 0 critical; advisories confined to optional wallet UI deps and build-time CSS tooling — see [SECURITY.md](docs/SECURITY.md#dependency-audit) |

Re-run these after any change. The snapshot is evidence, not a guarantee.

## What is in the box

| Package | Stack | Purpose |
| --- | --- | --- |
| `contracts/` | Solidity 0.8.28, Foundry, OpenZeppelin 5 | Atomic executor for Aave V3, Morpho Blue, and Balancer V2 flash loans, with typed Uniswap V3, Aerodrome Slipstream CL, PancakeSwap V3, Aerodrome V2, SushiSwap V2, and BaseSwap V2 swaps |
| `bot/` | TypeScript, viem, Fastify, pino, pg, redis, Vitest | Multi-DEX pool discovery, local V3/V2 quoting, 2-hop & 3-hop triangular detection, liquidity-aware flash-loan routing, planning, simulation/execution, risk control, Telegram alerts, dashboard API |
| `web/` | Next.js 15, React 19, wagmi v2, RainbowKit | Read-only 5-tab dashboard: Overview, Markets & Pools, Aave V3 Liquidations, live Profit Calculator, and Activity Log, with wallet connect and custom Flash Arb favicons |
| `shared/` | TypeScript | Domain types, Base mainnet addresses, ABIs, fee constants, formatting |
| `ai/` | Python, scikit-learn | Offline trainer for the optional opportunity-persistence scorer (logistic regression & GBDT) |
| `infra/` | Docker | Container builds and a compose stack for `bot` + `web` + `postgres` + `redis` |

## Key capabilities & design

- **6-DEX 2-hop & 3-hop triangular detection.** Discovers and quotes **Uniswap V3**, **Aerodrome Slipstream CL** (with live dynamic fee tracking), **PancakeSwap V3**, **Aerodrome V2**, **SushiSwap V2**, and **BaseSwap V2** across **15 registered Base pairs** — 7 USDC-quoted blue-chip pairs (`weth-usdc`, `cbbtc-usdc`, `aero-usdc`, `cbeth-usdc`, `wsteth-usdc`, `weeth-usdc`, `eurc-usdc`) and 8 WETH-borrowed high-volatility pairs (`weth-virtual`, `weth-brett`, `weth-degen`, `weth-toshi`, `weth-aero`, `weth-well`, `weth-morpho`, `weth-link`) plus bridge pools for 3-hop `WETH ↔ Token ↔ USDC` triangular routes.
- **Automatic liquidity-aware flash-loan routing.** `FlashLiquidityTracker` reads live Balancer V2 Vault (0% fee), Morpho Blue (0% fee), and Aave V3 `aToken` (0.05% fee) balances in a single batched multicall and automatically selects the lowest-fee provider with enough liquidity for each trade size.
- **Local quotes first & RPC-budget friendly.** Runs exact Uniswap V3 tick-window math, SushiSwap V2 constant-product math, and Aerodrome V2 volatile math in-process, with optional `LOCAL_QUOTES_ONLY=true`, `SCAN_MIN_INTERVAL_MS`, WebSocket `newHeads` header reuse, and quote memoization to stay comfortably within free-tier RPC limits.
- **On-chain profit gate & push/pull settlement.** `FlashArbExecutor` enforces non-zero `minAmountOut` on every leg, settles Balancer V2 via push (`safeTransfer`) and Aave V3 / Morpho Blue via exact approval, and reverts the entire atomic transaction if net profit does not clear `minProfit`.
- **Base Aave V3 liquidation monitor.** Discovers active Base Aave V3 borrowers from `Borrow` events, batches `getUserAccountData` health-factor checks via Multicall3 every 30s, highlights at-risk (`HF < 1.15`) and liquidatable (`HF < 1.00`) accounts in the **Liquidations** tab with estimated 5% bonuses, and sends Telegram alerts on liquidatable hits.
- **No custody.** The keeper can execute pre-validated plans but cannot withdraw funds. Profit is auto-swept to `profitRecipient`. The owner can pause, rotate the keeper, and manage the router allowlist.
- **Live by default, paper optional.** `live` broadcasts real transactions and requires `CONFIRM_LIVE=YES` plus a funded keeper key. `paper` reads real Base state and simulates the exact `execute` call via `eth_call`; there is no synthetic demo dataset in the bot.

## Architecture at a glance

```
┌──────────────────┐    HTTP/JSON        ┌──────────────────────┐    eth_call / tx    ┌──────────────────┐
│  Next.js Web     │ ──────────────────► │  Bot (Fastify)       │ ──────────────────► │  Base RPC        │
│  4-Tab Dashboard │ ◄────────────────── │  :8787               │ ◄────────────────── │  (HTTP + WS)     │
│  :3000           │  /api/dashboard     └──────────┬───────────┘                     └────────┬─────────┘
└──────────────────┘  /api/simulate-quote           │                                          │
                                             quote / detect / plan                             │
                                                    ▼                                          ▼
                                      ┌───────────────────────────┐                  ┌──────────────────┐
                                      │ UniV3 + SushiV2 + Aero V2 │                  │ FlashArbExecutor │
                                      │ 2-hop & 3-hop + Liquidity │                  │ Balancer / Morpho│
                                      └───────────────────────────┘                  │ / Aave V3 loans  │
                                                                                     └──────────────────┘
```

Full details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Quickstart

### Prerequisites

- Node.js >= 20
- Git
- Foundry (`forge`, `anvil`) — install with `foundryup`
- Python 3.10+ only if you want to train the optional AI scorer
- Docker (optional, recommended for 24/7 VPS hosting)

### Install

```bash
npm install
npm run contracts:install   # forge-std + OpenZeppelin into contracts/lib
cp .env.example .env
```

On Windows PowerShell, use `Copy-Item .env.example .env`.

### Run in paper mode (recommended first — real chain data, no broadcasts)

```bash
# .env
BOT_MODE=paper
CONFIRM_LIVE=NO
RPC_URL=https://base-mainnet.g.alchemy.com/v2/YOUR_KEY
WS_URL=wss://base-mainnet.g.alchemy.com/v2/YOUR_KEY
EXECUTOR_ADDRESS=0x...   # deployed executor, or leave empty to detect only
PAIRS=weth-usdc,cbbtc-usdc,aero-usdc,cbeth-usdc,wsteth-usdc,weeth-usdc,eurc-usdc,weth-virtual,weth-brett,weth-degen,weth-toshi,weth-aero,weth-well,weth-morpho,weth-link
MIN_PROFIT_USD=0.05
MAX_LOAN_USD=2500
SCAN_MIN_INTERVAL_MS=6000
LOCAL_QUOTES_ONLY=true
```

Then start both the bot and dashboard:

```bash
npm run dev              # bot (:8787) + dashboard (:3000), Ctrl+C stops both
```

Prefer separate terminals? Use `npm run dev:bot` and `npm run dev:web`.

Paper mode discovers pools across Uniswap V3, SushiSwap V2, and Aerodrome V2, refreshes tick windows and reserves, quotes in-process (falling back to QuoterV2 unless `LOCAL_QUOTES_ONLY=true`), builds exact multi-leg calldata, and runs `simulateContract` via `eth_call`. Reverted simulations are recorded as reverted practice trades and never broadcast.

### Run live (real transactions)

```bash
# .env
BOT_MODE=live
RPC_URL=https://base-mainnet.g.alchemy.com/v2/YOUR_KEY
WS_URL=wss://base-mainnet.g.alchemy.com/v2/YOUR_KEY
EXECUTOR_ADDRESS=0x...
BOT_PRIVATE_KEY=0x...    # dedicated keeper key with gas ETH only
CONFIRM_LIVE=YES
```

The bot refuses to start in live mode without `RPC_URL`, `EXECUTOR_ADDRESS`, `BOT_PRIVATE_KEY`, and `CONFIRM_LIVE=YES`. Complete the [go-live checklist](docs/RUNBOOK.md#5-go-live-checklist) before arming a funded key.

### Live safety requirements

- `CONFIRM_LIVE=YES` is a deliberate arming step; removing it stops live startup.
- Use a dedicated keeper key (`BOT_PRIVATE_KEY`) with only gas ETH. Keep your owner key (`PRIVATE_KEY`) offline and never store it on a server.
- Verify every address on-chain and complete the [go-live checklist](docs/RUNBOOK.md#5-go-live-checklist) before the first broadcast.

### Persistence (optional)

By default, history lives in `runtime/store-<mode>.json` at the repo root (resolved consistently whether started from the root or via `npm run dev`). Set `DATABASE_URL` to store opportunities, trades, and totals in Postgres, and `REDIS_URL` to add a shared dashboard snapshot plus a cross-instance scan lock:

```bash
DATABASE_URL=postgres://fla:fla@127.0.0.1:5432/fla
REDIS_URL=redis://127.0.0.1:6379
```

- The bot creates its tables on startup (`fla_opportunities`, `fla_trades`, `fla_store_meta`).
- With Redis configured, only the instance holding the scan lock writes the shared snapshot; other replicas serve it.
- The scan lock fails closed: if Redis is configured but unreachable, the bot skips scans rather than risking duplicate trades.
- `infra/docker-compose.yml` starts Postgres and Redis and wires these variables automatically.

## Docker & VPS deployment (24/7 hosting)

To run the bot, dashboard, Postgres, and Redis 24/7 on a Linux VPS (including panels like aaPanel with an Nginx reverse proxy):

```bash
# 1. Create and secure your .env (do NOT put owner PRIVATE_KEY on the server)
cp .env.example .env
chmod 600 .env
# Edit .env with your RPC_URL, WS_URL, EXECUTOR_ADDRESS, PAIRS, TELEGRAM_*, and a strong BOT_API_ADMIN_TOKEN

# 2. Build and start all 4 containers
docker compose --env-file .env -f infra/docker-compose.yml up -d --build

# 3. Verify health
docker compose --env-file .env -f infra/docker-compose.yml ps
curl http://127.0.0.1:8787/api/health
```

### Updating the VPS after pushing new commits

```bash
cd /www/wwwroot/synthscribeai.com && git pull origin main && docker compose --env-file .env -f infra/docker-compose.yml up -d --build
```

- By default `infra/docker-compose.yml` binds both `8787` (bot API) and `3000` (web dashboard) to `127.0.0.1` only so neither is exposed directly to the internet.
- If port `3000` is already used by another app on your server, set `WEB_HOST_PORT=3010` in `.env` (used by `infra/docker-compose.yml`).
- Put your Nginx/Caddy reverse proxy in front of the web port with HTTPS (Let's Encrypt) and HTTP Basic Auth / Password Access, and keep ports `3000` and `8787` closed in your firewall.

## Contract tests

```bash
npm run contracts:test
```

The unit suite covers profitable Aave V3, Morpho Blue, and Balancer V2 routes (including Balancer push repayment), Uniswap V3 / SushiSwap V2 / Aerodrome V2 routing, unprofitable plans, non-keeper calls, pause, unlisted routers, zero `minAmountOut`, expired deadlines, forged callbacks, Aerodrome factory validation, and sweep authorization.

To run the live Base mainnet fork tests (`contracts/test/FlashArbExecutorFork.t.sol`):

```bash
cd contracts
RUN_FORK_TESTS=true forge test --match-contract FlashArbExecutorFork --fork-url "$BASE_RPC_URL" -vvv
```

## Deploying the executor

```bash
cd contracts
export BASE_RPC_URL=...
export PRIVATE_KEY=...
export AAVE_POOL=0xA238Dd80C259a72e81d7e4664a9801593F98d1c5
export MORPHO=0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb
export BALANCER_VAULT=0xBA12222222228d8Ba445958a75a0704d566BF2C8
export UNISWAP_V3_ROUTER=0x2626664c2603336E57B271c5C0b26F421741e481
export SUSHI_V2_ROUTER=0x6BDED42c6DA8FBf0d2bA55B2fa120C5e0c8D7891
export AERODROME_ROUTER=0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43
export SLIPSTREAM_ROUTER=0xBE6D8f0d05cC4be24d5167a3eF062215bE6D18a5
export PANCAKE_V3_ROUTER=0x678Aa4bF4E210cf2166753e054d5b7c31cc7fa86
export BASESWAP_V2_ROUTER=0x327Df1E6de05895d2ab08513aaDD9313Fe505d86
export KEEPER=0x...
export OWNER=0x...

forge script script/Deploy.s.sol:Deploy --rpc-url base --broadcast --verify
```

Verify every configured Base address before deploying:

```bash
npm run verify:addresses
```

This checks bytecode at each configured Base address. It does not prove the address implements the expected interface, so still review each protocol's official deployment page.

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Bot + dashboard together (Ctrl+C stops both) |
| `npm run dev:bot` | Bot only in watch mode |
| `npm run dev:web` | Next.js dashboard only |
| `npm run build` | Build bot (`tsup`) and web (`next build`) |
| `npm run typecheck` | TypeScript checks for both `@fla/bot` and `@fla/web` |
| `npm test` | Bot unit tests (Vitest) |
| `npm run contracts:test` | Foundry contract tests |
| `npm run contracts:build` | `forge build` |
| `npm run verify:addresses` | Check Base addresses for deployed bytecode |
| `npm run verify:quotes` | Compare local V3/V2 quotes with canonical on-chain quoters |
| `npm run ai:train` | Train the scorer from `runtime/ai/*-paper.jsonl` (Python deps required) |

## Optional AI opportunity scorer

The bot can log decision-time features (`runtime/ai/features-<mode>.jsonl`), re-quote a rotating sample on the next scan for persistence labels (`runtime/ai/labels-<mode>.jsonl`), and score candidates with an offline-trained logistic-regression (schema v1) or gradient-boosted tree (schema v2) model. Inference is deterministic, local, and pure TypeScript; there is **no LLM or Python service in the transaction path**.

```bash
# 1. Collect real paper-mode data (minimum 120 labeled opportunities required)
BOT_MODE=paper
AI_SCORER_MODE=shadow
AI_FEATURE_LOG=true
AI_PERSISTENCE_SAMPLE=3

# 2. Train offline once >= 120 labeled rows are collected
python -m pip install -r ai/requirements.txt
npm run ai:train

# 3. Evaluate in shadow mode without changing execution
AI_SCORER_MODE=shadow
AI_MODEL_PATH=./models/scorer-v1.json
```

Train the nonlinear GBDT model on the same data and compare held-out metrics before switching `AI_MODEL_PATH`:

```bash
python ai/train_scorer.py \
  --features runtime/ai/features-paper.jsonl \
  --labels runtime/ai/labels-paper.jsonl \
  --algo gbdt \
  --out models/scorer-gbdt.json
```

Only after held-out validation and a shadow run should you consider `AI_SCORER_MODE=enforce`. Even then, the model can only reject or rank candidates: the deterministic planner, cooldown, risk manager, slippage limits, and on-chain `minProfit` gate remain authoritative. See [ai/README.md](ai/README.md) for the complete workflow and data-quality rules.

## Modes

| Mode | Reads chain | Quotes | Simulates | Broadcasts | Requires key |
| --- | --- | --- | --- | --- | --- |
| `paper` | yes | yes | yes | no | no (uses keeper address) |
| `live` | yes | yes | yes | yes | yes + `CONFIRM_LIVE=YES` |

## API

The bot exposes a small local API. The Next.js dashboard proxies `/api/dashboard` and `/api/simulate-quote` server-side so the browser never needs direct access to the bot.

| Route | Method | Auth | Description |
| --- | --- | --- | --- |
| `/api/health` | GET | none | Liveness probe |
| `/api/dashboard` | GET | none | Status, stats, live markets, pools, top routes, opportunities, trades, PnL series |
| `/api/status` | GET | none | Bot status only |
| `/api/opportunities` | GET | none | Recent opportunities |
| `/api/trades` | GET | none | Recent trades |
| `/api/liquidations` | GET | none | Live Base Aave V3 borrower health-factor watchlist & liquidation bonuses |
| `/api/simulate-quote` | POST | none | Live profit/fee breakdown for a chosen route and loan size (Profit Calculator) |
| `/api/control/pause` | POST | localhost or `X-Admin-Token` | Pause execution |
| `/api/control/resume` | POST | localhost or `X-Admin-Token` | Resume execution |

## Repository layout

```
.
├── contracts/
│   ├── src/FlashArbExecutor.sol
│   ├── src/interfaces/              # Aave V3, Morpho Blue, Balancer V2, UniV3, UniV2, Aerodrome
│   ├── test/FlashArbExecutor.t.sol  # Unit test suite
│   ├── test/FlashArbExecutorFork.t.sol # Optional Base mainnet fork tests
│   └── script/Deploy.s.sol
├── bot/
│   ├── src/config.ts                # Explicit env validation
│   ├── src/env.ts                   # Monorepo-aware .env, runtime, and model path resolution
│   ├── src/chain/                   # viem clients, WS/poll blocks, discovery, tick windows, flash liquidity
│   ├── src/core/                    # AMM math, V3/V2 quoter, 2-hop detector, 3-hop triangular, planner
│   ├── src/ai/                      # Feature logging, persistence labels, local TS scorer
│   ├── src/execution/               # Simulate + live execution
│   ├── src/state/                   # JSON/Postgres store, Redis cache + scan lock, risk manager
│   ├── src/api/                     # Fastify dashboard & quote-simulator API
│   └── test/                        # Vitest unit tests (18 suites)
├── web/
│   └── src/
│       ├── app/                     # Next.js App Router, API proxies, SVG/ICO/Apple favicons
│       └── components/              # 4-tab dashboard UI (Overview, Markets, Calculator, Activity)
├── shared/                          # Types, Base addresses, ABIs, formatting
├── ai/                              # Offline scikit-learn trainer + data guide
├── models/                          # Trained model artifacts (gitignored)
├── infra/                           # Dockerfiles + docker-compose.yml
└── docs/                            # Architecture, security, runbook
```

## What is intentionally not included

- **No sandwiching, frontrunning, or victim-oriented MEV.** The strategy is public-pool spatial and triangular arbitrage only.
- **No custody in the bot or executor.** Profits sweep directly to `profitRecipient`; the keeper wallet only pays gas.
- **Postgres/Redis are optional.** JSON is the zero-dependency default; the Postgres schema is created automatically when `DATABASE_URL` is set.
- **No in-process EVM.** Local quoting covers exact Uniswap V3 tick-window math, SushiSwap V2, and Aerodrome V2 math; swaps outside the loaded V3 tick window fall back to QuoterV2 (unless `LOCAL_QUOTES_ONLY=true`).
- **No automatic contract deployment or trading controls from the public dashboard.** The dashboard is read-only; pause/resume control is restricted to localhost or `X-Admin-Token`, with alerts delivered via Telegram.

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Security model](docs/SECURITY.md)
- [Runbook](docs/RUNBOOK.md)
- [AI scorer training](ai/README.md)

## License

MIT. See [`LICENSE`](LICENSE).
