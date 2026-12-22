# Law Delegation Platform — Deployment, Backup, Restore & Ownership Transfer Runbook

**Prepared for:** Professor Sharyn O'Halloran (Principal Investigator, Columbia University)  
**Date:** December 21, 2026  
**Scope:** Production handover, disaster recovery, service ownership transfer, security key management, maintenance quirks, and Columbia research data retention compliance.

> **Security Notice:** This runbook contains **zero secrets, tokens, or passwords**. All credential values must be transferred separately via an approved encrypted channel (e.g., 1Password shared vault, Bitwarden Send, or Columbia-approved encrypted transfer)—never via plain email or unencrypted shared Drive links.

---

## 1. Architecture & External Services Matrix

The platform consists of a React/Vite frontend, a FastAPI backend container (with an embedded PostgreSQL-backed background worker `workflow-worker-*`), a Supabase PostgreSQL + Auth + Storage instance, external LLM providers, optional LangSmith tracing, and a GitHub Actions keep-alive scheduler.

| Service / Component | Purpose | Repo / Config Anchor | Ownership Status Notes |
| --- | --- | --- | --- |
| **GitHub Repository + Actions** | Source code hosting (`https://github.com/hj2713/Law-Delegation`, renamed from `SIPA_Summer_26_Student_Assistanceship`), CI, and scheduled keep-alive pings (`keep_alive.yml` runs every 10 min for backend `/health` and daily 00:00 UTC for Supabase `SELECT 1`) | `.github/workflows/keep_alive.yml`, `scripts/cron/ping_backend.py`, `scripts/cron/ping_supabase.py` | Transfer repo or grant Prof. O'Halloran Admin/Owner; update repo secrets (`BACKEND_URL`, `DATABASE_URL`). |
| **Vercel (Frontend)** | Hosts built React + TypeScript + Vite SPA with client-side rewrite rules | `frontend/vercel.json`, `frontend/.env.example` | Transfer Vercel project/team ownership; verify `VITE_API_BASE_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`. |
| **Backend Docker Host (Render / Railway / GCP Cloud Run)** | Runs `uvicorn app.main:app` from `backend/Dockerfile` (`python:3.11-slim`, binds `$PORT`, default `8000`); drains PostgreSQL `workflow_jobs` queue | `backend/Dockerfile`, `backend/app/core/main.py` | Transfer service ownership/billing or redeploy cleanly into PI's account using Section 5. Note: `backend/.env.example` references `RAILWAY_DEPLOYMENT_LINK` and GCP project vars. |
| **Supabase — PostgreSQL** | Primary datastore (17 tables in `public` schema, `vector` + `pg_trgm` extensions, RLS enabled on all tables, `workflow_jobs` queue) | `backend/app/db/schemas/postgres_schema.sql`, `backend/app/core/schema.py` | Transfer Supabase Organization ownership or restore onto a fresh Supabase project (Section 5). |
| **Supabase — Auth (Google OAuth)** | Verifies Google OAuth tokens for `/api/auth/google-login` and `/api/auth/link-google` | `backend/app/routes/auth.py` | Configure authorized redirect URLs and `SUPABASE_JWT_SECRET` in the target project. |
| **Supabase — Storage** | Stores uploaded legislative PDFs/text documents in private bucket `documents` (`{user_id}/{doc_id}/{filename}`) | `backend/app/services/storage/providers/supabase_provider.py` | **Not included in `pg_dump`.** Export/restore separately with `scripts/export_supabase_storage.py`. |
| **OpenRouter** | Multi-model routing (DeepSeek, Qwen, Kimi, GPT-OSS, etc.) + real-time generation cost reconciliation | `backend/app/services/pricing_sync_service.py` | Transfer/replace API key and billing account. |
| **OpenAI** | GPT model evaluations + optional `OPENAI_VECTOR_STORE_ID` `file_search` tool | `backend/app/core/config.py` | Transfer/replace API key and org billing. |
| **Anthropic** | Claude model evaluations (`ANTHROPIC_API_KEY`) | `backend/app/core/config.py` | Transfer/replace API key and workspace billing. |
| **Google Gemini / Vertex AI** | Gemini API (`GEMINI_API_KEY`) and optional Vertex AI service account (`GOOGLE_APPLICATION_CREDENTIALS`, `GCP_PROJECT`, `GCP_LOCATION`) | `backend/app/core/config.py`, `backend/.env.example` | Replace personal/student API keys and GCP service-account keys immediately after transfer. |
| **LangSmith** | Optional LLM trace observability (`LANGSMITH_TRACING`, `LANGSMITH_API_KEY`) | `backend/app/core/config.py` | Optional; if unused, set `LANGSMITH_TRACING=false`. |
| **Resend / SMTP (Email)** | Optional workspace invitation emails (wired via `backend/app/services/email_service.py`, called by `/api/auth/workspaces/{id}/invite`). Falls back cleanly to in-app pending invitations if unset | `backend/app/services/email_service.py`, `backend/app/routes/auth.py` | Optional: transfer/replace `RESEND_API_KEY` + `EMAIL_FROM` (or `SMTP_HOST` / `SMTP_USER` / `SMTP_PASSWORD` / `SMTP_PORT` / `SMTP_FROM`) if configured on Render; otherwise leave blank. |
| **LiteLLM Pricing Sync** | Automatic weekly/startup pull of community token pricing JSON from `https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json` | `backend/app/services/pricing_sync_service.py`, `POST /api/auth/pricing/sync` | No API key or account transfer required (public GitHub raw URL). |

