#!/usr/bin/env python3
"""Train the arbitrage opportunity scorer.

Reads the bot's append-only JSONL files, joins features to outcome labels, uses
chronological train/calibration/validation splits, fits either L2 logistic
regression (schema v1) or a gradient-boosted tree ensemble (schema v2), and
exports the plain-JSON model consumed by bot/src/ai/model.ts.

Example:
    python ai/train_scorer.py \
      --features runtime/ai/features-paper.jsonl \
      --labels runtime/ai/labels-paper.jsonl \
      --out models/scorer-v1.json

    python ai/train_scorer.py \
      --features runtime/ai/features-paper.jsonl \
      --labels runtime/ai/labels-paper.jsonl \
      --algo gbdt \
      --out models/scorer-gbdt.json

No exchange keys, RPC credentials, or live bot access are needed.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

try:
    import numpy as np
    from sklearn.ensemble import GradientBoostingClassifier
    from sklearn.linear_model import LogisticRegression
    from sklearn.metrics import brier_score_loss, log_loss, roc_auc_score
    from sklearn.utils.class_weight import compute_sample_weight
except ImportError as exc:  # pragma: no cover - environment dependent
    raise SystemExit(
        "Could not import the training dependencies. Install them with "
        "`python -m pip install -r ai/requirements.txt`. If they are already installed, "
        "check the original error below: managed Windows Application Control policies can "
        f"block SciPy native DLLs (use WSL/Linux/Docker instead).\nOriginal error: {exc}"
    ) from exc


NUMERIC_FEATURES = [
    "netProfitBps",
    "spreadBps",
    "minProfitBps",
    "gasCostBps",
    "loanAmountUsd",
    "quoteAgeMs",
    "quoteAgeBlocks",
    "baseFeeGwei",
    "buyShortfallBps",
    "sellShortfallBps",
    "edgeOverExecutionBps",
    "buyLiquidityLog",
    "sellLiquidityLog",
    "buyTick",
    "sellTick",
    "wethMomentumBps5m",
    "wethVolatilityBps5m",
    "spreadMeanBps",
    "spreadStdDevBps",
    "routeAttempts24h",
    "routeRevertRate24h",
    "routeRealizedNetUsdMean",
    "secondsSinceLastTrade",
    "blocksSinceLastTrade",
    "hourSin",
    "hourCos",
    "dowSin",
    "dowCos",
]

CATEGORICAL_FEATURES = ["pair", "provider", "buyFeeBps", "sellFeeBps", "sameFeeTier"]
OTHER = "__other__"


def load_jsonl(path: Path) -> list[dict[str, Any]]:
    if not path.exists():
        raise SystemExit(f"File not found: {path}")
    rows: list[dict[str, Any]] = []
    with path.open("r", encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, start=1):
            line = line.strip()
            if not line:
                continue
            try:
                value = json.loads(line)
            except json.JSONDecodeError as exc:
                raise SystemExit(f"Invalid JSON at {path}:{line_number}: {exc}") from exc
            if isinstance(value, dict):
                rows.append(value)
    return rows


def finite_number(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return number if math.isfinite(number) else None


def log1p_raw(value: Any) -> float | None:
    number = finite_number(value)
    if number is None or number < 0:
        return None
    result = math.log1p(number)
    return result if math.isfinite(result) else None


def js_number_string(value: Any) -> str:
    number = finite_number(value)
    if number is None:
        return "unknown"
    if number.is_integer():
        return str(int(number))
    return format(number, ".15g")


def flatten(features: dict[str, Any]) -> dict[str, float | None]:
    buy = features.get("buy") if isinstance(features.get("buy"), dict) else {}
    sell = features.get("sell") if isinstance(features.get("sell"), dict) else {}
    return {
        "netProfitBps": finite_number(features.get("netProfitBps")),
        "spreadBps": finite_number(features.get("spreadBps")),
        "minProfitBps": finite_number(features.get("minProfitBps")),
        "gasCostBps": finite_number(features.get("gasCostBps")),
        "loanAmountUsd": finite_number(features.get("loanAmountUsd")),
        "quoteAgeMs": finite_number(features.get("quoteAgeMs")),
        "quoteAgeBlocks": finite_number(features.get("quoteAgeBlocks")),
        "baseFeeGwei": finite_number(features.get("baseFeeGwei")),
        "buyShortfallBps": finite_number(features.get("buyShortfallBps")),
        "sellShortfallBps": finite_number(features.get("sellShortfallBps")),
        "edgeOverExecutionBps": finite_number(features.get("edgeOverExecutionBps")),
        "buyLiquidityLog": log1p_raw(buy.get("liquidityRaw")),
        "sellLiquidityLog": log1p_raw(sell.get("liquidityRaw")),
        "buyTick": finite_number(buy.get("tick")),
        "sellTick": finite_number(sell.get("tick")),
        "wethMomentumBps5m": finite_number(features.get("wethMomentumBps5m")),
        "wethVolatilityBps5m": finite_number(features.get("wethVolatilityBps5m")),
        "spreadMeanBps": finite_number(features.get("spreadMeanBps")),
        "spreadStdDevBps": finite_number(features.get("spreadStdDevBps")),
        "routeAttempts24h": finite_number(features.get("routeAttempts24h")),
        "routeRevertRate24h": finite_number(features.get("routeRevertRate24h")),
        "routeRealizedNetUsdMean": finite_number(features.get("routeRealizedNetUsdMean")),
        "secondsSinceLastTrade": finite_number(features.get("secondsSinceLastTrade")),
        "blocksSinceLastTrade": finite_number(features.get("blocksSinceLastTrade")),
        "hourSin": finite_number(features.get("hourSin")),
        "hourCos": finite_number(features.get("hourCos")),
        "dowSin": finite_number(features.get("dowSin")),
        "dowCos": finite_number(features.get("dowCos")),
    }


def categoricals(features: dict[str, Any]) -> dict[str, str]:
    buy = features.get("buy") if isinstance(features.get("buy"), dict) else {}
    sell = features.get("sell") if isinstance(features.get("sell"), dict) else {}
    return {
        "pair": str(features.get("pair", "unknown")),
        "provider": str(features.get("provider", "unknown")),
        "buyFeeBps": js_number_string(buy.get("feeBps")),
        "sellFeeBps": js_number_string(sell.get("feeBps")),
        "sameFeeTier": "true" if features.get("sameFeeTier") is True else "false",
    }


def resolve_target(labels: list[dict[str, Any]], target: str) -> bool | None:
    """Latest applicable label wins; unresolved opportunities are not negatives."""
    resolved: bool | None = None
    for label in sorted(labels, key=lambda row: row.get("labelTs", 0)):
        if target == "persisted" and isinstance(label.get("persisted"), bool):
            resolved = bool(label["persisted"])
        elif target == "sim" and label.get("simulation") in ("ok", "revert"):
            resolved = label["simulation"] == "ok"
        elif target == "landed" and label.get("execution") in (
            "confirmed",
            "reverted",
            "not_landed",
        ):
            if label["execution"] == "confirmed":
                net = finite_number(label.get("realizedNetUsd"))
                gross = finite_number(label.get("realizedGrossProfitUsd"))
                resolved = (net if net is not None else gross if gross is not None else 0) > 0
            else:
                resolved = False
    return resolved


def join_dataset(
    feature_rows: Iterable[dict[str, Any]],
    label_rows: Iterable[dict[str, Any]],
    target: str,
) -> list[dict[str, Any]]:
    labels: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for label in label_rows:
        opportunity_id = label.get("opportunityId")
        if isinstance(opportunity_id, str):
            labels[opportunity_id].append(label)

    features_by_id: dict[str, dict[str, Any]] = {}
    for features in feature_rows:
        opportunity_id = features.get("opportunityId")
        if (
            isinstance(opportunity_id, str)
            and features.get("schemaVersion") == 1
            and features.get("mode") != "demo"
        ):
            features_by_id[opportunity_id] = features

    rows: list[dict[str, Any]] = []
    for opportunity_id, features in features_by_id.items():
        outcome = resolve_target(labels.get(opportunity_id, []), target)
        if outcome is None:
            continue
        rows.append({"features": features, "target": int(outcome)})

    rows.sort(key=lambda row: row["features"].get("createdAt", 0))
    return rows


def has_both_classes(rows: list[dict[str, Any]]) -> bool:
    return len({row["target"] for row in rows}) == 2


def chronological_split(
    rows: list[dict[str, Any]], calibrate: bool
) -> tuple[list[dict[str, Any]], list[dict[str, Any]] | None, list[dict[str, Any]]]:
    if calibrate:
        train_end = int(len(rows) * 0.65)
        calibration_end = int(len(rows) * 0.85)
        train = rows[:train_end]
        calibration = rows[train_end:calibration_end]
        validation = rows[calibration_end:]
        if (
            len(train) >= 20
            and len(calibration) >= 20
            and len(validation) >= 20
            and has_both_classes(train)
            and has_both_classes(calibration)
            and has_both_classes(validation)
        ):
            return train, calibration, validation
        print(
            "Calibration split lacks enough class diversity; using an 80/20 split "
            "without Platt calibration.",
            file=sys.stderr,
        )

    train_end = int(len(rows) * 0.8)
    train = rows[:train_end]
    validation = rows[train_end:]
    if not has_both_classes(train) or not has_both_classes(validation) or len(validation) < 10:
        raise SystemExit(
            "The chronological train/validation split does not contain both classes. "
            "Collect more data across different market conditions; do not use a random split."
        )
    return train, None, validation


class DesignMatrix:
    def __init__(self, train: list[dict[str, Any]], min_category_count: int):
        self.numeric: list[dict[str, Any]] = []
        flattened_train = [flatten(row["features"]) for row in train]

        for name in NUMERIC_FEATURES:
            observed = [row[name] for row in flattened_train if row[name] is not None]
            fill = float(np.median(observed)) if observed else 0.0
            filled = np.array(
                [row[name] if row[name] is not None else fill for row in flattened_train],
                dtype=float,
            )
            mean = float(np.mean(filled))
            scale = float(np.std(filled))
            if not math.isfinite(scale) or scale < 1e-12:
                scale = 1.0
            self.numeric.append({"name": name, "fill": fill, "mean": mean, "scale": scale})

        self.categories: dict[str, list[str]] = {}
        categorical_train = [categoricals(row["features"]) for row in train]
        for name in CATEGORICAL_FEATURES:
            counts = Counter(row[name] for row in categorical_train)
            kept = sorted(value for value, count in counts.items() if count >= min_category_count)
            self.categories[name] = kept + [OTHER]

        self.columns: list[tuple[str, str, str | None]] = [
            ("numeric", term["name"], None) for term in self.numeric
        ]
        for name in CATEGORICAL_FEATURES:
            for value in self.categories[name]:
                self.columns.append(("categorical", name, value))

    def transform(self, rows: list[dict[str, Any]]) -> np.ndarray:
        matrix = np.zeros((len(rows), len(self.columns)), dtype=float)
        numeric_index = {term["name"]: index for index, term in enumerate(self.numeric)}
        categorical_start = len(self.numeric)

        for row_index, row in enumerate(rows):
            numeric_values = flatten(row["features"])
            categorical_values = categoricals(row["features"])

            for term in self.numeric:
                name = term["name"]
                value = numeric_values[name]
                if value is None:
                    value = term["fill"]
                matrix[row_index, numeric_index[name]] = (value - term["mean"]) / term["scale"]

            offset = categorical_start
            for name in CATEGORICAL_FEATURES:
                observed = categorical_values[name]
                kept = self.categories[name]
                selected = observed if observed in kept[:-1] else OTHER
                for category in kept:
                    if category == selected:
                        matrix[row_index, offset] = 1.0
                    offset += 1

        return matrix


def sigmoid(values: np.ndarray) -> np.ndarray:
    clipped = np.clip(values, -700, 700)
    return 1.0 / (1.0 + np.exp(-clipped))


def scan_groups(rows: list[dict[str, Any]]) -> dict[str, list[int]]:
    groups: dict[str, list[int]] = defaultdict(list)
    for index, row in enumerate(rows):
        features = row["features"]
        scan_id = features.get("scanId")
        if not isinstance(scan_id, str):
            created_at = finite_number(features.get("createdAt")) or 0
            scan_id = f"bucket-{int(created_at // 4000)}"
        groups[scan_id].append(index)
    return groups


def trade_reward(row: dict[str, Any]) -> float:
    features = row["features"]
    net = finite_number(features.get("netProfitUsd")) or 0.0
    gas = finite_number(features.get("gasCostUsd")) or 0.0
    return net - gas if row["target"] == 1 else -gas


def baseline_policy(rows: list[dict[str, Any]]) -> dict[str, float | int]:
    reward = 0.0
    trades = 0
    for indices in scan_groups(rows).values():
        best = max(
            indices,
            key=lambda index: finite_number(rows[index]["features"].get("netProfitUsd")) or 0.0,
        )
        reward += trade_reward(rows[best])
        trades += 1
    return {"trades": trades, "totalNetUsd": reward, "meanNetUsd": reward / trades if trades else 0.0}


def model_policy(
    rows: list[dict[str, Any]],
    probabilities: np.ndarray,
    threshold: float,
    min_expected_net: float,
) -> dict[str, float | int]:
    reward = 0.0
    trades = 0
    for indices in scan_groups(rows).values():
        eligible: list[tuple[float, int]] = []
        for index in indices:
            features = rows[index]["features"]
            net = finite_number(features.get("netProfitUsd")) or 0.0
            gas = finite_number(features.get("gasCostUsd")) or 0.0
            expected_net = float(probabilities[index]) * net - gas
            if probabilities[index] >= threshold and expected_net >= min_expected_net:
                eligible.append((expected_net, index))
        if not eligible:
            continue
        _, best = max(eligible, key=lambda item: item[0])
        reward += trade_reward(rows[best])
        trades += 1
    return {"trades": trades, "totalNetUsd": reward, "meanNetUsd": reward / trades if trades else 0.0}


def choose_threshold(
    rows: list[dict[str, Any]], probabilities: np.ndarray, min_expected_net: float
) -> float:
    best_threshold = 0.55
    best_key = (-float("inf"), -float("inf"))
    for threshold in np.arange(0.05, 0.951, 0.01):
        result = model_policy(rows, probabilities, float(threshold), min_expected_net)
        # Total reward first, fewer trades as the tie-breaker, then a more
        # conservative (higher) probability threshold.
        key = (float(result["totalNetUsd"]), -int(result["trades"]) + float(threshold) * 1e-6)
        if key > best_key:
            best_key = key
            best_threshold = float(threshold)
    return best_threshold


def classification_metrics(targets: np.ndarray, probabilities: np.ndarray) -> dict[str, float]:
    clipped = np.clip(probabilities, 1e-12, 1 - 1e-12)
    return {
        "rocAuc": float(roc_auc_score(targets, probabilities)),
        "brier": float(brier_score_loss(targets, probabilities)),
        "logLoss": float(log_loss(targets, clipped, labels=[0, 1])),
    }


def json_safe(value: Any) -> Any:
    if isinstance(value, dict):
        return {str(key): json_safe(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [json_safe(item) for item in value]
    if isinstance(value, (np.integer,)):
        return int(value)
    if isinstance(value, (np.floating,)):
        return float(value)
    return value


def fit_logistic(
    x_train: np.ndarray,
    y_train: np.ndarray,
    x_calibration: np.ndarray | None,
    y_calibration: np.ndarray | None,
    regularization: float,
) -> dict[str, Any]:
    base = LogisticRegression(
        C=regularization,
        class_weight="balanced",
        solver="lbfgs",
        max_iter=2000,
        random_state=0,
    )
    base.fit(x_train, y_train)
    weights = base.coef_[0].astype(float).copy()
    intercept = float(base.intercept_[0])
    calibrated = x_calibration is not None and y_calibration is not None

    if calibrated:
        logits = base.decision_function(x_calibration).reshape(-1, 1)
        platt = LogisticRegression(C=1e6, solver="lbfgs", max_iter=2000, random_state=0)
        platt.fit(logits, y_calibration)
        slope = float(platt.coef_[0, 0])
        offset = float(platt.intercept_[0])
        # Platt scaling is sigmoid(a * logit + b), so it folds exactly into the
        # exported linear weights and intercept. TypeScript stays dependency-free.
        weights *= slope
        intercept = intercept * slope + offset

    def probabilities(matrix: np.ndarray) -> np.ndarray:
        return sigmoid(matrix @ weights + intercept)

    return {
        "weights": weights,
        "intercept": intercept,
        "calibrated": calibrated,
        "probabilities": probabilities,
    }


def export_tree(estimator: Any) -> dict[str, Any]:
    tree = estimator.tree_
    nodes: list[dict[str, Any]] = []
    for index in range(tree.node_count):
        left = int(tree.children_left[index])
        right = int(tree.children_right[index])
        if left == -1 and right == -1:
            nodes.append({"value": float(tree.value[index][0][0])})
        else:
            nodes.append(
                {
                    "feature": int(tree.feature[index]),
                    "threshold": float(tree.threshold[index]),
                    "left": left,
                    "right": right,
                }
            )
    return {"nodes": nodes}


def fit_gbdt(
    x_train: np.ndarray,
    y_train: np.ndarray,
    x_calibration: np.ndarray | None,
    y_calibration: np.ndarray | None,
    trees: int,
    max_depth: int,
    learning_rate: float,
    min_samples_leaf: int,
    subsample: float,
) -> dict[str, Any]:
    base = GradientBoostingClassifier(
        n_estimators=trees,
        learning_rate=learning_rate,
        max_depth=max_depth,
        min_samples_leaf=min_samples_leaf,
        subsample=subsample,
        random_state=0,
    )
    base.fit(x_train, y_train, sample_weight=compute_sample_weight("balanced", y_train))

    estimators = [estimator[0] for estimator in base.estimators_]
    first = x_train[:1]
    raw_first = float(base.decision_function(first)[0])
    leaf_sum = sum(float(estimator.predict(first)[0]) for estimator in estimators)
    base_score = raw_first - float(base.learning_rate) * leaf_sum

    slope = 1.0
    offset = 0.0
    calibrated = x_calibration is not None and y_calibration is not None
    if calibrated:
        logits = base.decision_function(x_calibration).reshape(-1, 1)
        platt = LogisticRegression(C=1e6, solver="lbfgs", max_iter=2000, random_state=0)
        platt.fit(logits, y_calibration)
        slope = float(platt.coef_[0, 0])
        offset = float(platt.intercept_[0])

    def probabilities(matrix: np.ndarray) -> np.ndarray:
        return sigmoid(slope * base.decision_function(matrix) + offset)

    return {
        "estimators": estimators,
        "base_score": base_score,
        "learning_rate": float(base.learning_rate),
        "calibration": (slope, offset),
        "calibrated": calibrated,
        "probabilities": probabilities,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--features", type=Path, required=True)
    parser.add_argument("--labels", type=Path, required=True)
    parser.add_argument("--out", type=Path, default=Path("models/scorer-v1.json"))
    parser.add_argument("--metrics-out", type=Path)
    parser.add_argument("--target", choices=["persisted", "sim", "landed"], default="persisted")
    parser.add_argument("--min-rows", type=int, default=120)
    parser.add_argument("--min-category-count", type=int, default=20)
    parser.add_argument("--min-expected-net", type=float, default=0.25)
    parser.add_argument("--C", dest="regularization", type=float, default=1.0)
    parser.add_argument("--no-calibrate", action="store_true")
    parser.add_argument(
        "--algo",
        choices=["logreg", "gbdt"],
        default="logreg",
        help="Model family. logreg exports schema v1; gbdt exports schema v2.",
    )
    parser.add_argument("--trees", type=int, default=200, help="GBDT boosting rounds")
    parser.add_argument("--max-depth", type=int, default=3, help="GBDT tree depth")
    parser.add_argument(
        "--learning-rate", type=float, default=0.05, help="GBDT shrinkage"
    )
    parser.add_argument(
        "--min-samples-leaf", type=int, default=20, help="GBDT minimum leaf samples"
    )
    parser.add_argument(
        "--subsample", type=float, default=1.0, help="GBDT row sampling fraction"
    )
    args = parser.parse_args()

    if args.trees < 1:
        raise SystemExit("--trees must be >= 1")
    if args.max_depth < 1:
        raise SystemExit("--max-depth must be >= 1")
    if args.learning_rate <= 0:
        raise SystemExit("--learning-rate must be > 0")
    if args.min_samples_leaf < 1:
        raise SystemExit("--min-samples-leaf must be >= 1")
    if not 0 < args.subsample <= 1:
        raise SystemExit("--subsample must be in (0, 1]")

    rows = join_dataset(load_jsonl(args.features), load_jsonl(args.labels), args.target)
    if len(rows) < args.min_rows:
        raise SystemExit(
            f"Only {len(rows)} labeled rows for target '{args.target}'; need at least "
            f"{args.min_rows}. Run paper mode with AI_FEATURE_LOG=true and "
            "AI_PERSISTENCE_SAMPLE>0, then try again. Unresolved quotes are not negatives."
        )

    train, calibration, validation = chronological_split(rows, not args.no_calibrate)
    design = DesignMatrix(train, args.min_category_count)
    x_train = design.transform(train)
    y_train = np.array([row["target"] for row in train], dtype=int)
    x_validation = design.transform(validation)
    y_validation = np.array([row["target"] for row in validation], dtype=int)

    x_calibration = design.transform(calibration) if calibration is not None else None
    y_calibration = (
        np.array([row["target"] for row in calibration], dtype=int)
        if calibration is not None
        else None
    )

    if args.algo == "logreg":
        fitted = fit_logistic(
            x_train, y_train, x_calibration, y_calibration, args.regularization
        )
    else:
        fitted = fit_gbdt(
            x_train,
            y_train,
            x_calibration,
            y_calibration,
            trees=args.trees,
            max_depth=args.max_depth,
            learning_rate=args.learning_rate,
            min_samples_leaf=args.min_samples_leaf,
            subsample=args.subsample,
        )
    probabilities = fitted["probabilities"]

    validation_probabilities = probabilities(x_validation)
    metrics = classification_metrics(y_validation, validation_probabilities)

    threshold_rows = calibration if calibration is not None else train
    threshold_probabilities = probabilities(design.transform(threshold_rows))
    threshold = choose_threshold(threshold_rows, threshold_probabilities, args.min_expected_net)

    baseline = baseline_policy(validation)
    learned = model_policy(validation, validation_probabilities, threshold, args.min_expected_net)

    generated_at = datetime.now(timezone.utc).isoformat()
    training = {
        "generatedAt": generated_at,
        "target": args.target,
        "algo": args.algo,
        "rows": len(rows),
        "positiveRate": float(np.mean([row["target"] for row in rows])),
        "trainRows": len(train),
        "calibrationRows": len(calibration) if calibration is not None else 0,
        "validationRows": len(validation),
        "calibrated": bool(fitted["calibrated"]),
        "classWeight": "balanced",
        "minCategoryCount": args.min_category_count,
        "minExpectedNetUsd": args.min_expected_net,
        "validationMetrics": metrics,
        "validationBaselinePolicy": baseline,
        "validationModelPolicy": learned,
        "numericFeatures": NUMERIC_FEATURES,
        "categoricalFeatures": CATEGORICAL_FEATURES,
    }

    if args.algo == "logreg":
        training["regularizationC"] = args.regularization
        weights = fitted["weights"]
        intercept = fitted["intercept"]

        numeric_terms = []
        for index, term in enumerate(design.numeric):
            numeric_terms.append({**term, "weight": float(weights[index])})

        categorical_terms = []
        column_index = len(design.numeric)
        for name in CATEGORICAL_FEATURES:
            values: dict[str, float] = {}
            other = 0.0
            for category in design.categories[name]:
                coefficient = float(weights[column_index])
                column_index += 1
                if category == OTHER:
                    other = coefficient
                else:
                    values[category] = coefficient
            categorical_terms.append({"name": name, "values": values, "other": other})

        model = {
            "schemaVersion": 1,
            "version": f"logreg-{datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S')}",
            "target": {"persisted": "persisted", "sim": "simulated", "landed": "landed"}[
                args.target
            ],
            "intercept": intercept,
            "numeric": numeric_terms,
            "categorical": categorical_terms,
            "threshold": threshold,
            "training": training,
        }
    else:
        training["gbdt"] = {
            "trees": args.trees,
            "maxDepth": args.max_depth,
            "learningRate": args.learning_rate,
            "minSamplesLeaf": args.min_samples_leaf,
            "subsample": args.subsample,
            "baseScore": fitted["base_score"],
        }
        slope, offset = fitted["calibration"]

        numeric_features = [
            {
                "name": term["name"],
                "fill": term["fill"],
                "mean": term["mean"],
                "scale": term["scale"],
            }
            for term in design.numeric
        ]
        categorical_features = [
            {"name": name, "values": design.categories[name]} for name in CATEGORICAL_FEATURES
        ]

        model = {
            "schemaVersion": 2,
            "kind": "gbdt",
            "version": f"gbdt-{datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S')}",
            "target": {"persisted": "persisted", "sim": "simulated", "landed": "landed"}[
                args.target
            ],
            "features": {
                "numeric": numeric_features,
                "categorical": categorical_features,
            },
            "trees": [export_tree(estimator) for estimator in fitted["estimators"]],
            "baseScore": fitted["base_score"],
            "learningRate": fitted["learning_rate"],
            "calibration": {"slope": slope, "offset": offset},
            "threshold": threshold,
            "training": training,
        }

    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(
        json.dumps(json_safe(model), indent=2, allow_nan=False) + "\n", encoding="utf-8"
    )
    metrics_out = args.metrics_out or args.out.with_suffix(".metrics.json")
    metrics_out.write_text(
        json.dumps(json_safe(training), indent=2, allow_nan=False) + "\n", encoding="utf-8"
    )

    print(f"Wrote model:  {args.out}")
    print(f"Wrote metrics: {metrics_out}")
    print(
        f"Algo={args.algo} rows={len(rows)} positives={sum(row['target'] for row in rows)} "
        f"train={len(train)} calibration={len(calibration) if calibration else 0} "
        f"validation={len(validation)}"
    )
    print(
        "Validation: "
        + ", ".join(f"{name}={value:.4f}" for name, value in metrics.items())
    )
    print(f"Baseline policy: {baseline}")
    print(f"Model policy @ p>={threshold:.2f}: {learned}")
    print(
        f"Suggested config: AI_MIN_PROBABILITY={threshold:.2f} "
        f"AI_MIN_EXPECTED_NET_USD={args.min_expected_net}"
    )
    if learned["totalNetUsd"] <= baseline["totalNetUsd"]:
        print(
            "WARNING: the model did not beat the current rule on the held-out "
            "chronological split. Keep it in shadow mode; do not enforce it.",
            file=sys.stderr,
        )


if __name__ == "__main__":
    main()
