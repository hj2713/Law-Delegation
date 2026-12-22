#!/usr/bin/env bash
# =============================================================================
# backup_postgres.sh — Full logical backup of Law Delegation PostgreSQL DB
# =============================================================================
# Usage:
#   export DATABASE_URL="postgresql://user:pass@host:5432/dbname?sslmode=require"
#   ./scripts/backup_postgres.sh [OUTPUT_DIR]
#
# Defaults:
#   OUTPUT_DIR = backups/YYYY-MM-DD_postgres_backup
#
# Outputs written to OUTPUT_DIR:
#   full_backup.dump   — pg_dump custom format (--no-owner --no-acl)
#   schema_only.sql    — DDL-only dump (--schema-only --no-owner --no-acl)
#   row_counts.txt     — Exact row counts for all public base tables
#   db_metadata.txt    — PostgreSQL version, extensions (vector, pg_trgm), UTC timestamp
#   MANIFEST.sha256    — SHA-256 checksums for all artifacts
#
# Notes:
#   - NEVER reads .env files automatically; export DATABASE_URL explicitly.
#   - For Supabase transaction pooler (port 6543), prefer the Direct Connection
#     URI (port 5432) or Session Pooler for pg_dump compatibility.
#   - Contains NO LLM calls and performs strictly read-only operations.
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
    printf '[backup_postgres] %s\n' "$1"
}

compute_sha256() {
    local target_dir="$1"
    (
        cd "$target_dir"
        if command -v sha256sum >/dev/null 2>&1; then
            sha256sum full_backup.dump schema_only.sql row_counts.txt db_metadata.txt > MANIFEST.sha256
        elif command -v shasum >/dev/null 2>&1; then
            shasum -a 256 full_backup.dump schema_only.sql row_counts.txt db_metadata.txt > MANIFEST.sha256
        else
            die "Neither sha256sum nor shasum found. Install coreutils or use macOS shasum."
        fi
    )
}

usage() {
    cat <<'EOF'
Usage: backup_postgres.sh [OUTPUT_DIR]

Environment variables:
  DATABASE_URL   (required) PostgreSQL connection URI (prefer direct port 5432 for pg_dump).

Arguments:
  OUTPUT_DIR     (optional) Directory to write backup artifacts.
                 Default: backups/<YYYY-MM-DD>_postgres_backup

Options:
  -h, --help     Show this help message and exit.

Example:
  export DATABASE_URL="postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=require"
  ./scripts/backup_postgres.sh
EOF
}

# ---------------------------------------------------------------------------
# Parse args
# ---------------------------------------------------------------------------
if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
    usage
    exit 0
fi

OUTPUT_DIR="${1:-backups/$(date -u +%Y-%m-%d)_postgres_backup}"

# ---------------------------------------------------------------------------
# Prerequisite checks
# ---------------------------------------------------------------------------
if [[ -z "${DATABASE_URL:-}" ]]; then
    cat >&2 <<'EOF'
ERROR: DATABASE_URL environment variable is not set.

This script intentionally does NOT read .env files automatically.
Export DATABASE_URL in your shell before running:

  export DATABASE_URL="postgresql://USER:PASSWORD@HOST:5432/postgres?sslmode=require"
  ./scripts/backup_postgres.sh

Tip: For Supabase, use the Direct connection string (port 5432) or Session pooler,
NOT the Transaction pooler (port 6543), because pg_dump requires session state.
EOF
    exit 1
fi

for cmd in pg_dump psql; do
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

if [[ "$DATABASE_URL" == *":6543/"* ]]; then
    printf 'WARNING: DATABASE_URL appears to use port 6543 (Supabase pgBouncer transaction pooler).\n' >&2
    printf '         pg_dump may fail in transaction mode. Prefer direct/session port 5432.\n' >&2
fi

mkdir -p "$OUTPUT_DIR"
info "Output directory: $OUTPUT_DIR"

# ---------------------------------------------------------------------------
# 1. Record PostgreSQL version & installed extensions
# ---------------------------------------------------------------------------
info "Recording PostgreSQL version and extensions..."
{
    printf 'backup_timestamp_utc=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf 'pg_dump_version=%s\n' "$(pg_dump --version)"
    printf 'psql_version=%s\n' "$(psql --version)"
    printf '\n--- server_version ---\n'
    psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -At -c "SELECT version();"
    printf '\n--- installed_extensions ---\n'
    psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -c "
        SELECT extname, extversion, n.nspname AS schema
        FROM pg_extension e
        JOIN pg_namespace n ON n.oid = e.extnamespace
        ORDER BY extname;
    "
    printf '\n--- required_extension_check ---\n'
    psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -At -c "
        SELECT req.ext || '=' || COALESCE((SELECT extversion FROM pg_extension WHERE extname = req.ext), 'MISSING')
        FROM (VALUES ('vector'), ('pg_trgm')) AS req(ext);
    "
} > "$OUTPUT_DIR/db_metadata.txt"

# ---------------------------------------------------------------------------
# 2. Full custom-format backup (data + schema)
# ---------------------------------------------------------------------------
info "Running pg_dump (custom format) -> full_backup.dump ..."
pg_dump \
    --dbname="$DATABASE_URL" \
    --format=custom \
    --no-owner \
    --no-acl \
    --file="$OUTPUT_DIR/full_backup.dump"

# ---------------------------------------------------------------------------
# 3. Schema-only SQL backup
# ---------------------------------------------------------------------------
info "Running pg_dump (schema-only) -> schema_only.sql ..."
pg_dump \
    --dbname="$DATABASE_URL" \
    --schema-only \
    --no-owner \
    --no-acl \
    --file="$OUTPUT_DIR/schema_only.sql"

# ---------------------------------------------------------------------------
# 4. Exact table row counts (public schema)
# ---------------------------------------------------------------------------
info "Exporting table row counts -> row_counts.txt ..."
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -At -c "
    SELECT format(
        'SELECT %L AS table_name, COUNT(*) AS row_count FROM %I.%I;',
        table_name, table_schema, table_name
    )
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_type = 'BASE TABLE'
    ORDER BY table_name;
" | psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -At -F $'\t' | sort > "$OUTPUT_DIR/row_counts.txt"

# ---------------------------------------------------------------------------
# 5. Generate SHA-256 manifest
# ---------------------------------------------------------------------------
info "Generating MANIFEST.sha256 ..."
compute_sha256 "$OUTPUT_DIR"

# ---------------------------------------------------------------------------
# Summary
# ---------------------------------------------------------------------------
info "Backup completed successfully."
printf '\nArtifacts in %s:\n' "$OUTPUT_DIR"
ls -lh "$OUTPUT_DIR"
printf '\nTable row counts:\n'
cat "$OUTPUT_DIR/row_counts.txt"
printf '\nIMPORTANT: Backup contains encrypted LLM API keys and user password hashes.\n'
printf 'Store this backup securely and transfer only via encrypted channels.\n'