---

## 2. Complete Environment Variable Reference

> **No values are listed here.** Refer to `backend/.env.example` and `frontend/.env.example` as canonical templates. Never commit `.env` files to Git.

### 2.1 Backend Environment Variables (`backend/app/core/config.py` & `backend/.env.example`)

| Variable | Required? | Purpose |
| --- | --- | --- |
| `ENV` | **Required (prod)** | Set to `production`. When `ENV != development` (and not `TEST_MODE`), backend refuses to start with the auto-generated local `JWT_SECRET`. |
| `PORT` | Optional | Listening port (default `8000`; usually injected by Render/Railway/Cloud Run). |
| `CORS_ORIGINS` | **Required (prod)** | Comma-separated allowed frontend origins (e.g., `https://your-app.vercel.app`). |
| `JWT_SECRET` | **Required (prod)** | Strong random secret signing backend JWTs. **Also acts as legacy decryption fallback** for encrypted LLM keys stored before `LLM_ENCRYPTION_KEY` was set. |
| `LLM_ENCRYPTION_KEY` | **Strongly Required (prod)** | Dedicated Fernet base secret for encrypting `user_llm_credentials`, `workspace_llm_credentials`, and `users.llm_api_key_encrypted`. Allows rotating `JWT_SECRET` independently. |
| `DB_PROVIDER` | **Required (prod)** | Set to `postgres` in production (`sqlite` only for local dev/tests). |
| `DATABASE_URL` | **Required (prod)** | PostgreSQL connection URI. App uses `prepare_threshold=None` for pgBouncer transaction pooling (port `6543`); backup/restore scripts prefer direct/session port `5432`. |
| `SUPABASE_URL` | **Required (storage/auth)** | Supabase project base URL (`https://<ref>.supabase.co`). |
| `SUPABASE_ANON_KEY` | Optional | Supabase anonymous public key (never used for backend Storage writes). |
| `SUPABASE_SERVICE_ROLE_KEY` | **Required (storage)** | Privileged service role key used by `SupabaseStorageProvider` for private bucket access. **Keep strictly backend-only.** |
| `SUPABASE_JWT_SECRET` | Required for OAuth | Verifies Supabase OAuth JWTs in `/api/auth/google-login` and `/api/auth/link-google`. |
| `SUPABASE_DB_PASSWORD` | Optional | Reference password used in optional cloud migration helpers (not read by `Settings`). |
| `STORAGE_PROVIDER` | **Required (prod)** | Set to `supabase` in production (default `local` stores ephemeral container files). |
| `STORAGE_BUCKET_NAME` | Optional | Supabase Storage bucket name (default `documents`). |
| `LLM_PROVIDER` | Optional | Default server provider (default `gemini`; options: `auto`, `openai`, `openrouter`, `anthropic`, `gemini`). |
| `ALLOW_SERVER_LLM_FALLBACK` | **Security-critical** | Default `false`. **Keep `false` in production** so users must bring their own API key in Settings rather than charging the PI's server key. |
| `OPEN_ROUTER_API_KEY` | Optional | Server-level OpenRouter API key (only used if fallback allowed or for backend scripts). |
| `OPEN_ROUTER_MODEL_NAME` | Optional | Default OpenRouter model (default `openai/gpt-4o-mini`). |
| `OPENAI_API_KEY` | Optional | Server-level OpenAI API key. |
| `OPENAI_MODEL` | Optional | Default OpenAI model (default `gpt-4.1-mini`). |
| `OPENAI_VECTOR_STORE_ID` | Optional | Enables OpenAI `file_search` tool when set. |
| `OPENAI_REQUEST_TIMEOUT_SECONDS` | Optional | Timeout for OpenAI calls (default `180.0`). |
| `GEMINI_API_KEY` | Optional | Server-level Gemini API key (`GEMINI_API_KEY_HJ004` also appears in `.env.example` as a personal/dev variant—do not carry over). |
| `GEMINI_MODEL` | Optional | Default Gemini model (default `gemini-3.1-flash-lite-preview`). |
| `ANTHROPIC_API_KEY` | Optional | Server-level Anthropic API key. |
| `ANTHROPIC_MODEL` | Optional | Default Anthropic model (default `claude-3-5-sonnet-latest`). |
| `GOOGLE_APPLICATION_CREDENTIALS` | Optional | Path to Vertex AI service account JSON (if using Vertex AI). |
| `GCP_PROJECT`, `GCP_LOCATION` | Optional | Vertex AI project ID and region (default `us`). |
| `PROJECT_NAME`, `PROJECT_NUMBER`, `PROJECT_ID` | Optional | Backend GCP deployment metadata from `backend/.env.example`. |
| `TRACING_PROVIDER` | Optional | `auto` (default), `langsmith`, or `none`. |
| `LANGSMITH_TRACING` | Optional | `true`/`false` (default `false`). |
| `LANGSMITH_API_KEY` | Optional | LangSmith API key (if tracing enabled, omitting logs a warning and drops traces). |
| `LANGSMITH_PROJECT` | Optional | LangSmith project name (default `agentic-rag-module-1`). |
| `LANGSMITH_ENDPOINT` | Optional | Default `https://api.smith.langchain.com`. |
| `RETRIEVAL_CANDIDATE_COUNT` | Optional | Default `20`. |
| `RETRIEVAL_FINAL_COUNT` | Optional | Default `5`. |
| `ENABLE_LOCAL_EMBEDDINGS` | Optional | Keep `false` on 512MB RAM hosts (avoids local PyTorch). |
| `ENABLE_RERANKING` | Optional | Keep `false` on 512MB RAM hosts (requires `sentence-transformers`). |
| `RERANK_MODEL`, `RERANK_TOP_N` | Optional | Defaults `cross-encoder/ms-marco-MiniLM-L-6-v2` and `5`. |
| `ENABLE_DOCLING_EXTRACTION` | Optional | Keep `false` on 512MB RAM hosts; plain text/Markdown/HTML still work. PDF/DOCX extraction requires `true` + uncommenting `docling` in `backend/requirements.txt`. |
| `TEST_MODE` | Dev/CI only | **Never set to `true` in production.** Blocks all PostgreSQL connections (`RuntimeError`). |

