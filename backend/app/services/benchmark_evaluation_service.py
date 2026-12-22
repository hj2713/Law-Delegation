import csv
import hashlib
import json
import math
from collections import Counter
from pathlib import Path
from typing import Any, Sequence

from fastapi import HTTPException

from app.repositories import get_db_session
from app.schemas.dashboard import (
    BenchmarkComparisonSummary,
    BenchmarkMismatchRow,
    BenchmarkSplitMetrics,
    DelegationBinaryMetrics,
    RankAgreementMetrics,
)
from app.services.campaign_service import campaign_service


def _paired_non_null(y_true: Sequence[Any], y_pred: Sequence[Any]) -> tuple[list[Any], list[Any]]:
    """Return aligned lists keeping only pairs where neither value is None."""
    if len(y_true) != len(y_pred):
        raise ValueError(f"Mismatched sequence lengths: {len(y_true)} vs {len(y_pred)}")
    xs: list[Any] = []
    ys: list[Any] = []
    for yt, yp in zip(y_true, y_pred):
        if yt is None or yp is None:
            continue
        xs.append(yt)
        ys.append(yp)
    return xs, ys


def _average_ranks(values: Sequence[float]) -> list[float]:
    """Compute 1-based ranks assigning the average rank to ties."""
    n = len(values)
    indexed = sorted(enumerate(values), key=lambda pair: pair[1])
    ranks = [0.0] * n
    i = 0
    while i < n:
        j = i
        while j + 1 < n and indexed[j + 1][1] == indexed[i][1]:
            j += 1
        avg_rank = (i + j) / 2.0 + 1.0
        for k in range(i, j + 1):
            ranks[indexed[k][0]] = avg_rank
        i = j + 1
    return ranks


def cohen_kappa_unweighted(y_true: Sequence[Any], y_pred: Sequence[Any]) -> float | None:
    """Compute unweighted (nominal) Cohen's kappa for paired categorical labels.

    Returns None when there are no valid pairs or when expected agreement P_e == 1
    (single shared class across both raters, where kappa is mathematically undefined).
    """
    xs, ys = _paired_non_null(y_true, y_pred)
    n = len(xs)
    if n == 0:
        return None
    observed = sum(1 for a, b in zip(xs, ys) if a == b) / n
    true_counts = Counter(xs)
    pred_counts = Counter(ys)
    categories = set(true_counts.keys()) | set(pred_counts.keys())
    expected = sum((true_counts[c] / n) * (pred_counts[c] / n) for c in categories)
    denom = 1.0 - expected
    if denom <= 0.0:
        return None
    return round((observed - expected) / denom, 4)


def cohen_kappa_quadratic_weighted(
    y_true: Sequence[int | None],
    y_pred: Sequence[int | None],
    num_classes: int = 5,
) -> float | None:
    """Compute quadratic weighted Cohen's kappa (QWK) for ordinal classes 0..num_classes-1.

    Penalizes disagreements quadratically with rank distance: W_{i,j} = (i - j)^2 / (K - 1)^2.
    Returns None when there are no valid pairs, num_classes <= 1, or denominator == 0
    (all observations concentrated in a single class).
    """
    if num_classes <= 1:
        return None
    raw_x, raw_y = _paired_non_null(y_true, y_pred)
    observed = [[0] * num_classes for _ in range(num_classes)]
    n = 0
    for yt, yp in zip(raw_x, raw_y):
        if isinstance(yt, bool) or isinstance(yp, bool):
            continue
        ti = int(yt)
        pi = int(yp)
        if 0 <= ti < num_classes and 0 <= pi < num_classes:
            observed[ti][pi] += 1
            n += 1
    if n == 0:
        return None

    hist_true = [sum(observed[i]) for i in range(num_classes)]
    hist_pred = [sum(observed[i][j] for i in range(num_classes)) for j in range(num_classes)]
    scale = float((num_classes - 1) ** 2)

    weighted_obs = 0.0
    weighted_exp = 0.0
    for i in range(num_classes):
        for j in range(num_classes):
            weight = ((i - j) ** 2) / scale
            weighted_obs += weight * observed[i][j]
            weighted_exp += weight * (hist_true[i] * hist_pred[j]) / n

    if weighted_exp <= 0.0:
        return None
    return round(1.0 - (weighted_obs / weighted_exp), 4)


