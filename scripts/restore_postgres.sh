#!/usr/bin/env bash
# =============================================================================
# restore_postgres.sh — Restore Law Delegation PostgreSQL DB from backup dir
# =============================================================================
# Usage:
#   export DATABASE_URL="postgresql://user:pass@host:5432/dbname?sslmode=require"
#   ./scripts/restore_postgres.sh [--yes] <BACKUP_DIR>
#
# Safety:
#   - Prompts for explicit confirmation before restoring (--yes skips prompt).
#   - Verifies MANIFEST.sha256 checksums if present.
#   - Verifies required extensions (vector, pg_trgm) exist on target database.
#   - Uses pg_restore --clean --if-exists --no-owner --no-acl.
#   - NEVER reads .env files automatically; export DATABASE_URL explicitly.
# =============================================================================

set -euo pipefail

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
die() {
    printf 'ERROR: %s\n' "$1" >&2
    exit 1
}

info() {
    printf '[restore_postgres] %s\n' "$1"
}

usage() {
    cat <<'EOF'
Usage: restore_postgres.sh [--yes] <BACKUP_DIR>

Environment variables:
  DATABASE_URL   (required) Target PostgreSQL connection URI (prefer direct port 5432).

Arguments:
  BACKUP_DIR     (required) Directory created by scripts/backup_postgres.sh
                 containing full_backup.dump.

Options:
  --yes, -y      Skip interactive confirmation prompt.
  -h, --help     Show this help message and exit.

Example:
  export DATABASE_URL="postgresql://postgres.<new_ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=require"
  ./scripts/restore_postgres.sh backups/2026-12-21_postgres_backup
EOF
}

verify_manifest() {
    local dir="$1"
    if [[ ! -f "$dir/MANIFEST.sha256" ]]; then
        printf 'WARNING: MANIFEST.sha256 not found in %s; skipping checksum verification.\n' "$dir" >&2
        return 0
    fi
    info "Verifying MANIFEST.sha256 checksums..."
    (
        cd "$dir"
        if command -v sha256sum >/dev/null 2>&1; then
            sha256sum -c MANIFEST.sha256
        elif command -v shasum >/dev/null 2>&1; then
            shasum -a 256 -c MANIFEST.sha256
        else
            printf 'WARNING: Neither sha256sum nor shasum found; skipping checksum verification.\n' >&2
        fi
    )
}

# ---------------------------------------------------------------------------
# Parse args
# ---------------------------------------------------------------------------
ASSUME_YES=0
BACKUP_DIR=""

while [[ $# -gt 0 ]]; do
    case "$1" in
        -y|--yes)
            ASSUME_YES=1
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        -*)
            die "Unknown option: $1 (see --help)"
            ;;
        *)
            if [[ -n "$BACKUP_DIR" ]]; then
                die "Unexpected extra argument: $1 (see --help)"
            fi
            BACKUP_DIR="$1"
            shift
            ;;
    esac
done

if [[ -z "$BACKUP_DIR" ]]; then
    usage >&2
    die "BACKUP_DIR argument is required."
fi

# ---------------------------------------------------------------------------
# Prerequisite checks
# ---------------------------------------------------------------------------
if [[ -z "${DATABASE_URL:-}" ]]; then
    cat >&2 <<'EOF'
ERROR: DATABASE_URL environment variable is not set.

This script intentionally does NOT read .env files automatically.
Export the TARGET DATABASE_URL in your shell before running:

  export DATABASE_URL="postgresql://USER:PASSWORD@HOST:5432/postgres?sslmode=require"
  ./scripts/restore_postgres.sh [--yes] <BACKUP_DIR>
EOF
    exit 1
fi

for cmd in pg_restore psql; do
    if ! command -v "$cmd" >/dev/null 2>&1; then
        cat >&2 <<EOF
ERROR: Required PostgreSQL client tool '$cmd' was not found on PATH.

Install it with:
  macOS (Homebrew):  brew install libpq && brew link --force libpq
                     (or: export PATH="/opt/homebrew/opt/libpq/bin:\$PATH")
  Debian / Ubuntu:   sudo apt-get update && sudo apt-get install -y postgresql-client
  RHEL / Fedora:     sudo dnf install -y postgresql
EOF
        exit 1
    fi
done

if [[ ! -d "$BACKUP_DIR" ]]; then
    die "Backup directory does not exist: $BACKUP_DIR"
fi

DUMP_FILE="$BACKUP_DIR/full_backup.dump"
if [[ ! -f "$DUMP_FILE" ]]; then
    die "Required dump file not found: $DUMP_FILE"
fi

if [[ "$DATABASE_URL" == *":6543/"* ]]; then
    printf 'WARNING: DATABASE_URL appears to use port 6543 (Supabase pgBouncer transaction pooler).\n' >&2
    printf '         pg_restore may fail in transaction mode. Prefer direct/session port 5432.\n' >&2
fi

# ---------------------------------------------------------------------------
# Verify manifest checksums
# ---------------------------------------------------------------------------
verify_manifest "$BACKUP_DIR"

