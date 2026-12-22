#!/usr/bin/env python3
"""Safely sync the 3 verified local Table 3 dashboards from SQLite to Supabase.

Strictly dry-run by default:
  - Always opens local SQLite read-only (`?mode=ro`).
  - Makes ZERO LLM API calls.
  - NEVER reads `.env` files automatically (expects explicit `DATABASE_URL`).
  - Default mode (`--dry-run`) connects to Postgres with
    `default_transaction_read_only=on` and makes zero writes.
  - `--apply` inserts only missing rows inside a single atomic transaction
    using `ON CONFLICT DO NOTHING` (never overwrites existing cloud data).

Target Table 3 dashboards (169 unique laws, 338 dashboard_documents rows):
  - 048ade65-1be5-4d50-ad94-b0051f5a9403  (version 7 - all laws only summary)
  - e1fcbf47-f255-483e-b467-4be32275dd5e  (version 8 - true delegation laws only summary)
  - d948c330-ecdc-4007-9b71-3a4040d9da0e  (version 8 - false delegation laws only summary)

Usage:
  # 1. Inspect local SQLite only (no DATABASE_URL needed):
  backend/venv/bin/python scripts/sync_benchmark_table_to_supabase.py --local-inspect

  # 2. Dry-run against Supabase (default, strictly read-only):
  export DATABASE_URL="postgresql://user:pass@host:5432/postgres?sslmode=require"
  backend/venv/bin/python scripts/sync_benchmark_table_to_supabase.py

  # 3. Apply missing rows into a specific Supabase workspace:
  export DATABASE_URL="postgresql://user:pass@host:5432/postgres?sslmode=require"
  backend/venv/bin/python scripts/sync_benchmark_table_to_supabase.py --apply --workspace-id ws_prod_00000001
"""

from __future__ import annotations

import argparse
import json
import os
import sqlite3
import sys
import xml.etree.ElementTree as ET
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SQLITE_PATH = REPO_ROOT / "backend" / "data" / "local_rag.db"
DEFAULT_SOURCE_ROOT = REPO_ROOT / "handover" / "2026-12-21_Replication_Package_V04" / "01_input_data"

TABLE3_DASHBOARDS: dict[str, str] = {
    "048ade65-1be5-4d50-ad94-b0051f5a9403": "version 7 - all laws only summary",
    "e1fcbf47-f255-483e-b467-4be32275dd5e": "version 8 - true delegation laws only summary",
    "d948c330-ecdc-4007-9b71-3a4040d9da0e": "version 8 - false delegation laws only summary",
}
TABLE3_DASHBOARD_IDS: tuple[str, ...] = tuple(TABLE3_DASHBOARDS.keys())

DASHBOARD_JSON_COLS = {"schema", "workflow_definition_json"}
DOCUMENT_JSON_COLS = {"metadata"}
DASH_DOC_JSON_COLS = {"coded_values", "workflow_trace", "workflow_context"}


@dataclass
class LocalTable3Bundle:
    dashboards: list[dict[str, Any]]
    documents: list[dict[str, Any]]
    dashboard_documents: list[dict[str, Any]]
    coded_counts_by_dashboard: dict[str, int]
    dd_counts_by_dashboard: dict[str, int]
    source_text_stats: dict[str, int]
    cleaned_metadata_count: int
    local_user_ids: list[str]
    local_workspace_ids: list[str]


def _extract_docx_text(path: Path) -> str:
    """Extract paragraph text from a .docx file using only the Python stdlib."""
    with zipfile.ZipFile(path) as archive:
        xml_bytes = archive.read("word/document.xml")
    root = ET.fromstring(xml_bytes)
    ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
    paragraphs = [
        "".join(node.text or "" for node in para.findall(".//w:t", ns))
        for para in root.findall(".//w:p", ns)
    ]
    return "\n".join(p for p in paragraphs if p.strip())


def _is_coded(coded_values: Any) -> bool:
    if coded_values is None:
        return False
    if isinstance(coded_values, dict):
        return bool(coded_values)
    text = str(coded_values).strip()
    if not text or text == "{}":
        return False
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        return True
    return bool(parsed)


