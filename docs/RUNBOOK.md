# Runbook

## 0. Install

```bash
npm install
npm run contracts:install
cp .env.example .env
```

PowerShell: `Copy-Item .env.example .env`.

Install Foundry if needed:

```powershell
# Windows
irm https://foundry.paradigm.xyz | iex
foundryup
```

Then confirm:

```bash
forge --version
anvil --version
```

## 1. Verify addresses

```bash
npm run verify:addresses
```

Expected: every entry prints `OK` with a bytecode size. If any address has no code, stop and fix `shared/src/addresses.ts`.

This only proves bytecode exists. Cross-check at least:

- Aave V3 Base pool: <https://aave.com/docs/resources/addresses>
- Morpho Blue deployments: <https://docs.morpho.org/>
- Balancer V2 Vault: <https://docs.balancer.fi/reference/contracts/deployment-addresses/>
- Uniswap V3 Base deployments: <https://docs.uniswap.org/contracts/v3/reference/deployments>
- Aerodrome docs: <https://docs.aerodrome.finance/>

## 2. Live mode (default)

```bash
# .env
BOT_MODE=live
CONFIRM_LIVE=YES
RPC_URL=https://mainnet.base.org
EXECUTOR_ADDRESS=0x...
BOT_PRIVATE_KEY=0x...        # dedicated keeper key, gas money only
WS_URL=                      # optional WebSocket RPC; empty means timed polling
PAIRS=weth-usdc              # or weth-usdc,cbbtc-usdc,aero-usdc
```

```bash
npm run dev
```

Open <http://localhost:3000>. The bot discovers real pools, quotes against live state, simulates the exact `execute` call, and broadcasts only when every gate passes. There is no synthetic data path: without an RPC and a deployed executor the bot refuses to start. Complete the [go-live checklist](#5-go-live-checklist) before arming a funded keeper key.

## 3. Paper mode

```bash
# .env
BOT_MODE=paper
RPC_URL=https://mainnet.base.org
EXECUTOR_ADDRESS=0x...        # optional until you want simulations
WS_URL=                       # optional WebSocket RPC; empty means timed polling
PAIRS=weth-usdc               # or weth-usdc,cbbtc-usdc,aero-usdc
```

If `EXECUTOR_ADDRESS` is empty, the bot detects and records opportunities but marks execution as skipped. With a deployed executor, it simulates the exact call. Confirm:

- The dashboard shows real pool count for every configured pair and fee tier.
- `lastBlock` advances (via WebSocket when `WS_URL` is set, otherwise polling).
- Opportunities appear only when the quoted round trip beats fees + slippage + `MIN_PROFIT_USD`.
- Trades appear as `simulated`/`reverted`, never `confirmed`.

Let it run for at least a few hours across different market conditions before considering live mode. Pay attention to how often simulations revert; a high revert rate means the detector is too optimistic for your latency.

### Verify local quotes before trusting paper results

```bash
BOT_MODE=paper PAIRS=weth-usdc,cbbtc-usdc,aero-usdc npm run verify:quotes
```

This compares the local tick-window math with canonical QuoterV2 at the same block. Expected: `0 mismatch(es)`; larger swaps may be `skipped` when they leave the local window and fall back to QuoterV2. Any mismatch is a correctness bug — do not proceed to live mode.

## 3a. Optional: collect data and enable the AI scorer

Start with scoring disabled while collecting a dataset:

```bash
# .env
AI_SCORER_MODE=off
AI_FEATURE_LOG=true
AI_MAX_CANDIDATES=10
AI_PERSISTENCE_SAMPLE=3
```

The bot appends `runtime/ai/features-paper.jsonl` and `runtime/ai/labels-paper.jsonl`. Persistence labels re-quote a rotating candidate sample at the same size on the next scan. Keep the files when stopping the bot; they are append-only and mode-scoped.

Train offline after collecting enough labels (the default minimum is 120, but more is strongly preferable):

```bash
python -m venv ai/.venv
ai/.venv/Scripts/python -m pip install -r ai/requirements.txt   # Windows
python ai/train_scorer.py \
  --features runtime/ai/features-paper.jsonl \
  --labels runtime/ai/labels-paper.jsonl \
  --out models/scorer-v1.json
```

Review `models/scorer-v1.metrics.json`. If the held-out policy does not beat the baseline, stop here and keep the current deterministic rule.

For nonlinear interactions, train the tree ensemble on the same files and compare the held-out metrics before choosing `AI_MODEL_PATH`:

```bash
python ai/train_scorer.py \
  --features runtime/ai/features-paper.jsonl \
  --labels runtime/ai/labels-paper.jsonl \
  --algo gbdt \
  --out models/scorer-gbdt.json
```

Next run in shadow mode. Scores appear in the dashboard, but selection is unchanged:

```bash
AI_SCORER_MODE=shadow
AI_MODEL_PATH=./models/scorer-v1.json   # or ./models/scorer-gbdt.json
AI_MIN_PROBABILITY=0.55       # use the trainer's suggested threshold
AI_MIN_EXPECTED_NET_USD=0.25
```

