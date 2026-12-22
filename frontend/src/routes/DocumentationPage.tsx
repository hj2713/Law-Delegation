import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  ArrowLeft,
  ArrowRight,
  BarChart3,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  GitBranch,
  HelpCircle,
  Info,
  KeyRound,
  LayoutGrid,
  Lightbulb,
  Menu,
  PlayCircle,
  Scale,
  Search,
  ShieldCheck,
  TriangleAlert,
  Users,
  X,
  Zap,
} from "lucide-react";
import { ThemeToggle } from "@/components/ui/ThemeToggle";
import { cn } from "@/lib/utils";

type SectionId =
  | "overview"
  | "quickstart"
  | "features"
  | "setup"
  | "analyze"
  | "outcomes"
  | "exports"
  | "workflows"
  | "admin"
  | "faq";

interface NavItem {
  id: SectionId;
  label: string;
  icon: typeof BookOpen;
  keywords: string;
}

interface NavGroup {
  label: string;
  items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    label: "Getting started",
    items: [
      {
        id: "overview",
        label: "Overview",
        icon: BookOpen,
        keywords: "overview purpose foundation epstein ohalloran campaign workflow corpus workspace evaluation",
      },
      {
        id: "quickstart",
        label: "Quick start (5 min)",
        icon: Zap,
        keywords: "quick start first run sign in api key upload csv download",
      },
      {
        id: "features",
        label: "Features at a glance",
        icon: LayoutGrid,
        keywords: "features routes campaigns evaluation workflows documents chat settings analytics charts",
      },
    ],
  },
  {
    label: "Running analyses",
    items: [
      {
        id: "setup",
        label: "Setup, models & keys",
        icon: KeyRound,
        keywords: "setup documents txt md html pdf docx summary full text filename openrouter openai gemini anthropic byok personal workspace token limit",
      },
      {
        id: "analyze",
        label: "Upload & run analysis",
        icon: PlayCircle,
        keywords: "upload run analysis corpus campaign multi-model evaluation background jobs atomic retry override critique",
      },
    ],
  },
  {
    label: "Interpreting results",
    items: [
      {
        id: "outcomes",
        label: "Outcomes & 0–4 scale",
        icon: BarChart3,
        keywords: "outcomes graphs rubric 0-4 discretion_rank delegate_law cascade m9 b3 confusion matrix distribution qwk kappa spearman mae exact precision recall f1 balanced mcc trace dag",
      },
      {
        id: "exports",
        label: "Download & export",
        icon: Download,
        keywords: "download export csv replication bundle json mismatches benchmark report workflow template bibtex citation",
      },
    ],
  },
  {
    label: "Customization & team",
    items: [
      {
        id: "workflows",
        label: "Modify prompts & workflows",
        icon: GitBranch,
        keywords: "modify prompts rules workflows duplicate edit draft validate publish immutable launch version set_value condition",
      },
      {
        id: "admin",
        label: "Admin, team & handover",
        icon: Users,
        keywords: "admin team invite collaborators can_add can_delete shared keys google link ownership transfer",
      },
      {
        id: "faq",
        label: "Troubleshooting & FAQ",
        icon: HelpCircle,
        keywords: "faq troubleshooting invalid key 402 429 rate limit token limit paused hash csv rank 0 pdf word mismatch",
      },
    ],
  },
];

const ALL_NAV_ITEMS = NAV_GROUPS.flatMap((group) => group.items);

const LEGACY_SECTION_MAP: Record<string, SectionId> = {
  overview: "overview",
  quickstart: "quickstart",
  features: "features",
  setup: "setup",
  byok: "setup",
  analyze: "analyze",
  outcomes: "outcomes",
  rubric: "outcomes",
  pipeline: "outcomes",
  export: "exports",
  exports: "exports",
  modify: "workflows",
  workflows: "workflows",
  admin: "admin",
  team: "admin",
  handover: "admin",
  faq: "faq",
  troubleshooting: "faq",
};

function resolveSection(param: string | null): SectionId | null {
  if (!param) return null;
  return LEGACY_SECTION_MAP[param.toLowerCase()] ?? null;
}

const DISCRETION_RUBRIC = [
  {
    rank: "0",
    name: "No Delegated Discretion",
    stage: "Gate (delegate_law = 0)",
    pillClass: "bg-muted text-muted-foreground border-border",
    borderClass: "border-border bg-muted/25",
    meaning:
      "The statute does not grant an executive agency meaningful authority to set legal obligations, standards, benefits, approvals, enforcement, or implementation choices.",
    examples: "Ceremonial acts, commemorative medals, direct congressional commands, pure appropriations.",
  },
  {
    rank: "1",
    name: "Minimal Discretion",
    stage: "Stage 2",
    pillClass: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/25",
    borderClass: "border-border bg-card",
    meaning:
      "The agency plays a narrow, ministerial, procedural, reporting, administrative, or mechanical role. Any judgment is tightly bound by the text.",
    examples: "Mandatory reports, publishing records, applying a fixed statutory formula.",
  },
  {
    rank: "2",
    name: "Bounded Discretion",
    stage: "Stage 2",
    pillClass: "bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/25",
    borderClass: "border-border bg-card",
    meaning:
      "The agency holds real authority, but the law sets meaningful limits through criteria, formulas, narrow scope, triggers, procedures, or oversight.",
    examples: "Approvals, waivers, or enforcement bounded by explicit statutory criteria.",
  },
  {
    rank: "3",
    name: "Substantial Discretion",
    stage: "Stage 2",
    pillClass: "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/25",
    borderClass: "border-border bg-card",
    meaning:
      "The agency makes substantive policy choices, defines standards, sets conditions, or grants exemptions across a meaningful domain. Limits exist but do not dictate outcomes.",
    examples: "Writing substantive regulations within a defined statutory program or sector.",
  },
  {
    rank: "4",
    name: "High Discretion",
    stage: "Stage 2",
    pillClass: "bg-primary/10 text-primary border-primary/25",
    borderClass: "border-primary/35 bg-primary/[0.03]",
    meaning:
      "The statute confers broad, durable, policy-shaping authority with few meaningful constraints, leaving central substantive choices to the agency.",
    examples: "Open-ended, weakly constrained policymaking across core regulatory questions.",
  },
];

const BIBTEX_PLATFORM = `@software{jhawar_ohalloran_2026_lawdelegation,
  author    = {Jhawar, Himanshu and O'Halloran, Sharyn},
  title     = {Law Delegation Platform: Theory-Guided LLM Workflow Studio for Measuring Legislative Delegation and Discretion},
  year      = {2026},
  publisher = {Zenodo},
  doi       = {10.5281/zenodo.25546340},
  url       = {https://doi.org/10.5281/zenodo.25546340}
}`;

const BIBTEX_BOOK = `@book{epstein1999delegating,
  author    = {Epstein, David and O'Halloran, Sharyn},
  title     = {Delegating Powers: A Law and Economics Approach to Politics, Regulation, and the Economy},
  series    = {Political Economy of Institutions and Decisions},
  publisher = {Cambridge University Press},
  year      = {1999},
  doi       = {10.1017/CBO9780511609312}
}`;

const inlineCode =
  "rounded-md bg-muted px-1.5 py-0.5 font-mono text-[0.84em] text-foreground border border-border/60";

