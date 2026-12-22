# Aim of Project: Law Delegation Platform

This document defines the long-term purpose of the Law Delegation Platform. It should stay stable and strategic. Do not use this file as a daily issue log, prompt notebook, or temporary debugging record.

For active work, decisions, and resolved issues, use the files in `docs/tracking/`.

---

## Vision

The Law Delegation Platform is a research workbench for turning legislative and policy documents into structured, auditable, and replicable social-science datasets.

It helps policy researchers move from unstructured statutory text to reviewable, exportable coding decisions. The system is not meant to be a generic chatbot over laws. Its core value is structured, reproducible coding: versioned DAG workflows, explicit coding rubrics, model-generated rationales, statutory citations, benchmark calibration, human overrides, and exportable replication artifacts.

## Research Problem

The platform supports empirical research on congressional delegation and administrative discretion, grounded in Epstein & O'Halloran (1999), *Delegating Powers: A Law and Economics Approach to Politics, Regulation, and the Economy*.

Researchers want to measure:

1. **Whether Congress delegates authority** to administrative actors (`delegate_law`: binary `0` or `1`).
2. **How much discretion those actors receive** (`discretion_rank`: ordinal `0–4` scale, where `0` is no delegated discretion and `1–4` measure minimal, bounded, substantial, and high discretion).
3. **What statutory or procedural constraints** shape that discretion (reporting mandates, deadlines, formulas, consultations, hearings, judicial review, and scope limits).

Historically, these values were coded manually by legal scholars. The platform makes that workflow faster, more inspectable, and easier to reproduce across multiple models without hiding uncertainty or replacing researcher judgment.

## Product Goal

The platform serves two complementary coding surfaces:

1. **Prompt Codebook Campaigns (`/campaigns/:id`)**: Rapid column-based LLM coding over uploaded or linked legislative documents with rationale inspection, manual overrides, critique-based re-evaluation, and CSV export.
2. **Multi-Model Workflow Evaluations (`/evaluation/:id`)**: Reusable, versioned directed acyclic graph (DAG) evaluations comparing multiple LLMs side by side across standardized delegation and discretion strategies—including the **Cascade**, **M9 Multiclass**, and **B3 Binary Split** techniques—against benchmark datasets.

Chat and retrieval exist to support exploration over workspace documents, but the coding dashboard and workflow evaluation engine are the core product.

## Operating Principles

1. **Separate benchmark experiments from exploratory runs.** Keep calibration/holdout splits and document source sets (summaries vs. full statutory text) explicit.
2. **Do not silently mix document sources.** Comparing summary-coded runs against full-text benchmarks without labeling breaks validity.
3. **Preserve full traceability for every coded value.** Record source document, immutable workflow version/revision, model identifier, prompt snapshot, intermediate node trace, rationale, and manual overrides.
4. **Prevent runaway billing and silent credential leakage.** Require explicit encrypted BYOK API keys (personal or workspace-scoped), enforce campaign `token_limit` safety pauses, and disable silent server key fallback by default.
5. **Make disagreements visible rather than smoothed over.** Surface exact match, ±1 accuracy, MAE, Cohen's/Quadratic Weighted Kappa, Spearman ρ, confusion matrices, and row-level mismatch rationales so researchers decide whether prompts, rubrics, sources, or labels need revision.
6. **Keep workflow logic editable and versioned.** Researchers duplicate, edit, validate, and publish immutable workflow versions instead of mutating live production runs.
7. **Keep the product understandable for non-technical policy researchers.**

## Intended Workflow

1. Configure API keys in Settings (BYOK vault) and organize research projects in workspaces.
2. Upload plain-text/structured legislative documents (or enable Docling for PDF/DOCX extraction) into the workspace Law Corpus.
3. Choose or customize a coding workflow (such as the Standard Discretion Suite featuring Cascade, M9, and B3 strategies on the `0–4` rubric) or create a Prompt Codebook Campaign.
4. Execute queued batch evaluations across one or more LLMs asynchronously via `workflow_jobs`.
5. Inspect node-level DAG traces, citations, rationales, and live benchmark agreement metrics.
6. Manually override or re-evaluate questionable outputs and preserve coding history.
7. Export structured CSV datasets, replication bundles, and workflow JSON templates for peer-reviewed publication.

## Architecture Direction

The platform supports **cloud production deployment** (PostgreSQL / Supabase with `pgvector` and Row-Level Security) alongside a **local/offline SQLite mode** for air-gapped testing and local development.

Core stack:

1. **Frontend**: React, TypeScript, Vite, and Tailwind CSS.
2. **Backend**: FastAPI with Pydantic schemas and an asynchronous `workflow_jobs` queue drained by background workers (`WorkflowDashboardService`).
3. **Persistence & Storage**: PostgreSQL / Supabase (production) with SQLite fallback for local/test mode; local or Supabase Storage for uploaded documents.
4. **Authentication & Isolation**: Google OAuth / Supabase Auth, JWT validation, and multi-tenant workspace scoping with Fernet-encrypted BYOK credential vaults.
5. **LLM Providers**: Unified multi-model registry supporting OpenRouter, OpenAI, Google Gemini, and Anthropic.
6. **Observability**: Optional LangSmith tracing and token/cost accounting reconciled against provider usage logs.

## Project Management Rule

Stable project docs (`README.md`, `CITATION.cff`, `docs/PROJECT_OVERVIEW.md`, `docs/FEATURES.md`) should explain:

1. What the platform is and why it exists.
2. What capabilities and architecture it ships.
3. What principles future contributors must preserve.

Short-lived incidents, active runs, and calibration logs belong in `docs/tracking/` instead.