### 2.2 Frontend Environment Variables (`frontend/.env.example`)

| Variable | Required? | Purpose |
| --- | --- | --- |
| `VITE_API_BASE_URL` | **Required** | Public HTTPS URL of the deployed FastAPI backend (no trailing slash). |
| `VITE_SUPABASE_URL` | Required for OAuth | Supabase project URL for client-side Google OAuth. |
| `VITE_SUPABASE_ANON_KEY` | Required for OAuth | Public Supabase anon key (safe for browser bundle; RLS enforces access). |

### 2.3 GitHub Actions Secrets (`.github/workflows/keep_alive.yml`)

| Secret | Required? | Purpose |
| --- | --- | --- |
| `BACKEND_URL` | Optional (recommended) | Base URL pinged at `{BACKEND_URL}/health` every 10 minutes to prevent free-tier cold starts. |
| `DATABASE_URL` | Optional (recommended) | PostgreSQL URI pinged with `SELECT 1;` daily at 00:00 UTC to prevent Supabase free-tier auto-pause. |

---

## 3. Step-by-Step Ownership Transfer Checklist

Execute in this order to avoid downtime or locked-out services:

1. **Take Pre-Transfer Backups (Before Changing Any Ownership or Keys)**
   - Run PostgreSQL backup (direct port `5432`):
     ```bash
     export DATABASE_URL="postgresql://...:<5432>/postgres?sslmode=require"
     ./scripts/backup_postgres.sh backups/$(date -u +%Y-%m-%d)_pre_transfer_pg
     ```
   - Run Supabase Storage backup:
     ```bash
     export SUPABASE_URL="https://<ref>.supabase.co"
     export SUPABASE_SERVICE_ROLE_KEY="<service-role-key>"
     backend/venv/bin/python scripts/export_supabase_storage.py --bucket documents --output-dir backups/$(date -u +%Y-%m-%d)_pre_transfer_storage
     ```
   - Run read-only handover evaluation export:
     ```bash
     backend/venv/bin/python scripts/export_handover_supabase.py --all-evals
     ```
