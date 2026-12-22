#!/usr/bin/env python3
"""Read-only handover exporter for Law Delegation evaluation dashboards on Supabase.

Strictly read-only (opens PostgreSQL with default_transaction_read_only=on),
makes ZERO LLM calls, and NEVER reads .env files automatically.

Default target dashboards (referenced throughout the repository):
  - 37a604aa-693e-4945-a89c-5df41b127710  (Table 4 / Sep evaluation dashboard)
  - c45796b6-18b5-46ad-a805-4066fec7feaf  (169-law benchmark run dashboard)

Usage:
  export DATABASE_URL="postgresql://user:pass@host:5432/postgres?sslmode=require"
  backend/venv/bin/python scripts/export_handover_supabase.py
  backend/venv/bin/python scripts/export_handover_supabase.py --all-evals --output-dir handover/export
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
import sys
from datetime import date, datetime, timezone
from decimal import Decimal
from pathlib import Path
from typing import Any

DEFAULT_OUTPUT_DIR = "handover/2026-12-21_Replication_Package_V04/04_model_outputs_supabase"
DEFAULT_DASHBOARD_IDS: tuple[str, ...] = (
    "37a604aa-693e-4945-a89c-5df41b127710",  # Table 4 / Sep evaluation dashboard
    "c45796b6-18b5-46ad-a805-4066fec7feaf",  # 169-law benchmark run dashboard
)

STRATEGY_FIELD_CANDIDATES: dict[str, tuple[str, ...]] = {
    "Cascade": ("cascade_discretion_rank", "discretion_rank_cascade", "cascade_rank"),
    "Direct": ("m9_discretion_rank", "direct_discretion_rank", "m9_rank", "direct_rank"),
    "Two-Band": ("b3_discretion_rank", "twoband_discretion_rank", "b3_rank", "two_band_rank"),
    "Single-Pass": ("single_pass_discretion_rank",),
}

# Candidate binarization mappings A-D matching scripts/eval_mappings_ref.py
CANDIDATE_MAPPINGS: dict[str, dict[str, Any]] = {
    "A": {
        "description": "auth={narrow,moderate->Low, broad->High}, con={strong,moderate->Strong, weak->Weak}",
        "auth_map": {"narrow": "Low", "moderate": "Low", "broad": "High"},
        "con_map": {"strong": "Strong", "moderate": "Strong", "weak": "Weak"},
    },
    "B": {
        "description": "auth={narrow,moderate->Low, broad->High}, con={strong->Strong, moderate,weak->Weak}",
        "auth_map": {"narrow": "Low", "moderate": "Low", "broad": "High"},
        "con_map": {"strong": "Strong", "moderate": "Weak", "weak": "Weak"},
    },
    "C": {
        "description": "auth={narrow->Low, moderate,broad->High}, con={strong,moderate->Strong, weak->Weak}",
        "auth_map": {"narrow": "Low", "moderate": "High", "broad": "High"},
        "con_map": {"strong": "Strong", "moderate": "Strong", "weak": "Weak"},
    },
    "D": {
        "description": "auth={narrow->Low, moderate,broad->High}, con={strong->Strong, moderate,weak->Weak}",
        "auth_map": {"narrow": "Low", "moderate": "High", "broad": "High"},
        "con_map": {"strong": "Strong", "moderate": "Weak", "weak": "Weak"},
    },
}

# Columns strictly excluded/anonymized from llm_usage_logs CSV export
REDACTED_LOG_FIELDS = {"user_id"}


def _json_default(obj: Any) -> Any:
    if isinstance(obj, (datetime, date)):
        return obj.isoformat()
    if isinstance(obj, Decimal):
        return float(obj)
    if isinstance(obj, bytes):
        return obj.decode("utf-8", errors="replace")
    return str(obj)


def _try_parse_json(value: Any) -> Any:
    if isinstance(value, (dict, list)) or value is None:
        return value
    if isinstance(value, str):
        stripped = value.strip()
        if not stripped:
            return None
        try:
            return json.loads(stripped)
        except json.JSONDecodeError:
            return value
    return value


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _anonymize_identifier(value: Any) -> str:
    if value is None or str(value).strip() == "":
        return ""
    digest = hashlib.sha256(str(value).encode("utf-8")).hexdigest()[:12]
    return f"anon_{digest}"


def _format_cell(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False, default=_json_default)
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    return str(value)


def _normalize_delegation_is_false(delegation: Any) -> bool:
    return (
        delegation is False
        or delegation == 0
        or str(delegation).strip().lower() in ("0", "false", "no")
    )


def _map_rank_from_pairs(authority_label: str | None, constraint_label: str | None) -> int | None:
    if authority_label == "Low" and constraint_label == "Strong":
        return 1
    if authority_label == "Low" and constraint_label == "Weak":
        return 2
    if authority_label == "High" and constraint_label == "Strong":
        return 3
    if authority_label == "High" and constraint_label == "Weak":
        return 4
    return None


def _compute_implied_rank_exact(
    delegation: Any,
    authority: Any,
    constraint: Any,
    auth_map: dict[str, str],
    con_map: dict[str, str],
) -> int | None:
    if delegation is None or str(delegation).strip() == "":
        return None
    if _normalize_delegation_is_false(delegation):
        return 0
    a_key = str(authority).strip().lower() if authority is not None else ""
    c_key = str(constraint).strip().lower() if constraint is not None else ""
    return _map_rank_from_pairs(auth_map.get(a_key), con_map.get(c_key))


def _compute_implied_rank_substring(delegation: Any, authority: Any, constraint: Any) -> int | None:
    """Matches fallback substring logic in scripts/calculate_consistency.py."""
    if delegation is None or str(delegation).strip() == "":
        return None
    if _normalize_delegation_is_false(delegation):
        return 0
    a_str = str(authority).strip().lower() if authority is not None else ""
    c_str = str(constraint).strip().lower() if constraint is not None else ""
    a_val = "High" if "high" in a_str else ("Low" if "low" in a_str else None)
    c_val = "Strong" if "strong" in c_str else ("Weak" if "weak" in c_str else None)
    return _map_rank_from_pairs(a_val, c_val)


def _extract_model_entries(coded_values: Any) -> tuple[str, list[dict[str, Any]]]:
    """Return (format_label, list of {model_key, status, error, values})."""
    parsed = _try_parse_json(coded_values)
    if not isinstance(parsed, dict) or not parsed:
        return ("empty", [])

    if any(isinstance(v, dict) and ("values" in v or "status" in v) for v in parsed.values()):
        entries: list[dict[str, Any]] = []
        for model_key, model_data in parsed.items():
            if not isinstance(model_data, dict):
                continue
            vals = model_data.get("values")
            if not isinstance(vals, dict):
                vals = {}
            entries.append(
                {
                    "model_key": str(model_key),
                    "status": model_data.get("status"),
                    "error": model_data.get("error") or model_data.get("error_message"),
                    "values": vals,
                }
            )
        return ("multi_model", entries)

    return (
        "flat",
        [
            {
                "model_key": "default",
                "status": None,
                "error": None,
                "values": parsed,
            }
        ],
    )


def _build_summary_rows(doc_rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Flatten document x model x strategy rows for summary CSV export."""
    summary_rows: list[dict[str, Any]] = []

    for doc in doc_rows:
        fmt, entries = _extract_model_entries(doc.get("coded_values"))
        base = {
            "dashboard_id": doc["dashboard_id"],
            "document_id": doc["document_id"],
            "filename": doc.get("filename"),
            "doc_status": doc.get("status"),
            "doc_error_type": doc.get("error_type"),
            "doc_error_message": doc.get("error_message"),
            "coded_values_format": fmt,
        }

        if not entries:
            summary_rows.append(
                {
                    **base,
                    "model_key": "",
                    "model_status": "",
                    "model_error": "",
                    "strategy": "",
                    "strategy_field": "",
                    "strategy_rank": "",
                    "delegate_law": "",
                    "scope_breadth": "",
                    "constraint_strength": "",
                    "y_map": "",
                }
            )
            continue

        for entry in entries:
            vals = entry["values"]
            d_val = vals.get("delegate_law", vals.get("delegation", vals.get("d_hat")))
            a_val = vals.get("scope_breadth", vals.get("authority", vals.get("a_hat")))
            c_val = vals.get("constraint_strength", vals.get("constraint", vals.get("c_hat")))
            y_map = vals.get("y_map", vals.get("y_implied", vals.get("theory_implied_rank")))

            matched_any_strategy = False
            for strat_name, candidates in STRATEGY_FIELD_CANDIDATES.items():
                strat_field = next((c for c in candidates if c in vals), None)
                if strat_field is None:
                    continue
                matched_any_strategy = True
                summary_rows.append(
                    {
                        **base,
                        "model_key": entry["model_key"],
                        "model_status": entry["status"],
                        "model_error": entry["error"],
                        "strategy": strat_name,
                        "strategy_field": strat_field,
                        "strategy_rank": vals.get(strat_field),
                        "delegate_law": d_val,
                        "scope_breadth": a_val,
                        "constraint_strength": c_val,
                        "y_map": y_map,
                    }
                )

            if not matched_any_strategy:
                summary_rows.append(
                    {
                        **base,
                        "model_key": entry["model_key"],
                        "model_status": entry["status"],
                        "model_error": entry["error"],
                        "strategy": "none",
                        "strategy_field": "",
                        "strategy_rank": "",
                        "delegate_law": d_val,
                        "scope_breadth": a_val,
                        "constraint_strength": c_val,
                        "y_map": y_map,
                    }
                )

    return summary_rows