def _clean_document_metadata(raw_metadata: Any, filename: str) -> tuple[dict[str, Any], bool]:
    """Parse and clean noisy placeholder metadata while preserving structure."""
    changed = False
    if isinstance(raw_metadata, dict):
        meta = dict(raw_metadata)
    else:
        raw_str = (raw_metadata or "{}").strip() if isinstance(raw_metadata, str) else "{}"
        try:
            parsed = json.loads(raw_str)
            meta = parsed if isinstance(parsed, dict) else {"raw_metadata": parsed}
        except json.JSONDecodeError:
            meta = {}
            changed = True

    summary = meta.get("summary")
    if isinstance(summary, str) and summary.strip() == "Summary extraction failed.":
        meta["summary"] = ""
        changed = True

    title = meta.get("title")
    if not isinstance(title, str) or not title.strip() or title.strip() == "Untitled Document":
        meta["title"] = Path(filename).stem
        changed = True

    if "True Delegation Law/" in filename:
        meta.setdefault("delegation_folder", "true")
    elif "False Delegation Law/" in filename:
        meta.setdefault("delegation_folder", "false")
    meta.setdefault("synced_from", "local_rag.db")

    return meta, changed


def _parse_json_str(value: Any, default_json: str = "{}") -> Any:
    if value is None:
        return None
    if isinstance(value, (dict, list)):
        return value
    text = str(value).strip()
    if not text:
        return json.loads(default_json)
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return value


def _reconstruct_text_from_chunks(cur: sqlite3.Cursor, document_id: str) -> str:
    rows = cur.execute(
        "SELECT content, metadata FROM document_chunks WHERE document_id = ?",
        (document_id,),
    ).fetchall()
    if not rows:
        return ""

    def _chunk_key(item: tuple[str, str]) -> int:
        try:
            meta = json.loads(item[1] or "{}")
            return int(meta.get("chunk_index", 0))
        except (ValueError, TypeError, json.JSONDecodeError):
            return 0

    rows.sort(key=_chunk_key)
    return "\n\n".join(content for content, _ in rows if content)


def _load_source_text(
    cur: sqlite3.Cursor,
    document_id: str,
    filename: str,
    source_root: Path | None,
) -> tuple[str | None, str]:
    """Return (source_text, origin_tag) where origin_tag is file_txt/file_docx/chunks/missing."""
    if source_root is not None:
        candidate = source_root / filename
        if candidate.is_file():
            suffix = candidate.suffix.lower()
            if suffix == ".docx":
                return _extract_docx_text(candidate), "file_docx"
            return candidate.read_text(encoding="utf-8", errors="replace"), "file_txt"

    stitched = _reconstruct_text_from_chunks(cur, document_id)
    if stitched:
        return stitched, "chunks"
    return None, "missing"


