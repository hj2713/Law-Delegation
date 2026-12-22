"""Pure unit tests for statistical rigor metrics and BenchmarkEvaluationService.

Strictly zero-cloud-touch: uses temporary CSV files and in-memory stubs only.
"""

from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from app.services.benchmark_evaluation_service import (
    BenchmarkEvaluationService,
    binary_delegation_metrics,
    cohen_kappa_quadratic_weighted,
    cohen_kappa_unweighted,
    spearman_rank_correlation,
)


class TestCohenKappaUnweighted:
    def test_empty_returns_none(self):
        assert cohen_kappa_unweighted([], []) is None

    def test_all_none_pairs_return_none(self):
        assert cohen_kappa_unweighted([None, 1], [2, None]) is None

    def test_mismatched_lengths_raises(self):
        with pytest.raises(ValueError, match="Mismatched sequence lengths"):
            cohen_kappa_unweighted([0, 1], [0])

    def test_perfect_agreement(self):
        y = [0, 1, 2, 3, 4, 2, 1]
        assert cohen_kappa_unweighted(y, y) == 1.0

    def test_inverted_binary_agreement(self):
        assert cohen_kappa_unweighted([0, 0, 1, 1], [1, 1, 0, 0]) == -1.0

    def test_all_same_class_returns_none(self):
        assert cohen_kappa_unweighted([2, 2, 2, 2], [2, 2, 2, 2]) is None

    def test_known_value(self):
        # 20 samples: a=10, b=5, c=2, d=3 -> po=0.65, pe=(12*15 + 8*5)/400 = 0.55
        # kappa = (0.65 - 0.55) / (1 - 0.55) = 0.2222
        y_true = [1] * 10 + [1] * 2 + [0] * 5 + [0] * 3
        y_pred = [1] * 10 + [0] * 2 + [1] * 5 + [0] * 3
        assert cohen_kappa_unweighted(y_true, y_pred) == pytest.approx(0.2222, abs=1e-4)

    def test_skips_none_pairs(self):
        y_true = [0, 1, None, 2, 3]
        y_pred = [0, 1, 4, 2, 3]
        assert cohen_kappa_unweighted(y_true, y_pred) == 1.0


class TestCohenKappaQuadraticWeighted:
    def test_empty_returns_none(self):
        assert cohen_kappa_quadratic_weighted([], []) is None

    def test_single_class_config_returns_none(self):
        assert cohen_kappa_quadratic_weighted([0, 0], [0, 0], num_classes=1) is None

    def test_perfect_agreement(self):
        y = [0, 1, 2, 3, 4, 4, 0, 2]
        assert cohen_kappa_quadratic_weighted(y, y, num_classes=5) == 1.0

    def test_extreme_disagreement_negative(self):
        y_true = [0, 0, 0, 4, 4, 4]
        y_pred = [4, 4, 4, 0, 0, 0]
        assert cohen_kappa_quadratic_weighted(y_true, y_pred, num_classes=5) == -1.0

    def test_all_same_class_returns_none(self):
        assert cohen_kappa_quadratic_weighted([3, 3, 3], [3, 3, 3], num_classes=5) is None

    def test_penalizes_large_errors_more_than_small_errors(self):
        y_true = [0, 1, 2, 3, 4]
        near = [1, 2, 2, 3, 3]  # small ±1 errors
        far = [4, 4, 2, 0, 0]   # large errors
        qwk_near = cohen_kappa_quadratic_weighted(y_true, near, num_classes=5)
        qwk_far = cohen_kappa_quadratic_weighted(y_true, far, num_classes=5)
        assert qwk_near is not None and qwk_far is not None
        assert qwk_near > qwk_far
        assert qwk_near > 0.7
        assert qwk_far < 0.0

    def test_ignores_none_and_out_of_range(self):
        y_true = [0, 2, 4, None, 99, True]
        y_pred = [0, 2, 4, 1, 2, 1]
        assert cohen_kappa_quadratic_weighted(y_true, y_pred, num_classes=5) == 1.0