Only after an out-of-sample shadow run should you consider `AI_SCORER_MODE=enforce`. The model can still only reject/rank candidates; it cannot relax any execution or risk gate. See [../ai/README.md](../ai/README.md) for targets and data-quality rules.

## 4. Deploy the executor

```bash
cd contracts
export BASE_RPC_URL=https://mainnet.base.org
export PRIVATE_KEY=0x...                 # deployer, not necessarily owner
export AAVE_POOL=0xA238Dd80C259a72e81d7e4664a9801593F98d1c5
export MORPHO=0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb
export BALANCER_VAULT=0xBA12222222228d8Ba445958a75a0704d566BF2C8
export UNISWAP_V3_ROUTER=0x2626664c2603336E57B271c5C0b26F421741e481
export SUSHI_V2_ROUTER=0x6BDED42c6DA8FBf0d2bA55B2fa120C5e0c8D7891
export AERODROME_ROUTER=0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43
export OWNER=0x...                       # multisig recommended
export KEEPER=0x...                      # hot key address

forge script script/Deploy.s.sol:Deploy --rpc-url base --broadcast --verify
```

Record the deployed address. Set `EXECUTOR_ADDRESS` in `.env` and `NEXT_PUBLIC_EXECUTOR_ADDRESS` if you want to show it in the UI later.

### Fork test before broadcasting

```bash
# terminal 1
anvil --fork-url https://mainnet.base.org --chain-id 8453

# terminal 2
export BASE_RPC_URL=http://127.0.0.1:8545
forge script script/Deploy.s.sol:Deploy --rpc-url base
```

Then simulate a plan against the fork with the bot in paper mode pointed at `http://127.0.0.1:8545`.

## 5. Go-live checklist

Only after a clean paper run:

- [ ] `.env` has `BOT_MODE=live`, `CONFIRM_LIVE=YES`, `EXECUTOR_ADDRESS`, `BOT_PRIVATE_KEY`.
- [ ] Keeper address in the bot matches the contract's `keeper()`.
- [ ] `AAVE_POOL`, `MORPHO`, and `BALANCER_VAULT` match the deployed executor's immutables.
- [ ] Keeper has enough ETH for several hundred transactions; set an alert at a low balance.
- [ ] Owner key is not on the bot host.
- [ ] `MAX_LOAN_USD` is conservative (start at $500–$2,000, not $25k).
- [ ] `MIN_PROFIT_USD` covers gas with margin at your expected revert rate.
- [ ] `DAILY_LOSS_LIMIT_USD` is a number you are willing to lose in one day.
- [ ] `SLIPPAGE_BPS` is realistic for the pools; too tight reverts, too loose gives away edge.
- [ ] Telegram notifications are configured and tested.
- [ ] You can pause both the bot and the contract within seconds.
- [ ] You have watched the dashboard for at least one full session.

Start the bot:

```bash
npm run dev:bot
```

Watch the first transactions on Basescan. Confirm `ArbExecuted` and `ProfitSwept` events and that the keeper balance only decreases by gas.

## 6. Pause and resume

Bot only:

```bash
curl -X POST http://127.0.0.1:8787/api/control/pause \
  -H "X-Admin-Token: $ADMIN_TOKEN"

curl -X POST http://127.0.0.1:8787/api/control/resume \
  -H "X-Admin-Token: $ADMIN_TOKEN"
```

If `ADMIN_TOKEN` is empty, the API only accepts loopback requests.

Contract:

```bash
cast send $EXECUTOR_ADDRESS "setPaused(bool)" true \
  --rpc-url $RPC_URL --private-key $OWNER_PRIVATE_KEY
```

`setPaused` is owner-only. Prefer a multisig transaction in production.

## 7. Rotate the keeper

```bash
cast send $EXECUTOR_ADDRESS "setKeeper(address)" $NEW_KEEPER \
  --rpc-url $RPC_URL --private-key $OWNER_PRIVATE_KEY
```

Then update `BOT_PRIVATE_KEY` on the bot host and restart. The old keeper immediately loses execution rights but can never withdraw funds anyway.

## 8. Withdraw stranded tokens

If a token ends up in the executor (failed experiment, airdrop, accidental transfer), the owner can sweep it when no flash loan is active:

```bash
cast send $EXECUTOR_ADDRESS "sweep(address,address,uint256)" \
  $TOKEN $TREASURY $AMOUNT \
  --rpc-url $RPC_URL --private-key $OWNER_PRIVATE_KEY
```

## 9. Docker

```bash
cd infra
docker compose --env-file ../.env up --build
```

The compose stack starts:

| Service | Purpose | Persistence |
| --- | --- | --- |
| `bot` | Bot API + scanner | `bot-runtime` volume (JSON fallback) |
| `web` | Dashboard | none |
| `postgres` | Opportunities, trades, totals | `pg-data` volume |
| `redis` | Shared dashboard snapshot + scan lock | `redis-data` volume (AOF) |