2. **GitHub Repository (`Law-Delegation`, formerly `SIPA_Summer_26_Student_Assistanceship`)**
   - Local clone remote update (if still pointing at the old repo name):
     ```bash
     git remote set-url origin https://github.com/hj2713/Law-Delegation.git
     ```
   - Go to **Settings → Danger Zone → Transfer ownership** (or invite Prof. O'Halloran / lab org as Owner).
   - Verify **Settings → Secrets and variables → Actions** contains `BACKEND_URL` and `DATABASE_URL` pointing to the new/transferred services.
3. **Supabase Project**
   - Invite Prof. O'Halloran to the Supabase Organization as **Owner** and transfer billing.
   - Verify extensions `vector` and `pg_trgm` are enabled, Storage bucket `documents` is **private**, and Auth redirect URLs point to the production Vercel domain.
   - Run `scripts/transfer_admin_sql_template.sql` (Section 6) after Prof. O'Halloran signs in once.
4. **Backend Docker Host (Render / Railway / GCP)**
   - Invite Prof. O'Halloran as Admin/Owner and transfer billing (or deploy a fresh service per Section 5.2).
   - Transfer `JWT_SECRET` and `LLM_ENCRYPTION_KEY` securely (Section 4).
   - Confirm `ALLOW_SERVER_LLM_FALLBACK=false` and `STORAGE_PROVIDER=supabase`.
   - Confirm `GET https://<BACKEND_URL>/health` returns `{"status":"ok"}`.
5. **Vercel Frontend**
   - Transfer Vercel project to Prof. O'Halloran's team/account.
   - Confirm `VITE_API_BASE_URL`, `VITE_SUPABASE_URL`, and `VITE_SUPABASE_ANON_KEY` match production; trigger a redeploy if changed.
6. **LLM Providers & Observability**
   - Prof. O'Halloran creates/links lab billing accounts for OpenRouter, OpenAI, Anthropic, and Google Gemini/Vertex AI.
   - Each researcher/PI enters their own key in **Settings → LLM Credentials** (encrypted with `LLM_ENCRYPTION_KEY`).
   - Revoke all departing student personal API keys and GCP service-account JSON keys (`gcp-key.json`).
7. **Post-Transfer Smoke Test**
   - Prof. O'Halloran logs in, verifies **Admin Users** table is visible, opens the `PRODUCTION` workspace (`ws_prod_00000001`), opens the evaluation dashboards (`37a604aa-693e-4945-a89c-5df41b127710` and `c45796b6-18b5-46ad-a805-4066fec7feaf`), downloads one document from Storage, and checks `/health`.
8. **Demote Departing Admin & Rotate Keys**
   - Only after step 7 passes, uncomment and run Step 5 of `scripts/transfer_admin_sql_template.sql`, then follow Section 7 key rotation.

---

## 4. Critical Warning: `JWT_SECRET` and `LLM_ENCRYPTION_KEY`

> **Read this before rotating any encryption or JWT secret.**

In `backend/app/core/llm_credentials.py`:
- **Primary encryption key:** `settings.LLM_ENCRYPTION_KEY` (Fernet key derived from `LLM_ENCRYPTION_KEY`).
- **Legacy fallback:** If `LLM_ENCRYPTION_KEY` is empty—or if decryption of an older row fails—the backend falls back to `settings.JWT_SECRET`.

### Impact of Rotation / Loss

| Secret Changed | Impact |
| --- | --- |
| **`JWT_SECRET` rotated** *(when `LLM_ENCRYPTION_KEY` is set and all keys were saved after it was enabled)* | All active browser login sessions are immediately invalidated (users simply sign in again). Newly encrypted LLM keys continue working. |
| **`JWT_SECRET` rotated** *(when `LLM_ENCRYPTION_KEY` is empty OR legacy rows were encrypted under old `JWT_SECRET`)* | **All legacy encrypted API keys become permanently unreadable.** Users must re-enter and re-save their LLM API keys in Settings. |
| **`LLM_ENCRYPTION_KEY` lost or changed** | **Every encrypted API key** in `user_llm_credentials`, `workspace_llm_credentials`, and `users.llm_api_key_encrypted` **cannot be decrypted** until restored or re-entered by each user/workspace admin. |

### Secure Handoff Procedure
- **NEVER** send `JWT_SECRET`, `LLM_ENCRYPTION_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, or `DATABASE_URL` via email, Slack, or Google Drive plaintext.
- Transfer these values **only** via:
  1. Direct entry into the host environment dashboard (Render/Railway/GCP + Vercel) under Prof. O'Halloran's account, **and**
  2. A zero-knowledge encrypted secret manager vault (e.g., 1Password shared vault or Bitwarden Send with expiry + access count 1).
- If a compromised key must be rotated, **always** plan a window where users re-save their personal/workspace LLM keys in Settings after `LLM_ENCRYPTION_KEY` is rotated.

---

## 5. Disaster Recovery: Fresh Restore & Redeploy From Zero

Use this runbook to rebuild the entire production platform onto **brand-new** Supabase, Backend Docker, and Vercel accounts using only the GitHub repository and a backup archive.

### 5.1 Provision & Restore a Fresh Supabase Project
1. Create a new Supabase project in the PI's organization and save its **Direct Connection URI (port 5432)**, **Transaction Pooler URI (port 6543)**, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, and `SUPABASE_JWT_SECRET`.
2. In **Supabase Dashboard → Database → Extensions**, enable **`vector`** and **`pg_trgm`**.
3. Restore PostgreSQL from your backup directory (uses port `5432`):
   ```bash
   export DATABASE_URL="postgresql://postgres:<PASSWORD>@db.<NEW_REF>.supabase.co:5432/postgres?sslmode=require"
   ./scripts/restore_postgres.sh backups/YYYY-MM-DD_postgres_backup
   ```
4. Verify Row-Level Security (RLS) is enabled on all 17 public tables:
   ```sql
   SELECT tablename, rowsecurity
   FROM pg_tables
   WHERE schemaname = 'public'
   ORDER BY tablename;
   ```
   All 17 tables should return `rowsecurity = true`. (If any policy is missing, re-apply Section 5 of `backend/app/db/schemas/postgres_schema.sql`.)
5. Create a **private** Storage bucket named `documents` in **Supabase Dashboard → Storage**.
6. Re-upload the exported Storage objects (`backups/<date>_supabase_storage/objects/documents/`) preserving the exact `{user_id}/{doc_id}/{filename}` paths (via Supabase CLI, S3-compatible endpoint, or a short `POST /storage/v1/object/documents/<path>` loop with `x-upsert: true`).

### 5.2 Deploy a Fresh Backend Docker Container
1. Connect the GitHub repo to Render, Railway, or GCP Cloud Run pointing to **`backend/`** as root directory and **`backend/Dockerfile`**.
2. Configure environment variables from Section 2.1:
   - `ENV=production`
   - `DB_PROVIDER=postgres`
   - `DATABASE_URL=<port 6543 pgBouncer URI or 5432>`
   - `STORAGE_PROVIDER=supabase`, `STORAGE_BUCKET_NAME=documents`
   - `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_JWT_SECRET`
   - `JWT_SECRET` (new random secret—or original if legacy rows depend on it)
   - `LLM_ENCRYPTION_KEY` (**exact original value** to preserve decryptability of stored keys)
   - `ALLOW_SERVER_LLM_FALLBACK=false`
   - `ENABLE_LOCAL_EMBEDDINGS=false`, `ENABLE_RERANKING=false`, `ENABLE_DOCLING_EXTRACTION=false`
   - `CORS_ORIGINS=https://<YOUR_VERCEL_DOMAIN>`
3. Deploy and verify startup logs show clean schema initialization and pricing seeding (no `SECURITY BLOCK` errors).
4. Verify health:
   ```bash
   curl -fsS https://<NEW_BACKEND_URL>/health
   # Expected: {"status":"ok"}
   ```

### 5.3 Deploy a Fresh Vercel Frontend
1. Import the GitHub repository into Vercel with **Root Directory = `frontend`**.
2. `frontend/vercel.json` already provides SPA history rewrites.
3. Set environment variables:
   - `VITE_API_BASE_URL=https://<NEW_BACKEND_URL>`
   - `VITE_SUPABASE_URL=https://<NEW_REF>.supabase.co`
   - `VITE_SUPABASE_ANON_KEY=<NEW_ANON_KEY>`
4. Deploy, then add the resulting Vercel URL to backend `CORS_ORIGINS` and Supabase Auth **Site URL / Redirect URLs**.

### 5.4 Update Keep-Alive Cron & Admin Access
1. Update GitHub Actions secrets `BACKEND_URL` and `DATABASE_URL`, then manually trigger `.github/workflows/keep_alive.yml` (`workflow_dispatch`) to confirm green pings.
2. Run `scripts/transfer_admin_sql_template.sql` if ownership needs adjustment.

---

## 6. Admin & User Management Guide

Not all administrative actions are exposed in the React UI. Use the matrix below:

| Action | Available in UI? | Backend API Endpoint | SQL-Only? |
| --- | --- | --- | --- |
| View registered users | Yes (Admin only, `DocumentsPage`) | `GET /api/auth/users` | No |
| Toggle `can_add` / `can_delete` permissions | Yes (Admin only, `DocumentsPage`) | `PUT /api/auth/users/{user_id}/permissions` | No |
| Invite / remove workspace members | Yes (`ShareWorkspaceModal`) | `POST /api/auth/workspaces/{id}/invite`, `DELETE /api/auth/workspaces/{id}/members/{email}` | No |
| Raise campaign token limit (+5M tokens) & retry suspended docs | Yes (Admin or `can_add`) | `POST /api/dashboards/{id}/raise-token-limit` | No |
| Sync LiteLLM pricing table | Via API | `POST /api/auth/pricing/sync` | No |
| **Promote/demote `is_admin`** | **No** | **None** | **Yes — use `scripts/transfer_admin_sql_template.sql`** |
| **Transfer `workspaces.created_by` or `workspace_memberships.role='owner'`** | **No** | **None** | **Yes — use `scripts/transfer_admin_sql_template.sql`** |
| **Delete user account or rotate `test@test.com` password** | **No** | **None** | **Yes — see warning in SQL template + Section 8** |
| **Hard-delete workspace** | **No** | **None** | **Yes (SQL only; cascades to campaigns/docs!)** |

---

## 7. Billing, Cost Controls & Key Rotation

### Built-in Cost Guardrails
- **`ALLOW_SERVER_LLM_FALLBACK=false`**: Keep this `false` in production so unconfigured users **cannot** silently spend the deployment owner's API key. Each user or workspace owner must supply their own key in Settings.
- **Campaign `token_limit`**: Every campaign defaults to a `token_limit` (`2,500,000` in schema DDL). When a campaign hits its token ceiling, jobs suspend. Calling `POST /api/dashboards/{id}/raise-token-limit` increases the limit by **5,000,000 tokens** (see Section 8 note about docstring mismatch) and re-queues suspended documents.
- **Usage & Cost Ledger**: All LLM calls log token counts, cached tokens, calculated USD cost, provider, model, campaign ID, and `key_level_used` in `llm_usage_logs` (accessible via `GET /api/usage` and exported anonymized by `scripts/export_handover_supabase.py`).
- **Provider Hard Caps**: Set monthly hard spend caps directly inside OpenRouter, OpenAI, Anthropic, and Google Cloud billing consoles—do not rely solely on app-level token limits.

### Key Rotation Checklist
1. Generate replacement API keys in the PI's provider consoles (OpenRouter, OpenAI, Anthropic, Gemini/Vertex AI).
2. Update any server-level env vars on the backend host (only if needed) and ask active workspace owners/users to update their keys in **Settings → LLM Credentials**.
3. Rotate `SUPABASE_SERVICE_ROLE_KEY` and `SUPABASE_JWT_SECRET` in Supabase Dashboard if any departing collaborator had access, then update the backend host env vars and redeploy.
4. Rotate `JWT_SECRET` (safe if `LLM_ENCRYPTION_KEY` is already set and populated for all saved rows; otherwise warn users they will need to re-save LLM keys).
5. Revoke all departing student keys and remove departing GitHub/Vercel/Render/Supabase collaborators.

---

## 8. Known Code Quirks & Maintenance Notes

1. **`backend/app/core/schema.py` startup seed for `test@test.com` (lines 167–185):**
   - On **every** backend startup in PostgreSQL mode, `init_postgres_db()` ensures `test@test.com` exists (re-inserting it with password `test@test.com` if deleted!) and **always** upserts an `active` **`owner`** membership for `test@test.com` on canonical workspace `ws_prod_00000001` (`PRODUCTION`).
   - When `ENV=production` and `TEST_MODE` is not set, an **existing** password hash for `test@test.com` is preserved. Therefore, immediately rotate `test@test.com`'s password hash in production **or** gate lines 167–185 behind `_is_dev_or_test()` before deleting the account.
2. **Low-memory container defaults (`backend/requirements.txt` & `config.py`):**
   - Heavy ML packages (`torch`, `torchvision`, `docling>=2.0`, `sentence-transformers>=3.0`) are commented out to fit 512MB RAM hosts.
   - `ENABLE_LOCAL_EMBEDDINGS`, `ENABLE_RERANKING`, and `ENABLE_DOCLING_EXTRACTION` default to `false` (uses PostgreSQL `pg_trgm` keyword search instead of local PyTorch; plain text/Markdown/HTML uploads work without Docling, while PDF/DOCX extraction requires enabling Docling and installing its dependency on a higher-RAM host).
3. **`keep_alive.yml` GitHub Actions Cron:**
   - Runs every 10 minutes to hit `{BACKEND_URL}/health` and daily at `00:00 UTC` to execute `SELECT 1;` on Supabase so free-tier instances stay awake. Disable or adjust the schedule if you upgrade to always-on paid tiers to save Actions minutes.
4. **`raise_token_limit` docstring vs. implementation (`backend/app/routes/dashboards.py` lines 347–367):**
   - The docstring says "Increase token limit by 2.5M", but the actual code defaults missing limits to `5000000` and adds **`5000000` (+5M)** per click.
5. **Transaction pooler (`6543`) vs. Direct connection (`5432`):**
   - FastAPI (`psycopg.connect(..., prepare_threshold=None)`) works cleanly on Supabase port `6543`.
   - `pg_dump`, `pg_restore`, and `psql` scripts require session state—always pass the direct/session connection URI (port `5432`).
6. **Startup cleanup of bloated `coded_values`:**
   - `schema.py` runs `_clean_bloated_coded_values()` on startup to move legacy embedded `trace` and `context` payloads into `workflow_trace` and `workflow_context` columns (shrinking row size dramatically).
7. **Evaluation dashboards & Table 5 consistency diagnostics:**
   - `scripts/export_handover_supabase.py` targets dashboards `37a604aa-693e-4945-a89c-5df41b127710` (Table 4 / Sep evaluation) and `c45796b6-18b5-46ad-a805-4066fec7feaf` (169-law benchmark run), plus optional `--all-evals`.
   - `scripts/calculate_consistency.py` only checks substring `"high"`/`"low"` and `"strong"`/`"weak"`, leaving `"moderate"` unmapped unless `y_map` is pre-stored. `export_handover_supabase.py` outputs `table5_consistency_diagnostics.json` across all four explicit binarization mappings A–D from `scripts/eval_mappings_ref.py` so Prof. O'Halloran can verify exact Table 5 reproduction.
8. **`backend/app/core/config.py` reads `.env` when run inside `backend/`:**
   - All new handover/backup scripts in this toolkit intentionally **do not** import `app.core.config` and **never** read `.env` automatically; they only read explicit environment variables or CLI flags.

---

## 9. Columbia University Research Data Retention Compliance Summary

*Reference: Columbia University, **Guidance on Retention of Research Data** (October 20, 2017).*

| Requirement | Platform Handover Implementation |
| --- | --- |
| **Institutional Ownership** | Research data, source code, schemas, evaluation prompts, and LLM outputs generated under Columbia research belong to Columbia University under the stewardship of the Principal Investigator (Prof. Sharyn O'Halloran), **not** departing students or developers. Transfer of GitHub, Supabase, Vercel, and backend hosting satisfies this custody rule. |
| **Minimum Retention Period (≥ 3 years post-completion / degree)** | Retain full PostgreSQL backups (`full_backup.dump`, `schema_only.sql`, `MANIFEST.sha256`), Supabase Storage exports (`objects/documents/`, `storage_manifest.json`), and read-only replication exports (`export_handover_supabase.py` output + `export_manifest.json`) in PI-controlled, backed-up institutional storage for **at least 3 years** after project closeout, final sponsor report, or student graduation (longer if required by publisher, sponsor, or IRB). |
| **Original Data Retained by PI** | Prof. O'Halloran retains the canonical original database, uploaded legislative source documents, raw `dashboard_documents` outputs (`workflow_trace`, `workflow_context`, `coded_values`), and anonymized `llm_usage_logs`. Departing students may retain copies only with explicit PI approval and in compliance with Columbia policy and any applicable agreements. |
| **Security & Sanitization on Departure** | Revoke departing student personal API keys, GCP service-account keys, and admin/owner privileges on GitHub, Supabase, Vercel, and backend host (using `scripts/transfer_admin_sql_template.sql`). Sanitize local student machines of any production `.env` files, database dumps containing user password hashes or encrypted credentials, and `gcp-key.json` after confirming PI receipt and SHA-256 checksum verification (`MANIFEST.sha256`). |
| **Reproducibility & Provenance** | Every backup and handover export generates SHA-256 manifests (`MANIFEST.sha256` / `export_manifest.json`) recording UTC timestamps, row counts, PostgreSQL version, installed extensions, and missing IDs so replication packages remain auditable. |
