#!/usr/bin/env python3
"""Export all objects from a Supabase Storage bucket via REST API.

Reads credentials ONLY from environment variables (SUPABASE_URL and
SUPABASE_SERVICE_ROLE_KEY) or explicit CLI flags. NEVER reads .env files
automatically and performs NO LLM calls and NO writes to Supabase.

Outputs (written to --output-dir):
  objects/<bucket>/<path...>   — Downloaded binary files (skipped in --dry-run)
  storage_manifest.json        — Listing, sizes, content types, SHA-256 hashes, status
  MANIFEST.sha256              — SHA-256 manifest of downloaded files + storage_manifest.json

Usage:
  export SUPABASE_URL="https://<project-ref>.supabase.co"
  export SUPABASE_SERVICE_ROLE_KEY="<service-role-key>"
  backend/venv/bin/python scripts/export_supabase_storage.py --bucket documents --output-dir backups/storage_export
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any
from urllib.parse import quote

import httpx

PAGE_SIZE = 100


def _sanitize_rel_path(value: str) -> str:
    """Validate and normalize a relative object path without traversal segments."""
    cleaned = str(value or "").replace("\\", "/").lstrip("/")
    raw_parts = cleaned.split("/")
    if any(p == ".." for p in raw_parts):
        raise ValueError(f"Unsafe storage object path containing '..': {value!r}")
    parts = [p for p in PurePosixPath(cleaned).parts if p not in ("", ".")]
    if not parts:
        raise ValueError(f"Empty storage object path: {value!r}")
    return "/".join(parts)


def _headers(service_key: str, content_type: str | None = None) -> dict[str, str]:
    headers = {
        "Authorization": f"Bearer {service_key}",
        "apikey": service_key,
    }
    if content_type:
        headers["Content-Type"] = content_type
    return headers


def _list_prefix(
    client: httpx.Client,
    supabase_url: str,
    service_key: str,
    bucket: str,
    prefix: str,
) -> list[dict[str, Any]]:
    """List all entries directly under a prefix using pagination."""
    url = f"{supabase_url}/storage/v1/object/list/{quote(bucket, safe='')}"
    entries: list[dict[str, Any]] = []
    offset = 0

    while True:
        payload = {
            "prefix": prefix,
            "limit": PAGE_SIZE,
            "offset": offset,
            "sortBy": {"column": "name", "order": "asc"},
        }
        res = client.post(
            url,
            headers=_headers(service_key, "application/json"),
            json=payload,
        )
        res.raise_for_status()
        batch = res.json()
        if not isinstance(batch, list):
            raise RuntimeError(f"Unexpected list response for prefix={prefix!r}: {batch!r}")
        entries.extend(batch)
        if len(batch) < PAGE_SIZE:
            break
        offset += PAGE_SIZE

    return entries


def list_all_objects(
    client: httpx.Client,
    supabase_url: str,
    service_key: str,
    bucket: str,
) -> list[dict[str, Any]]:
    """Recursively enumerate all object files inside a Supabase Storage bucket."""
    discovered: list[dict[str, Any]] = []
    stack: list[str] = [""]

    while stack:
        prefix = stack.pop()
        entries = _list_prefix(client, supabase_url, service_key, bucket, prefix)
        for entry in entries:
            name = entry.get("name")
            if not name or name == ".emptyFolderPlaceholder":
                continue
            full_path = f"{prefix}/{name}".lstrip("/") if prefix else name
            # In Supabase Storage list API, virtual folders have id=None and metadata=None
            is_folder = entry.get("id") is None and entry.get("metadata") is None
            if is_folder:
                stack.append(full_path)
            else:
                metadata = entry.get("metadata") or {}
                discovered.append(
                    {
                        "path": _sanitize_rel_path(full_path),
                        "id": entry.get("id"),
                        "size": metadata.get("size"),
                        "mimetype": metadata.get("mimetype") or metadata.get("contentType"),
                        "created_at": entry.get("created_at"),
                        "updated_at": entry.get("updated_at"),
                        "last_accessed_at": entry.get("last_accessed_at"),
                    }
                )

    discovered.sort(key=lambda item: item["path"])
    return discovered


def download_object(
    client: httpx.Client,
    supabase_url: str,
    service_key: str,
    bucket: str,
    object_path: str,
) -> tuple[bytes, str | None]:
    """Download a single object via /storage/v1/object/{bucket}/{path}."""
    encoded_bucket = quote(bucket, safe="")
    encoded_path = quote(object_path, safe="/")
    url = f"{supabase_url}/storage/v1/object/{encoded_bucket}/{encoded_path}"
    res = client.get(url, headers=_headers(service_key))
    if res.status_code == 400 or res.status_code == 404:
        # Some Supabase configurations require the /authenticated/ path for private buckets
        auth_url = f"{supabase_url}/storage/v1/object/authenticated/{encoded_bucket}/{encoded_path}"
        res = client.get(auth_url, headers=_headers(service_key))
    res.raise_for_status()
    return res.content, res.headers.get("content-type")


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def write_manifest_sha256(output_dir: Path, rel_paths: list[str]) -> Path:
    manifest_path = output_dir / "MANIFEST.sha256"
    lines: list[str] = []
    for rel in sorted(rel_paths):
        full = output_dir / rel
        if full.is_file():
            lines.append(f"{sha256_file(full)}  {rel}")
    manifest_path.write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")
    return manifest_path


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    default_date = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    parser = argparse.ArgumentParser(
        description="Recursively export objects from a Supabase Storage bucket via REST API."
    )
    parser.add_argument(
        "--supabase-url",
        default=os.environ.get("SUPABASE_URL", ""),
        help="Supabase project URL (defaults to SUPABASE_URL env var).",
    )
    parser.add_argument(
        "--service-role-key",
        default=os.environ.get("SUPABASE_SERVICE_ROLE_KEY", ""),
        help="Supabase service role key (prefer SUPABASE_SERVICE_ROLE_KEY env var over CLI arg).",
    )
    parser.add_argument(
        "--bucket",
        default="documents",
        help="Supabase Storage bucket name (default: documents).",
    )
    parser.add_argument(
        "--output-dir",
        default=f"backups/{default_date}_supabase_storage",
        help="Directory to write exported objects and manifests.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="List all bucket objects and write storage_manifest.json without downloading files.",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=60.0,
        help="HTTP request timeout in seconds (default: 60).",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)

    supabase_url = (args.supabase_url or "").strip().rstrip("/")
    service_key = (args.service_role_key or "").strip()

    if not supabase_url or not service_key:
        print(
            "ERROR: Both SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set "
            "(via environment variables or CLI flags).\n"
            "This script intentionally does NOT read .env files automatically.",
            file=sys.stderr,
        )
        return 1

    output_dir = Path(args.output_dir)
    objects_root = output_dir / "objects" / args.bucket
    output_dir.mkdir(parents=True, exist_ok=True)
    if not args.dry_run:
        objects_root.mkdir(parents=True, exist_ok=True)

    exported_at = datetime.now(timezone.utc).isoformat()
    print(f"[export_supabase_storage] Bucket: {args.bucket} | Dry-run: {args.dry_run}")
    print(f"[export_supabase_storage] Output directory: {output_dir}")

    manifest_items: list[dict[str, Any]] = []
    downloaded_rel_paths: list[str] = []
    total_bytes = 0
    downloaded_count = 0
    failed_count = 0

    with httpx.Client(timeout=args.timeout) as client:
        objects = list_all_objects(client, supabase_url, service_key, args.bucket)
        print(f"[export_supabase_storage] Discovered {len(objects)} object(s).")

        for idx, obj in enumerate(objects, start=1):
            rel_obj_path = obj["path"]
            record = dict(obj)
            if args.dry_run:
                record["status"] = "dry_run"
                record["local_path"] = None
                record["sha256"] = None
                if isinstance(obj.get("size"), int):
                    total_bytes += obj["size"]
                manifest_items.append(record)
                continue

            dest_path = objects_root / rel_obj_path
            dest_path.parent.mkdir(parents=True, exist_ok=True)
            try:
                content, resp_content_type = download_object(
                    client, supabase_url, service_key, args.bucket, rel_obj_path
                )
                dest_path.write_bytes(content)
                rel_local = str(dest_path.relative_to(output_dir))
                downloaded_rel_paths.append(rel_local)
                file_hash = sha256_bytes(content)
                total_bytes += len(content)
                downloaded_count += 1
                record["status"] = "downloaded"
                record["downloaded_bytes"] = len(content)
                record["response_content_type"] = resp_content_type
                record["local_path"] = rel_local
                record["sha256"] = file_hash
                if idx % 25 == 0 or idx == len(objects):
                    print(f"  [{idx}/{len(objects)}] Downloaded {rel_obj_path} ({len(content)} bytes)")
            except Exception as exc:
                failed_count += 1
                record["status"] = "failed"
                record["error"] = str(exc)
                print(f"  [{idx}/{len(objects)}] FAILED {rel_obj_path}: {exc}", file=sys.stderr)
            manifest_items.append(record)

    manifest = {
        "schema_version": "1.0",
        "exported_at_utc": exported_at,
        "supabase_url": supabase_url,
        "bucket": args.bucket,
        "dry_run": args.dry_run,
        "object_count": len(objects),
        "downloaded_count": downloaded_count,
        "failed_count": failed_count,
        "total_bytes": total_bytes,
        "objects": manifest_items,
    }
    manifest_json_path = output_dir / "storage_manifest.json"
    manifest_json_path.write_text(json.dumps(manifest, indent=2, sort_keys=False) + "\n", encoding="utf-8")

    sha_targets = ["storage_manifest.json", *downloaded_rel_paths]
    sha_path = write_manifest_sha256(output_dir, sha_targets)

    print(
        f"[export_supabase_storage] Done. Objects: {len(objects)} | "
        f"Downloaded: {downloaded_count} | Failed: {failed_count} | Bytes: {total_bytes}"
    )
    print(f"[export_supabase_storage] Wrote {manifest_json_path}")
    print(f"[export_supabase_storage] Wrote {sha_path}")

    return 2 if failed_count > 0 else 0


if __name__ == "__main__":
    raise SystemExit(main())
