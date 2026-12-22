# Law Delegation Platform — Frontend

Web client for the [Law Delegation Platform](https://github.com/hj2713/Law-Delegation): a research workbench for structured legislative coding, visual DAG workflow authoring, multi-model LLM evaluation, and reproducible `0–4` administrative discretion benchmarking.

For full-stack architecture, backend setup, and research methodology, see the [root README](../README.md).

---

## Tech Stack

| Category | Technology | Notes |
| --- | --- | --- |
| **Core** | React 19, TypeScript 6, Vite 8 | SPA built with `@vitejs/plugin-react` and `@/` path alias to `src/` |
| **Styling & UI** | Tailwind CSS v4, `@base-ui/react`, `shadcn`, Lucide Icons, Sonner | OKLCH semantic theme tokens, `tw-animate-css`, bundled Public Sans & JetBrains Mono variable fonts |
| **Routing** | React Router v7 (`react-router-dom`) | Protected route shell with lazy-loaded preview routes and SPA fallback |
| **DAG Workflows** | ReactFlow (`@xyflow/react`) | Interactive canvas for editing and inspecting legislative coding DAGs |
| **Research Chat** | `assistant-ui` (`@assistant-ui/react`) | Thread UI with markdown (`react-markdown`, `remark-gfm`) and syntax highlighting |
| **Data Viz** | Pure SVG (`BenchmarkCharts.tsx`) | Interactive confusion matrices, rank distributions, and cost charts with zero extra charting dependencies |
| **Auth & State** | Supabase JS (`@supabase/supabase-js`), React Context, Zustand | Session persistence, OAuth handling, theme preferences, and client state |

---

## Directory Structure

```text
frontend/src/
├── routes/              # Top-level route views, ProtectedRoute guard, and route-scoped CSS
├── components/          # Shared UI (analytics/, assistant-ui/, auth/, chat/, dashboard/, docs/, ui/, workflows/, workspace/)
├── features/workflows/  # DAG builder modules (discretionBuilder.ts, WorkflowInspector, WorkflowNodeCard, WorkflowTraceGraph)
├── context/             # AuthContext and ThemeProvider (light / dark / system)
├── hooks/               # Custom hooks (useAuth, useAvailableModels, useChat, useDocuments, useThreads, clipboard/attachments)
├── utils/               # download.ts (Blob exports) and modelRegistry.ts
├── lib/                 # api.ts (apiFetch), supabase.ts, workflowApi.ts, sse.ts, chatMessage.ts, utils.ts
├── constants/           # API_BASE_URL, workspace defaults, allowed upload extensions, category colors
└── types/               # Shared TypeScript interfaces (document, message, thread, workflow)
```

---

## Routes & Screens

All routes except `/login` (and the `/signup` redirect) are wrapped in `ProtectedRoute`.

| Route | Auth | Component | Purpose |
| --- | :---: | --- | --- |
| `/login` | Public | `LoginPage` | Sign-in screen (`/signup` redirects here) |
| `/campaigns` | Protected | `DashboardListPage` | Campaign directory and entry point (also the `*` catch-all target) |
| `/campaigns/:id` | Protected | `DashboardDetailPage` | Prompt codebook campaign workspace, coding status, overrides, and exports |
| `/evaluation/:id` | Protected | `ModelEvaluationPage` | Multi-model workflow evaluation matrix, ground-truth CSV comparison, and benchmark charts (`/evaluation` redirects to `/campaigns?tab=workflow`) |
| `/workflows` | Protected | `WorkflowLibraryPage` | Published workflow templates and suite management |
| `/workflows/:id` | Protected | `WorkflowBuilderPage` | ReactFlow visual DAG editor and node inspector |
| `/documents` | Protected | `DocumentsPage` | Workspace law corpus upload and document management |
| `/chat/:id?` | Protected | `ChatPage` | Research chat powered by `assistant-ui` (lazy-loaded `/chat/preview/:id?` renders `ChatPreviewPage`) |
| `/dashboard` | Protected | `DashboardPage` | Classic workspace dashboard view |
| `/settings` | Protected | `SettingsPage` | Personal/workspace BYOK provider keys, usage metrics, workspace access, and link to `/docs` |
| `/docs` | Protected | `DocumentationPage` | Standalone Notion-style searchable platform handbook linked from Settings (no workspace sidebar; sticky top bar with Back to Settings, outline drawer, and section search) |

---

## Key Engineering Patterns

- **Blob-based exports (`src/utils/download.ts`)** — Uses `Blob` + `URL.createObjectURL` (with a 1-second delayed `URL.revokeObjectURL`) instead of `encodeURI("data:...")`, preventing truncation and corruption on `#`, `%`, `&`, and UTF-8 punctuation. Provides `downloadCsv` (with optional UTF-8 BOM `\uFEFF` and RFC 4180 cell escaping), `downloadJson`, `downloadJsonl`, and `sanitizeFilename`.
- **Zero-dependency SVG charts (`src/components/analytics/BenchmarkCharts.tsx`)** — Exports `StatisticalRigorBadges`, `ConfusionMatrixHeatmap`, `RankDistributionChart`, `DelegationConfusionCard`, `ModelRankDistributionPanel`, and `ModelCostOverviewChart` using plain SVG and semantic Tailwind tokens (`bg-card`, `bg-muted`, `border-border`, `text-foreground`, `text-muted-foreground`, `fill-foreground`, `fill-muted-foreground`, `fill-primary`, `stroke-border`, and `dark:` status variants) for crisp rendering in both light and dark modes.
- **Public-only env allow-list (`vite.config.ts` & `src/lib/supabase.ts`)** — Explicitly reads only `VITE_SUPABASE_URL` / `SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` / `SUPABASE_ANON_KEY` (accommodating integrations such as Vercel's Supabase integration that omit the `VITE_` prefix) and injects them via Vite `define` (`__APP_SUPABASE_URL__`, `__APP_SUPABASE_ANON_KEY__`). Intentionally avoids `envPrefix: "SUPABASE_"` so server secrets like `SUPABASE_SERVICE_ROLE_KEY` can never be bundled into client assets. `supabase.ts` exposes `isSupabaseConfigured` to ignore placeholder values.
- **Semantic theme tokens (`src/index.css` & `src/context/ThemeProvider.tsx`)** — Configures Tailwind v4 `@custom-variant dark (&:is(.dark *));`, OKLCH variables under `:root` / `.dark`, `@theme inline` token mappings, and bundled `@fontsource-variable/public-sans` and `@fontsource-variable/jetbrains-mono` fonts. `ThemeProvider` supports `"light"`, `"dark"`, and `"system"` persisted in `localStorage` under `app_theme`.
- **`h-dvh` responsive layout** — Page shells, `ProtectedRoute`, and the mobile `WorkspaceNavigation` drawer use `h-dvh` (dynamic viewport height) with `min-w-0` and scoped overflow containers so mobile browser UI and desktop split panes do not clip or double-scroll.

---

## Environment Variables

Configure variables using [`frontend/.env.example`](.env.example) as the reference template:

| Variable | Required | Default / Fallback | Purpose |
| --- | :---: | --- | --- |
| `VITE_API_BASE_URL` | Yes (prod) | `http://localhost:8000` | Base URL for the FastAPI backend |
| `VITE_SUPABASE_URL` | For Supabase Auth | Falls back to `SUPABASE_URL` at build time | Public Supabase project URL |
| `VITE_SUPABASE_ANON_KEY` | For Supabase Auth | Falls back to `SUPABASE_ANON_KEY` at build time | Public Supabase anonymous key |

> **Security:** Never place `SUPABASE_SERVICE_ROLE_KEY`, database URLs, or LLM provider API keys in frontend environment variables. Everything exposed to Vite builds is shipped to the browser.

---

## Local Setup, Dev & Build

```bash
cd frontend
npm install
cp .env.example .env.local   # fill in local/staging values
npm run dev                  # start Vite dev server with HMR
```

Available scripts in [`package.json`](package.json):

| Command | Action |
| --- | --- |
| `npm run dev` | Start the Vite development server |
| `npm run build` | Type-check project references and build production bundle (`tsc -b && vite build`) |
| `npm run lint` | Run ESLint across the frontend codebase |
| `npm run preview` | Serve the production `dist/` bundle locally |

---

## Deployment (Vercel)

- **SPA routing (`frontend/vercel.json`)** — Rewrites `/((?!api/.*).*)` to `/index.html` so deep links (e.g., `/evaluation/:id`, `/workflows/:id`, `/docs`) resolve cleanly through React Router while leaving `/api/*` paths untouched.
- **Build-time env vars** — Vite statically inlines `VITE_*` variables (and the allow-listed `SUPABASE_URL` / `SUPABASE_ANON_KEY` fallbacks) during `npm run build`. After updating any environment variable in Vercel, trigger a **redeploy** for the new value to take effect.
- **Production handover & transfer** — See [`../docs/handover/DEPLOY_AND_TRANSFER_RUNBOOK.md`](../docs/handover/DEPLOY_AND_TRANSFER_RUNBOOK.md) for Vercel ownership transfer, CORS alignment with the backend, and Supabase Auth redirect URL configuration.
