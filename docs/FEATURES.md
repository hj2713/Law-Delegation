# Product Features

This document describes the current capabilities of the Law Delegation Platform. It remains focused on durable product behavior rather than temporary research incidents.

For active bugs, benchmark notes, and resolved calibration work, use `docs/tracking/`.

---

## Multi-Tenant Workspaces & Authentication

1. **Authentication**: Supports Google OAuth / Supabase Auth as well as local JWT authentication in development/test modes.
2. **Workspace Scoping**: Researchers isolate documents, campaigns, workflows, and credentials by workspace (e.g., separate projects or research teams).
3. **Workspace Sharing & Invitations**: Invite collaborators to shared workspaces via email (optional Resend or SMTP integration).

## BYOK API Key Vault & Cost Safeguards

1. **Multi-Provider Support**: Connects to **OpenRouter**, **OpenAI**, **Google Gemini**, and **Anthropic**.
2. **Encrypted Credential Storage**: Provider API keys are encrypted at rest with Fernet (`LLM_ENCRYPTION_KEY`) and verified before storage.
3. **Personal vs. Workspace Key Hierarchy**: Resolves personal BYOK credentials alongside workspace-pooled credentials with `ALLOW_SERVER_LLM_FALLBACK=false` by default to prevent accidental billing on host keys.
4. **Token Limit Safety Pause**: Campaigns enforce a configurable `token_limit` threshold (with explicit user-controlled raise action) that automatically pauses queued jobs before runaway API spend occurs.
5. **Usage & Cost Accounting**: Tracks per-call token usage and cost in `llm_usage_logs`, including exact generation cost reconciliation for OpenRouter calls.

## Research Campaigns & Multi-Model Evaluations

The platform offers two primary coding surfaces:

1. **Prompt Codebook Campaigns (`/campaigns/:id`)**:
   - Create campaigns from a research prompt/codebook with AI-generated or manually defined columns and optional column dependencies (`depends_on`).
   - Run single-model coding asynchronously across linked workspace documents.
   - Inspect coded values, rationales, and prompt history per cell.
   - Manually override values or re-evaluate individual cells, columns, or rows with critique prompts.
   - Export campaign results as CSV.

2. **Multi-Model Workflow Evaluations (`/evaluation/:id`)**:
   - Launch evaluations tied to an immutable published workflow version across multiple LLMs concurrently.
   - Atomic JSON merging into `dashboard_documents.coded_values` prevents race conditions when models finish at different speeds.
   - Add or delete models on an evaluation, retry failed documents, and monitor progress across queued `workflow_jobs`.
   - Export multi-model comparison results as CSV alongside node-level trace inspection.

## Reusable, Versioned DAG Workflows

1. **Visual Workflow Builder (`/workflows`)**: Compose Directed Acyclic Graphs (DAGs) with LLM nodes, deterministic `condition` routing gates, `set_value` short-circuit nodes, and `validation` nodes.
2. **Immutable Versioning Lifecycle**: Duplicate a template or workflow → edit draft nodes/prompts → save draft → validate graph & expressions → publish an immutable revision → launch evaluation campaigns against that pinned version.
3. **Standard Discretion Suite (`0–4` Scale)**: Ships structured multi-strategy delegation and discretion workflows combining three parallel techniques:
   - **Cascade Screen**: Sequential drop-out threshold gates (tests Rank 1 → 2 → 3 → 4) to resist middle-rank anchoring.
   - **M9 Multiclass**: Full-spectrum classification across Ranks `0–4` with dedicated boundary review and recalibration.
   - **B3 Binary Split**: Hierarchical coarse banding (Bounded `[1, 2]` vs. Substantial/High `[3, 4]`) followed by specialized sub-classifiers and boundary review.
   - All three strategies short-circuit deterministically to `discretion_rank = 0` when Stage 1 detects `delegate_law = 0`.
4. **Template Export & Import**: Export workflow templates and workflow definitions as portable JSON files and import them into any workspace.

## Benchmark Calibration & Evaluation Metrics

1. **On-Demand Benchmark Comparison**: Match campaign outputs to ground-truth CSV benchmarks by filename with explicit column mapping and source-set discipline.
2. **Evaluation Metrics & Diagnostics**:
   - Delegation agreement & error breakdown (including balanced accuracy, precision/recall/F1, and class-specific error taxonomy).
   - Ordinal Discretion Rank (`0–4`) diagnostics: exact match accuracy, within-±1 accuracy, Mean Absolute Error (MAE), Cohen's / Quadratic Weighted Kappa (QWK), Spearman ρ, rank distributions, and a `0–4` confusion matrix heatmap.
   - Calibration vs. holdout split tracking (deterministic 70/30 hash split by filename).
   - Mismatch inspector linking every disagreed document directly to its rationale and node-level DAG execution trace.

## Document Ingestion & Law Corpus (`/documents`)

1. **Supported File Extensions**: Accepts `.txt`, `.md`, `.html`, `.pdf`, and `.docx` uploads (note: while `ENABLE_DOCLING_EXTRACTION=false` on lightweight/cloud deployments, plain-text, Markdown, and HTML are decoded directly; PDF/DOCX extraction requires Docling enabled).
2. **Storage Backends**: Stores original documents locally (`STORAGE_PROVIDER=local`) or in Supabase Storage (`STORAGE_PROVIDER=supabase`).
3. **Chunking & Deduplication**: Detects duplicate uploads via hashes, supports retry of failed ingestion jobs, and stores parsed chunks for retrieval.
4. **Library Separation**: Keeps workspace document libraries decoupled from individual campaign coding results.

## Async Job Queue & Persistence

1. **Dual Database Support**: Production runs on PostgreSQL / Supabase (with `pgvector` and Row-Level Security); local development and air-gapped automated tests run on SQLite.
2. **Asynchronous Worker Queue**: Batch coding and evaluation jobs are enqueued in `workflow_jobs` and drained by background workers (`WorkflowDashboardService`).

## Chat & Retrieval (Supporting Feature)

Chat supports exploratory Q&A over workspace documents with streaming responses, persistent threads, and document chunk retrieval. It complements, rather than replaces, the structured campaign and workflow coding dashboards.

## Current Limitations

1. **PDF/DOCX Extraction**: Disabled by default (`ENABLE_DOCLING_EXTRACTION=false`) on low-memory deployments; prefer clean `.txt`/`.md`/`.html` files unless Docling is enabled in the hosting environment.
2. **Benchmark Source Discipline**: Researchers must avoid mixing legislative summaries and full statutory texts when comparing against ground-truth labels.
3. **Export Formats**: The UI directly exports CSV tables and workflow/template JSON files; full archive/replication bundles combining node traces and workflow snapshots are assembled via the repository replication scripts/package rather than a single one-click UI archive button.
4. **Active Calibration**: Discretion rubric boundaries and prompt refinements remain an ongoing empirical research workflow tracked in `docs/tracking/`.