def spearman_rank_correlation(
    y_true: Sequence[float | int | None],
    y_pred: Sequence[float | int | None],
) -> float | None:
    """Compute Spearman's rank correlation coefficient (rho) with average tie-ranks.

    Returns None when fewer than 2 valid pairs exist or either variable is constant.
    """
    xs, ys = _paired_non_null(y_true, y_pred)
    n = len(xs)
    if n < 2:
        return None
    rx = _average_ranks([float(v) for v in xs])
    ry = _average_ranks([float(v) for v in ys])
    mean_x = sum(rx) / n
    mean_y = sum(ry) / n
    cov = sum((a - mean_x) * (b - mean_y) for a, b in zip(rx, ry))
    var_x = sum((a - mean_x) ** 2 for a in rx)
    var_y = sum((b - mean_y) ** 2 for b in ry)
    denom = math.sqrt(var_x * var_y)
    if denom <= 0.0:
        return None
    return round(cov / denom, 4)


def binary_delegation_metrics(
    y_true: Sequence[bool | None],
    y_pred: Sequence[bool | None],
) -> dict[str, Any]:
    """Compute confusion counts and binary classification metrics for delegation (Y/N).

    Metrics are returned as floats in [0.0, 1.0] (MCC in [-1.0, 1.0]) or None when undefined.
    """
    xs, ys = _paired_non_null(y_true, y_pred)
    tp = fp = tn = fn = 0
    for yt, yp in zip(xs, ys):
        t = bool(yt)
        p = bool(yp)
        if t and p:
            tp += 1
        elif not t and p:
            fp += 1
        elif not t and not p:
            tn += 1
        else:
            fn += 1

    total = tp + fp + tn + fn

    def _safe_div(num: float, den: float) -> float | None:
        if den <= 0:
            return None
        return round(num / den, 4)

    accuracy = _safe_div(tp + tn, total)
    precision = _safe_div(tp, tp + fp)
    recall = _safe_div(tp, tp + fn)
    specificity = _safe_div(tn, tn + fp)
    balanced_accuracy = (
        round((recall + specificity) / 2.0, 4)
        if recall is not None and specificity is not None
        else None
    )
    f1 = (
        round((2.0 * precision * recall) / (precision + recall), 4)
        if precision is not None and recall is not None and (precision + recall) > 0
        else None
    )
    mcc_den = math.sqrt((tp + fp) * (tp + fn) * (tn + fp) * (tn + fn))
    mcc = round(((tp * tn) - (fp * fn)) / mcc_den, 4) if mcc_den > 0 else None

    return {
        "tp": tp,
        "fp": fp,
        "tn": tn,
        "fn": fn,
        "total": total,
        "accuracy": accuracy,
        "balanced_accuracy": balanced_accuracy,
        "precision": precision,
        "recall": recall,
        "specificity": specificity,
        "f1": f1,
        "mcc": mcc,
    }


