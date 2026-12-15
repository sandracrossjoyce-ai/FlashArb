# Flash Loan Arbitrage — Base

A Base-first flash-loan arbitrage monorepo: a Foundry executor contract, a TypeScript bot, and a Next.js read-only dashboard.

> **This is research software, not a money printer.** Flash-loan arbitrage is competitive, latency-sensitive, and can lose money on gas, slippage, and adverse selection. Nothing here is audited. Live mode is the default and broadcasts real transactions. Run `paper` mode until you have read every line and verified every address on-chain. See [docs/SECURITY.md](docs/SECURITY.md).

## Verification snapshot (2026-12-15)

| Check | Result |
| --- | --- |
| `forge test` | 21 passing |
| `npm test` | 79 passing |
| `npm run typecheck` | clean |
| `npm run build` | clean (bot + web) |
| Base address bytecode | 13/13 verified at block 70,242,600 |
| `npm run verify:quotes` | 81 canonical quotes, 0 mismatches |
| GBDT export parity | 40 rows; max Python ↔ TypeScript probability diff 5.6e-17 |
| Postgres + Redis round-trip | totals reload, shared snapshot, and scan-lock handoff verified |
| Deploy script | exercised on local Anvil |
| `npm audit` | 0 critical; advisories confined to optional wallet UI deps and build-time CSS tooling — see [SECURITY.md](docs/SECURITY.md#dependency-audit) |

Re-run these after any change. The snapshot is evidence, not a guarantee.

## What is in the box

| Package | Stack | Purpose |
| --- | --- | --- |
| `contracts/` | Solidity 0.8.28, Foundry, OpenZeppelin 5 | Atomic executor for Aave V3, Morpho, and Balancer flash loans, with typed Uniswap V3 / V2 / Aerodrome swaps |
| `bot/` | TypeScript, viem, Fastify, pino, pg, redis, Vitest | Pool discovery, quoting, opportunity detection, planning, simulation/execution, risk control, dashboard API |
| `web/` | Next.js 15, React 19, wagmi v2, RainbowKit | Read-only dashboard: PnL, opportunities, trades, runtime status, wallet connect |
| `shared/` | TypeScript | Domain types, Base addresses, ABIs, fee constants, formatting |
| `ai/` | Python, scikit-learn | Offline trainer for the optional opportunity-persistence scorer |
| `infra/` | Docker | Container builds and a compose stack for bot + web + Postgres + Redis |

## Why this shape

- **TypeScript-first bot.** viem gives typed contracts, multicall batching, and a small operational surface. A Rust hot path can be added later without changing the contract interface.
- **Local quotes first.** The bot maintains a small Uniswap V3 tick window and runs exact v3-core swap math in-process. Quotes that would leave the window fall back to QuoterV2, so correctness never depends on the cache being complete.
- **On-chain profit gate.** The executor only accepts a plan if the post-swap balance covers the pre-loan balance, the flash-loan repayment, and `minProfit`. Every swap also carries a non-zero `minAmountOut`.
- **No custody.** The keeper can execute pre-validated plans but cannot withdraw. Profit is auto-swept to `profitRecipient`. The owner can pause, rotate the keeper, and manage the router allowlist.
- **Live by default, paper optional.** `live` broadcasts and requires `CONFIRM_LIVE=YES` plus a funded keeper key. `paper` reads real Base state and simulates the exact `execute` call via `eth_call`; there is no synthetic demo dataset in the bot.

## Architecture at a glance

```
┌──────────────┐    HTTP/JSON     ┌────────────────┐    eth_call / tx    ┌──────────────────┐
│  Next.js web │ ───────────────► │  Bot (Fastify) │ ──────────────────► │  Base RPC        │
│  :3000       │ ◄─────────────── │  :8787         │ ◄────────────────── │  (HTTP or WS)    │
└──────────────┘   /api/dashboard └───────┬────────┘                     └────────┬─────────┘
                                          │                                       │
                                   quote / simulate                               │
                                          ▼                                       ▼
                                  ┌───────────────┐                     ┌──────────────────┐
                                  │ Uniswap V3    │                     │ FlashArbExecutor │
                                  │ local/Quoter  │                     │ 3 flash loans    │
                                  └───────────────┘                     └──────────────────┘
```

Full details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Quickstart

### Prerequisites

- Node.js >= 20 (developed on v26)
- Git
- Foundry (`forge`, `anvil`) — install with `foundryup`
- Python 3.10+ only if you want to train the optional AI scorer
- Docker is optional

### Install

```bash
npm install
npm run contracts:install   # forge-std + OpenZeppelin into contracts/lib
cp .env.example .env
```

On Windows PowerShell, use `Copy-Item .env.example .env`.

### Run live (default)

```bash
# .env
RPC_URL=https://mainnet.base.org
EXECUTOR_ADDRESS=0x...
BOT_PRIVATE_KEY=0x...    # dedicated keeper key with gas money only
CONFIRM_LIVE=YES

npm run dev              # bot (:8787) + dashboard (:3000), Ctrl+C stops both
```

Prefer separate terminals? Use `npm run dev:bot` and `npm run dev:web`.

The bot refuses to start without `RPC_URL`, `EXECUTOR_ADDRESS`, `BOT_PRIVATE_KEY`, and `CONFIRM_LIVE=YES`. It discovers real pools and simulates every plan before broadcasting. Complete the [go-live checklist](docs/RUNBOOK.md#5-go-live-checklist) before arming a funded key.

### Run in paper mode (real chain data, no broadcasts)

```bash
# .env
BOT_MODE=paper
RPC_URL=https://mainnet.base.org
EXECUTOR_ADDRESS=0x...   # a deployed executor, or leave empty to only detect
```

Paper mode discovers pools, refreshes a local tick window, quotes with local v3-core math (falling back to QuoterV2 when a swap leaves the window), builds the exact calldata, and runs `simulateContract`. A reverted simulation is recorded as a reverted trade, never broadcast.

`PAIRS` selects the pairs to scan (default `weth-usdc`; `cbbtc-usdc` and `aero-usdc` are also registered). `WS_URL` is optional: with a WebSocket endpoint the bot reacts to new blocks; without one, or after a subscription failure, it polls at `SCAN_INTERVAL_MS`.

### Persistence (optional)

By default history lives in `runtime/store-<mode>.json`, scoped per mode. Set `DATABASE_URL` to store opportunities, trades, and totals in Postgres instead, and `REDIS_URL` to add a shared dashboard snapshot plus a cross-instance scan lock:

```bash
DATABASE_URL=postgres://fla:fla@127.0.0.1:5432/fla
REDIS_URL=redis://127.0.0.1:6379
```

- The bot creates its tables on startup (`fla_opportunities`, `fla_trades`, `fla_store_meta`).
- With Redis configured, only the instance holding the scan lock writes the shared snapshot. Other instances serve it, so a dashboard can point at any bot replica.
- The scan lock fails closed. If Redis is configured but unreachable, the bot skips scans instead of risking duplicate trades across instances.
- `docker compose` in `infra/` starts both services and wires these variables automatically.

### Live safety requirements

- `CONFIRM_LIVE=YES` is a deliberate arming step; removing it stops startup.
- Use a dedicated keeper key with only gas money. Keep the owner key offline.
- Verify every address on-chain and complete the [go-live checklist](docs/RUNBOOK.md#5-go-live-checklist) before the first broadcast.

## Contract tests

```bash
npm run contracts:test
```

The suite covers profitable Aave, Morpho, and Balancer routes, Uniswap V2 and Aerodrome routing, unprofitable plans, non-keeper calls, pause, unlisted routers, zero `minAmountOut`, expired deadlines, forged Aave/Morpho/Balancer callbacks, Aerodrome factory validation, and sweep authorization.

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
export KEEPER=0x...
export OWNER=0x...

forge script script/Deploy.s.sol:Deploy --rpc-url base --broadcast --verify
```

Verify every address first:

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
| `npm run build` | Build bot (tsup) and web (next build) |
| `npm run typecheck` | TypeScript checks for both packages |
| `npm test` | Bot unit tests (Vitest) |
| `npm run contracts:test` | Foundry tests |
| `npm run contracts:build` | `forge build` |
| `npm run verify:addresses` | Check Base addresses for bytecode |
| `npm run verify:quotes` | Compare local V3 quotes with canonical QuoterV2 |
| `npm run ai:train` | Train the scorer from paper-mode JSONL data (Python deps required) |

## Optional AI opportunity scorer

The bot can log decision-time features, re-quote a sample on the next scan for persistence labels, and score candidates with an offline-trained logistic-regression or gradient-boosted tree model. Inference is deterministic, local, and pure TypeScript; there is **no LLM or Python service in the transaction path**.

```bash
# 1. Collect real paper-mode data
BOT_MODE=paper
AI_SCORER_MODE=off
AI_FEATURE_LOG=true

# 2. Train after collecting enough labeled outcomes
python -m pip install -r ai/requirements.txt
npm run ai:train

# 3. Evaluate without changing execution
AI_SCORER_MODE=shadow
AI_MODEL_PATH=./models/scorer-v1.json
```

The baseline is logistic regression. For nonlinear route/regime interactions, train the tree ensemble on the same data and compare its held-out metrics before switching `AI_MODEL_PATH`:

```bash
python ai/train_scorer.py \
  --features runtime/ai/features-paper.jsonl \
  --labels runtime/ai/labels-paper.jsonl \
  --algo gbdt \
  --out models/scorer-gbdt.json
```

Only after held-out validation and a shadow run should you consider `AI_SCORER_MODE=enforce`. Even then the model can only reject or rank candidates: the deterministic planner, cooldown, risk manager, slippage limits, and on-chain `minProfit` gate remain authoritative. See [ai/README.md](ai/README.md) for the complete workflow and data-quality rules.

## Modes

| Mode | Reads chain | Quotes | Simulates | Broadcasts | Requires key |
| --- | --- | --- | --- | --- | --- |
| `paper` | yes | yes | yes | no | no (uses keeper address) |
| `live` | yes | yes | yes | yes | yes + `CONFIRM_LIVE=YES` |

## API

The bot exposes a small local API. The dashboard proxies `GET /api/dashboard` server-side so the browser never needs direct access to the bot.

| Route | Method | Auth | Description |
| --- | --- | --- | --- |
| `/api/health` | GET | none | Liveness |
| `/api/dashboard` | GET | none | Status, stats, opportunities, trades, PnL series |
| `/api/status` | GET | none | Bot status only |
| `/api/opportunities` | GET | none | Recent opportunities |
| `/api/trades` | GET | none | Recent trades |
| `/api/control/pause` | POST | localhost or `X-Admin-Token` | Pause execution |
| `/api/control/resume` | POST | localhost or `X-Admin-Token` | Resume execution |

## Repository layout

```
.
├── contracts/
│   ├── src/FlashArbExecutor.sol
│   ├── src/interfaces/          # Aave, Morpho, Balancer, Uniswap, Aerodrome
│   ├── test/FlashArbExecutor.t.sol
│   └── script/Deploy.s.sol
├── bot/
│   ├── src/config.ts            # zod-free, explicit env validation
│   ├── src/chain/               # viem clients, block source, discovery, tick windows
│   ├── src/core/                # AMM math, quoter, detector, planner
│   ├── src/ai/                  # feature logging, persistence labels, local scorer
│   ├── src/execution/           # simulate + live execution
│   ├── src/state/               # JSON/Postgres store, Redis cache + scan lock, risk manager
│   ├── src/api/                 # Fastify dashboard API
│   └── test/                    # Vitest unit tests
├── web/
│   └── src/app/                 # Next.js App Router dashboard
├── shared/                      # types, addresses, ABIs, formatting
├── ai/                          # offline scikit-learn trainer + data guide
├── models/                      # trained model artifacts (gitignored)
├── infra/                       # Dockerfiles + compose
└── docs/                        # architecture, security, runbook
```

## What is intentionally not included

- **Uniswap V3, SushiSwap V2, and Aerodrome V2 detection.** Discovery, quoting, detection, and planning cover Uniswap V3 fee tiers, Sushi V2 pairs, and Aerodrome V2 volatile/stable pools in a single scan loop.
- **No sandwiching, frontrunning, or victim-oriented MEV.** The strategy is two-venue arbitrage on public pools.
- **Postgres/Redis are optional.** JSON is the zero-dependency default; the database schema is created automatically and stores the same recent-history window the dashboard shows.
- **No in-process EVM.** Local V3 quoting is a narrow port of the v3-core swap path, not a general EVM. Swaps outside the loaded tick window use QuoterV2.
- **No automatic deployment from the dashboard.** The dashboard is read-only. Control is via the local API or a Telegram notification channel.

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Security model](docs/SECURITY.md)
- [Runbook](docs/RUNBOOK.md)
- [AI scorer training](ai/README.md)

## License

MIT. See [`LICENSE`](LICENSE).