# ---------------------------------------------------------------------------
# Confirm destructive restore
# ---------------------------------------------------------------------------
DB_HOST_DISPLAY="$(printf '%s' "$DATABASE_URL" | sed -E 's|^[^@]*@||; s|\?.*$||')"
printf '\n'
printf '====================================================================\n'
printf '  DESTRUCTIVE DATABASE RESTORE CONFIRMATION\n'
printf '====================================================================\n'
printf '  Target DB:    %s\n' "$DB_HOST_DISPLAY"
printf '  Backup Dir:   %s\n' "$BACKUP_DIR"
printf '  Dump File:    %s\n' "$DUMP_FILE"
printf '  Flags:        --clean --if-exists --no-owner --no-acl\n'
printf '\n'
printf '  WARNING: Existing objects in the target schema that match objects\n'
printf '  in full_backup.dump will be DROPPED and REPLACED.\n'
printf '====================================================================\n'

if [[ "$ASSUME_YES" -ne 1 ]]; then
    read -r -p "Type 'RESTORE' to proceed: " CONFIRM
    if [[ "$CONFIRM" != "RESTORE" ]]; then
        info "Restore aborted by user."
        exit 1
    fi
else
    info "--yes provided; skipping interactive confirmation."
fi

# ---------------------------------------------------------------------------
# 1. Check required extensions (vector, pg_trgm)
# ---------------------------------------------------------------------------
info "Checking required extensions (vector, pg_trgm) on target database..."
MISSING_EXTS="$(psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -At -c "
    SELECT req.ext
    FROM (VALUES ('vector'), ('pg_trgm')) AS req(ext)
    WHERE NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = req.ext)
    ORDER BY req.ext;
")"

if [[ -n "$MISSING_EXTS" ]]; then
    printf 'WARNING: Missing extension(s) on target database: %s\n' "$(printf '%s' "$MISSING_EXTS" | tr '\n' ' ')"
    info "Attempting to enable missing extensions (vector, pg_trgm)..."
    for ext in $MISSING_EXTS; do
        if ! psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -c "CREATE EXTENSION IF NOT EXISTS ${ext};"; then
            die "Failed to create extension '${ext}'. Enable it in the Supabase Dashboard (Database -> Extensions) and retry."
        fi
    done
fi

info "Installed extensions:"
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -c "
    SELECT extname, extversion
    FROM pg_extension
    WHERE extname IN ('vector', 'pg_trgm')
    ORDER BY extname;
"

# ---------------------------------------------------------------------------
# 2. Restore dump
# ---------------------------------------------------------------------------
info "Running pg_restore --clean --if-exists --no-owner --no-acl ..."
pg_restore \
    --dbname="$DATABASE_URL" \
    --clean \
    --if-exists \
    --no-owner \
    --no-acl \
    --exit-on-error \
    "$DUMP_FILE"

# ---------------------------------------------------------------------------
# 3. Post-restore row counts across key tables
# ---------------------------------------------------------------------------
info "Post-restore row counts across key tables:"
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -c "
    SELECT table_name,
           (xpath('/row/cnt/text()', query_to_xml(format('SELECT COUNT(*) AS cnt FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text::int AS row_count
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_type = 'BASE TABLE'
      AND table_name IN (
          'workspaces', 'users', 'workspace_memberships',
          'user_llm_credentials', 'workspace_llm_credentials',
          'coding_workflows', 'coding_workflow_templates', 'coding_workflow_versions',
          'dashboards', 'dashboard_documents', 'workflow_jobs',
          'documents', 'document_chunks',
          'threads', 'messages', 'model_pricing', 'llm_usage_logs'
      )
    ORDER BY table_name;
"

if [[ -f "$BACKUP_DIR/row_counts.txt" ]]; then
    info "Reference pre-backup row counts (from row_counts.txt):"
    cat "$BACKUP_DIR/row_counts.txt"
fi

# ---------------------------------------------------------------------------
# 4. Post-restore verification reminders
# ---------------------------------------------------------------------------
cat <<'EOF'

====================================================================
  RESTORE COMPLETE — REQUIRED POST-RESTORE CHECKS
====================================================================
  1. LLM_ENCRYPTION_KEY (CRITICAL):
     Ensure the backend uses the EXACT SAME LLM_ENCRYPTION_KEY (and legacy
     JWT_SECRET if rows predate LLM_ENCRYPTION_KEY) so encrypted entries in
     user_llm_credentials, workspace_llm_credentials, and
     users.llm_api_key_encrypted can still be decrypted.

  2. Row-Level Security (RLS) & PostgREST roles:
     Verify RLS is enabled on all 17 public tables and that anon/authenticated
     grants match backend/app/db/schemas/postgres_schema.sql.
     Check with:
       SELECT tablename, rowsecurity FROM pg_tables
       WHERE schemaname = 'public' ORDER BY tablename;

  3. Supabase Storage:
     Database restore does NOT restore files inside Supabase Storage buckets.
     Restore the 'documents' bucket objects separately from your storage export.

  4. Backend health check:
     Start/restart the backend and verify:
       curl -fsS https://<BACKEND_URL>/health
     Expected response: {"status":"ok"}

  5. Auth & test@test.com reminder:
     Remember backend/app/core/schema.py ensures test@test.com exists and has
     active 'owner' membership on ws_prod_00000001 on every backend startup.
     Review docs/handover/DEPLOY_AND_TRANSFER_RUNBOOK.md before production use.
====================================================================
EOF