class BenchmarkEvaluationService:
    """On-demand professor benchmark comparison for workflow/campaign result dashboards."""

    def __init__(self, db_session_factory=get_db_session, benchmark_path: Path | None = None):
        self.db_session_factory = db_session_factory
        self.benchmark_path = benchmark_path or Path(__file__).resolve().parents[3] / "Updates" / "Test - Summary of all laws.csv"

    def _read_professor_benchmark(self) -> list[dict[str, str]]:
        if not self.benchmark_path.exists():
            raise HTTPException(status_code=404, detail=f"Professor benchmark CSV not found at {self.benchmark_path}")
        with self.benchmark_path.open(newline="", encoding="utf-8-sig") as handle:
            return list(csv.DictReader(handle))

    @staticmethod
    def _basename(value: str) -> str:
        return Path(str(value or "").strip()).name.lower()

    @staticmethod
    def _parse_bool(value: Any) -> bool | None:
        if value is None:
            return None
        if isinstance(value, bool):
            return value
        text = str(value).strip().lower()
        if text in {"true", "t", "yes", "y", "1"}:
            return True
        if text in {"false", "f", "no", "n", "0"}:
            return False
        return None

    @staticmethod
    def _parse_rank(value: Any) -> int | None:
        if value is None or value == "":
            return None
        try:
            number = float(str(value).strip())
        except (TypeError, ValueError):
            return None
        if number.is_integer() and 0 <= int(number) <= 4:
            return int(number)
        return None

    @staticmethod
    def _pick_rationale(coded_values: dict[str, Any], workflow_context: dict[str, Any] | None) -> str | None:
        candidates = [
            coded_values.get("discretion_rank_reasoning"),
            coded_values.get("discretion_rationale"),
            coded_values.get("rank_evidence"),
        ]
        context = workflow_context or {}
        for key in (
            "discretion_rank.discretion_rationale",
            "discretion_rank.rank_evidence",
            "discretion.discretion_rationale",
            "discretion.discretion_rank_rationale",
        ):
            candidates.append(context.get(key))
        for value in candidates:
            if value is None or value == "":
                continue
            if isinstance(value, (dict, list)):
                return json.dumps(value, ensure_ascii=False)
            return str(value)
        return None

    @staticmethod
    def _mismatch_reason(
        expected_delegate: bool | None,
        predicted_delegate: bool | None,
        expected_rank: int | None,
        predicted_rank: int | None,
    ) -> str:
        if predicted_delegate is None and predicted_rank is None:
            return "missing_prediction"
        if expected_delegate is not None and predicted_delegate is not None and expected_delegate != predicted_delegate:
            return "delegation_mismatch"
        if expected_rank is None or predicted_rank is None:
            return "missing_rank"
        if predicted_rank > expected_rank:
            return "model_over_ranking"
        if predicted_rank < expected_rank:
            return "model_under_ranking"
        return "matched"

    @staticmethod
    def _percent(matches: int, total: int) -> float | None:
        if total <= 0:
            return None
        return round((matches / total) * 100, 1)

    def _split_for_filename(self, filename: str) -> str:
        """Stable 70/30 calibration/holdout split by benchmark filename."""
        digest = hashlib.sha256(self._basename(filename).encode("utf-8")).hexdigest()
        bucket = int(digest[:8], 16) % 10
        return "holdout" if bucket >= 7 else "calibration"

    def _finalize_split_metrics(self, raw: dict[str, dict[str, Any]]) -> dict[str, BenchmarkSplitMetrics]:
        finalized: dict[str, BenchmarkSplitMetrics] = {}
        for split_name in ("calibration", "holdout"):
            data = raw.get(split_name, {"matched_rows": 0, "rank_total": 0, "exact": 0, "within_one": 0, "errors": []})
            errors = data.get("errors") or []
            rank_total = int(data.get("rank_total") or 0)
            exact = int(data.get("exact") or 0)
            within_one = int(data.get("within_one") or 0)
            finalized[split_name] = BenchmarkSplitMetrics(
                matched_rows=int(data.get("matched_rows") or 0),
                rank_total=rank_total,
                exact_rank_matches=exact,
                exact_rank_accuracy=self._percent(exact, rank_total),
                within_one_rank_matches=within_one,
                within_one_rank_accuracy=self._percent(within_one, rank_total),
                mean_absolute_error=round(sum(errors) / len(errors), 3) if errors else None,
            )
        return finalized

    def compare_professor_benchmark(self, dashboard_id: str) -> BenchmarkComparisonSummary:
        benchmark_rows = self._read_professor_benchmark()
        benchmark_by_filename = {
            self._basename(row.get("Filename", "")): row
            for row in benchmark_rows
            if row.get("Filename")
        }

        with self.db_session_factory() as session:
            dashboard = session.dashboards.get_by_id(dashboard_id)
        if not dashboard:
            raise HTTPException(status_code=404, detail="Dashboard not found.")

        documents = campaign_service.list_campaign_documents(dashboard_id)
        matched_rows = []
        missing_dashboard_rows = 0

        delegate_total = 0
        delegate_matches = 0
        delegate_y_true: list[bool] = []
        delegate_y_pred: list[bool] = []
        rank_total = 0
        exact_rank_matches = 0
        within_one_rank_matches = 0
        absolute_errors: list[int] = []
        rank_y_true: list[int] = []
        rank_y_pred: list[int] = []
        expected_rank_distribution: dict[str, int] = {str(i): 0 for i in range(5)}
        predicted_rank_distribution: dict[str, int] = {str(i): 0 for i in range(5)}
        mismatches: list[BenchmarkMismatchRow] = []
        confusion_matrix: dict[str, dict[str, int]] = {str(i): {str(j): 0 for j in range(5)} for i in range(5)}
        split_raw: dict[str, dict[str, Any]] = {
            "calibration": {"matched_rows": 0, "rank_total": 0, "exact": 0, "within_one": 0, "errors": []},
            "holdout": {"matched_rows": 0, "rank_total": 0, "exact": 0, "within_one": 0, "errors": []},
        }

        for doc in documents:
            benchmark = benchmark_by_filename.get(self._basename(doc.filename))
            if not benchmark:
                missing_dashboard_rows += 1
                continue
            matched_rows.append(doc)
            split = self._split_for_filename(benchmark.get("Filename") or doc.filename)
            split_raw[split]["matched_rows"] += 1

            coded = doc.coded_values or {}
            expected_delegate = self._parse_bool(benchmark.get("DelegationLaw (Y/N)"))
            predicted_delegate = self._parse_bool(coded.get("delegate_law"))
            expected_rank = self._parse_rank(
                benchmark.get("RG_Discretion_Rank") or 
                benchmark.get("Discretion_Rank") or 
                benchmark.get("discretion_rank")
            )
            predicted_rank = self._parse_rank(coded.get("discretion_rank"))

            if expected_delegate is not None and predicted_delegate is not None:
                delegate_total += 1
                delegate_y_true.append(expected_delegate)
                delegate_y_pred.append(predicted_delegate)
                if expected_delegate == predicted_delegate:
                    delegate_matches += 1

            rank_difference = None
            exact_match = False
            within_one = False
            if expected_rank is not None:
                expected_rank_distribution[str(expected_rank)] += 1
            if predicted_rank is not None:
                predicted_rank_distribution[str(predicted_rank)] += 1
            if expected_rank is not None and predicted_rank is not None:
                rank_total += 1
                rank_y_true.append(expected_rank)
                rank_y_pred.append(predicted_rank)
                rank_difference = predicted_rank - expected_rank
                exact_match = rank_difference == 0
                within_one = abs(rank_difference) <= 1
                exact_rank_matches += 1 if exact_match else 0
                within_one_rank_matches += 1 if within_one else 0
                absolute_errors.append(abs(rank_difference))
                confusion_matrix[str(expected_rank)][str(predicted_rank)] += 1
                split_raw[split]["rank_total"] += 1
                split_raw[split]["exact"] += 1 if exact_match else 0
                split_raw[split]["within_one"] += 1 if within_one else 0
                split_raw[split]["errors"].append(abs(rank_difference))

            reason = self._mismatch_reason(expected_delegate, predicted_delegate, expected_rank, predicted_rank)
            if reason != "matched":
                mismatches.append(
                    BenchmarkMismatchRow(
                        document_id=doc.document_id,
                        filename=doc.filename,
                        split=split,
                        expected_delegate_law=expected_delegate,
                        predicted_delegate_law=predicted_delegate,
                        expected_discretion_rank=expected_rank,
                        predicted_discretion_rank=predicted_rank,
                        rank_difference=rank_difference,
                        exact_rank_match=exact_match,
                        within_one_rank=within_one,
                        model_rationale=self._pick_rationale(coded, doc.workflow_context),
                        likely_mismatch_reason=reason,
                    )
                )

        source_warning = (
            "Professor benchmark labels were created from CQ summaries / major-provisions text. "
            "Use these metrics only for summary-aligned dashboard rows; full statutory text runs should be treated as exploratory."
        )
        source_alignment = "summary_required_unverified"
        if dashboard.get("dashboard_type") == "workflow":
            source_alignment = "workflow_dashboard_summary_required_unverified"

        rank_agreement = RankAgreementMetrics(
            cohen_kappa=cohen_kappa_unweighted(rank_y_true, rank_y_pred),
            quadratic_weighted_kappa=cohen_kappa_quadratic_weighted(rank_y_true, rank_y_pred, num_classes=5),
            spearman_rho=spearman_rank_correlation(rank_y_true, rank_y_pred),
        )
        delegation_metrics = DelegationBinaryMetrics(**binary_delegation_metrics(delegate_y_true, delegate_y_pred))

        return BenchmarkComparisonSummary(
            benchmark_name="Professor CQ summary benchmark",
            benchmark_rows=len(benchmark_rows),
            dashboard_rows=len(documents),
            matched_rows=len(matched_rows),
            missing_dashboard_rows=missing_dashboard_rows,
            source_set="CQ summaries / major-provisions benchmark",
            source_alignment=source_alignment,
            source_warning=source_warning,
            delegate_total=delegate_total,
            delegate_matches=delegate_matches,
            delegate_accuracy=self._percent(delegate_matches, delegate_total),
            rank_total=rank_total,
            exact_rank_matches=exact_rank_matches,
            exact_rank_accuracy=self._percent(exact_rank_matches, rank_total),
            within_one_rank_matches=within_one_rank_matches,
            within_one_rank_accuracy=self._percent(within_one_rank_matches, rank_total),
            mean_absolute_error=round(sum(absolute_errors) / len(absolute_errors), 3) if absolute_errors else None,
            split_metrics=self._finalize_split_metrics(split_raw),
            confusion_matrix=confusion_matrix,
            mismatches=mismatches,
            rank_agreement=rank_agreement,
            delegation_metrics=delegation_metrics,
            expected_rank_distribution=expected_rank_distribution,
            predicted_rank_distribution=predicted_rank_distribution,
        )


benchmark_evaluation_service = BenchmarkEvaluationService()