def load_local_table3_bundle(
    sqlite_path: Path,
    source_root: Path | None = DEFAULT_SOURCE_ROOT,
    load_source_text: bool = True,
) -> LocalTable3Bundle:
    """Read the 3 Table 3 dashboards and their rows strictly read-only."""
    if not sqlite_path.is_file():
        raise FileNotFoundError(f"Local SQLite database not found: {sqlite_path}")

    resolved = sqlite_path.resolve()
    uri = f"file:{resolved}?mode=ro"
    conn = sqlite3.connect(uri, uri=True)
    conn.row_factory = sqlite3.Row
    try:
        cur = conn.cursor()
        placeholders = ",".join("?" for _ in TABLE3_DASHBOARD_IDS)

        dash_rows = [
            dict(r)
            for r in cur.execute(
                f"SELECT * FROM dashboards WHERE id IN ({placeholders}) ORDER BY created_at, id",
                TABLE3_DASHBOARD_IDS,
            ).fetchall()
        ]
        found_ids = {r["id"] for r in dash_rows}
        missing_ids = [did for did in TABLE3_DASHBOARD_IDS if did not in found_ids]
        if missing_ids:
            raise RuntimeError(
                f"Expected Table 3 dashboard(s) missing from {sqlite_path}: {missing_ids}"
            )

        dd_rows = [
            dict(r)
            for r in cur.execute(
                f"""
                SELECT * FROM dashboard_documents
                WHERE dashboard_id IN ({placeholders})
                ORDER BY dashboard_id, document_id
                """,
                TABLE3_DASHBOARD_IDS,
            ).fetchall()
        ]

        doc_rows_raw = [
            dict(r)
            for r in cur.execute(
                f"""
                SELECT DISTINCT d.*
                FROM documents d
                JOIN dashboard_documents dd ON dd.document_id = d.id
                WHERE dd.dashboard_id IN ({placeholders})
                ORDER BY d.id
                """,
                TABLE3_DASHBOARD_IDS,
            ).fetchall()
        ]

        dd_counts: dict[str, int] = {did: 0 for did in TABLE3_DASHBOARD_IDS}
        coded_counts: dict[str, int] = {did: 0 for did in TABLE3_DASHBOARD_IDS}
        for row in dd_rows:
            did = row["dashboard_id"]
            dd_counts[did] = dd_counts.get(did, 0) + 1
            if _is_coded(row.get("coded_values")):
                coded_counts[did] = coded_counts.get(did, 0) + 1

        documents: list[dict[str, Any]] = []
        source_text_stats: dict[str, int] = {
            "file_txt": 0,
            "file_docx": 0,
            "chunks": 0,
            "missing": 0,
        }
        cleaned_metadata_count = 0
        local_user_ids: set[str] = set()
        local_workspace_ids: set[str] = set()

        effective_source_root = source_root if (source_root and source_root.is_dir()) else None

        for doc in doc_rows_raw:
            local_user_ids.add(str(doc.get("user_id") or ""))
            if doc.get("workspace_id"):
                local_workspace_ids.add(str(doc["workspace_id"]))

            clean_meta, was_cleaned = _clean_document_metadata(doc.get("metadata"), doc["filename"])
            if was_cleaned:
                cleaned_metadata_count += 1
            doc["metadata"] = json.dumps(clean_meta, ensure_ascii=False)

            if load_source_text:
                text, origin = _load_source_text(
                    cur=cur,
                    document_id=doc["id"],
                    filename=doc["filename"],
                    source_root=effective_source_root,
                )
                doc["source_text"] = text
                source_text_stats[origin] = source_text_stats.get(origin, 0) + 1
            else:
                doc["source_text"] = None

            documents.append(doc)

        return LocalTable3Bundle(
            dashboards=dash_rows,
            documents=documents,
            dashboard_documents=dd_rows,
            coded_counts_by_dashboard=coded_counts,
            dd_counts_by_dashboard=dd_counts,
            source_text_stats=source_text_stats,
            cleaned_metadata_count=cleaned_metadata_count,
            local_user_ids=sorted(u for u in local_user_ids if u),
            local_workspace_ids=sorted(w for w in local_workspace_ids if w),
        )
    finally:
        conn.close()


def print_local_summary(bundle: LocalTable3Bundle, sqlite_path: Path, source_root: Path | None) -> None:
    print("=== Local Table 3 Inspection (read-only) ===")
    print(f"SQLite DB      : {sqlite_path}")
    print(f"Source root    : {source_root if source_root and source_root.is_dir() else '(not found; chunks fallback)'}")
    print(f"Dashboards     : {len(bundle.dashboards)}")
    for d in bundle.dashboards:
        did = d["id"]
        dd_cnt = bundle.dd_counts_by_dashboard.get(did, 0)
        coded_cnt = bundle.coded_counts_by_dashboard.get(did, 0)
        print(
            f"  - {did} | {d['name']} | model={d.get('model')} | "
            f"workspace={d.get('workspace_id')} | docs={dd_cnt} | coded={coded_cnt}"
        )
    print(f"Unique docs    : {len(bundle.documents)}")
    print(f"dashboard_docs : {len(bundle.dashboard_documents)}")
    print(f"Total coded    : {sum(bundle.coded_counts_by_dashboard.values())}")
    print(f"Local user_ids : {bundle.local_user_ids}")
    print(f"Local ws_ids   : {bundle.local_workspace_ids}")
    print(f"Metadata cleaned (placeholder summary/title fixed): {bundle.cleaned_metadata_count}")
    if any(bundle.source_text_stats.values()):
        print(f"source_text    : {bundle.source_text_stats}")