const FAQ_ITEMS = [
  {
    q: "Why did an analysis fail with an invalid or missing API key?",
    a: (
      <>
        For billing safety, runs never silently use a host account key. Open <strong>Settings</strong>, pick your provider (OpenRouter is simplest for comparing multiple models), paste your key, and click save so it passes a live verification check before being stored encrypted. Also check your <strong>API Key Scope Preference</strong>: if set to <em>Always Personal Key</em>, a shared workspace key will not be used.
      </>
    ),
  },
  {
    q: "What do HTTP 402 or HTTP 429 errors mean?",
    a: (
      <>
        <strong>HTTP 402 (Payment Required)</strong> means the provider account or OpenRouter balance is out of credits—top up credits on your provider dashboard and retry failed documents. <strong>HTTP 429 (Too Many Requests)</strong> means you hit a provider rate limit. Wait a moment and use <strong>Retry</strong> on only the failed documents; already completed models and rows are preserved.
      </>
    ),
  },
  {
    q: "Why is my run paused at the token limit?",
    a: (
      <>
        Every campaign and evaluation enforces a cumulative token safety limit (default <strong>5,000,000</strong> tokens for campaigns and <strong>2,500,000</strong> tokens for evaluations, configurable per run). When a model crosses that ceiling, queued jobs pause automatically to prevent runaway spending. Review token usage in Settings or the evaluation banner, then raise the limit if you want to resume.
      </>
    ),
  },
  {
    q: "Why did my CSV download get cut off at a '#' character before, and is it fixed?",
    a: (
      <>
        Older spreadsheet export links could truncate files containing a <code className={inlineCode}>#</code> character inside statutory names or notes. Current CSV exports use standard UTF-8 downloads, so <code className={inlineCode}>#</code> characters and accented text are preserved intact.
      </>
    ),
  },
  {
    q: "Why did a law return discretion_rank = 0 without Stage 2 reasoning?",
    a: (
      <>
        That is intentional. In the 2-stage delegation pipeline, Stage 1 checks <code className={inlineCode}>delegate_law</code> first. When Stage 1 returns <code className={inlineCode}>0</code> (no delegated authority), a deterministic rule gate locks <code className={inlineCode}>discretion_rank = 0</code> and skips Stage 2 LLM calls to save cost and prevent hallucinated rankings. Open the document&apos;s execution trace to inspect Stage 1&apos;s rationale.
      </>
    ),
  },
  {
    q: "Can I upload a PDF or Word document?",
    a: (
      <>
        Plain-text files (<code className={inlineCode}>.txt</code>, <code className={inlineCode}>.md</code>, <code className={inlineCode}>.html</code>) are supported directly on the website. If your statute is a PDF or Word document, save or convert it to clean <code className={inlineCode}>.txt</code> before uploading.
      </>
    ),
  },
  {
    q: "Why aren't my ground-truth benchmark CSV rows matching my uploaded documents?",
    a: (
      <>
        Filename matching uses the case-insensitive file basename (without relying on folder paths). Verify that your identifier column in the CSV matches the uploaded filenames, check your column mappings in the benchmark panel, and ensure you are not mixing legislative summaries with full statutory texts in the same run.
      </>
    ),
  },
  {
    q: "Do I have to re-run all models when one model fails on a single law?",
    a: (
      <>
        No. Multi-model evaluations save each model&apos;s result independently. Use the <strong>Retry</strong> action on failed documents or models so completed cells remain untouched.
      </>
    ),
  },
];

function Callout({
  variant = "info",
  title,
  children,
}: {
  variant?: "info" | "tip" | "warning";
  title?: string;
  children: ReactNode;
}) {
  const styles = {
    info: {
      container: "border-l-primary/70 bg-muted/50 border-border/70",
      icon: Info,
      iconClass: "text-primary",
    },
    tip: {
      container: "border-l-emerald-600/70 bg-emerald-500/[0.06] border-emerald-500/20",
      icon: Lightbulb,
      iconClass: "text-emerald-600 dark:text-emerald-400",
    },
    warning: {
      container: "border-l-amber-600/80 bg-amber-500/[0.07] border-amber-500/25",
      icon: TriangleAlert,
      iconClass: "text-amber-600 dark:text-amber-400",
    },
  }[variant];

  const Icon = styles.icon;

  return (
    <div
      className={cn(
        "flex gap-3 rounded-lg border border-l-[3px] px-4 py-3.5 text-sm leading-relaxed text-foreground/90",
        styles.container
      )}
    >
      <Icon aria-hidden="true" className={cn("mt-0.5 size-4 shrink-0", styles.iconClass)} />
      <div className="min-w-0 space-y-1">
        {title && <p className="font-semibold text-foreground">{title}</p>}
        <div className="text-muted-foreground [&>strong]:text-foreground">{children}</div>
      </div>
    </div>
  );
}