class TestSpearmanRankCorrelation:
    def test_empty_and_singleton_return_none(self):
        assert spearman_rank_correlation([], []) is None
        assert spearman_rank_correlation([2], [3]) is None

    def test_constant_vector_returns_none(self):
        assert spearman_rank_correlation([2, 2, 2, 2], [0, 1, 2, 3]) is None
        assert spearman_rank_correlation([0, 1, 2, 3], [1, 1, 1, 1]) is None

    def test_perfect_positive_monotonic(self):
        assert spearman_rank_correlation([0, 1, 2, 3, 4], [10, 20, 30, 40, 50]) == 1.0

    def test_perfect_negative_monotonic(self):
        assert spearman_rank_correlation([0, 1, 2, 3, 4], [4, 3, 2, 1, 0]) == -1.0

    def test_average_tie_ranks(self):
        # Hand-computed:
        # x = [1, 2, 2, 4] -> ranks [1, 2.5, 2.5, 4], mean = 2.5, diff = [-1.5, 0, 0, 1.5]
        # y = [1, 1, 3, 4] -> ranks [1.5, 1.5, 3, 4], mean = 2.5, diff = [-1, -1, 0.5, 1.5]
        # cov = 1.5 + 0 + 0 + 2.25 = 3.75
        # var_x = 2.25 + 0 + 0 + 2.25 = 4.5
        # var_y = 1 + 1 + 0.25 + 2.25 = 4.5
        # rho = 3.75 / 4.5 = 0.8333...
        rho = spearman_rank_correlation([1, 2, 2, 4], [1, 1, 3, 4])
        assert rho == pytest.approx(0.8333, abs=1e-4)

    def test_skips_none_pairs(self):
        assert spearman_rank_correlation([0, None, 2, 4], [0, 4, 2, 4]) == 1.0


class TestBinaryDelegationMetrics:
    def test_empty_returns_zeros_and_nones(self):
        res = binary_delegation_metrics([], [])
        assert res["tp"] == 0
        assert res["fp"] == 0
        assert res["tn"] == 0
        assert res["fn"] == 0
        assert res["total"] == 0
        assert res["accuracy"] is None
        assert res["balanced_accuracy"] is None
        assert res["precision"] is None
        assert res["recall"] is None
        assert res["specificity"] is None
        assert res["f1"] is None
        assert res["mcc"] is None

    def test_perfect_classification(self):
        y_true = [True, True, False, False]
        y_pred = [True, True, False, False]
        res = binary_delegation_metrics(y_true, y_pred)
        assert (res["tp"], res["fp"], res["tn"], res["fn"]) == (2, 0, 2, 0)
        assert res["accuracy"] == 1.0
        assert res["balanced_accuracy"] == 1.0
        assert res["precision"] == 1.0
        assert res["recall"] == 1.0
        assert res["specificity"] == 1.0
        assert res["f1"] == 1.0
        assert res["mcc"] == 1.0

    def test_inverted_classification(self):
        y_true = [True, True, False, False]
        y_pred = [False, False, True, True]
        res = binary_delegation_metrics(y_true, y_pred)
        assert (res["tp"], res["fp"], res["tn"], res["fn"]) == (0, 2, 0, 2)
        assert res["accuracy"] == 0.0
        assert res["balanced_accuracy"] == 0.0
        assert res["mcc"] == -1.0

    def test_imbalanced_majority_classifier(self):
        # 90% True, model always predicts True -> accuracy=0.90, balanced=0.50, specificity=0.0, mcc=None
        y_true = [True] * 9 + [False] * 1
        y_pred = [True] * 10
        res = binary_delegation_metrics(y_true, y_pred)
        assert (res["tp"], res["fp"], res["tn"], res["fn"]) == (9, 1, 0, 0)
        assert res["accuracy"] == 0.9
        assert res["precision"] == 0.9
        assert res["recall"] == 1.0
        assert res["specificity"] == 0.0
        assert res["balanced_accuracy"] == 0.5
        assert res["f1"] == pytest.approx(0.9474, abs=1e-4)
        assert res["mcc"] is None

    def test_skips_none_pairs(self):
        y_true = [True, False, None, True]
        y_pred = [True, False, True, None]
        res = binary_delegation_metrics(y_true, y_pred)
        assert res["total"] == 2
        assert res["accuracy"] == 1.0