def _evaluate_consistency_for_dashboard(
    dashboard_id: str,
    dashboard_name: str,
    doc_rows: list[dict[str, Any]],
) -> dict[str, Any]:
    """Evaluate Table 5 consistency logic across mappings A-D + substring fallback."""
    model_records: dict[str, list[dict[str, Any]]] = {}
    for doc in doc_rows:
        _, entries = _extract_model_entries(doc.get("coded_values"))
        for entry in entries:
            if entry["values"]:
                model_records.setdefault(entry["model_key"], []).append(
                    {
                        "filename": doc.get("filename"),
                        "document_id": doc.get("document_id"),
                        "status": entry["status"],
                        "vals": entry["values"],
                    }
                )

    eval_strategies = (
        ("Cascade", STRATEGY_FIELD_CANDIDATES["Cascade"]),
        ("Direct", STRATEGY_FIELD_CANDIDATES["Direct"]),
        ("Two-Band", STRATEGY_FIELD_CANDIDATES["Two-Band"]),
    )

    def run_scheme(
        scheme_name: str,
        auth_map: dict[str, str] | None,
        con_map: dict[str, str] | None,
        use_substring: bool = False,
    ) -> dict[str, Any]:
        by_model: dict[str, Any] = {}
        for m_name in sorted(model_records.keys()):
            recs = model_records[m_name]
            strat_out: dict[str, Any] = {}
            for strat_name, field_candidates in eval_strategies:
                strat_field = next(
                    (fc for fc in field_candidates if any(fc in r["vals"] for r in recs)),
                    None,
                )
                if not strat_field:
                    continue

                n_eval = 0
                consistent = 0
                inconsistent = 0
                missing_components = 0
                unmapped_labels: dict[str, int] = {}
                sample_inconsistencies: list[dict[str, Any]] = []

                for r in recs:
                    vals = r["vals"]
                    strat_rank = vals.get(strat_field)
                    if strat_rank is None or str(strat_rank).strip() in ("", "null", "None"):
                        continue
                    try:
                        strat_rank_int = int(strat_rank)
                    except (TypeError, ValueError):
                        continue

                    delegation = vals.get("delegate_law", vals.get("delegation", vals.get("d_hat")))
                    authority = vals.get("scope_breadth", vals.get("authority", vals.get("a_hat")))
                    constraint = vals.get("constraint_strength", vals.get("constraint", vals.get("c_hat")))

                    if use_substring:
                        implied = _compute_implied_rank_substring(delegation, authority, constraint)
                    else:
                        implied = _compute_implied_rank_exact(
                            delegation, authority, constraint, auth_map or {}, con_map or {}
                        )

                    if implied is None:
                        prestored = vals.get("y_map", vals.get("y_implied", vals.get("theory_implied_rank")))
                        if prestored is not None:
                            try:
                                implied = int(prestored)
                            except (TypeError, ValueError):
                                pass

                    if implied is None:
                        missing_components += 1
                        sig = f"d={delegation!r},a={authority!r},c={constraint!r}"
                        unmapped_labels[sig] = unmapped_labels.get(sig, 0) + 1
                        continue

                    n_eval += 1
                    if strat_rank_int == implied:
                        consistent += 1
                    else:
                        inconsistent += 1
                        if len(sample_inconsistencies) < 10:
                            sample_inconsistencies.append(
                                {
                                    "filename": r["filename"],
                                    "strategy_rank": strat_rank_int,
                                    "implied_rank": implied,
                                    "delegate_law": delegation,
                                    "scope_breadth": authority,
                                    "constraint_strength": constraint,
                                }
                            )

                strat_out[strat_name] = {
                    "field": strat_field,
                    "n_evaluated": n_eval,
                    "consistent": consistent,
                    "inconsistent": inconsistent,
                    "missing_components": missing_components,
                    "consistency_rate_pct": round((consistent / n_eval) * 100.0, 2) if n_eval else None,
                    "unmapped_label_counts": unmapped_labels,
                    "sample_inconsistencies": sample_inconsistencies,
                }
            by_model[m_name] = strat_out
        return by_model

    # Collect raw distinct label distributions so Prof. O'Halloran sees 'moderate' counts directly
    label_distributions: dict[str, dict[str, int]] = {
        "delegate_law": {},
        "scope_breadth": {},
        "constraint_strength": {},
    }
    for recs in model_records.values():
        for r in recs:
            vals = r["vals"]
            for canonical, aliases in (
                ("delegate_law", ("delegate_law", "delegation", "d_hat")),
                ("scope_breadth", ("scope_breadth", "authority", "a_hat")),
                ("constraint_strength", ("constraint_strength", "constraint", "c_hat")),
            ):
                raw_v = next((vals[a] for a in aliases if a in vals), None)
                key = str(raw_v).strip().lower() if raw_v is not None else "<missing>"
                label_distributions[canonical][key] = label_distributions[canonical].get(key, 0) + 1

    mappings_output: dict[str, Any] = {}
    for code, spec in CANDIDATE_MAPPINGS.items():
        mappings_output[code] = {
            "description": spec["description"],
            "results_by_model": run_scheme(code, spec["auth_map"], spec["con_map"], use_substring=False),
        }
    mappings_output["substring_fallback_calculate_consistency_py"] = {
        "description": "Legacy substring match from scripts/calculate_consistency.py (leaves 'moderate' unmapped unless y_map pre-stored).",
        "results_by_model": run_scheme("substring", None, None, use_substring=True),
    }

    return {
        "dashboard_id": dashboard_id,
        "dashboard_name": dashboard_name,
        "document_count": len(doc_rows),
        "is_15_statute_subset": len(doc_rows) == 15,
        "models_found": sorted(model_records.keys()),
        "label_distributions": label_distributions,
        "mappings": mappings_output,
    }