function CodeSnippet({
  code,
  label,
}: {
  code: string;
  label?: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-muted/40">
      <div className="flex items-center justify-between border-b border-border bg-muted/60 px-3 py-1.5">
        <span className="font-mono text-[11px] text-muted-foreground">{label ?? "snippet"}</span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
        >
          {copied ? (
            <>
              <Check aria-hidden="true" className="size-3 text-emerald-600 dark:text-emerald-400" />
              Copied
            </>
          ) : (
            <>
              <Copy aria-hidden="true" className="size-3" />
              Copy
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto p-3.5 font-mono text-xs leading-relaxed text-foreground">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function SectionHeading({
  id,
  icon: Icon,
  title,
  subtitle,
}: {
  id: SectionId;
  icon: typeof BookOpen;
  title: string;
  subtitle?: string;
}) {
  return (
    <div className="space-y-1.5 border-b border-border pb-3">
      <h2 className="flex items-center gap-2.5 text-2xl font-semibold tracking-tight text-foreground">
        <Icon aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
        <span>{title}</span>
        <a
          href={`#${id}`}
          aria-label={`Link to ${title}`}
          className="ml-1 text-sm font-normal text-muted-foreground/0 transition-colors group-hover:text-muted-foreground hover:text-foreground"
        >
          #
        </a>
      </h2>
      {subtitle && <p className="text-sm leading-relaxed text-muted-foreground">{subtitle}</p>}
    </div>
  );
}

function NumberedStep({
  number,
  title,
  children,
}: {
  number: number;
  title: string;
  children: ReactNode;
}) {
  return (
    <li className="flex gap-3.5">
      <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border border-border bg-muted text-xs font-semibold tabular-nums text-foreground">
        {number}
      </span>
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-sm font-semibold text-foreground">{title}</p>
        <div className="text-sm leading-relaxed text-muted-foreground">{children}</div>
      </div>
    </li>
  );
}

export function DocumentationPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeSection, setActiveSection] = useState<SectionId>(() => {
    const param = searchParams.get("section") ?? searchParams.get("tab");
    return resolveSection(param) ?? "overview";
  });

  const normalizedQuery = query.trim().toLowerCase();

  const visibleIds = useMemo(() => {
    if (!normalizedQuery) return new Set<SectionId>(ALL_NAV_ITEMS.map((item) => item.id));
    const matches = ALL_NAV_ITEMS.filter(
      (item) =>
        item.label.toLowerCase().includes(normalizedQuery) ||
        item.keywords.toLowerCase().includes(normalizedQuery)
    );
    return new Set<SectionId>(matches.map((item) => item.id));
  }, [normalizedQuery]);

  const scrollToSection = (id: SectionId, updateUrl = true) => {
    setActiveSection(id);
    setMobileNavOpen(false);
    if (updateUrl) {
      setSearchParams({ section: id }, { replace: true });
    }
    const target = document.getElementById(id);
    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  // Handle initial deep-link or external ?section= / ?tab= query change
  useEffect(() => {
    const rawParam = searchParams.get("section") ?? searchParams.get("tab");
    const resolved = resolveSection(rawParam);
    if (!resolved) return;
    setActiveSection(resolved);
    const frame = requestAnimationFrame(() => {
      const target = document.getElementById(resolved);
      if (target) {
        target.scrollIntoView({ behavior: "auto", block: "start" });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [searchParams]);

  // Scroll-spy for left outline highlight
  useEffect(() => {
    const root = scrollContainerRef.current;
    if (!root) return;

    const elements = ALL_NAV_ITEMS.map((item) => document.getElementById(item.id)).filter(
      (el): el is HTMLElement => el !== null
    );
    if (elements.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]?.target.id) {
          setActiveSection(visible[0].target.id as SectionId);
        }
      },
      {
        root,
        rootMargin: "-15% 0px -70% 0px",
        threshold: [0, 0.25],
      }
    );

    elements.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [normalizedQuery]);

  const showSection = (id: SectionId) => visibleIds.has(id);

  const renderSidebarNav = () => (
    <nav aria-label="Handbook sections" className="space-y-5 px-3 py-5">
      {NAV_GROUPS.map((group) => {
        const groupItems = group.items.filter((item) => visibleIds.has(item.id));
        if (groupItems.length === 0) return null;
        return (
          <div key={group.label} className="space-y-1">
            <p className="px-2.5 pb-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
              {group.label}
            </p>
            {groupItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => scrollToSection(item.id)}
                  aria-current={isActive ? "true" : undefined}
                  className={cn(
                    "flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors",
                    isActive
                      ? "bg-muted font-medium text-foreground"
                      : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                  )}
                >
                  <Icon aria-hidden="true" className="size-3.5 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </div>
        );
      })}

      {visibleIds.size === 0 && (
        <div className="px-2.5 text-xs text-muted-foreground">
          No sections match &ldquo;{query}&rdquo;.
        </div>
      )}
    </nav>
  );

  return (
    <div className="flex h-dvh w-full flex-col bg-background text-foreground">
      {/* Minimal sticky top bar */}
      <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border bg-background/95 px-4 backdrop-blur supports-[backdrop-filter]:bg-background/80 sm:px-6">
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <button
            type="button"
            onClick={() => setMobileNavOpen((prev) => !prev)}
            aria-label={mobileNavOpen ? "Close outline" : "Open outline"}
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground lg:hidden"
          >
            {mobileNavOpen ? <X className="size-4" /> : <Menu className="size-4" />}
          </button>

          <Link
            to="/settings"
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <ArrowLeft aria-hidden="true" className="size-3.5" />
            <span className="hidden sm:inline">Back to Settings</span>
            <span className="sm:hidden">Settings</span>
          </Link>

          <span aria-hidden="true" className="text-border select-none">
            /
          </span>

          <div className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
            <Scale aria-hidden="true" className="hidden size-3.5 shrink-0 text-primary sm:inline" />
            <span className="truncate">Law Delegation Handbook</span>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <div className="relative hidden sm:block">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search handbook..."
              aria-label="Search handbook sections"
              className="h-8 w-44 rounded-md border border-border bg-muted/40 pl-8 pr-7 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary/50 focus:bg-background focus:outline-none md:w-56"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            )}
          </div>
          <ThemeToggle />
        </div>
      </header>

      {/* Main two-column Notion layout */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* Desktop sticky page outline */}
        <aside className="hidden w-64 shrink-0 overflow-y-auto border-r border-border bg-card/40 lg:block">
          {renderSidebarNav()}
        </aside>

        {/* Mobile drawer overlay */}
        {mobileNavOpen && (
          <div className="fixed inset-0 z-40 flex lg:hidden">
            <button
              type="button"
              aria-label="Close navigation"
              onClick={() => setMobileNavOpen(false)}
              className="fixed inset-0 bg-background/60 backdrop-blur-[1px]"
            />
            <aside className="relative z-10 flex h-full w-72 max-w-[85vw] flex-col overflow-y-auto border-r border-border bg-background shadow-lg">
              <div className="border-b border-border p-3">
                <div className="relative">
                  <Search
                    aria-hidden="true"
                    className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
                  />
                  <input
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Search handbook..."
                    aria-label="Search handbook sections"
                    className="h-8 w-full rounded-md border border-border bg-muted/40 pl-8 pr-7 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary/50 focus:bg-background focus:outline-none"
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => setQuery("")}
                      aria-label="Clear search"
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    >
                      <X className="size-3" />
                    </button>
                  )}
                </div>
              </div>
              {renderSidebarNav()}
            </aside>
          </div>
        )}

        {/* Right reading canvas */}
        <div
          ref={scrollContainerRef}
          className="min-w-0 flex-1 overflow-y-auto scroll-smooth"
        >
          <article className="mx-auto max-w-3xl px-6 py-10 sm:py-12">
            {/* Page title block */}
            <header className="mb-10 space-y-3 border-b border-border pb-8">
              <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Columbia SIPA · Product Handbook
              </p>
              <h1 className="text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
                Law Delegation Handbook
              </h1>
              <p className="text-[15px] leading-7 text-muted-foreground">
                A plain-language guide to uploading statutes, configuring models and API keys, running reproducible coding campaigns on the <strong className="font-medium text-foreground">0–4 discretion scale</strong>, reading evaluation charts, exporting datasets, and collaborating with your team.
              </p>

              {/* Mobile search input */}
              <div className="relative pt-2 sm:hidden">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute left-2.5 top-[calc(50%+4px)] size-3.5 -translate-y-1/2 text-muted-foreground"
                />
                <input
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Filter sections..."
                  aria-label="Filter handbook sections"
                  className="h-9 w-full rounded-md border border-border bg-muted/40 pl-8 pr-8 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary/50 focus:bg-background focus:outline-none"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery("")}
                    aria-label="Clear filter"
                    className="absolute right-2.5 top-[calc(50%+4px)] -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </div>

              {normalizedQuery && (
                <div className="flex items-center justify-between rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
                  <span>
                    Showing <strong className="text-foreground">{visibleIds.size}</strong> of{" "}
                    {ALL_NAV_ITEMS.length} sections for &ldquo;{query}&rdquo;
                  </span>
                  <button
                    type="button"
                    onClick={() => setQuery("")}
                    className="font-medium text-primary hover:underline"
                  >
                    Clear filter
                  </button>
                </div>
              )}
            </header>

            {visibleIds.size === 0 ? (
              <div className="rounded-xl border border-dashed border-border p-10 text-center space-y-2">
                <p className="text-sm font-medium text-foreground">No matching sections</p>
                <p className="text-xs text-muted-foreground">
                  Try searching for terms like &ldquo;OpenRouter&rdquo;, &ldquo;0–4&rdquo;, &ldquo;CSV&rdquo;, &ldquo;QWK&rdquo;, or &ldquo;workflow&rdquo;.
                </p>
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  className="mt-2 inline-flex items-center gap-1 rounded-md border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
                >
                  Reset search
                </button>
              </div>
            ) : (
              <div className="space-y-16">
                {/* 1. OVERVIEW */}
                {showSection("overview") && (
                  <section id="overview" className="group scroll-mt-20 space-y-5">
                    <SectionHeading
                      id="overview"
                      icon={BookOpen}
                      title="Overview"
                      subtitle="What the platform does, who it is built for, and the core vocabulary."
                    />

                    <p className="text-sm leading-7 text-muted-foreground">
                      <strong className="font-medium text-foreground">Law Delegation</strong> turns legislative text into structured, auditable research datasets. Instead of using a one-off chat prompt, you run repeatable coding pipelines backed by explicit rubrics, saved rationales, and node-level traces—so every number in a table or paper can be checked back to the exact statutory text and model call.
                    </p>

                    <p className="text-sm leading-7 text-muted-foreground">
                      Its core methodology builds on <strong className="font-medium text-foreground">Epstein &amp; O&apos;Halloran (1999)</strong>, <em>Delegating Powers</em>, separating two questions: <em>does a law delegate authority to an executive agency?</em> (<code className={inlineCode}>delegate_law</code>) and, if so, <em>how much discretion does it give?</em> (<code className={inlineCode}>discretion_rank</code>, scored from <strong className="text-foreground">0 to 4</strong>).
                    </p>

                    <Callout variant="info" title="Who it is for">
                      Political scientists, empirical legal scholars, policy labs, and graduate research teams comparing human-coded benchmarks against modern LLMs—or running custom codebooks across large collections of laws.
                    </Callout>

                    <div className="overflow-x-auto rounded-lg border border-border">
                      <table className="w-full border-collapse text-left text-sm">
                        <thead className="border-b border-border bg-muted/50 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                          <tr>
                            <th className="px-4 py-2.5">Concept</th>
                            <th className="px-4 py-2.5">Plain-language meaning</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border text-muted-foreground">
                          <tr>
                            <td className="px-4 py-3 font-medium text-foreground whitespace-nowrap">Workspace</td>
                            <td className="px-4 py-3">A separate project room that isolates documents, campaigns, workflows, members, and shared API keys.</td>
                          </tr>
                          <tr>
                            <td className="px-4 py-3 font-medium text-foreground whitespace-nowrap">Law Corpus</td>
                            <td className="px-4 py-3">Your reusable library of uploaded legislative files. Link the same corpus into multiple runs without re-uploading.</td>
                          </tr>
                          <tr>
                            <td className="px-4 py-3 font-medium text-foreground whitespace-nowrap">Campaign</td>
                            <td className="px-4 py-3">A table-based coding run using a prompt codebook and a single model, with manual overrides and cell-level re-runs.</td>
                          </tr>
                          <tr>
                            <td className="px-4 py-3 font-medium text-foreground whitespace-nowrap">Workflow</td>
                            <td className="px-4 py-3">A visual multi-step flowchart (DAG) combining LLM prompts, deterministic routing gates, and output validation. Published versions are frozen.</td>
                          </tr>
                          <tr>
                            <td className="px-4 py-3 font-medium text-foreground whitespace-nowrap">Model Evaluation</td>
                            <td className="px-4 py-3">A side-by-side benchmark running one pinned workflow version across multiple LLMs on the same laws.</td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </section>
                )}

                {/* 2. QUICK START */}
                {showSection("quickstart") && (
                  <section id="quickstart" className="group scroll-mt-20 space-y-5">
                    <SectionHeading
                      id="quickstart"
                      icon={Zap}
                      title="Quick Start (5 Minutes)"
                      subtitle="Go from signing in to downloading your first coded CSV."
                    />

                    <ol className="space-y-4">
                      <NumberedStep number={1} title="Sign in and pick a workspace">
                        Log in with your account or Google SSO and choose your active workspace in the left sidebar dropdown (or create a fresh one for your project).
                      </NumberedStep>
                      <NumberedStep number={2} title="Add one API key in Settings">
                        Open <strong>Settings</strong> and save a verified key. An <strong>OpenRouter</strong> key is the fastest option because one key unlocks models across OpenAI, Anthropic, Google, DeepSeek, Qwen, and Llama.
                      </NumberedStep>
                      <NumberedStep number={3} title="Upload a few clean statutory files">
                        In <strong>Law corpus</strong>, upload plain-text <code className={inlineCode}>.txt</code>, <code className={inlineCode}>.md</code>, or <code className={inlineCode}>.html</code> statutes. Keep summaries and full texts in separate batches.
                      </NumberedStep>
                      <NumberedStep number={4} title="Launch a campaign or evaluation">
                        Either open <strong>Campaigns → New campaign</strong> to code with a custom prompt table, or open <strong>Workflows</strong> and click <strong>Replicate &amp; Run</strong> on the Standard Discretion Suite to run the 0–4 benchmark pipeline.
                      </NumberedStep>
                      <NumberedStep number={5} title="Inspect results and export CSV">
                        Wait for background jobs to move from <code className={inlineCode}>pending</code> to <code className={inlineCode}>completed</code>. Click any cell to read its rationale or DAG trace, then click <strong>Export CSV</strong> to download a UTF-8 spreadsheet ready for Stata, R, or Python.
                      </NumberedStep>
                    </ol>
                  </section>
                )}

                {/* 3. FEATURES AT A GLANCE */}
                {showSection("features") && (
                  <section id="features" className="group scroll-mt-20 space-y-5">
                    <SectionHeading
                      id="features"
                      icon={LayoutGrid}
                      title="All Features at a Glance"
                      subtitle="Every major surface in the app and what to use it for."
                    />

                    <div className="overflow-x-auto rounded-lg border border-border">
                      <table className="w-full border-collapse text-left text-sm">
                        <thead className="border-b border-border bg-muted/50 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                          <tr>
                            <th className="px-4 py-2.5">Feature</th>
                            <th className="px-4 py-2.5">Route</th>
                            <th className="px-4 py-2.5">What you can do</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border text-muted-foreground">
                          <tr>
                            <td className="px-4 py-3 font-medium text-foreground whitespace-nowrap">Campaigns</td>
                            <td className="px-4 py-3 font-mono text-xs text-foreground whitespace-nowrap">/campaigns</td>
                            <td className="px-4 py-3">Create single-model prompt codebook tables, edit cells manually, run critique re-evaluations, and export CSVs.</td>
                          </tr>
                          <tr>
                            <td className="px-4 py-3 font-medium text-foreground whitespace-nowrap">Multi-Model Evaluations</td>
                            <td className="px-4 py-3 font-mono text-xs text-foreground whitespace-nowrap">/evaluation/:id</td>
                            <td className="px-4 py-3">Compare multiple LLMs side by side on the exact same frozen workflow revision, retry failures, and compare agreement metrics.</td>
                          </tr>
                          <tr>
                            <td className="px-4 py-3 font-medium text-foreground whitespace-nowrap">Visual Workflow Builder</td>
                            <td className="px-4 py-3 font-mono text-xs text-foreground whitespace-nowrap">/workflows</td>
                            <td className="px-4 py-3">Design, validate, publish, import, and export versioned DAG workflows with LLM, condition, <code className={inlineCode}>set_value</code>, and validation nodes.</td>
                          </tr>
                          <tr>
                            <td className="px-4 py-3 font-medium text-foreground whitespace-nowrap">Law Corpus</td>
                            <td className="px-4 py-3 font-mono text-xs text-foreground whitespace-nowrap">/documents</td>
                            <td className="px-4 py-3">Upload, deduplicate, inspect, retry, and manage workspace statutory files decoupled from individual coding runs.</td>
                          </tr>
                          <tr>
                            <td className="px-4 py-3 font-medium text-foreground whitespace-nowrap">Research Chat</td>
                            <td className="px-4 py-3 font-mono text-xs text-foreground whitespace-nowrap">/chat</td>
                            <td className="px-4 py-3">Exploratory Q&amp;A over your workspace documents with streaming responses and chunk retrieval (complements structured campaigns).</td>
                          </tr>
                          <tr>
                            <td className="px-4 py-3 font-medium text-foreground whitespace-nowrap">Settings &amp; BYOK Vault</td>
                            <td className="px-4 py-3 font-mono text-xs text-foreground whitespace-nowrap">/settings</td>
                            <td className="px-4 py-3">Store encrypted personal or shared workspace API keys, pick key scope priority, inspect token usage/cost, and invite teammates.</td>
                          </tr>
                          <tr>
                            <td className="px-4 py-3 font-medium text-foreground whitespace-nowrap">Analytics &amp; Charts</td>
                            <td className="px-4 py-3 font-mono text-xs text-foreground whitespace-nowrap">Inside runs</td>
                            <td className="px-4 py-3">Upload a ground-truth CSV to compute live QWK, Cohen&apos;s κ, Spearman ρ, MAE, confusion matrices, rank distributions, and mismatch lists.</td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </section>
                )}

                {/* 4. SETUP: DOCUMENTS, MODELS & API KEYS */}
                {showSection("setup") && (
                  <section id="setup" className="group scroll-mt-20 space-y-6">
                    <SectionHeading
                      id="setup"
                      icon={KeyRound}
                      title="Setup: Documents, Models & API Keys"
                      subtitle="Prepare clean input texts and connect encrypted provider keys before running batches."
                    />

                    <div className="space-y-3">
                      <h3 className="text-base font-semibold text-foreground">Document preparation</h3>
                      <div className="overflow-x-auto rounded-lg border border-border">
                        <table className="w-full border-collapse text-left text-sm">
                          <thead className="border-b border-border bg-muted/50 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                            <tr>
                              <th className="px-4 py-2.5">Rule</th>
                              <th className="px-4 py-2.5">Details</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-border text-muted-foreground">
                            <tr>
                              <td className="px-4 py-3 font-medium text-foreground whitespace-nowrap">Supported file types</td>
                              <td className="px-4 py-3">
                                Plain-text files (<code className={inlineCode}>.txt</code>, <code className={inlineCode}>.md</code>, <code className={inlineCode}>.html</code>) are supported directly on the website. If your statute is a PDF or Word document, save or convert it to clean <code className={inlineCode}>.txt</code> before uploading.
                              </td>
                            </tr>
                            <tr>
                              <td className="px-4 py-3 font-medium text-foreground whitespace-nowrap">Summary vs. full text</td>
                              <td className="px-4 py-3">
                                Never mix legislative summaries (such as CQ summaries) with full statutory texts inside the same benchmark evaluation—run them in separate campaigns so metrics stay apples-to-apples.
                              </td>
                            </tr>
                            <tr>
                              <td className="px-4 py-3 font-medium text-foreground whitespace-nowrap">Filename matching</td>
                              <td className="px-4 py-3">
                                Benchmark CSV alignment matches rows using the case-insensitive file basename. Keep filenames consistent with your CSV identifier column.
                              </td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                    </div>

                    <div className="space-y-3">
                      <h3 className="text-base font-semibold text-foreground">Choosing a model provider</h3>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div className="rounded-lg border border-primary/25 bg-primary/[0.03] p-4 space-y-1.5">
                          <p className="text-sm font-semibold text-foreground">OpenRouter (recommended)</p>
                          <p className="text-sm leading-relaxed text-muted-foreground">
                            One key unlocks models across OpenAI, Anthropic, Google, DeepSeek, Qwen, and Llama, with cent-accurate cost reconciliation via OpenRouter&apos;s generation endpoint.
                          </p>
                        </div>
                        <div className="rounded-lg border border-border bg-card p-4 space-y-1.5">
                          <p className="text-sm font-semibold text-foreground">Direct provider keys</p>
                          <p className="text-sm leading-relaxed text-muted-foreground">
                            Connect directly to <strong>OpenAI</strong> (<code className={inlineCode}>gpt-*</code>), <strong>Google Gemini</strong> (<code className={inlineCode}>gemini-*</code>), or <strong>Anthropic</strong> (<code className={inlineCode}>claude-*</code>) if your institution manages quotas there.
                          </p>
                        </div>
                      </div>
                    </div>

                    <div className="space-y-3">
                      <h3 className="text-base font-semibold text-foreground">Personal vs. workspace keys (BYOK)</h3>
                      <p className="text-sm leading-7 text-muted-foreground">
                        Every key is verified live with the provider and stored encrypted at rest. Plaintext keys are never shown again or included in logs. In <strong>Settings</strong>, you choose how keys resolve:
                      </p>
                      <ul className="space-y-2 text-sm text-muted-foreground list-disc pl-5">
                        <li><strong className="text-foreground">Personal Key Override (default):</strong> Uses your personal key first; falls back to the workspace shared key if missing.</li>
                        <li><strong className="text-foreground">Workspace Keys Only:</strong> Always bills the shared key configured by your workspace admin.</li>
                        <li><strong className="text-foreground">Always Personal Key:</strong> Strictly requires your own key and fails cleanly if absent.</li>
                      </ul>
                    </div>

                    <Callout variant="warning" title="Safety guardrails built in">
                      <p>
                        Runs never silently use a host account key—you stay in control of which personal or workspace key is billed. In addition, each campaign enforces a cumulative token safety limit (default <strong>5,000,000</strong> tokens on campaigns, <strong>2,500,000</strong> on evaluations) that pauses queued jobs automatically before runaway billing occurs.
                      </p>
                    </Callout>
                  </section>
                )}

                {/* 5. HOW TO UPLOAD & RUN AN ANALYSIS */}
                {showSection("analyze") && (
                  <section id="analyze" className="group scroll-mt-20 space-y-5">
                    <SectionHeading
                      id="analyze"
                      icon={PlayCircle}
                      title="How to Upload & Run an Analysis"
                      subtitle="Choose the right coding surface, manage background jobs, and refine individual cells."
                    />

                    <p className="text-sm leading-7 text-muted-foreground">
                      You can upload files in two ways: add them once to the <strong>Law corpus</strong> (<code className={inlineCode}>/documents</code>) and link them into any number of campaigns, or upload files directly inside a campaign creation flow. Duplicate files are detected by content hash so you avoid paying to parse the same statute twice.
                    </p>

                    <div className="overflow-x-auto rounded-lg border border-border">
                      <table className="w-full border-collapse text-left text-sm">
                        <thead className="border-b border-border bg-muted/50 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                          <tr>
                            <th className="px-4 py-2.5">Dimension</th>
                            <th className="px-4 py-2.5">Prompt Campaign (<code className="font-mono">/campaigns/:id</code>)</th>
                            <th className="px-4 py-2.5">Multi-Model Evaluation (<code className="font-mono">/evaluation/:id</code>)</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border text-muted-foreground">
                          <tr>
                            <td className="px-4 py-3 font-medium text-foreground">Best for</td>
                            <td className="px-4 py-3">Flexible custom codebooks, exploratory variables, quick iteration.</td>
                            <td className="px-4 py-3">Rigorous multi-LLM benchmarks on an immutable workflow revision.</td>
                          </tr>
                          <tr>
                            <td className="px-4 py-3 font-medium text-foreground">Models per run</td>
                            <td className="px-4 py-3">One selected model per campaign.</td>
                            <td className="px-4 py-3">Multiple LLMs evaluated side by side on the same laws.</td>
                          </tr>
                          <tr>
                            <td className="px-4 py-3 font-medium text-foreground">Schema / logic</td>
                            <td className="px-4 py-3">Prompt + columns (supports <code className={inlineCode}>depends_on</code>).</td>
                            <td className="px-4 py-3">Pinned DAG version (LLM, condition, <code className={inlineCode}>set_value</code>, validation).</td>
                          </tr>
                          <tr>
                            <td className="px-4 py-3 font-medium text-foreground">Human edits</td>
                            <td className="px-4 py-3">Manual cell overrides + critique re-runs (cell, column, or row).</td>
                            <td className="px-4 py-3">Mismatch review + full node-level trace drawer + retry failed docs.</td>
                          </tr>
                        </tbody>
                      </table>
                    </div>

                    <div className="space-y-2">
                      <h3 className="text-base font-semibold text-foreground">How background jobs work</h3>
                      <p className="text-sm leading-7 text-muted-foreground">
                        When you launch or retry a run, tasks are placed in a background queue and processed automatically. Status counts update from <code className={inlineCode}>pending</code> → <code className={inlineCode}>processing</code> → <code className={inlineCode}>completed</code> (or <code className={inlineCode}>failed</code>). In multi-model evaluations, each model&apos;s results are saved independently as they finish, so fast and slow models never overwrite each other.
                      </p>
                    </div>

                    <Callout variant="tip" title="Iterative human-in-the-loop coding">
                      In any campaign table, click a cell to inspect its reasoning history, apply a manual override, or run a targeted <strong>critique re-evaluation</strong> on a single cell, an entire column, or one row—without re-running the full dataset.
                    </Callout>
                  </section>
                )}

                {/* 6. UNDERSTANDING OUTCOMES, GRAPHS & 0-4 SCALE */}
                {showSection("outcomes") && (
                  <section id="outcomes" className="group scroll-mt-20 space-y-6">
                    <SectionHeading
                      id="outcomes"
                      icon={BarChart3}
                      title="Understanding Outcomes, Graphs & the 0–4 Scale"
                      subtitle="How the two-stage pipeline works, the official rubric, and every live evaluation metric."
                    />

                    {/* Clean CSS/HTML 2-stage flow diagram */}
                    <div className="rounded-xl border border-border bg-muted/25 p-5 space-y-4">
                      <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                        Two-stage delegation flow
                      </p>
                      <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-center">
                        <div className="rounded-lg border border-border bg-card px-3.5 py-2.5 text-center sm:min-w-[115px]">
                          <p className="text-xs font-semibold text-foreground">Statute text</p>
                          <p className="text-[11px] text-muted-foreground">.txt / .md / .html</p>
                        </div>

                        <ArrowRight aria-hidden="true" className="mx-auto size-4 shrink-0 rotate-90 text-muted-foreground sm:rotate-0" />

                        <div className="rounded-lg border border-primary/30 bg-card px-3.5 py-2.5 text-center sm:min-w-[140px]">
                          <p className="font-mono text-[11px] font-semibold text-primary">Stage 1</p>
                          <p className="text-xs font-semibold text-foreground">delegate_law?</p>
                          <p className="text-[11px] text-muted-foreground">Binary gate (0 or 1)</p>
                        </div>

                        <ArrowRight aria-hidden="true" className="mx-auto size-4 shrink-0 rotate-90 text-muted-foreground sm:rotate-0" />

                        <div className="flex-1 space-y-2">
                          <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2 text-xs">
                            <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono font-semibold text-foreground">
                              = 0
                            </span>
                            <span className="text-muted-foreground">
                              Deterministic gate locks <code className={inlineCode}>discretion_rank = 0</code> (skips Stage 2)
                            </span>
                          </div>
                          <div className="flex items-center gap-2 rounded-lg border border-primary/25 bg-card px-3 py-2 text-xs">
                            <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 font-mono font-semibold text-primary">
                              = 1
                            </span>
                            <span className="text-muted-foreground">
                              Routes to <strong className="text-foreground">Stage 2</strong> (Ranks 1–4 via Cascade, M9, or B3)
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Visual 0-4 Discretion Rubric */}
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <h3 className="text-base font-semibold text-foreground">
                          Official Discretion Rank Rubric (0–4)
                        </h3>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          field: discretion_rank
                        </span>
                      </div>

                      <div className="grid gap-2.5">
                        {DISCRETION_RUBRIC.map((row) => (
                          <div
                            key={row.rank}
                            className={cn(
                              "flex flex-col gap-2 rounded-lg border p-4 sm:flex-row sm:items-start sm:gap-4",
                              row.borderClass
                            )}
                          >
                            <div className="flex items-center gap-2 sm:w-44 sm:shrink-0 sm:flex-col sm:items-start sm:gap-1.5">
                              <div className="flex items-center gap-2">
                                <span className="font-mono text-sm font-bold text-foreground">
                                  Rank {row.rank}
                                </span>
                                <span
                                  className={cn(
                                    "rounded-full border px-2 py-0.5 text-[10px] font-medium",
                                    row.pillClass
                                  )}
                                >
                                  {row.stage}
                                </span>
                              </div>
                              <p className="text-xs font-semibold text-foreground">{row.name}</p>
                            </div>
                            <div className="min-w-0 flex-1 space-y-1">
                              <p className="text-sm leading-relaxed text-muted-foreground">
                                {row.meaning}
                              </p>
                              <p className="text-xs text-muted-foreground/80">
                                <span className="font-medium text-foreground/80">Typical cues:</span>{" "}
                                {row.examples}
                              </p>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Three strategies explained plainly */}
                    <div className="space-y-3">
                      <h3 className="text-base font-semibold text-foreground">
                        Three parallel workflow strategies
                      </h3>
                      <div className="grid gap-3 sm:grid-cols-3">
                        <div className="rounded-lg border border-border bg-card p-4 space-y-1.5">
                          <p className="text-sm font-semibold text-foreground">Cascade</p>
                          <p className="font-mono text-[11px] text-primary">cascade_discretion_rank</p>
                          <p className="text-xs leading-relaxed text-muted-foreground">
                            Step-by-step hurdle gates (checks Rank 1 → 2 → 3 → 4 in order) to resist anchoring on middle scores.
                          </p>
                        </div>
                        <div className="rounded-lg border border-border bg-card p-4 space-y-1.5">
                          <p className="text-sm font-semibold text-foreground">M9 Multiclass</p>
                          <p className="font-mono text-[11px] text-primary">m9_discretion_rank</p>
                          <p className="text-xs leading-relaxed text-muted-foreground">
                            Scores the entire 0–4 scale in one pass, followed by a boundary review and recalibration step.
                          </p>
                        </div>
                        <div className="rounded-lg border border-border bg-card p-4 space-y-1.5">
                          <p className="text-sm font-semibold text-foreground">B3 Binary Split</p>
                          <p className="font-mono text-[11px] text-primary">b3_discretion_rank</p>
                          <p className="text-xs leading-relaxed text-muted-foreground">
                            First splits lower ([1, 2]) vs. upper ([3, 4]) discretion, then classifies precisely within that half.
                          </p>
                        </div>
                      </div>
                    </div>

                    {/* Reading charts & live metrics */}
                    <div className="space-y-3">
                      <h3 className="text-base font-semibold text-foreground">
                        Reading the charts &amp; live benchmark metrics
                      </h3>
                      <p className="text-sm leading-7 text-muted-foreground">
                        Every metric in the evaluation panel is computed live from your uploaded ground-truth CSV—never hardcoded. Splits use a deterministic <strong>70/30 calibration vs. holdout</strong> hash by filename.
                      </p>

                      <div className="overflow-x-auto rounded-lg border border-border">
                        <table className="w-full border-collapse text-left text-sm">
                          <thead className="border-b border-border bg-muted/50 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                            <tr>
                              <th className="px-4 py-2.5">Metric / chart</th>
                              <th className="px-4 py-2.5">What it tells you</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-border text-muted-foreground">
                            <tr>
                              <td className="px-4 py-2.5 font-medium text-foreground whitespace-nowrap">Confusion Matrix (0–4)</td>
                              <td className="px-4 py-2.5">5×5 heatmap of expected vs. predicted ranks. Strong diagonal = accurate coding; off-diagonal clusters expose boundary bias.</td>
                            </tr>
                            <tr>
                              <td className="px-4 py-2.5 font-medium text-foreground whitespace-nowrap">Rank Distribution</td>
                              <td className="px-4 py-2.5">Grouped bars comparing how often human coders vs. each model assign Ranks 0 through 4—quickly spots over-prediction of middle ranks.</td>
                            </tr>
                            <tr>
                              <td className="px-4 py-2.5 font-medium text-foreground whitespace-nowrap">Delegation 2×2 card</td>
                              <td className="px-4 py-2.5">Binary confusion counts (TP, FP, FN, TN) for <code className={inlineCode}>delegate_law</code> alongside Precision, Recall, F1, Balanced Accuracy, and MCC.</td>
                            </tr>
                            <tr>
                              <td className="px-4 py-2.5 font-medium text-foreground whitespace-nowrap">Exact % &amp; ±1 %</td>
                              <td className="px-4 py-2.5">Share of statutes predicted at the exact rank, and share within one rank step of the benchmark label.</td>
                            </tr>
                            <tr>
                              <td className="px-4 py-2.5 font-medium text-foreground whitespace-nowrap">MAE</td>
                              <td className="px-4 py-2.5">Mean absolute error (<code className={inlineCode}>|pred − expected|</code>) in rank units. Lower is better.</td>
                            </tr>
                            <tr>
                              <td className="px-4 py-2.5 font-medium text-foreground whitespace-nowrap">QWK</td>
                              <td className="px-4 py-2.5">Quadratic Weighted Kappa for ordinal 0–4 agreement—penalizes larger rank misses much more than off-by-one misses.</td>
                            </tr>
                            <tr>
                              <td className="px-4 py-2.5 font-medium text-foreground whitespace-nowrap">Unweighted κ</td>
                              <td className="px-4 py-2.5">Nominal Cohen&apos;s Kappa measuring exact chance-corrected agreement without partial credit for nearby ranks.</td>
                            </tr>
                            <tr>
                              <td className="px-4 py-2.5 font-medium text-foreground whitespace-nowrap">Spearman ρ</td>
                              <td className="px-4 py-2.5">Rank-order correlation testing whether the model sorts laws from lowest to highest discretion in the same order as humans.</td>
                            </tr>
                          </tbody>
                        </table>
                      </div>

                      <Callout variant="info" title="Inspecting node-level DAG traces">
                        Click any row or mismatch entry to open its execution trace. You can read every intermediate prompt output, statutory quote, condition branch taken, and the exact model/version that produced the score.
                      </Callout>
                    </div>
                  </section>
                )}

                {/* 7. DOWNLOADING & EXPORTING */}
                {showSection("exports") && (
                  <section id="exports" className="group scroll-mt-20 space-y-5">
                    <SectionHeading
                      id="exports"
                      icon={Download}
                      title="Downloading & Exporting Results"
                      subtitle="Take clean tables, replication records, workflow blueprints, and citations out of the app."
                    />

                    <div className="overflow-x-auto rounded-lg border border-border">
                      <table className="w-full border-collapse text-left text-sm">
                        <thead className="border-b border-border bg-muted/50 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                          <tr>
                            <th className="px-4 py-2.5">Export</th>
                            <th className="px-4 py-2.5">Where to find it</th>
                            <th className="px-4 py-2.5">Contents</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border text-muted-foreground">
                          <tr>
                            <td className="px-4 py-3 font-medium text-foreground whitespace-nowrap">Results CSV</td>
                            <td className="px-4 py-3 text-xs">Campaign / Evaluation → Export CSV</td>
                            <td className="px-4 py-3">UTF-8 spreadsheet with filenames, statuses, and coded column or multi-model comparison values. Safe for <code className={inlineCode}>#</code> characters.</td>
                          </tr>
                          <tr>
                            <td className="px-4 py-3 font-medium text-foreground whitespace-nowrap">Replication Bundle (JSON)</td>
                            <td className="px-4 py-3 text-xs">Campaign / Evaluation header</td>
                            <td className="px-4 py-3">Structured JSON bundling campaign metadata, pinned workflow snapshot, model configs, token limits, and per-document traces.</td>
                          </tr>
                          <tr>
                            <td className="px-4 py-3 font-medium text-foreground whitespace-nowrap">Mismatches CSV</td>
                            <td className="px-4 py-3 text-xs">Benchmark panel → Mismatches CSV</td>
                            <td className="px-4 py-3">Every statute where predicted and expected labels disagree, ideal for manual error review.</td>
                          </tr>
                          <tr>
                            <td className="px-4 py-3 font-medium text-foreground whitespace-nowrap">Benchmark Report JSON</td>
                            <td className="px-4 py-3 text-xs">Benchmark panel → Report JSON</td>
                            <td className="px-4 py-3">Computed summary statistics (QWK, κ, ρ, MAE, confusion matrix, delegation metrics, splits) as machine-readable JSON.</td>
                          </tr>
                          <tr>
                            <td className="px-4 py-3 font-medium text-foreground whitespace-nowrap">Workflow Template JSON</td>
                            <td className="px-4 py-3 text-xs">Workflows → Export</td>
                            <td className="px-4 py-3">Portable <code className={inlineCode}>.workflow.json</code> / <code className={inlineCode}>.workflow-template.json</code> graph for sharing or archiving alongside papers.</td>
                          </tr>
                        </tbody>
                      </table>
                    </div>

                    <div className="space-y-3 pt-1">
                      <h3 className="text-base font-semibold text-foreground">Citations &amp; attribution</h3>
                      <p className="text-sm leading-relaxed text-muted-foreground">
                        Two DOI-backed citations are provided below: <strong>1.</strong> the published 1999 foundational theory book by Epstein &amp; O&apos;Halloran, and <strong>2.</strong> the archived 2026 software platform (
                        <a
                          href="https://doi.org/10.5281/zenodo.25546340"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-medium text-primary hover:underline"
                        >
                          Zenodo DOI
                        </a>{" "}
                        ·{" "}
                        <a
                          href="https://github.com/hj2713/Law-Delegation"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-medium text-primary hover:underline"
                        >
                          GitHub repository
                        </a>
                        ). Open <strong>Cite Us</strong> inside the workspace header for APA 7th, Chicago, and downloadable <code className={inlineCode}>.bib</code> files.
                      </p>
                      <CodeSnippet label="1. epstein_ohalloran_1999.bib (Published Book · DOI)" code={BIBTEX_BOOK} />
                      <CodeSnippet label="2. law_delegation_platform.bib (Archived Software · Zenodo DOI)" code={BIBTEX_PLATFORM} />
                    </div>
                  </section>
                )}

                {/* 8. MODIFYING PROMPTS, RULES & WORKFLOWS */}
                {showSection("workflows") && (
                  <section id="workflows" className="group scroll-mt-20 space-y-5">
                    <SectionHeading
                      id="workflows"
                      icon={GitBranch}
                      title="Modifying Prompts, Rules & Workflows"
                      subtitle="Published workflow versions are immutable so past benchmark scores remain reproducible."
                    />

                    {/* Lifecycle visual strip */}
                    <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-muted/30 p-3 text-xs font-medium text-foreground">
                      {[
                        "Duplicate",
                        "Edit",
                        "Save Draft",
                        "Validate",
                        "Publish (immutable vN)",
                        "Launch",
                      ].map((label, idx, arr) => (
                        <span key={label} className="inline-flex items-center gap-1.5">
                          <span className="rounded-md border border-border bg-card px-2.5 py-1">
                            {label}
                          </span>
                          {idx < arr.length - 1 && (
                            <ChevronRight aria-hidden="true" className="size-3.5 text-muted-foreground" />
                          )}
                        </span>
                      ))}
                    </div>

                    <ol className="space-y-3.5">
                      <NumberedStep number={1} title="Duplicate the workflow or template">
                        From <strong>Workflows</strong>, duplicate an existing published workflow so you get an editable draft without disturbing prior evaluations.
                      </NumberedStep>
                      <NumberedStep number={2} title="Edit nodes, prompts, and output columns">
                        Open the visual builder to adjust LLM system/user prompts, upstream input references, <code className={inlineCode}>condition</code> routing expressions, <code className={inlineCode}>set_value</code> short-circuits, validation checks, and output table columns.
                      </NumberedStep>
                      <NumberedStep number={3} title="Save draft and run validation">
                        Save your progress as a draft, then click <strong>Validate</strong> to check for cycles, broken variable references, syntax errors, and missing output mappings.
                      </NumberedStep>
                      <NumberedStep number={4} title="Publish an immutable version (vN)">
                        Freeze the validated graph as a numbered revision (for example, <code className={inlineCode}>v2</code>) with a short changelog note describing what changed.
                      </NumberedStep>
                      <NumberedStep number={5} title="Launch and export JSON">
                        Run a fresh evaluation against your new version to compare metrics cleanly against earlier runs, and export the workflow JSON to archive alongside your exported CSVs.
                      </NumberedStep>
                    </ol>

                    <Callout variant="tip" title="Calibration discipline">
                      Change one prompt or rule at a time so metric shifts are interpretable. Inspect mismatches on the 70% calibration split, then confirm your final revision on the 30% holdout split.
                    </Callout>
                  </section>
                )}

                {/* 9. ADMIN, TEAM & HANDOVER BASICS */}
                {showSection("admin") && (
                  <section id="admin" className="group scroll-mt-20 space-y-5">
                    <SectionHeading
                      id="admin"
                      icon={Users}
                      title="Admin, Team & Handover Basics"
                      subtitle="Collaborator permissions, shared keys, and transferring ownership of a deployment."
                    />

                    <div className="overflow-x-auto rounded-lg border border-border">
                      <table className="w-full border-collapse text-left text-sm">
                        <thead className="border-b border-border bg-muted/50 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                          <tr>
                            <th className="px-4 py-2.5">Area</th>
                            <th className="px-4 py-2.5">How it works</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border text-muted-foreground">
                          <tr>
                            <td className="px-4 py-3 font-medium text-foreground whitespace-nowrap">Inviting collaborators</td>
                            <td className="px-4 py-3">Admins can invite teammates by email from <strong>Settings</strong> or via <strong>Share workspace</strong> in Workflows. You can also link your account to a Google email for one-click SSO.</td>
                          </tr>
                          <tr>
                            <td className="px-4 py-3 font-medium text-foreground whitespace-nowrap"><code className={inlineCode}>can_add</code> / <code className={inlineCode}>can_delete</code></td>
                            <td className="px-4 py-3">Fine-grained permissions control who may upload/retry corpus documents (<code className={inlineCode}>can_add</code>) and who may delete documents or campaigns (<code className={inlineCode}>can_delete</code>). Admins hold both rights.</td>
                          </tr>
                          <tr>
                            <td className="px-4 py-3 font-medium text-foreground whitespace-nowrap">Workspace shared keys</td>
                            <td className="px-4 py-3">Admins can configure pooled OpenAI, OpenRouter, Gemini, or Anthropic keys scoped to a single workspace so lab members do not need personal billing accounts.</td>
                          </tr>
                          <tr>
                            <td className="px-4 py-3 font-medium text-foreground whitespace-nowrap">Ownership transfer</td>
                            <td className="px-4 py-3">For hosting or repository ownership transfers, ask your technical administrator to follow the deployment handover guide in the project repository.</td>
                          </tr>
                        </tbody>
                      </table>
                    </div>

                    <Callout variant="warning" title="Secret handling reminder">
                      Never share API keys over chat or email, and rotate provider keys in <strong>Settings</strong> when team members roll off a project.
                    </Callout>
                  </section>
                )}

                {/* 10. TROUBLESHOOTING & FAQ */}
                {showSection("faq") && (
                  <section id="faq" className="group scroll-mt-20 space-y-5">
                    <SectionHeading
                      id="faq"
                      icon={HelpCircle}
                      title="Troubleshooting & FAQ"
                      subtitle="Quick answers to the most common setup, billing, CSV, and evaluation questions."
                    />

                    <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
                      {FAQ_ITEMS.map((item) => (
                        <details key={item.q} className="group/faq">
                          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3.5 text-sm font-medium text-foreground transition-colors hover:bg-muted/40 [&::-webkit-details-marker]:hidden">
                            <span>{item.q}</span>
                            <ChevronDown
                              aria-hidden="true"
                              className="size-4 shrink-0 text-muted-foreground transition-transform group-open/faq:rotate-180"
                            />
                          </summary>
                          <div className="border-t border-border/60 bg-muted/20 px-4 py-3.5 text-sm leading-relaxed text-muted-foreground">
                            {item.a}
                          </div>
                        </details>
                      ))}
                    </div>
                  </section>
                )}
              </div>
            )}

            {/* Calm footer */}
            <footer className="mt-16 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-6 text-xs text-muted-foreground">
              <div className="flex items-center gap-2">
                <ShieldCheck aria-hidden="true" className="size-3.5" />
                <span>
                  Law Delegation Handbook · Researcher Guide
                </span>
              </div>
              <Link
                to="/settings"
                className="inline-flex items-center gap-1 font-medium text-foreground hover:text-primary"
              >
                <ArrowLeft aria-hidden="true" className="size-3" />
                Back to Settings
              </Link>
            </footer>
          </article>
        </div>
      </div>
    </div>
  );
}