class TestCompareProfessorBenchmarkIntegration:
    def test_summary_includes_rigor_metrics_and_distributions(self, tmp_path: Path):
        benchmark_csv = tmp_path / "benchmark.csv"
        benchmark_csv.write_text(
            "Filename,DelegationLaw (Y/N),RG_Discretion_Rank\n"
            "law_1.txt,Y,4\n"
            "law_2.txt,Y,2\n"
            "law_3.txt,N,0\n"
            "law_4.txt,Y,3\n"
            "unmatched.txt,N,1\n",
            encoding="utf-8",
        )

        docs = [
            SimpleNamespace(
                document_id="d1",
                filename="folder/law_1.txt",
                coded_values={"delegate_law": True, "discretion_rank": 4, "discretion_rationale": "broad"},
                workflow_context={},
            ),
            SimpleNamespace(
                document_id="d2",
                filename="law_2.txt",
                coded_values={"delegate_law": True, "discretion_rank": 3},
                workflow_context={},
            ),
            SimpleNamespace(
                document_id="d3",
                filename="law_3.txt",
                coded_values={"delegate_law": False, "discretion_rank": 0},
                workflow_context={},
            ),
            SimpleNamespace(
                document_id="d4",
                filename="law_4.txt",
                coded_values={"delegate_law": False, "discretion_rank": 2},
                workflow_context={},
            ),
            SimpleNamespace(
                document_id="d5",
                filename="extra.txt",
                coded_values={"delegate_law": True, "discretion_rank": 1},
                workflow_context={},
            ),
        ]

        fake_session = MagicMock()
        fake_session.dashboards.get_by_id.return_value = {"id": "dash-1", "dashboard_type": "workflow"}

        @contextmanager
        def fake_session_factory():
            yield fake_session

        service = BenchmarkEvaluationService(db_session_factory=fake_session_factory, benchmark_path=benchmark_csv)
        with patch("app.services.benchmark_evaluation_service.campaign_service.list_campaign_documents", return_value=docs):
            summary = service.compare_professor_benchmark("dash-1")

        # Backward-compatible fields preserved
        assert summary.benchmark_rows == 5
        assert summary.dashboard_rows == 5
        assert summary.matched_rows == 4
        assert summary.missing_dashboard_rows == 1
        assert summary.delegate_total == 4
        assert summary.delegate_matches == 3
        assert summary.delegate_accuracy == 75.0
        assert summary.rank_total == 4
        assert summary.exact_rank_matches == 2
        assert summary.exact_rank_accuracy == 50.0
        assert summary.within_one_rank_matches == 4
        assert summary.within_one_rank_accuracy == 100.0
        assert summary.mean_absolute_error == 0.5
        assert len(summary.mismatches) == 2

        # New statistical rigor fields
        assert summary.rank_agreement is not None
        assert summary.rank_agreement.quadratic_weighted_kappa is not None
        assert summary.rank_agreement.quadratic_weighted_kappa > 0.85
        assert summary.rank_agreement.cohen_kappa == pytest.approx(0.3333, abs=1e-4)
        assert summary.rank_agreement.spearman_rho == pytest.approx(0.8, abs=1e-4)

        assert summary.delegation_metrics is not None
        assert summary.delegation_metrics.tp == 2
        assert summary.delegation_metrics.fn == 1
        assert summary.delegation_metrics.tn == 1
        assert summary.delegation_metrics.fp == 0
        assert summary.delegation_metrics.precision == 1.0
        assert summary.delegation_metrics.recall == pytest.approx(0.6667, abs=1e-4)
        assert summary.delegation_metrics.specificity == 1.0

        assert summary.expected_rank_distribution == {"0": 1, "1": 0, "2": 1, "3": 1, "4": 1}
        assert summary.predicted_rank_distribution == {"0": 1, "1": 0, "2": 1, "3": 1, "4": 1}