def _write_csv(path: Path, fieldnames: list[str], rows: list[dict[str, Any]]) -> None:
    with path.open("w", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=fieldnames)
        writer.writeheader()
        for row in rows:
            writer.writerow({k: _format_cell(row.get(k)) for k in fieldnames})


def _discover_eval_dashboards(cur: Any) -> list[str]:
    cur.execute(
        """
        SELECT dd.dashboard_id, d.name, COUNT(*) AS matched_docs
        FROM dashboard_documents dd
        JOIN dashboards d ON d.id = dd.dashboard_id
        WHERE dd.coded_values LIKE '%discretion_rank%'
           OR dd.coded_values LIKE '%cascade_discretion_rank%'
        GROUP BY dd.dashboard_id, d.name
        ORDER BY matched_docs DESC, d.name ASC;
        """
    )
    return [str(row["dashboard_id"]) for row in cur.fetchall()]


def _fetch_dashboard_metadata(cur: Any, dashboard_id: str) -> dict[str, Any] | None:
    cur.execute(
        """
        SELECT *
        FROM dashboards
        WHERE id = %s;
        """,
        (dashboard_id,),
    )
    row = cur.fetchone()
    if not row:
        return None
    meta = dict(row)
    if "workflow_definition_json" in meta:
        meta["workflow_definition_parsed"] = _try_parse_json(meta["workflow_definition_json"])
    if "schema" in meta:
        meta["schema_parsed"] = _try_parse_json(meta["schema"])
    return meta


