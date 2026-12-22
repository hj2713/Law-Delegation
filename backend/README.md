# Law Delegation Platform — Backend API

FastAPI backend powering the [Law Delegation Platform](https://github.com/hj2713/Law-Delegation): multi-tenant legislative document management, versioned DAG coding workflows, concurrent multi-model LLM evaluation, encrypted BYOK credential management, and pure-Python statistical benchmarking.

See the [root README](../README.md) for the research methodology and user guide, and the [Deployment & Transfer Runbook](../docs/handover/DEPLOY_AND_TRANSFER_RUNBOOK.md) for production operations, backups, and ownership transfer.

---

## 1. Overview & Architecture

The backend runs on **FastAPI** + **Uvicorn** (`python:3.11-slim`), exposes REST and SSE streaming endpoints, and embeds a database-backed asynchronous worker (`workflow-worker-*`) for executing DAG workflow jobs.

Entry point: `app/main.py` delegates to `app/core/main.py` (`create_app()`, `lifespan()`).

### Directory Map (`backend/app/`)

| Directory | Purpose |
| --- | --- |
| [`core/`](app/core/README.md) | Pydantic `Settings` (`config.py`), DB connection pooling (`database.py`), schema execution & startup migrations (`schema.py`), JWT/workspace FastAPI deps (`deps.py`), Fernet BYOK vault (`llm_credentials.py`, `llm_resolver.py`), rate limiting, prompts, vector helpers, and FastAPI app factory (`main.py`). |
| [`routes/`](app/routes/README.md) | REST and SSE `APIRouter` handlers enforcing workspace scoping and request validation. |
| [`services/`](app/services/README.md) | Business logic: campaigns, documents, ingestion, coding, workflow orchestration, durable job queue worker (`workflow_dashboard_service.py`), retrieval, reranking, storage providers (`local`, `supabase`), chat, benchmark statistics, pricing sync, and optional email invites. |
| [`repositories/`](app/repositories/README.md) | Unit-of-Work & Repository abstraction (`base.py`, `factory.py`) with concrete PostgreSQL (`postgres.py`, `psycopg3`) and SQLite (`sqlite.py`, `sqlite3`) implementations. |
| `llm/` | Unified LLM provider registry (`openai`, `openrouter`, `gemini`, `anthropic`) and optional tracing (`langsmith`, `noop`). |
| `workflows/` | DAG workflow validator, expression evaluator, executor, schema field helpers, and built-in Standard Discretion Suite templates. |
| `schemas/` | Pydantic request/response contracts (`dashboard.py`, `document.py`, `message.py`, `thread.py`, `workflow.py`). |
| `db/schemas/` | Canonical SQL DDL files: `postgres_schema.sql` (17 tables + RLS policies) and `sqlite_schema.sql` (17 mirrored tables). |
| `tests/` | Air-gapped pytest suite using SQLite, `SafeTestConnection` query firewall, and factories (`factories.py`). |

---

## 2. Why Both PostgreSQL/Supabase and SQLite Exist

Both database engines share the same 17-table domain model through the Repository/Unit-of-Work layer (`app/repositories/factory.py`), selected by `DB_PROVIDER`:

| Engine | `DB_PROVIDER` | Purpose |
| --- | --- | --- |
| **PostgreSQL / Supabase** | `postgres` | **Production cloud database.** Uses `psycopg_pool.ConnectionPool` (`min_size=2`, `max_size=20`, `prepare_threshold=None` for pgBouncer), `pgvector` + `pg_trgm`, Row-Level Security (RLS) across all 17 tables, and row-level locking (`SELECT ... FOR UPDATE`) for concurrent merges. |
| **SQLite** | `sqlite` | **Air-gapped testing & offline local dev.** Used automatically when `TEST_MODE=1` (`data/test_local_rag.db`) or for lightweight local development without Supabase (`data/local_rag.db`). |

**Zero Cloud Touch guarantee:** Under `TEST_MODE=1`, `app/core/database.py` and `app/core/schema.py` raise a `RuntimeError` if anything attempts to connect to PostgreSQL, and `app/tests/conftest.py` patches `psycopg.connect` and blocks deletion of `local_rag.db`. Automated tests never touch production.

---

## 3. Key Features & Mechanics

- **Multi-Tenant Workspaces & RLS:** Workspaces isolate documents, chunks, campaigns, workflows, and usage logs. FastAPI guards (`get_workspace_id`, membership/admin checks, campaign ownership checks) enforce isolation at the API layer via `X-Workspace-ID` / query parameter and repository `workspace_id` filters. In PostgreSQL, all 17 public tables enable RLS (`postgres_schema.sql`), with sensitive tables (`users`, `user_llm_credentials`, `workspace_llm_credentials`, `workflow_jobs`) locked to backend-only access (`USING (false)`).
- **Authentication & Google OAuth Verification:** Supports email/password (PBKDF2-SHA256) and Google OAuth via Supabase. Backend JWTs are signed with `JWT_SECRET` (`HS256`). For `/api/auth/google-login` and `/api/auth/link-google`, `_verify_supabase_oauth_token()` verifies the Supabase OAuth token locally with `SUPABASE_JWT_SECRET` (`HS256`) and falls back to Supabase Auth REST API (`/auth/v1/user`) if needed (e.g., asymmetric keys).
- **Encrypted BYOK Vault:** Per-user (`user_llm_credentials`) and per-workspace (`workspace_llm_credentials`) API keys are encrypted at rest with **Fernet** (`cryptography`). Primary key derivation uses `LLM_ENCRYPTION_KEY`; if unset (or when decrypting legacy rows), it falls back to `JWT_SECRET` (`app/core/llm_credentials.py`). `ALLOW_SERVER_LLM_FALLBACK` defaults to `false` so authenticated users do not silently bill server-level environment keys.
- **Async `workflow_jobs` Queue & Atomic Merging:** Batch campaign coding and multi-model workflow evaluations enqueue deduplicated jobs in `workflow_jobs`. `WorkflowDashboardService` drains them with leased locks, periodic heartbeats, concurrency `10`, and startup requeueing of interrupted `processing` jobs. As models finish at different speeds, `merge_model_coded_values()` atomically merges per-model outputs into `dashboard_documents.coded_values` (using `FOR UPDATE` row locking in PostgreSQL).
- **Pure-Python Statistical Metrics:** `app/services/benchmark_evaluation_service.py` computes evaluation metrics using only Python's standard library (`math`, `collections.Counter` — no `scipy`/`scikit-learn` needed): unweighted Cohen's κ, quadratic weighted Cohen's κ (**QWK**), Spearman rank correlation (**ρ**), **F1**, and Matthews correlation coefficient (**MCC**), plus confusion diagnostics across deterministic splits.
- **Optional Email Invitations:** `app/services/email_service.py` sends workspace invite emails via **Resend** (`RESEND_API_KEY` + `EMAIL_FROM`) or **SMTP** (`SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_PORT`, `SMTP_FROM`). If neither is configured, it logs the generated URL and the app falls back to in-app pending invitations.
- **Low-Memory Defaults:** To fit 512 MB RAM containers, `ENABLE_LOCAL_EMBEDDINGS`, `ENABLE_RERANKING`, and `ENABLE_DOCLING_EXTRACTION` all default to `false` in `app/core/config.py`, and heavy ML dependencies (`torch`, `torchvision`, `docling`, `sentence-transformers`) are commented out in `requirements.txt`. Plain text, Markdown, and HTML uploads work without Docling; PDF/DOCX extraction requires enabling Docling and installing it on a higher-RAM host.

---

## 4. API Route Groups

All routers are registered in `app/core/main.py`.

| Module | Prefix | Primary Responsibilities |
| --- | --- | --- |
| `routes/health.py` | `/`, `/health` | Unauthenticated liveness probe (`{"status": "ok"}`). |
| `routes/auth.py` | `/api/auth` | Signup/login, Google OAuth login & linking, profile/permissions, workspace CRUD & invitations, key preferences, personal & workspace BYOK verification/storage, pricing lookup & LiteLLM sync. |
| `routes/dashboards.py` | `/api/dashboards` | Campaign dashboard lifecycle, document linking/upload/pagination/retry, token limit raises, adding/removing comparison models, cell/row/column re-evaluation, trace inspection, and professor benchmark comparison. |
| `routes/documents.py` | `/api/documents` | Workspace-scoped document upload (with hashing & deduplication), pagination, tag updates, workspace moves, content retrieval, bulk delete, and ingestion retry. |
| `routes/workflows.py` | `/api/workflows` | Workflow drafts, validation, testing, duplication, immutable version publishing, and running workflows against text, files, or corpus documents. |
| `routes/workflows.py` (`template_router`) | `/api/workflow-templates` | Workflow template CRUD, standard suite retrieval, duplication, and JSON import/export. |
| `routes/chat.py` | `/api/chat` | Rate-limited RAG chat streaming (`/stream`, SSE). |
| `routes/threads.py` | `/api/threads` | Conversation thread CRUD, model selection, message history, and campaign-linked threads. |
| `routes/usage.py` | `/api/usage` | Token usage and USD cost statistics (`/stats`). |

---

## 5. Local Setup & Running

### 1. Create a Virtual Environment & Install Dependencies

From the repository root (or run `../scripts/setup.sh`):

```bash
cd backend
python3 -m venv venv
venv/bin/pip install -r requirements.txt
```

### 2. Configure Environment

Copy the template and edit local settings (never commit `.env`):

```bash
cp .env.example .env
```

For offline local development, the defaults in `.env.example` already use:
- `ENV=development`
- `DB_PROVIDER=sqlite`
- `STORAGE_PROVIDER=local`
- `ALLOW_SERVER_LLM_FALLBACK=false` (add your own key in Settings or set a provider key for local testing)

### 3. Run the Server

```bash
cd backend
venv/bin/uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

- **Health check:** `curl http://localhost:8000/health` → `{"status":"ok"}`
- **Swagger UI:** `http://localhost:8000/docs` (enabled only when `ENV=development`; disabled in non-dev environments, ReDoc is always disabled).

---

## 6. Running Tests

Tests run completely air-gapped against SQLite (`TEST_MODE=1`, `DB_PROVIDER=sqlite`, `STORAGE_PROVIDER=local`, `DATABASE_URL=""`):

```bash
cd backend
venv/bin/pytest
```

Or target a specific test file:

```bash
cd backend
venv/bin/pytest app/tests/routes/test_dashboards.py
```

---

## 7. Deployment (Docker / Render)

`backend/Dockerfile` builds a `python:3.11-slim` image, installs `requirements.txt`, exposes port `8000`, and starts:

```sh
uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}
```

### Required Production Environment Variables

| Variable | Production Value / Notes |
| --- | --- |
| `ENV` | `production` (refuses to start if `JWT_SECRET` is missing or uses the auto-generated dev secret) |
| `DB_PROVIDER` | `postgres` |
| `DATABASE_URL` | Supabase PostgreSQL connection URI (pgBouncer pooler port `6543` supported) |
| `STORAGE_PROVIDER` | `supabase` (with `STORAGE_BUCKET_NAME=documents`) |
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Privileged key for private Storage bucket access (backend-only) |
| `SUPABASE_JWT_SECRET` | Verifies Supabase OAuth JWTs for Google login/linking |
| `JWT_SECRET` | Strong random secret signing backend JWTs |
| `LLM_ENCRYPTION_KEY` | Dedicated Fernet base secret for BYOK encryption (preserve exact value across redeploys!) |
| `CORS_ORIGINS` | Comma-separated allowed frontend origin(s), e.g., `https://your-app.vercel.app` |
| `ALLOW_SERVER_LLM_FALLBACK` | Keep `false` so users bring their own API keys |
| `ENABLE_LOCAL_EMBEDDINGS`, `ENABLE_RERANKING`, `ENABLE_DOCLING_EXTRACTION` | Keep `false` on **512 MB RAM** tiers (Render/free-tier Docker containers) |

- **Health check probe:** `GET /health` → `{"status":"ok"}`
- **Memory note (512 MB RAM):** Do not uncomment `torch`, `torchvision`, `docling`, or `sentence-transformers` in `requirements.txt` unless deploying to a higher-RAM host.
- **Full production runbook:** See [`../docs/handover/DEPLOY_AND_TRANSFER_RUNBOOK.md`](../docs/handover/DEPLOY_AND_TRANSFER_RUNBOOK.md) for backups, disaster recovery, key rotation, and transfer procedures.

---

## 8. Maintenance Notes

- **`schema.py` startup seed for `test@test.com`:** On every startup in PostgreSQL mode, `init_postgres_db()` (`app/core/schema.py`) ensures `test@test.com` exists (re-creating it with password `test@test.com` if missing) and upserts an active `owner` membership on canonical workspace `ws_prod_00000001` (`PRODUCTION`). In non-dev/non-test environments, an existing password hash is preserved—rotate the password hash in production or gate that block behind `_is_dev_or_test()` before deleting the account.
- **PostgreSQL port `6543` vs. `5432`:**
  - **App runtime (`6543`):** FastAPI disables auto-prepared statements (`prepare_threshold=None`) so it works cleanly through Supabase's pgBouncer transaction pooler (port `6543`).
  - **Backups / restores / `psql` (`5432`):** Tools like `pg_dump`, `pg_restore`, and `psql` require session state—always use the direct/session connection URI on port `5432`.
- **Legacy `coded_values` cleanup:** On startup, `_clean_bloated_coded_values()` moves any legacy embedded `trace`/`context` objects out of `dashboard_documents.coded_values` into `workflow_trace`/`workflow_context` columns to reduce row size.
- **Pool exhaustion handling:** PostgreSQL pool checkouts time out after `2.0s` (`app/core/database.py`); `PoolTimeout` returns HTTP `503` with `Retry-After: 2`.
- **Key rotation warning:** Rotating `LLM_ENCRYPTION_KEY` (or rotating `JWT_SECRET` when legacy rows were encrypted without `LLM_ENCRYPTION_KEY`) makes previously encrypted BYOK keys unreadable until users re-enter them in Settings.
