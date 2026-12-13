# Flash Loan Arbitrage — Base

A Base-first flash-loan arbitrage monorepo: a Foundry executor contract, a TypeScript bot, and a Next.js read-only dashboard.

> **This is research software, not a money printer.** Flash-loan arbitrage is competitive, latency-sensitive, and can lose money on gas, slippage, and adverse selection. Nothing here is audited. Run it in `demo` or `paper` mode until you have read every line and verified every address on-chain. See [docs/SECURITY.md](docs/SECURITY.md).

## Verification snapshot (2026-12-13)

| Check | Result |
| --- | --- |
| `forge test` | 17 passing |
| `npm test` | 37 passing |
| `npm run typecheck` | clean |
| `npm run build` | clean (bot + web) |
| Base address bytecode | 10/10 verified at block 69,616,737 |
| Deploy script | exercised on local Anvil |
| `npm audit` | 0 critical; advisories confined to optional wallet UI deps and build-time CSS tooling — see [SECURITY.md](docs/SECURITY.md#dependency-audit) |

Re-run these after any change. The snapshot is evidence, not a guarantee.

## What is in the box

| Package | Stack | Purpose |
| --- | --- | --- |
| `contracts/` | Solidity 0.8.28, Foundry, OpenZeppelin 5 | Atomic executor for Aave V3 and Morpho flash loans, with typed Uniswap V3 / V2 / Aerodrome swaps |
| `bot/` | TypeScript, viem, Fastify, pino, Vitest | Pool discovery, quoting, opportunity detection, planning, simulation/execution, risk control, dashboard API |
| `web/` | Next.js 15, React 19, wagmi v2, RainbowKit | Read-only dashboard: PnL, opportunities, trades, runtime status, wallet connect |
| `shared/` | TypeScript | Domain types, Base addresses, ABIs, fee constants, formatting |
| `ai/` | Python, scikit-learn | Offline trainer for the optional opportunity-persistence scorer |
| `infra/` | Docker | Container builds and a compose stack for bot + web |

## Why this shape

- **TypeScript-first bot.** viem gives typed contracts, multicall batching, and a small operational surface. A Rust hot path can be added later without changing the contract interface.
- **On-chain profit gate.** The executor only accepts a plan if the post-swap balance covers the pre-loan balance, the flash-loan repayment, and `minProfit`. Every swap also carries a non-zero `minAmountOut`.
- **No custody.** The keeper can execute pre-validated plans but cannot withdraw. Profit is auto-swept to `profitRecipient`. The owner can pause, rotate the keeper, and manage the router allowlist.
- **Paper first.** `demo` needs no RPC. `paper` reads real Base state and simulates the exact `execute` call via `eth_call`. `live` requires `CONFIRM_LIVE=YES` and a funded key.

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
                                  │ QuoterV2      │                     │ + Aave / Morpho  │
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

### Run the demo (no RPC, synthetic opportunities)

```bash
npm run dev:bot     # terminal 1 — http://127.0.0.1:8787
npm run dev         # terminal 2 — http://localhost:3000
```

`BOT_MODE=demo` generates synthetic opportunities and trades so the dashboard is populated immediately. It never touches the chain.

### Run in paper mode (real chain data, no broadcasts)

```bash
# .env
BOT_MODE=paper
RPC_URL=https://mainnet.base.org
EXECUTOR_ADDRESS=0x...   # a deployed executor, or leave empty to only detect
```

Paper mode discovers pools, quotes through the real QuoterV2, builds the exact calldata, and runs `simulateContract`. A reverted simulation is recorded as a reverted trade, never broadcast.

### Run live (read this first)

`BOT_MODE=live` also requires:

```bash
CONFIRM_LIVE=YES
EXECUTOR_ADDRESS=0x...
BOT_PRIVATE_KEY=0x...    # keeper key, not the owner key
RPC_URL=...
```

Then follow the [go-live checklist](docs/RUNBOOK.md#go-live-checklist). Use a dedicated keeper key with only gas money. Keep the owner key offline.

## Contract tests

```bash
npm run contracts:test
```

The suite covers profitable Aave and Morpho routes, Uniswap V2 and Aerodrome routing, unprofitable plans, non-keeper calls, pause, unlisted routers, zero `minAmountOut`, expired deadlines, forged Aave/Morpho callbacks, Aerodrome factory validation, and sweep authorization.

## Deploying the executor

```bash
cd contracts
export BASE_RPC_URL=...
export PRIVATE_KEY=...
export AAVE_POOL=0xA238Dd80C259a72e81d7e4664a9801593F98d1c5
export MORPHO=0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb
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
| `npm run dev` | Next.js dashboard |
| `npm run dev:bot` | Bot in watch mode |
| `npm run build` | Build bot (tsup) and web (next build) |
| `npm run typecheck` | TypeScript checks for both packages |
| `npm test` | Bot unit tests (Vitest) |
| `npm run contracts:test` | Foundry tests |
| `npm run contracts:build` | `forge build` |
| `npm run verify:addresses` | Check Base addresses for bytecode |
| `npm run ai:train` | Train the scorer from paper-mode JSONL data (Python deps required) |

## Optional AI opportunity scorer

The bot can log decision-time features, re-quote a sample on the next scan for persistence labels, and score candidates with an offline-trained logistic-regression model. Inference is deterministic, local, and pure TypeScript; there is **no LLM or Python service in the transaction path**.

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

Only after held-out validation and a shadow run should you consider `AI_SCORER_MODE=enforce`. Even then the model can only reject or rank candidates: the deterministic planner, cooldown, risk manager, slippage limits, and on-chain `minProfit` gate remain authoritative. See [ai/README.md](ai/README.md) for the complete workflow and data-quality rules.

## Modes

| Mode | Reads chain | Quotes | Simulates | Broadcasts | Requires key |
| --- | --- | --- | --- | --- | --- |
| `demo` | no | synthetic | no | no | no |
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
│   ├── src/interfaces/          # Aave, Morpho, Uniswap, Aerodrome
│   ├── test/FlashArbExecutor.t.sol
│   └── script/Deploy.s.sol
├── bot/
│   ├── src/config.ts            # zod-free, explicit env validation
│   ├── src/chain/               # viem clients + pool discovery
│   ├── src/core/                # AMM math, quoter, detector, planner
│   ├── src/ai/                  # feature logging, persistence labels, local scorer
│   ├── src/execution/           # simulate + live execution
│   ├── src/state/               # JSON store, risk manager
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

- **No Balancer flash loans yet.** The V2/V3 interface differences and version ambiguity are not worth the MVP risk. Aave covers most assets; Morpho is fee-free for supported markets.
- **Uniswap V3 detection only (MVP).** Discovery and quoting cover Uniswap V3 fee tiers. The executor already supports Sushi V2 and Aerodrome swap kinds, but wiring those venues into detection is the next step.
- **No sandwiching, frontrunning, or victim-oriented MEV.** The strategy is two-venue arbitrage on public pools.
- **No Postgres/Redis.** The MVP persists to a mode-scoped JSON file, `runtime/store-<mode>.json`. The store interface is intentionally small so it can be swapped later.
- **No local tick math or in-process EVM.** V3 quotes go through QuoterV2. This is slower and more RPC-heavy than a production searcher; it is correct and easy to audit.
- **No automatic deployment from the dashboard.** The dashboard is read-only. Control is via the local API or a Telegram notification channel.

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Security model](docs/SECURITY.md)
- [Runbook](docs/RUNBOOK.md)
- [AI scorer training](ai/README.md)

## License

MIT. See [`LICENSE`](LICENSE).
