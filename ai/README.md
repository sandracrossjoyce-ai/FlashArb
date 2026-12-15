# Offline AI scorer training

This directory contains the **offline** training side of the opportunity scorer. The bot itself never imports Python, calls an LLM, or loads a native ML runtime. It supports two exported model families and evaluates both with pure TypeScript (`bot/src/ai/model.ts`): L2 logistic regression (schema v1) and gradient-boosted trees (schema v2).

The model is advisory infrastructure, not a profit guarantee. It learns from your own observed routes and market conditions; a different RPC, executor, latency profile, or market regime can invalidate it.

## Model families

| `--algo` | Export | When to use |
| --- | --- | --- |
| `logreg` (default) | Schema v1 coefficients | Baseline: small datasets, interpretable weights, fastest to validate |
| `gbdt` | Schema v2 tree ensemble | Nonlinear route/regime interactions after the baseline has enough labeled rows |

Both families use the same design matrix (median fill + standardization for numerics, one-hot categories with rare-value grouping), chronological splits, balanced class weights, and optional Platt calibration. GBDT is not automatically better: train it on the same data, compare the held-out metrics and policy, and keep it in shadow mode until it beats the deterministic rule.

## 1. Collect data

Run the bot in paper mode against real Base state:

```bash
# .env
BOT_MODE=paper
RPC_URL=https://mainnet.base.org
AI_SCORER_MODE=off          # no model is needed to collect data
AI_FEATURE_LOG=true
AI_MAX_CANDIDATES=10
AI_PERSISTENCE_SAMPLE=3
```

The bot writes append-only, mode-scoped files:

| File | Contents |
| --- | --- |
| `runtime/ai/features-paper.jsonl` | One decision-time feature snapshot per candidate |
| `runtime/ai/labels-paper.jsonl` | Policy, persistence, simulation, and execution outcome records |

A persistence label re-quotes the same route and loan size on the next scan. `persisted=true` means the edge still clears `MIN_PROFIT_USD + GAS_COST_USD`. Failed re-quotes produce an error label, **not** a negative training example.

Let this run across different conditions. Hundreds of labels are a prototype dataset, not evidence of a durable edge. Thousands are preferable.

## 2. Install the training environment

Python 3.10+ is required. A repo-local virtual environment is recommended:

```bash
python -m venv ai/.venv
ai/.venv/Scripts/python -m pip install -r ai/requirements.txt       # Windows
# source ai/.venv/bin/activate && pip install -r ai/requirements.txt # Unix
```

Only `numpy` and `scikit-learn` are required (SciPy is pulled in transitively).

> **Windows Application Control note:** some managed Windows hosts block SciPy's native `.pyd` files with `ImportError: DLL load failed ... Application Control policy`. This is a host policy issue, not a trainer error. Use WSL, Linux, Docker, or an approved Python environment rather than disabling the policy.

## 3. Train and validate

```bash
python ai/train_scorer.py \
  --features runtime/ai/features-paper.jsonl \
  --labels runtime/ai/labels-paper.jsonl \
  --out models/scorer-v1.json
```

Or, with your default `python` environment configured:

```bash
npm run ai:train          # logistic baseline
```

Train the nonlinear model on the same data:

```bash
python ai/train_scorer.py \
  --features runtime/ai/features-paper.jsonl \
  --labels runtime/ai/labels-paper.jsonl \
  --algo gbdt \
  --trees 200 \
  --max-depth 3 \
  --learning-rate 0.05 \
  --out models/scorer-gbdt.json
```

Outputs:

- `models/scorer-v1.json` — logistic coefficients, preprocessing statistics, category weights, and a suggested threshold.
- `models/scorer-gbdt.json` — flattened tree nodes, base score, learning rate, preprocessing metadata, and an optional Platt calibration transform.
- `models/*.metrics.json` — row counts, held-out classification metrics, and a policy comparison against the current highest-quoted-profit rule.

The trainer:

1. Joins features to labels by `opportunityId`; unresolved opportunities are excluded.
2. Sorts by decision time and uses chronological train/calibration/validation splits.
3. Fills missing numeric values with training medians and standardizes using training statistics.
4. One-hot encodes route/provider categories, grouping rare categories into `other`.
5. Fits the selected family with balanced class weights: L2 logistic regression, or gradient-boosted trees.
6. Fits Platt scaling on the chronological calibration slice. For logistic, it folds into the coefficients; for GBDT, it is exported alongside the trees.
7. Selects a probability threshold on calibration data, then reports performance on untouched validation data.

**Do not use a random train/test split.** Nearby arbitrage observations are correlated; random splitting leaks the future and flatters the model.

### Targets

| `--target` | Label used | When to use |
| --- | --- | --- |
| `persisted` (default) | Edge survives the next-scan re-quote | First model; available without an executor |
| `sim` | Pre-broadcast executor simulation succeeds | After deploying an executor and collecting paper simulations |
| `landed` | Confirmed live trade with positive realized net USD | Only after sufficient live history |

For the first two targets, the policy comparison treats the label as a success proxy. It is not a full execution backtest: it does not model private relays, inclusion delay, competitor behavior, or actual fill prices. Live `realizedNetUsd` is the only final PnL measure.

## 4. Run in shadow mode

```bash
# .env
AI_SCORER_MODE=shadow
AI_MODEL_PATH=./models/scorer-v1.json   # or ./models/scorer-gbdt.json
AI_MIN_PROBABILITY=0.55        # start with the trainer's suggested threshold
AI_MIN_EXPECTED_NET_USD=0.25
```

Shadow mode scores and logs candidates but keeps the existing deterministic selection rule. Compare its hypothetical decisions with realized outcomes before changing execution.

The dashboard shows probability and take/skip per opportunity, plus the loaded model version in Runtime.

## 5. Enforce only after out-of-sample evidence

```bash
AI_SCORER_MODE=enforce
AI_MODEL_PATH=./models/scorer-v1.json
```

Enforce mode may reject the current best candidate and fall through to the next acceptable one. It cannot:

- increase loan size or relax slippage;
- change routers, tokens, or providers;
- bypass cooldown, risk pause, planner profit gates, or the executor's on-chain `minProfit`;
- sign transactions or access a private key;
- call a network service or an LLM.

A missing or invalid model disables shadow scoring. In enforce mode it fails startup instead of silently changing policy.

## Data-quality rules

- Features are captured before execution. Later blocks and eventual outcomes belong only in labels.
- Rolling route statistics are read before the current outcome is recorded.
- Paper and live runs write separate mode-scoped files. Every row comes from a real chain scan; there is no synthetic data path.
- Only a bounded, rotating sample is persistence-labelled. This is cheaper than re-quoting every route, but it is still a sample; document sampling when comparing runs.
- Candidates below the detector's deterministic profit gate are not currently logged. The first model therefore learns **which above-gate candidates persist**, not whether every sub-gate quote should be traded.
- Model artifacts are gitignored. Record the dataset range, config, code revision, and metrics alongside any model you deploy.

## Useful options

```text
--min-rows 120             Minimum labeled examples (default)
--min-category-count 20    Frequency required for a dedicated category weight
--min-expected-net 0.25    EV floor used by threshold search and policy comparison
--C 1.0                    Inverse L2 regularization strength (logreg)
--algo logreg|gbdt          Model family; logreg exports schema v1, gbdt schema v2
--trees 200                GBDT boosting rounds
--max-depth 3              GBDT maximum tree depth
--learning-rate 0.05       GBDT shrinkage
--min-samples-leaf 20      GBDT minimum samples per leaf
--subsample 1.0            GBDT row sampling fraction
--no-calibrate             Skip Platt scaling and use an 80/20 chronological split
--metrics-out PATH         Override the metrics JSON destination
```

If the held-out model policy does not beat the baseline, the script prints a warning. Keep the model in shadow mode or collect better data; do not enforce it because a training metric looked attractive.
