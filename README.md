# Law Delegation Platform

[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.25546340.svg)](https://doi.org/10.5281/zenodo.25546340)

The **Law Delegation Platform** is a research workbench for structured legislative coding, multi-model LLM evaluation, and reproducible administrative discretion measurement—grounded in Epstein & O'Halloran (1999), *Delegating Powers: A Law and Economics Approach to Politics, Regulation, and the Economy*.

Rather than functioning as a generic legal chatbot, the platform provides an auditable pipeline where policy researchers upload statutory texts, run versioned Directed Acyclic Graph (DAG) workflows across multiple LLMs, inspect node-level reasoning and statutory citations, benchmark predictions against ground-truth labels on the **`0–4` discretion scale**, and export clean datasets for peer-reviewed analysis.

> **Handover & Replication Guides**
> - Deployment & Transfer Runbook: [`docs/handover/DEPLOY_AND_TRANSFER_RUNBOOK.md`](docs/handover/DEPLOY_AND_TRANSFER_RUNBOOK.md)
> - Replication Package V04: [`handover/2026-12-21_Replication_Package_V04/REPLICATION_README.md`](handover/2026-12-21_Replication_Package_V04/REPLICATION_README.md)
> - Project Overview & Features: [`docs/PROJECT_OVERVIEW.md`](docs/PROJECT_OVERVIEW.md) · [`docs/FEATURES.md`](docs/FEATURES.md)
> - Active Tracking & Decisions: [`docs/tracking/`](docs/tracking/)

---

## 1. What the Prototype Is & Architecture

The platform pairs a multi-tenant research dashboard with an asynchronous DAG execution engine designed for empirical legislative coding.

### Core Stack

| Layer | Technology | Role |
| --- | --- | --- |
| **Frontend** | React, TypeScript, Vite, Tailwind CSS | Campaign dashboards, visual DAG workflow builder, multi-model evaluation matrix, benchmark diagnostics, interactive documentation |
| **Backend** | FastAPI, Pydantic, Uvicorn | REST API, immutable workflow versioning, BYOK encryption vault, benchmark evaluation service, background workers |
| **Database & Search** | PostgreSQL / Supabase (`pgvector` + Row-Level Security) in production; SQLite for local & air-gapped test mode | Workspaces, document chunks, campaigns, workflows, `dashboard_documents`, `workflow_jobs`, `llm_usage_logs` |
| **Async Job Queue** | PostgreSQL / SQLite `workflow_jobs` table drained by `WorkflowDashboardService` (`workflow-worker-*`) | Queued batch coding & multi-model execution with atomic JSON merging into `dashboard_documents.coded_values` |
| **Storage & Auth** | Supabase Storage or local disk; Google OAuth / Supabase Auth + local JWT | Workspace-isolated document storage and Fernet-encrypted BYOK credential vault |
| **LLM Registry** | OpenRouter, OpenAI, Google Gemini, Anthropic | Unified multi-model execution with optional LangSmith tracing and OpenRouter cost reconciliation |

### Two Core Coding Surfaces

1. **Prompt Codebook Campaigns (`/campaigns/:id`)**: Rapid column-based coding where researchers define a codebook prompt and columns (manually or AI-generated with optional `depends_on` dependencies), code documents with a selected model, inspect rationales, manually override cells, or re-evaluate with critique.
2. **Multi-Model Workflow Evaluations (`/evaluation/:id`)**: Controlled, reproducible evaluations running an immutable published DAG workflow (such as the Standard Discretion Suite: **Cascade**, **M9 Multiclass**, and **B3 Binary Split**) across multiple LLMs concurrently, with atomic result merging and benchmark diagnostics.

Chat and document retrieval (`/chat`) are available as supporting tools for exploring uploaded statutes.

---

## 2. Prerequisites: Documents, Models & API Keys

### A. Preparing Documents (`/documents`)

- **Supported extensions**: `.txt`, `.md`, `.html`, `.pdf`, and `.docx`.
- **Plain-text recommendation while Docling is disabled**: On lightweight/cloud deployments, `ENABLE_DOCLING_EXTRACTION=false` by default to keep memory usage low. `.txt`, `.md`, and `.html` files are decoded directly; **PDF and DOCX extraction requires `ENABLE_DOCLING_EXTRACTION=true`**. For reliable runs without Docling, upload clean UTF-8 `.txt` or `.md` files.
- **Summary vs. full-text discipline**: Never silently mix legislative summaries (e.g., CQ summaries) and full enacted statutory text within the same benchmark comparison. Create separate campaigns or tags for each source corpus.
- **Filename matching**: Benchmark CSV comparison matches rows to uploaded documents by **filename** (case-insensitive basename). Keep filenames consistent between your corpus uploads and your ground-truth CSV identifier column.

### B. Choosing a Model

- **OpenRouter (recommended for multi-model benchmarks)**: A single `OPEN_ROUTER_API_KEY` unlocks models across OpenAI, Anthropic, Google, DeepSeek, Qwen, Llama, and others, with exact billed-cost reconciliation via OpenRouter's generation lookup endpoint.
- **Direct provider keys**: You can also configure direct API keys for **OpenAI** (`gpt-*`), **Google Gemini** (`gemini-*`), or **Anthropic** (`claude-*`).

### C. Obtaining & Configuring BYOK API Keys

1. Sign in and open **Settings** (`/settings`).
2. Obtain an API key from your chosen provider's dashboard (OpenRouter, OpenAI, Google AI Studio, or Anthropic Console).
3. Paste the key under **Personal BYOK** (private to your account) or **Workspace BYOK** (shared with members of the active workspace).
4. Keys are verified against the provider before being encrypted at rest with Fernet (`LLM_ENCRYPTION_KEY`).

**Key resolution & safety guardrails:**
- The backend resolves credentials across your **personal** BYOK store and the **workspace** BYOK store.
- `ALLOW_SERVER_LLM_FALLBACK` defaults to `false` so authenticated users never silently bill the deployment host's environment keys.
- Each campaign enforces a configurable **`token_limit`** safety pause (default `5,000,000` tokens on campaigns; adjustable via the **Raise Token Limit** action). If a model crosses the threshold, queued jobs pause automatically to prevent runaway API spend.

---

## 3. How to Analyze: Running Campaigns & Evaluations

### Option A: Prompt Codebook Campaign (`/campaigns/:id`)
1. Go to **Campaigns** and create a new campaign with a name, description, codebook prompt, target model, and columns (manual or auto-generated).
2. Upload new documents or link existing statutes from the workspace **Law Corpus** (`/documents`).
3. Jobs enqueue into `workflow_jobs` and run asynchronously in the background. Monitor status counts (`pending`, `processing`, `completed`, `failed`).
4. Click any cell to inspect the rationale and coding history, apply a **manual override**, or run a critique-based **re-evaluation** on a single cell, column, or row.

### Option B: Multi-Model Workflow Evaluation (`/evaluation/:id`)
1. Open **Workflows** (`/workflows`), select a published template (e.g., the Standard Discretion Suite), and click **Replicate & Run** (or link an existing published workflow inside a campaign).
2. Upload or link the target statutory corpus.
3. Add one or more models to compare side by side. Each model executes the exact same pinned workflow revision independently; results merge atomically into `dashboard_documents.coded_values` as models complete.
4. Use **Retry** on any failed rows, or remove/add models as needed without disturbing already completed results.
5. Note: If a run pauses due to `token_limit`, inspect cumulative usage before explicitly raising the limit and resuming.

---

## 4. Outcomes: Traces, Discretion Rubric & Benchmark Metrics

### The `0–4` Delegation & Discretion Rubric

Every Standard Discretion workflow evaluates statutes in two stages:
1. **Stage 1 — Binary Delegation Screen (`delegate_law`)**: `0` (no delegation of regulatory, administrative, or enforcement authority) or `1` (delegates authority to an executive agency or official).
2. **Deterministic Short-Circuit Gate**: If `delegate_law == 0`, the workflow deterministically assigns `discretion_rank = 0` and skips Stage 2 LLM calls.
3. **Stage 2 — Ordinal Discretion Rank (`discretion_rank`: `0–4`)**:

| Rank | Label | Definition |
| :---: | --- | --- |
| **0** | No delegated discretion | Law does not grant an agency meaningful authority to decide legal obligations, benefits, standards, approvals, enforcement, or implementation choices. |
| **1** | Minimal discretion | Narrow, ministerial, procedural, reporting, administrative, or mechanical implementation role; judgment tightly bounded by statutory text. |
| **2** | Bounded discretion | Real agency authority, but substantially constrained by statutory criteria, formulas, narrow scope, procedures, fixed triggers, defined objectives, or oversight. |
| **3** | Substantial discretion | Meaningful policy choices to define standards, grant exemptions, set conditions, or shape implementation across a significant domain. Constraints exist but do not determine outcomes. |
| **4** | High discretion | Broad, durable, policy-shaping authority with few meaningful statutory constraints; leaves major substantive choices to the agency. |

The Standard Discretion Suite runs three distinct DAG strategies in parallel to guard against single-prompt framing bias:
- **Cascade Screen (`cascade_discretion_rank`)**: Sequential drop-out gates (tests Rank 1 → 2 → 3 → 4) to resist middle-rank anchoring.
- **M9 Multiclass (`m9_discretion_rank`)**: Full-spectrum classification with boundary review and recalibration.
- **B3 Binary Split (`b3_discretion_rank`)**: Hierarchical coarse banding (`[1, 2]` vs. `[3, 4]`) followed by specialized sub-classifiers and boundary review.

### Inspecting Node-Level DAG Traces
Click any coded row/cell to open its execution trace (`GET /api/dashboards/{id}/documents/{doc_id}/trace`). Each trace shows step-by-step intermediate node outputs, extracted statutory citations, boundary-review reasoning, token usage, and why short-circuit gates triggered.

### Benchmark Evaluation Panel
Upload a ground-truth CSV (matched by filename with explicit column mapping) to compute live evaluation metrics—including:
- **Delegation (`delegate_law`)**: Exact accuracy, precision, recall, F1 score, and balanced accuracy (essential on class-imbalanced legislative corpora).
- **Discretion Rank (`0–4`)**: Exact match accuracy, within-±1 accuracy, Mean Absolute Error (MAE), Cohen's / Quadratic Weighted Kappa (QWK), and Spearman rank correlation (ρ).
- **Visual Diagnostics**: `0–4` confusion matrix heatmap, rank distribution chart, deterministic 70/30 calibration/holdout split breakdown, and a filterable mismatch inspector linked directly to each document's workflow trace.

---

## 5. Downloading & Exporting Results

- **Campaign Results CSV**: Click **Export CSV** in `/campaigns/:id` to download `<campaign_name>_results.csv` with filenames, statuses, and coded column values.
- **Multi-Model Comparison CSV**: Click **Export CSV** in `/evaluation/:id` to download `<campaign_name>_evaluation_results.csv` across all evaluated models and strategies.
- **Workflow & Template JSON**: In **Workflows** (`/workflows`), export any template (`.workflow-template.json`) or workflow definition (`.workflow.json`) for archival or import into another workspace.
- **Replication JSON / JSONL & Node Traces**: Per-document DAG traces and pinned immutable workflow snapshots are accessible via the backend API (`GET /api/dashboards/{id}/documents/{doc_id}/trace` and `GET /api/workflows/{workflow_id}/versions/{version}`) and packaged as replication bundles in the handover replication package (see [`REPLICATION_README.md`](handover/2026-12-21_Replication_Package_V04/REPLICATION_README.md)).
- **BibTeX Citations**: Click **Cite Us** in the top header bar to copy or download `.bib` files (as well as APA 7th and Chicago citations) for both this software platform and Epstein & O'Halloran (1999).

---

## 6. Modifying Prompts, Decision Rules & Workflows

Published workflow versions are **immutable** so past evaluations remain scientifically reproducible. To refine prompts, boundary rules, or DAG routing:

1. **Duplicate**: Open **Workflows** (`/workflows`), locate the published template or workflow, and click **Duplicate** to create an editable draft copy.
2. **Edit**: Open the draft in the Visual Workflow Builder to modify node prompts, rubric criteria, conditional expressions (`condition` gates), short-circuit assignments (`set_value`), or `validation` rules.
3. **Save Draft**: Persist your changes without affecting any running or historical campaigns.
4. **Validate**: Run graph validation to verify DAG acyclicity, valid field references, output schemas, and expression syntax.
5. **Publish Immutable Version**: Publish a new frozen version (e.g., `v2`) with release notes documenting what changed.
6. **Launch**: Click **Replicate & Run** (or link the new published version to an evaluation campaign) to benchmark your revision cleanly against the previous version.

---

## Local Development Setup

### Prerequisites
- Python 3.11+
- Node.js 20+
- At least one LLM provider API key (configured via Settings BYOK vault or local env)

### Quick Start

```bash
./scripts/setup.sh   # Install backend venv & frontend dependencies
./scripts/start.sh   # Start backend (127.0.0.1:8000) & frontend (localhost:5173)
./scripts/stop.sh    # Stop running services
```

Logs stream to `logs/backend.log` and `logs/frontend.log`.

### Environment Configuration

Copy the backend template (never commit real keys or inspect `.env` secrets):

```bash
cp backend/.env.example backend/.env
```

Key configuration variables (see [`backend/.env.example`](backend/.env.example) for the complete list):
- `DB_PROVIDER` (`sqlite` or `postgres`), `DATABASE_URL`
- `STORAGE_PROVIDER` (`local` or `supabase`), `STORAGE_BUCKET_NAME`
- `LLM_PROVIDER` (`gemini`, `openai`, `openrouter`, `anthropic`, or `auto`), `ALLOW_SERVER_LLM_FALLBACK` (`false` recommended)
- `OPEN_ROUTER_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`
- `LLM_ENCRYPTION_KEY`, `JWT_SECRET`
- `FRONTEND_URL`, optional email invite vars (`RESEND_API_KEY`/`EMAIL_FROM` or `SMTP_HOST`/`SMTP_USER`/`SMTP_PASSWORD`/`SMTP_PORT`/`SMTP_FROM`)

Frontend environment (`frontend/.env.local`):

```env
VITE_API_BASE_URL=http://localhost:8000
```

### Testing & Verification

Tests are air-gapped from PostgreSQL/Supabase (`TEST_MODE=1` raises a `RuntimeError` on any Postgres connection attempt) and use `backend/app/tests/factories.py`:

```bash
cd backend
venv/bin/pytest app/tests/ -v
```

```bash
cd frontend
npm run build
```

---

## Citation & Academic Licensing

**Terms of Use**: The *Law Delegation Platform* is open source (MIT License) for academic, policy, and research use. If you use this software, workflow methodology, or generated datasets in your research, please cite both the software platform and the foundational book below (matching the in-app **Cite Us** modal and [`CITATION.cff`](CITATION.cff)).

### Software Platform (2026)

**APA 7th Edition:**
> Jhawar, H., & O'Halloran, S. (2026). *Law Delegation Platform: Theory-Guided LLM Workflow Studio for Measuring Legislative Delegation and Discretion* [Computer software]. Zenodo / Columbia University SIPA. https://doi.org/10.5281/zenodo.25546340

**BibTeX:**
```bibtex
@software{jhawar_ohalloran_2026_lawdelegation,
  author    = {Jhawar, Himanshu and O'Halloran, Sharyn},
  title     = {Law Delegation Platform: Theory-Guided LLM Workflow Studio for Measuring Legislative Delegation and Discretion},
  year      = {2026},
  publisher = {Zenodo},
  doi       = {10.5281/zenodo.25546340},
  url       = {https://doi.org/10.5281/zenodo.25546340}
}
```

### Foundational Methodology (Epstein & O'Halloran, 1999)

**APA 7th Edition:**
> Epstein, D., & O'Halloran, S. (1999). *Delegating Powers: A Law and Economics Approach to Politics, Regulation, and the Economy*. Cambridge University Press. https://doi.org/10.1017/CBO9780511609312

**BibTeX:**
```bibtex
@book{epstein1999delegating,
  author    = {Epstein, David and O'Halloran, Sharyn},
  title     = {Delegating Powers: A Law and Economics Approach to Politics, Regulation, and the Economy},
  series    = {Political Economy of Institutions and Decisions},
  publisher = {Cambridge University Press},
  year      = {1999},
  doi       = {10.1017/CBO9780511609312}
}
```