The bot service receives `DATABASE_URL=postgres://fla:fla@postgres:5432/fla` and `REDIS_URL=redis://redis:6379`. Postgres and Redis are not published on the host; only the bot and web ports bind to loopback.

- Bot API: <http://127.0.0.1:8787>
- Dashboard: <http://127.0.0.1:3000>

For anything beyond local development, change `POSTGRES_PASSWORD` in the compose file and the matching `DATABASE_URL`, and put Redis behind the private network.

Back up and inspect history:

```bash
docker compose exec postgres pg_dump -U fla fla > fla-backup.sql
docker compose exec postgres psql -U fla -d fla -c "select mode, total_opportunities, total_trades from fla_store_meta;"
docker compose exec redis redis-cli keys 'fla:*'
```

To fall back to JSON, remove `DATABASE_URL`/`REDIS_URL` from the bot environment and restart. The compose volumes keep the database data for the next start.

The compose file binds ports to loopback. If you expose the dashboard, put it behind a reverse proxy with TLS and auth. Do not expose the bot API without `ADMIN_TOKEN`.

## 10. Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `RPC_URL is required` | `BOT_MODE` is paper/live with no RPC | Set `RPC_URL` |
| `RPC chain X does not match` | Wrong RPC | Use a Base RPC or set `CHAIN_ID` |
| `No Uniswap V3 pools discovered` | Wrong token addresses, fee tiers, or RPC | Verify addresses; check `PAIRS`; try `UNIV3_FEE_TIERS=100,500,3000,10000` |
| `verify:quotes` shows a mismatch | Local tick math or window state is wrong | Do not run live; re-check `tickSpacing` and the loaded bitmap window, then rerun |
| WebSocket stops emitting blocks | Public WS endpoint dropped or throttled | The bot falls back to polling automatically; check logs for `block mode` |
| Dashboard shows disconnected | Bot not running or wrong `BOT_API_URL` | Start bot; check `http://127.0.0.1:8787/api/health` |
| Simulations always revert | Detector too optimistic / stale quotes / missing approval | Lower `MAX_LOAN_USD`, increase `SLIPPAGE_BPS`, inspect the revert reason in logs |
| Hydration warning about `data-gr-*` on `<body>` | Grammarly/browser extension rewrites the DOM before React hydrates | Harmless; outer elements use `suppressHydrationWarning`. Disable the extension or ignore |
| `NotKeeper` on execute | Bot key does not match contract keeper | Rotate keeper or fix `BOT_PRIVATE_KEY` |
| `NotProfitable` | On-chain gate not met after slippage/gas | Planner or detector bug; do not loosen blindly |
| `ContractPaused` | Owner paused the contract | Investigate, then `setPaused(false)` |
| Telemetry silent | Telegram token/chat wrong or rate-limited | Check bot logs; test `sendMessage` manually |
| AI dashboard column is `—` | No model loaded or scoring disabled | Set `AI_MODEL_PATH` and configure the scorer; check Runtime → AI scorer |
| `AI scorer failed to load` | Missing/malformed model JSON | Retrain or fix `AI_MODEL_PATH`; enforce mode intentionally refuses to start |
| GBDT model fails to load | Wrong `kind`, malformed node indexes, or a tree cycle | Retrain with `--algo gbdt`; do not hand-edit tree nodes |
| Trainer says too few rows | Not enough resolved persistence/simulation labels | Run paper longer with `AI_FEATURE_LOG=true`; do not fabricate negatives |
| Python `Application Control policy` DLL error | Managed Windows host blocks SciPy native libraries | Use WSL/Linux/Docker or an approved Python environment |
| `Postgres connect failed` at startup | Wrong `DATABASE_URL` or database not ready | Check `docker compose ps`; wait for the healthcheck; verify credentials |
| `Scan lock failed; skipping scan` | Redis configured but unreachable | Restore Redis or unset `REDIS_URL`; the bot deliberately fails closed |
| Dashboard data resets when switching storage | `DATABASE_URL` toggled on/off | JSON and Postgres histories are separate; export/import intentionally |
| Docker build fails on `npm ci` | Lockfile out of date | Run `npm install` and commit `package-lock.json` |

## 11. Logs and evidence

- Bot logs are JSON in production (`NODE_ENV=production`) and pretty-printed locally.
- Set `LOG_LEVEL=debug` for quote-level detail; expect noise.
- `runtime/store-<mode>.json` is a debounced snapshot of recent opportunities and trades when `DATABASE_URL` is unset.
- With Postgres configured, history lives in `fla_opportunities`, `fla_trades`, and `fla_store_meta`; take a `pg_dump` before maintenance.
- `runtime/ai/features-<mode>.jsonl` and `labels-<mode>.jsonl` are the AI training dataset; preserve both together.
- Basescan is the source of truth for confirmed transactions.

Preserve `runtime/store-<mode>.json` (or a Postgres dump) and the console log before restarting after an incident.