def _fetch_pg_column_types(cur: Any, table_name: str) -> dict[str, str]:
    cur.execute(
        """
        SELECT column_name, data_type
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = %s
        ORDER BY ordinal_position
        """,
        (table_name,),
    )
    return {row[0]: row[1] for row in cur.fetchall()}


def _adapt_pg_value(value: Any, pg_data_type: str, col_name: str, json_cols: set[str], jsonb_cls: Any) -> Any:
    if value is None:
        return None
    if col_name in json_cols:
        parsed = _parse_json_str(value, default_json="[]" if col_name == "schema" else "{}")
        if pg_data_type == "jsonb":
            return jsonb_cls(parsed)
        if pg_data_type == "json":
            return json.dumps(parsed, ensure_ascii=False)
        if isinstance(parsed, (dict, list)):
            return json.dumps(parsed, ensure_ascii=False)
        return str(value)
    return value


def _resolve_target_user_id(
    cur: Any,
    explicit_user_id: str | None,
    local_user_ids: list[str],
    workspace_id: str | None,
) -> tuple[str | None, str]:
    """Choose a valid Supabase users.id for newly inserted documents."""
    if explicit_user_id:
        cur.execute("SELECT id, email FROM users WHERE id = %s", (explicit_user_id,))
        row = cur.fetchone()
        if not row:
            raise RuntimeError(f"--user-id '{explicit_user_id}' does not exist in public.users.")
        return row[0], f"explicit --user-id ({row[1]})"

    for uid in local_user_ids:
        cur.execute("SELECT id, email FROM users WHERE id = %s", (uid,))
        row = cur.fetchone()
        if row:
            return row[0], f"matching local user_id ({row[1]})"

    cur.execute("SELECT id, email FROM users WHERE LOWER(email) = 'test@test.com' LIMIT 1")
    row = cur.fetchone()
    if row:
        return row[0], f"email lookup ({row[1]})"

    if workspace_id:
        cur.execute(
            """
            SELECT u.id, u.email
            FROM workspace_memberships wm
            JOIN users u ON LOWER(u.email) = LOWER(wm.user_email)
            WHERE wm.workspace_id = %s AND wm.role = 'owner'
            ORDER BY wm.created_at
            LIMIT 1
            """,
            (workspace_id,),
        )
        row = cur.fetchone()
        if row:
            return row[0], f"workspace owner ({row[1]})"

    cur.execute("SELECT id, email FROM users WHERE is_admin = 1 ORDER BY created_at LIMIT 1")
    row = cur.fetchone()
    if row:
        return row[0], f"first admin ({row[1]})"

    return None, "unresolved (pass --user-id)"