def _fetch_dashboard_documents(cur: Any, dashboard_id: str) -> list[dict[str, Any]]:
    cur.execute(
        """
        SELECT
            dd.dashboard_id,
            dd.document_id,
            doc.filename,
            doc.content_type,
            doc.file_size,
            doc.content_hash,
            dd.status,
            dd.error_message,
            dd.error_type,
            dd.current_step,
            dd.total_steps,
            dd.coded_values,
            dd.workflow_trace,
            dd.workflow_context,
            dd.created_at
        FROM dashboard_documents dd
        LEFT JOIN documents doc ON doc.id = dd.document_id
        WHERE dd.dashboard_id = %s
        ORDER BY doc.filename ASC NULLS LAST, dd.document_id ASC;
        """,
        (dashboard_id,),
    )
    rows: list[dict[str, Any]] = []
    for raw in cur.fetchall():
        r = dict(raw)
        r["coded_values"] = _try_parse_json(r.get("coded_values"))
        r["workflow_trace"] = _try_parse_json(r.get("workflow_trace"))
        r["workflow_context"] = _try_parse_json(r.get("workflow_context"))
        rows.append(r)
    return rows


def _fetch_llm_usage_logs(cur: Any, dashboard_id: str) -> list[dict[str, Any]]:
    cur.execute(
        """
        SELECT
            id,
            timestamp,
            user_id,
            workspace_id,
            provider,
            model,
            service,
            campaign_id,
            thread_id,
            input_tokens,
            output_tokens,
            cached_tokens,
            calculated_cost,
            key_level_used,
            generation_id
        FROM llm_usage_logs
        WHERE campaign_id = %s
        ORDER BY timestamp ASC NULLS LAST, id ASC;
        """,
        (dashboard_id,),
    )
    sanitized: list[dict[str, Any]] = []
    for raw in cur.fetchall():
        row = dict(raw)
        # Strictly exclude raw user_id (and ensure no secret/key column ever leaks)
        raw_uid = row.pop("user_id", None)
        row["user_id_anonymized"] = _anonymize_identifier(raw_uid)
        for forbidden in REDACTED_LOG_FIELDS:
            row.pop(forbidden, None)
        sanitized.append(row)
    return sanitized


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Read-only exporter for Law Delegation evaluation dashboards, documents, "
            "anonymized LLM usage logs, and Table 5 consistency diagnostics."
        )
    )
    parser.add_argument(
        "--database-url",
        default=os.environ.get("DATABASE_URL", ""),
        help="PostgreSQL connection URI (prefer DATABASE_URL env var; never reads .env automatically).",
    )
    parser.add_argument(
        "--output-dir",
        default=DEFAULT_OUTPUT_DIR,
        help=f"Output directory (default: {DEFAULT_OUTPUT_DIR}).",
    )
    parser.add_argument(
        "--dashboard-id",
        action="append",
        dest="dashboard_ids",
        default=[],
        help="Specific dashboard UUID to export (repeatable). Added alongside default target dashboards.",
    )
    parser.add_argument(
        "--only-specified",
        action="store_true",
        help="Export only --dashboard-id values (skip the two default target dashboards).",
    )
    parser.add_argument(
        "--all-evals",
        action="store_true",
        help="Also discover and export any dashboard containing discretion_rank / cascade_discretion_rank.",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    db_url = (args.database_url or "").strip()
    if not db_url:
        print(
            "ERROR: DATABASE_URL environment variable is not set (or pass --database-url).\n"
            "This script intentionally does NOT read .env files automatically.",
            file=sys.stderr,
        )
        return 1

    try:
        import psycopg
        from psycopg.rows import dict_row
    except ImportError:
        print(
            "ERROR: psycopg is not installed in this Python environment.\n"
            "Run with: backend/venv/bin/python scripts/export_handover_supabase.py",
            file=sys.stderr,
        )
        return 1

    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)

    target_ids: list[str] = []
    if not args.only_specified:
        target_ids.extend(DEFAULT_DASHBOARD_IDS)
    target_ids.extend(args.dashboard_ids)
    # Preserve order while deduplicating
    seen: set[str] = set()
    ordered_target_ids: list[str] = []
    for tid in target_ids:
        clean = tid.strip()
        if clean and clean not in seen:
            seen.add(clean)
            ordered_target_ids.append(clean)

    exported_at = datetime.now(timezone.utc).isoformat()
    exported_dashboards: list[dict[str, Any]] = []
    missing_dashboard_ids: list[str] = []
    discovered_dashboard_ids: list[str] = []
    table5_diagnostics_by_dashboard: dict[str, Any] = {}
    written_files: list[Path] = []

    print("[export_handover_supabase] Opening READ-ONLY PostgreSQL connection...")
    # Enforce read-only session at PostgreSQL level; disable prepared statements for pgBouncer 6543
    with psycopg.connect(
        db_url,
        prepare_threshold=None,
        row_factory=dict_row,
        options="-c default_transaction_read_only=on",
    ) as conn:
        with conn.cursor() as cur:
            if args.all_evals:
                discovered_dashboard_ids = _discover_eval_dashboards(cur)
                print(
                    f"[export_handover_supabase] --all-evals discovered "
                    f"{len(discovered_dashboard_ids)} dashboard(s) with discretion_rank fields."
                )
                for did in discovered_dashboard_ids:
                    if did not in seen:
                        seen.add(did)
                        ordered_target_ids.append(did)

            if not ordered_target_ids:
                print("[export_handover_supabase] No dashboard IDs specified or discovered.")
                return 0

            summary_fieldnames = [
                "dashboard_id",
                "document_id",
                "filename",
                "doc_status",
                "doc_error_type",
                "doc_error_message",
                "coded_values_format",
                "model_key",
                "model_status",
                "model_error",
                "strategy",
                "strategy_field",
                "strategy_rank",
                "delegate_law",
                "scope_breadth",
                "constraint_strength",
                "y_map",
            ]
            usage_fieldnames = [
                "id",
                "timestamp",
                "user_id_anonymized",
                "workspace_id",
                "provider",
                "model",
                "service",
                "campaign_id",
                "thread_id",
                "input_tokens",
                "output_tokens",
                "cached_tokens",
                "calculated_cost",
                "key_level_used",
                "generation_id",
            ]

            for did in ordered_target_ids:
                print(f"[export_handover_supabase] Exporting dashboard {did} ...")
                meta = _fetch_dashboard_metadata(cur, did)
                if meta is None:
                    print(f"  WARNING: Dashboard {did} not found in database.")
                    missing_dashboard_ids.append(did)
                    continue

                doc_rows = _fetch_dashboard_documents(cur, did)
                usage_rows = _fetch_llm_usage_logs(cur, did)
                summary_rows = _build_summary_rows(doc_rows)

                models_observed: set[str] = set()
                for doc in doc_rows:
                    _, entries = _extract_model_entries(doc.get("coded_values"))
                    for e in entries:
                        models_observed.add(e["model_key"])

                meta["export_stats"] = {
                    "exported_at_utc": exported_at,
                    "document_row_count": len(doc_rows),
                    "summary_row_count": len(summary_rows),
                    "llm_usage_log_count": len(usage_rows),
                    "models_observed": sorted(models_observed),
                    "usage_log_note": (
                        "user_id is anonymized via SHA-256 prefix (user_id_anonymized); "
                        "llm_usage_logs schema does not store a per-call latency column."
                    ),
                }

                # 1. Metadata JSON
                meta_path = output_dir / f"dashboard_{did}_metadata.json"
                meta_path.write_text(
                    json.dumps(meta, indent=2, default=_json_default, ensure_ascii=False) + "\n",
                    encoding="utf-8",
                )
                written_files.append(meta_path)

                # 2. Documents raw JSON
                docs_path = output_dir / f"dashboard_{did}_documents_raw.json"
                docs_path.write_text(
                    json.dumps(doc_rows, indent=2, default=_json_default, ensure_ascii=False) + "\n",
                    encoding="utf-8",
                )
                written_files.append(docs_path)

                # 3. Summary CSV
                summary_path = output_dir / f"dashboard_{did}_summary.csv"
                _write_csv(summary_path, summary_fieldnames, summary_rows)
                written_files.append(summary_path)

                # 4. Anonymized LLM usage logs CSV
                usage_path = output_dir / f"dashboard_{did}_llm_usage_logs.csv"
                _write_csv(usage_path, usage_fieldnames, usage_rows)
                written_files.append(usage_path)

                # 5. Consistency diagnostics (included in combined table5_consistency_diagnostics.json)
                diag = _evaluate_consistency_for_dashboard(
                    did, str(meta.get("name") or ""), doc_rows
                )
                table5_diagnostics_by_dashboard[did] = diag

                exported_dashboards.append(
                    {
                        "dashboard_id": did,
                        "name": meta.get("name"),
                        "model": meta.get("model"),
                        "created_at": _json_default(meta.get("created_at")),
                        "document_row_count": len(doc_rows),
                        "summary_row_count": len(summary_rows),
                        "llm_usage_log_count": len(usage_rows),
                        "models_observed": sorted(models_observed),
                        "files": [
                            meta_path.name,
                            docs_path.name,
                            summary_path.name,
                            usage_path.name,
                        ],
                    }
                )
                print(
                    f"  Exported {len(doc_rows)} docs, {len(summary_rows)} summary rows, "
                    f"{len(usage_rows)} anonymized usage logs."
                )

    # Combined Table 5 consistency diagnostics across mappings A-D
    diag_payload = {
        "exported_at_utc": exported_at,
        "note": (
            "Evaluates calculate_consistency logic across all 4 candidate binarization mappings "
            "(A-D from scripts/eval_mappings_ref.py) plus the legacy substring fallback "
            "(from scripts/calculate_consistency.py) so Prof. O'Halloran can verify which mapping "
            "reproduces Table 5 on the 15-statute subset and full benchmark corpus."
        ),
        "dashboards": table5_diagnostics_by_dashboard,
    }
    diag_path = output_dir / "table5_consistency_diagnostics.json"
    diag_path.write_text(
        json.dumps(diag_payload, indent=2, default=_json_default, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    written_files.append(diag_path)

    # Export manifest with SHA-256 hashes
    file_entries = [
        {
            "filename": p.name,
            "size_bytes": p.stat().st_size,
            "sha256": _sha256_file(p),
        }
        for p in sorted(written_files, key=lambda item: item.name)
    ]
    manifest = {
        "schema_version": "1.0",
        "exported_at_utc": exported_at,
        "read_only_mode": True,
        "llm_calls_made": 0,
        "default_target_dashboard_ids": list(DEFAULT_DASHBOARD_IDS),
        "discovered_dashboard_ids_all_evals": discovered_dashboard_ids,
        "exported_dashboard_count": len(exported_dashboards),
        "exported_dashboards": exported_dashboards,
        "missing_dashboard_ids": missing_dashboard_ids,
        "files": file_entries,
    }
    manifest_path = output_dir / "export_manifest.json"
    manifest_path.write_text(
        json.dumps(manifest, indent=2, default=_json_default, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )

    print(
        f"[export_handover_supabase] Complete. Exported {len(exported_dashboards)} dashboard(s); "
        f"missing: {len(missing_dashboard_ids)}."
    )
    print(f"[export_handover_supabase] Wrote {manifest_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