def _run_postgres(
    bundle: LocalTable3Bundle,
    database_url: str,
    apply_changes: bool,
    workspace_id: str | None,
    explicit_user_id: str | None,
) -> int:
    try:
        import psycopg
        from psycopg import sql
        from psycopg.types.json import Jsonb
    except ImportError as exc:
        print(f"ERROR: psycopg is required for Supabase connectivity ({exc}).", file=sys.stderr)
        print("Use backend/venv/bin/python to run this script.", file=sys.stderr)
        return 1

    conn_kwargs: dict[str, Any] = {"prepare_threshold": None}
    if not apply_changes:
        conn_kwargs["options"] = "-c default_transaction_read_only=on"

    mode_label = "APPLY (atomic transaction, ON CONFLICT DO NOTHING)" if apply_changes else "DRY-RUN (read-only, ZERO writes)"
    print(f"\n=== Supabase Table 3 Sync — {mode_label} ===")

    with psycopg.connect(database_url, **conn_kwargs) as conn:
        with conn.cursor() as cur:
            # Inspect target schema columns & types
            dash_cols = _fetch_pg_column_types(cur, "dashboards")
            doc_cols = _fetch_pg_column_types(cur, "documents")
            dd_cols = _fetch_pg_column_types(cur, "dashboard_documents")

            for tbl, cols in (
                ("dashboards", dash_cols),
                ("documents", doc_cols),
                ("dashboard_documents", dd_cols),
            ):
                if not cols:
                    raise RuntimeError(f"Required table public.{tbl} not found in target database.")

            missing_optional_doc = [c for c in ("source_text",) if c not in doc_cols]
            if missing_optional_doc:
                print(f"WARNING: documents table missing optional column(s): {missing_optional_doc}")

            # List workspaces
            cur.execute("SELECT id, name, created_by FROM workspaces ORDER BY created_at, id")
            workspaces = cur.fetchall()
            print(f"\nAvailable workspaces ({len(workspaces)}):")
            ws_ids = set()
            for ws_id, ws_name, ws_by in workspaces:
                ws_ids.add(ws_id)
                print(f"  - {ws_id} | name={ws_name!r} | created_by={ws_by!r}")

            if workspace_id and workspace_id not in ws_ids:
                raise RuntimeError(
                    f"--workspace-id '{workspace_id}' not found in public.workspaces. "
                    f"Available: {sorted(ws_ids)}"
                )

            target_ws = workspace_id
            if apply_changes and not target_ws:
                raise RuntimeError("--apply requires --workspace-id <WS_ID>.")

            # Resolve user_id for document inserts
            target_user_id, user_source = _resolve_target_user_id(
                cur=cur,
                explicit_user_id=explicit_user_id,
                local_user_ids=bundle.local_user_ids,
                workspace_id=target_ws,
            )
            print(f"\nDocument owner user_id : {target_user_id} [{user_source}]")

            # Check existing dashboards
            cur.execute(
                "SELECT id, workspace_id, name FROM dashboards WHERE id = ANY(%s)",
                (list(TABLE3_DASHBOARD_IDS),),
            )
            existing_dashboards = {row[0]: (row[1], row[2]) for row in cur.fetchall()}

            dash_to_insert = [d for d in bundle.dashboards if d["id"] not in existing_dashboards]
            print(f"\nDashboards: {len(existing_dashboards)} existing, {len(dash_to_insert)} to insert")
            for d in bundle.dashboards:
                did = d["id"]
                if did in existing_dashboards:
                    ew, en = existing_dashboards[did]
                    print(f"  [SKIP]   {did} | {d['name']} (already in workspace={ew!r}, name={en!r})")
                else:
                    print(f"  [INSERT] {did} | {d['name']} -> workspace={target_ws or '<choose --workspace-id>'}")

            # Check existing documents by ID
            local_doc_ids = [doc["id"] for doc in bundle.documents]
            cur.execute(
                "SELECT id, workspace_id, filename FROM documents WHERE id = ANY(%s)",
                (local_doc_ids,),
            )
            existing_docs_by_id = {row[0]: (row[1], row[2]) for row in cur.fetchall()}

            # Check existing documents by (workspace_id, filename) when workspace is known
            existing_docs_by_ws_filename: dict[str, str] = {}
            if target_ws:
                local_filenames = [doc["filename"] for doc in bundle.documents]
                cur.execute(
                    "SELECT id, filename FROM documents WHERE workspace_id = %s AND filename = ANY(%s)",
                    (target_ws, local_filenames),
                )
                existing_docs_by_ws_filename = {row[1]: row[0] for row in cur.fetchall()}

            doc_id_remap: dict[str, str] = {}
            docs_to_insert: list[dict[str, Any]] = []
            docs_skipped_id = 0
            docs_skipped_filename = 0

            for doc in bundle.documents:
                lid = doc["id"]
                fn = doc["filename"]
                if lid in existing_docs_by_id:
                    doc_id_remap[lid] = lid
                    docs_skipped_id += 1
                elif fn in existing_docs_by_ws_filename:
                    doc_id_remap[lid] = existing_docs_by_ws_filename[fn]
                    docs_skipped_filename += 1
                else:
                    doc_id_remap[lid] = lid
                    docs_to_insert.append(doc)

            print(
                f"\nDocuments : {docs_skipped_id} existing (by id), "
                f"{docs_skipped_filename} existing (by workspace+filename), "
                f"{len(docs_to_insert)} to insert"
            )
            if docs_skipped_filename > 0:
                print(
                    "  NOTE: Existing (workspace_id, filename) matches will be reused without overwriting "
                    "and linked in dashboard_documents."
                )

            # Check existing dashboard_documents
            cur.execute(
                "SELECT dashboard_id, document_id FROM dashboard_documents WHERE dashboard_id = ANY(%s)",
                (list(TABLE3_DASHBOARD_IDS),),
            )
            existing_dd_pairs = {(row[0], row[1]) for row in cur.fetchall()}

            dd_to_insert: list[dict[str, Any]] = []
            dd_skipped = 0
            for dd in bundle.dashboard_documents:
                mapped_doc_id = doc_id_remap.get(dd["document_id"], dd["document_id"])
                if (dd["dashboard_id"], mapped_doc_id) in existing_dd_pairs:
                    dd_skipped += 1
                else:
                    dd_copy = dict(dd)
                    dd_copy["document_id"] = mapped_doc_id
                    dd_to_insert.append(dd_copy)

            print(f"dashboard_documents: {dd_skipped} existing, {len(dd_to_insert)} to insert")

            if not apply_changes:
                print("\nDRY-RUN complete. Zero writes were made to Supabase.")
                print("To apply missing rows, re-run with:")
                print(
                    f"  backend/venv/bin/python {sys.argv[0]} --apply --workspace-id <WS_ID>"
                    + (f" --user-id {target_user_id}" if target_user_id and not explicit_user_id else "")
                )
                return 0

            # --apply path
            if not target_user_id:
                raise RuntimeError(
                    "Could not resolve a valid Supabase users.id for documents. "
                    "Re-run with --user-id <USER_ID>."
                )

            # Columns we are willing to insert (filtered to columns present in target DB)
            dash_insert_cols = [
                c
                for c in (
                    "id",
                    "workspace_id",
                    "name",
                    "description",
                    "prompt",
                    "schema",
                    "model",
                    "dashboard_type",
                    "workflow_id",
                    "workflow_source",
                    "workflow_version",
                    "workflow_revision",
                    "workflow_definition_json",
                    "token_limit",
                    "created_by",
                    "campaign_flow",
                    "is_frozen",
                    "created_at",
                )
                if c in dash_cols
            ]
            doc_insert_cols = [
                c
                for c in (
                    "id",
                    "user_id",
                    "workspace_id",
                    "filename",
                    "file_path",
                    "file_size",
                    "content_type",
                    "status",
                    "error_message",
                    "content_hash",
                    "metadata",
                    "source_text",
                    "created_at",
                    "updated_at",
                )
                if c in doc_cols
            ]
            dd_insert_cols = [
                c
                for c in (
                    "dashboard_id",
                    "document_id",
                    "coded_values",
                    "status",
                    "error_message",
                    "error_type",
                    "current_step",
                    "total_steps",
                    "workflow_trace",
                    "workflow_context",
                    "created_at",
                )
                if c in dd_cols
            ]

            dash_stmt = sql.SQL(
                "INSERT INTO public.dashboards ({cols}) VALUES ({vals}) ON CONFLICT DO NOTHING"
            ).format(
                cols=sql.SQL(", ").join(sql.Identifier(c) for c in dash_insert_cols),
                vals=sql.SQL(", ").join(sql.Placeholder() for _ in dash_insert_cols),
            )
            doc_stmt = sql.SQL(
                "INSERT INTO public.documents ({cols}) VALUES ({vals}) ON CONFLICT DO NOTHING"
            ).format(
                cols=sql.SQL(", ").join(sql.Identifier(c) for c in doc_insert_cols),
                vals=sql.SQL(", ").join(sql.Placeholder() for _ in doc_insert_cols),
            )
            dd_stmt = sql.SQL(
                "INSERT INTO public.dashboard_documents ({cols}) VALUES ({vals}) ON CONFLICT (dashboard_id, document_id) DO NOTHING"
            ).format(
                cols=sql.SQL(", ").join(sql.Identifier(c) for c in dd_insert_cols),
                vals=sql.SQL(", ").join(sql.Placeholder() for _ in dd_insert_cols),
            )

            inserted_dash = 0
            inserted_docs = 0
            inserted_dd = 0

            with conn.transaction():
                for d in dash_to_insert:
                    row = dict(d)
                    row["workspace_id"] = target_ws
                    params = [
                        _adapt_pg_value(row.get(c), dash_cols[c], c, DASHBOARD_JSON_COLS, Jsonb)
                        for c in dash_insert_cols
                    ]
                    cur.execute(dash_stmt, params)
                    inserted_dash += cur.rowcount

                for doc in docs_to_insert:
                    row = dict(doc)
                    row["workspace_id"] = target_ws
                    row["user_id"] = target_user_id
                    params = [
                        _adapt_pg_value(row.get(c), doc_cols[c], c, DOCUMENT_JSON_COLS, Jsonb)
                        for c in doc_insert_cols
                    ]
                    cur.execute(doc_stmt, params)
                    inserted_docs += cur.rowcount

                for dd in dd_to_insert:
                    params = [
                        _adapt_pg_value(dd.get(c), dd_cols[c], c, DASH_DOC_JSON_COLS, Jsonb)
                        for c in dd_insert_cols
                    ]
                    cur.execute(dd_stmt, params)
                    inserted_dd += cur.rowcount

            print("\nAPPLY committed atomically:")
            print(f"  dashboards inserted          : {inserted_dash}")
            print(f"  documents inserted           : {inserted_docs}")
            print(f"  dashboard_documents inserted : {inserted_dd}")
            print(
                f"  skipped (already present)    : dashboards={len(existing_dashboards)}, "
                f"documents={docs_skipped_id + docs_skipped_filename}, dashboard_documents={dd_skipped}"
            )
            return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description=(
            "Safely inspect or sync the 3 verified local Table 3 dashboards from "
            "backend/data/local_rag.db (read-only) into Supabase PostgreSQL."
        )
    )
    parser.add_argument(
        "--sqlite-path",
        type=Path,
        default=DEFAULT_SQLITE_PATH,
        help=f"Path to local SQLite database (default: {DEFAULT_SQLITE_PATH})",
    )
    parser.add_argument(
        "--source-root",
        type=Path,
        default=DEFAULT_SOURCE_ROOT,
        help=(
            "Directory containing original 169 law files for clean source_text "
            f"(default: {DEFAULT_SOURCE_ROOT})"
        ),
    )
    mode_group = parser.add_mutually_exclusive_group()
    mode_group.add_argument(
        "--local-inspect",
        action="store_true",
        help="Read-only inspection of local_rag.db only (no DATABASE_URL required).",
    )
    mode_group.add_argument(
        "--dry-run",
        action="store_true",
        help="Default mode: read-only check against Supabase DATABASE_URL (zero writes).",
    )
    mode_group.add_argument(
        "--apply",
        action="store_true",
        help="Insert missing rows into Supabase in one atomic transaction (ON CONFLICT DO NOTHING).",
    )
    parser.add_argument(
        "--workspace-id",
        type=str,
        default=None,
        help="Target Supabase workspace ID (required with --apply; optional with --dry-run).",
    )
    parser.add_argument(
        "--user-id",
        type=str,
        default=None,
        help="Target Supabase public.users.id for newly inserted documents (auto-resolved if omitted).",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    source_root: Path | None = args.source_root
    bundle = load_local_table3_bundle(
        sqlite_path=args.sqlite_path,
        source_root=source_root,
        load_source_text=True,
    )
    print_local_summary(bundle, args.sqlite_path, source_root)

    if args.local_inspect:
        return 0

    if args.apply and not args.workspace_id:
        parser.error("--apply requires --workspace-id <WS_ID>.")

    database_url = os.environ.get("DATABASE_URL", "").strip()
    if not database_url:
        print(
            "\nERROR: DATABASE_URL environment variable is not set.\n"
            "This script never reads .env files automatically.\n"
            "Export DATABASE_URL explicitly, e.g.:\n"
            '  export DATABASE_URL="postgresql://user:pass@host:5432/postgres?sslmode=require"\n'
            "Or run with --local-inspect to inspect local_rag.db without Supabase.",
            file=sys.stderr,
        )
        return 2

    return _run_postgres(
        bundle=bundle,
        database_url=database_url,
        apply_changes=bool(args.apply),
        workspace_id=args.workspace_id,
        explicit_user_id=args.user_id,
    )


if __name__ == "__main__":
    raise SystemExit(main())
