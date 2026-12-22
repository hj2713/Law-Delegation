import { useState, useEffect, useRef, useMemo } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { WorkspaceNavigation } from "@/components/workspace/WorkspaceNavigation";
import { useAuthContext } from "@/context/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardTitle, CardDescription, CardHeader, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "sonner";
import { API_BASE_URL } from "@/constants";
import { 
  Trash2, Plus, Sparkles,
  AlertTriangle, Upload, RefreshCw,
  DollarSign, BarChart2, ShieldAlert,
  Loader2, Layers, GitBranch, X, Search, SlidersHorizontal, Check, Eye, EyeOff,
  Maximize2, Minimize2, FileText, ArrowRight, FileJson, ChevronDown, ChevronUp
} from "lucide-react";
import { ConfirmationDialog } from "@/components/ui/confirmation-dialog";
import { WorkflowTraceGraph } from "@/features/workflows/WorkflowTraceGraph";
import { workflowApi } from "@/lib/workflowApi";
import { useAvailableModels } from "@/hooks/useAvailableModels";
import type { WorkflowDefinition } from "@/types/workflow";
import workflowStepsSvg from "@/assets/workflow-steps.svg";
import { downloadCsv, downloadJson, sanitizeFilename } from "@/utils/download";
import {
  ModelCostOverviewChart,
  ModelRankDistributionPanel,
  type ModelCostItem,
  type ModelRankSeries,
} from "@/components/analytics/BenchmarkCharts";

interface Campaign {
  id: string;
  name: string;
  description: string;
  prompt: string;
  schema: any[];
  model: string;
  dashboard_type: string;
  token_limit: number;
  created_at: string;
  workflow_id?: string | null;
}

interface CampaignDocument {
  document_id: string;
  filename: string;
  file_size: number;
  status: string;
  coded_values: any; // Can be nested: model -> fields
  error_message?: string;
  error_type?: string;
  current_step?: number;
  total_steps?: number;
  workflow_trace?: any[];
  workflow_context?: Record<string, any>;
}

interface WorkspaceDocument {
  id: string;
  filename: string;
  metadata?: {
    tags?: string[];
  };
}

interface ModelStats {
  model: string;
  cost: number;
  input_tokens: number;
  output_tokens: number;
  calls: number;
}

interface ModelRunRecord {
  values?: Record<string, any>;
  status?: string;
  cost?: number;
  input_tokens?: number;
  output_tokens?: number;
  trace?: any[];
  context?: Record<string, any>;
  error_message?: string | null;
  error_type?: string | null;
  timing?: ModelRunTiming;
}

interface CampaignStatusSummary {
  total: number;
  pending: number;
  processing: number;
  completed: number;
  failed: number;
}

interface ModelRunTiming {
  queued_at?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
  queue_wait_ms?: number | null;
  total_run_ms?: number | null;
  source_text_load_ms?: number | null;
  workflow_execute_ms?: number | null;
  persist_result_ms?: number | null;
}

interface BenchmarkRow {
  Filename: string;
  "DelegationLaw (Y/N)"?: string;
  RG_Discretion_Rank?: string;
  [key: string]: any;
}

interface ParsedBenchmarkFile {
  headers: string[];
  rows: BenchmarkRow[];
}

interface WorkflowStrategy {
  id: string;
  label: string;
  rankKey: string;
  prefix: string;
}

interface BenchmarkTargetOption {
  key: string;
  label: string;
  type: string;
}

interface BenchmarkColumnMapping {
  csvHeader: string;
  targetKeys: string[];
}

interface BenchmarkTargetMetric {
  key: string;
  label: string;
  csvHeader: string;
  total: number;
  matches: number;
  percent: number;
  meanAbsoluteError: number | null;
}

interface BenchmarkStrategyMetrics {
  strategyId: string;
  total: number;
  matches: number;
  percent: number;
  targets: BenchmarkTargetMetric[];
}

interface BenchmarkModelMetrics {
  strategyOrder: string[];
  strategies: Record<string, BenchmarkStrategyMetrics>;
}

interface BenchmarkCoverage {
  matchedDocuments: number;
  unmatchedDocuments: number;
}

interface BenchmarkTargetMatch {
  benchmarkValue: string;
  mismatch: boolean;
  mapping?: BenchmarkColumnMapping;
}

const IDENTIFIER_HEADER_CANDIDATES = ["filename", "document", "documentname", "plnum", "publiclaw"];

function normalizeKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function normalizeLabel(value: string): string {
  return value
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function formatDuration(durationMs?: number | null): string {
  if (durationMs === undefined || durationMs === null) return "—";
  if (durationMs < 1000) return `${durationMs} ms`;
  return `${(durationMs / 1000).toFixed(durationMs >= 10000 ? 0 : 1)} s`;
}

function parseDelimitedLine(line: string, delimiter: string): string[] {
  const values: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === "\"") {
      if (inQuotes && line[index + 1] === "\"") {
        current += "\"";
        index += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (char === delimiter && !inQuotes) {
      values.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }

  values.push(current.trim());
  return values.map((item) => item.replace(/^["']|["']$/g, ""));
}

function parseBenchmarkFile(text: string): ParsedBenchmarkFile {
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) return { headers: [], rows: [] };

  const delimiter = lines[0].includes("\t") ? "\t" : ",";
  const headers = parseDelimitedLine(lines[0], delimiter);
  const rows = lines.slice(1).map((line) => {
    const rowValues = parseDelimitedLine(line, delimiter);
    const row: Record<string, string> = {};
    headers.forEach((header, index) => {
      row[header] = rowValues[index] || "";
    });
    return row as BenchmarkRow;
  });

  return { headers, rows };
}

function getBenchmarkIdentifierCandidates(headers: string[]): string[] {
  return headers.filter((header) => IDENTIFIER_HEADER_CANDIDATES.includes(normalizeKey(header)));
}

function getBenchmarkIdentifierHeader(headers: string[]): string | null {
  return getBenchmarkIdentifierCandidates(headers)[0] || null;
}

function normalizeValueForType(value: unknown, type?: string): string {
  if (value === undefined || value === null) return "";
  const normalized = String(value).trim();
  if (!normalized) return "";

  if (type === "boolean") {
    const lowered = normalized.toLowerCase();
    if (["true", "yes", "y", "1", "t", "-1"].includes(lowered)) return "true";
    if (["false", "no", "n", "0", "f"].includes(lowered)) return "false";
  }

  if (type === "number" || type === "integer" || type === "decimal") {
    const numeric = Number(normalized);
    if (Number.isFinite(numeric)) return String(numeric);
  }

  return normalized.toLowerCase();
}

function numericValue(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  const numeric = Number(String(value).trim());
  return Number.isFinite(numeric) ? numeric : null;
}

const MODEL_USAGE_ALIASES: Record<string, string[]> = {
  "deepseek-chat": ["deepseek-v4-flash"],
};

function normalizeModelKey(model: string): string {
  return model.toLowerCase().split("/").pop() || "";
}

function matchUsageStat(model: string, stats: ModelStats[]): ModelStats | undefined {
  const targetModel = normalizeModelKey(model);
  const aliases = MODEL_USAGE_ALIASES[targetModel] || [];
  return stats.find((entry) => {
    const dbModel = normalizeModelKey(entry.model);
    return dbModel === targetModel || aliases.includes(dbModel);
  });
}

function statusLabel(status: string): string {
  if (status === "pending") return "queued";
  if (status === "processing") return "processing";
  return status;
}

export function ModelEvaluationPage() {
  const { session, activeWorkspace } = useAuthContext();
  const navigate = useNavigate();
  const { id } = useParams<{ id?: string }>();
  
  // List State
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  
  // Detail State
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [documents, setDocuments] = useState<CampaignDocument[]>([]);
  const [usageStats, setUsageStats] = useState<ModelStats[]>([]);
  const [isPolling, setIsPolling] = useState(false);
  const statusSummaryRef = useRef<CampaignStatusSummary | null>(null);
  const lastFullDocumentPollRef = useRef(0);
  const lastUsagePollRef = useRef(0);
  const [retryingModel, setRetryingModel] = useState<string | null>(null);
  const [retryingAllFailed, setRetryingAllFailed] = useState(false);
  const [retryingDocumentKey, setRetryingDocumentKey] = useState<string | null>(null);
  const [raisingLimit, setRaisingLimit] = useState(false);
  const [selectedCellView, setSelectedCellView] = useState<any | null>(null);
  const [selectedFileWorkflow, setSelectedFileWorkflow] = useState<{
    doc: CampaignDocument;
    selectedModel: string;
  } | null>(null);
  const [isGraphEnlarged, setIsGraphEnlarged] = useState(false);
  const [linkedWorkflowDefinition, setLinkedWorkflowDefinition] = useState<WorkflowDefinition | null>(null);
  const [showLinkDocumentsDialog, setShowLinkDocumentsDialog] = useState(false);
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  const [columnWidths, setColumnWidths] = useState<Record<string, number>>({
    filename: 260,
  });
  const [hiddenColumns, setHiddenColumns] = useState<Record<string, boolean>>({});
  const [showColumnPicker, setShowColumnPicker] = useState(false);
  const [columnPickerQuery, setColumnPickerQuery] = useState("");
  const [hiddenModelColumns, setHiddenModelColumns] = useState<Record<string, boolean>>({});
  const [showModelPicker, setShowModelPicker] = useState(false);
  const [modelPickerQuery, setModelPickerQuery] = useState("");

  // Table Pagination State
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState<number | "all">(25);

  // Collapsible Analytics Panel State
  const [showAnalyticsPanel, setShowAnalyticsPanel] = useState(true);
  const [selectedAnalyticsRankColumn, setSelectedAnalyticsRankColumn] = useState<string>("");

  const startResize = (e: React.MouseEvent, columnId: string) => {
    e.preventDefault();
    const startX = e.pageX;
    const startWidth = columnWidths[columnId] || (columnId === "filename" ? 260 : 180);

    const handleMouseMove = (moveEvent: MouseEvent) => {
      const newWidth = Math.max(80, startWidth + (moveEvent.pageX - startX));
      setColumnWidths((prev) => ({
        ...prev,
        [columnId]: newWidth,
      }));
    };

    const handleMouseUp = () => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
    };

    document.addEventListener("mousemove", handleMouseMove);
    document.addEventListener("mouseup", handleMouseUp);
  };


  const markModelRetryQueued = (documentIds: string[], modelName?: string) => {
    const targetIds = new Set(documentIds);
    setDocuments((prev) =>
      prev.map((doc) => {
        if (!targetIds.has(doc.document_id)) return doc;
        const nextCodedValues = { ...(doc.coded_values || {}) };
        if (modelName) {
          const currentRun = nextCodedValues[modelName];
          if (currentRun && typeof currentRun === "object") {
            nextCodedValues[modelName] = {
              ...currentRun,
              status: "pending",
              error_message: undefined,
              error_type: undefined,
            };
          }
        }
        return {
          ...doc,
          status: "pending",
          error_message: undefined,
          error_type: undefined,
          coded_values: nextCodedValues,
        };
      })
    );
  };

  const [globalDocs, setGlobalDocs] = useState<WorkspaceDocument[]>([]);
  const [selectedGlobalDocIds, setSelectedGlobalDocIds] = useState<string[]>([]);
  const [linkSearchQuery, setLinkSearchQuery] = useState("");
  const [linkingDocs, setLinkingDocs] = useState(false);
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Create Campaign State
  const { availableModels, hasSavedKeys } = useAvailableModels();
  const selectableModels = availableModels.map((m) => m.value);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [createWorkflowId, setCreateWorkflowId] = useState("");
  const [selectedModels, setSelectedModels] = useState<string[]>([]);

  useEffect(() => {
    if (selectableModels.length > 0 && selectedModels.length === 0) {
      setSelectedModels([selectableModels[0]]);
    }
  }, [selectableModels]);
  const [creating, setCreating] = useState(false);
  const [deleteCampaignId, setDeleteCampaignId] = useState<string | null>(null);
  const [searchModelQuery, setSearchModelQuery] = useState("");
  const [showModelDropdown, setShowModelDropdown] = useState(false);
  const [showAddModelDialog, setShowAddModelDialog] = useState(false);
  const [newModelToAdd, setNewModelToAdd] = useState("");
  const [addingModel, setAddingModel] = useState(false);
  const [workflows, setWorkflows] = useState<any[]>([]);
  const [selectedWorkflowId, setSelectedWorkflowId] = useState("");
  const [showLinkWorkflowDialog, setShowLinkWorkflowDialog] = useState(false);
  const [linkingWorkflow, setLinkingWorkflow] = useState(false);

  // Benchmark State
  const [parsedBenchmark, setParsedBenchmark] = useState<ParsedBenchmarkFile | null>(null);
  const [benchmarkAccuracy, setBenchmarkAccuracy] = useState<Record<string, BenchmarkModelMetrics> | null>(null);
  const [benchmarkCoverage, setBenchmarkCoverage] = useState<BenchmarkCoverage | null>(null);
  const [benchmarkIdentifierHeader, setBenchmarkIdentifierHeader] = useState<string | null>(null);
  const [benchmarkMappings, setBenchmarkMappings] = useState<BenchmarkColumnMapping[]>([]);
  const [pendingBenchmark, setPendingBenchmark] = useState<ParsedBenchmarkFile | null>(null);
  const [showBenchmarkMappingDialog, setShowBenchmarkMappingDialog] = useState(false);
  const [selectedBenchmarkStrategyByModel, setSelectedBenchmarkStrategyByModel] = useState<Record<string, string>>({});
  const benchmarkInputRef = useRef<HTMLInputElement>(null);

  const campaignModels = campaign?.model ? campaign.model.split(",").map((m) => m.trim()).filter(Boolean) : [];
  const visibleCampaignModels = campaignModels.filter((model) => !hiddenModelColumns[model]);
  const schemaColumns = (campaign?.schema ?? []).filter((col) => col?.name);
  const visibleSchemaColumns = schemaColumns.filter((col) => !hiddenColumns[col.name]);
  const benchmarkTargetOptions: BenchmarkTargetOption[] = schemaColumns.map((col) => ({
    key: col.name,
    label: normalizeLabel(col.name),
    type: col.type || "string",
  }));
  const basename = (filename: string) => filename.split("/").pop() || filename;
  const getDocTokens = (doc: CampaignDocument) => {
    let totalInput = 0;
    let totalOutput = 0;
    let totalCost = 0;
    for (const model of campaignModels) {
      const run = getModelRun(doc, model);
      totalInput += run.input_tokens || 0;
      totalOutput += run.output_tokens || 0;
      totalCost += run.cost || 0;
    }
    return {
      totalInput,
      totalOutput,
      totalTokens: totalInput + totalOutput,
      totalCost,
    };
  };
  const visibleColumnCount = visibleSchemaColumns.length;
  const filteredSchemaColumns = schemaColumns.filter((col) => {
    const query = columnPickerQuery.trim().toLowerCase();
    if (!query) return true;
    return `${col.name} ${normalizeLabel(col.name)} ${col.type || ""}`.toLowerCase().includes(query);
  });

  const toggleColumnVisibility = (columnName: string) => {
    setHiddenColumns((current) => {
      const next = {
        ...current,
        [columnName]: !current[columnName],
      };
      if (id) {
        try { localStorage.setItem(`campaign_${id}_hidden_cols`, JSON.stringify(next)); } catch {}
      }
      return next;
    });
  };

  const showAllColumns = () => {
    setHiddenColumns({});
    if (id) {
      try { localStorage.setItem(`campaign_${id}_hidden_cols`, JSON.stringify({})); } catch {}
    }
  };

  const hideAllColumns = () => {
    const next = schemaColumns.reduce<Record<string, boolean>>((acc, column) => {
      acc[column.name] = true;
      return acc;
    }, {});
    setHiddenColumns(next);
    if (id) {
      try { localStorage.setItem(`campaign_${id}_hidden_cols`, JSON.stringify(next)); } catch {}
    }
  };

  const showKeyColumnsOnly = () => {
    const next: Record<string, boolean> = {};
    schemaColumns.forEach((col, idx) => {
      if (idx >= 8) {
        next[col.name] = true;
      }
    });
    setHiddenColumns(next);
    if (id) {
      try { localStorage.setItem(`campaign_${id}_hidden_cols`, JSON.stringify(next)); } catch {}
    }
  };

  const toggleModelVisibility = (modelName: string) => {
    setHiddenModelColumns((current) => ({
      ...current,
      [modelName]: !current[modelName],
    }));
  };

  const showAllModelColumns = () => setHiddenModelColumns({});
  const hideAllModelColumns = () => setHiddenModelColumns(
    campaignModels.reduce<Record<string, boolean>>((acc, model) => {
      acc[model] = true;
      return acc;
    }, {})
  );

  const filteredCampaignModels = campaignModels.filter((model) => {
    const query = modelPickerQuery.trim().toLowerCase();
    if (!query) return true;
    return model.toLowerCase().includes(query);
  });

  const workflowStrategies = (() => {
    const outputEntries = Array.isArray(linkedWorkflowDefinition?.outputs) ? linkedWorkflowDefinition.outputs : [];
    const groupedOutputs = outputEntries
      .map((item) => ({
        key: String(item.key || ""),
        group: String(item.group || ""),
      }))
      .filter((item) => item.key);

    const groupedStrategies = groupedOutputs
      .filter((item) => /discretion.*rank/i.test(item.key) && item.group && !["delegation", "inventory"].includes(item.group.toLowerCase()))
      .map((item) => {
        const rankKey = item.key;
        const prefix = rankKey.includes("_discretion_rank") ? `${rankKey.split("_discretion_rank")[0]}_` : `${rankKey.split("_rank")[0]}_`;
        return {
          id: normalizeKey(item.group),
          label: item.group,
          rankKey,
          prefix,
        } satisfies WorkflowStrategy;
      });

    if (groupedStrategies.length > 0) return groupedStrategies;

    const fallbackRankColumns = schemaColumns
      .map((col) => col.name)
      .filter((name) => /discretion.*rank/i.test(name) && name !== "discretion_rank")
      .map((rankKey) => ({
        id: normalizeKey(rankKey),
        label: normalizeLabel(rankKey.replace(/_discretion_rank$/i, "")),
        rankKey,
        prefix: rankKey.includes("_discretion_rank") ? `${rankKey.split("_discretion_rank")[0]}_` : `${rankKey}_`,
      }));

    return fallbackRankColumns;
  })();
  const supportsWorkflowBenchmark = Boolean(campaign?.workflow_id) && workflowStrategies.length > 0 && benchmarkTargetOptions.length > 0;

  const getModelRun = (doc: CampaignDocument, model: string): ModelRunRecord => {
    const run = doc.coded_values?.[model];
    return run && typeof run === "object" ? run : {};
  };

  const getModelRunStatus = (doc: CampaignDocument, model: string): string => {
    const run = getModelRun(doc, model);
    if ((doc.status === "failed") && (run.status === "pending" || run.status === "processing")) {
      return "failed";
    }
    if (typeof run.status === "string" && run.status.trim()) return run.status;
    if (doc.status === "processing" || doc.status === "pending") {
      const hasAnyCompleted = Object.values(doc.coded_values || {}).some(
        (r: any) => r && typeof r === "object" && r.status === "completed"
      );
      if (!hasAnyCompleted) {
        return doc.status;
      }
    }
    return "missing";
  };

  const columnStatsMap = useMemo(() => {
    const map: Record<string, Record<string, { completed: number; running: number; failed: number; total: number }>> = {};
    const totalDocs = documents.length;

    for (const model of campaignModels) {
      map[model] = {};
      for (const col of schemaColumns) {
        map[model][col.name] = { completed: 0, running: 0, failed: 0, total: totalDocs };
      }
    }

    for (const doc of documents) {
      for (const model of campaignModels) {
        const run = doc.coded_values?.[model] || {};
        const status = getModelRunStatus(doc, model);
        const vals = run.values || {};
        const modelMap = map[model];
        if (!modelMap) continue;

        for (const col of schemaColumns) {
          const stats = modelMap[col.name];
          if (!stats) continue;
          const val = vals[col.name];
          const hasVal = val !== undefined && val !== null && val !== "";
          if (status === "completed" && hasVal) {
            stats.completed++;
          } else if (status === "processing" || status === "pending") {
            stats.running++;
          } else {
            stats.failed++;
          }
        }
      }
    }
    return map;
  }, [documents, campaignModels, schemaColumns]);

  const getModelStatsForField = (model: string, colName: string) => {
    return columnStatsMap[model]?.[colName] || { completed: 0, running: 0, failed: 0, total: documents.length };
  };

  const totalDocuments = documents.length;
  const totalPages = pageSize === "all" ? 1 : Math.max(1, Math.ceil(totalDocuments / (typeof pageSize === "number" ? pageSize : 25)));
  const displayedDocuments = useMemo(() => {
    if (pageSize === "all") return documents;
    const size = typeof pageSize === "number" ? pageSize : 25;
    const start = (currentPage - 1) * size;
    return documents.slice(start, start + size);
  }, [documents, currentPage, pageSize]);

  const isSharedBenchmarkTarget = (targetKey: string): boolean =>
    !workflowStrategies.some((strategy) => targetKey === strategy.rankKey || targetKey.startsWith(strategy.prefix));

  const getStrategyTargets = (strategy: WorkflowStrategy): BenchmarkTargetOption[] =>
    benchmarkTargetOptions.filter((target) => isSharedBenchmarkTarget(target.key) || target.key === strategy.rankKey || target.key.startsWith(strategy.prefix));

  const createDefaultBenchmarkMappings = (headers: string[], identifierHeader: string | null): BenchmarkColumnMapping[] => {
    const rankTargets = workflowStrategies.map((strategy) => strategy.rankKey);
    const normalizedHeaderTargets = new Map<string, string[]>();

    headers.forEach((header) => {
      const normalized = normalizeKey(header);
      if (normalized.includes("delegationlaw") || normalized === "delegatelaw" || normalized === "delegatelawyn") {
        normalizedHeaderTargets.set(header, benchmarkTargetOptions.filter((target) => target.key === "delegate_law").map((target) => target.key));
        return;
      }
      if (normalized.includes("discretionrank") || normalized === "rgdiscretionrank") {
        normalizedHeaderTargets.set(header, rankTargets);
      }
    });

    return headers
      .filter((header) => header !== identifierHeader)
      .map((header) => ({
        csvHeader: header,
        targetKeys: normalizedHeaderTargets.get(header) || [],
      }));
  };

  const getBenchmarkRowForDocument = (doc: CampaignDocument): BenchmarkRow | null => {
    if (!parsedBenchmark || !benchmarkIdentifierHeader) return null;
    const identifierIsFilenameLike = ["filename", "document", "documentname"].includes(normalizeKey(benchmarkIdentifierHeader));
    const documentBase = basename(doc.filename).trim().toLowerCase();
    const documentIdentifier = normalizeKey(documentBase);

    return (
      parsedBenchmark.rows.find((row) => {
        const rawIdentifier = String(row[benchmarkIdentifierHeader] || "").trim();
        if (!rawIdentifier) return false;
        if (identifierIsFilenameLike) {
          return basename(rawIdentifier).trim().toLowerCase() === documentBase;
        }
        return normalizeKey(rawIdentifier) === documentIdentifier || documentBase.includes(rawIdentifier.toLowerCase());
      }) || null
    );
  };

  const getBenchmarkTargetMatch = (doc: CampaignDocument, model: string, targetKey: string): BenchmarkTargetMatch | null => {
    const benchmarkRow = getBenchmarkRowForDocument(doc);
    if (!benchmarkRow) return null;
    const mapping = benchmarkMappings.find((entry) => entry.targetKeys.includes(targetKey));
    if (!mapping) return null;

    const target = benchmarkTargetOptions.find((item) => item.key === targetKey);
    const benchmarkValue = benchmarkRow[mapping.csvHeader];
    if (benchmarkValue === undefined || benchmarkValue === null || benchmarkValue === "") return null;

    const modelRun = getModelRun(doc, model);
    if (modelRun.status !== "completed") return null;
    const modelValue = modelRun.values?.[targetKey];
    const mismatch = normalizeValueForType(benchmarkValue, target?.type) !== normalizeValueForType(modelValue, target?.type);

    return {
      benchmarkValue: String(benchmarkValue),
      mismatch,
      mapping,
    };
  };

  const isLongformColumn = (columnName: string): boolean => /rationale|reasoning|evidence/i.test(columnName);

  // Fetch all model comparison dashboards
  const fetchCampaigns = async () => {
    if (!session?.access_token || !activeWorkspace?.id) return;
    setLoadingList(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/dashboards?workspace_id=${encodeURIComponent(activeWorkspace.id)}`, {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      if (!res.ok) throw new Error("Failed to fetch campaigns");
      const data: Campaign[] = await res.json();
      // Filter only comparison dashboards
      setCampaigns(data.filter(d => d.dashboard_type === "model_comparison"));
    } catch (err) {
      console.error(err);
      toast.error("Failed to load evaluation dashboards");
    } finally {
      setLoadingList(false);
    }
  };

  // Fetch all workflows in the workspace
  const fetchWorkflows = async () => {
    if (!session?.access_token || !activeWorkspace?.id) return;
    try {
      const res = await fetch(`${API_BASE_URL}/api/workflows?workspace_id=${encodeURIComponent(activeWorkspace.id)}`, {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      if (res.ok) {
        const data = await res.json();
        setWorkflows(data);
      }
    } catch (err) {
      console.error(err);
    }
  };

  const fetchGlobalDocs = async () => {
    if (!session?.access_token || !activeWorkspace?.id) return;
    const res = await fetch(`${API_BASE_URL}/api/documents?workspace_id=${encodeURIComponent(activeWorkspace.id)}&lightweight=true`, {
      headers: { Authorization: `Bearer ${session.access_token}` },
    });
    if (!res.ok) throw new Error("Failed to load workspace documents");
    const data: WorkspaceDocument[] = await res.json();
    setGlobalDocs(data);
  };

  // Fetch specific dashboard details
  const fetchCampaignDetails = async (campaignId: string) => {
    if (!session?.access_token) return;
    try {
      // 1. Fetch dashboard meta
      const resDash = await fetch(`${API_BASE_URL}/api/dashboards/${campaignId}`, {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      if (!resDash.ok) throw new Error("Failed to load dashboard details");
      const campaignData: Campaign = await resDash.json();
      setCampaign(campaignData);

      // Initialize visible columns smartly to keep UI responsive
      try {
        const savedCols = localStorage.getItem(`campaign_${campaignId}_hidden_cols`);
        if (savedCols) {
          setHiddenColumns(JSON.parse(savedCols));
        } else if (Array.isArray(campaignData.schema) && campaignData.schema.length > 8) {
          const initialHidden: Record<string, boolean> = {};
          campaignData.schema.forEach((col, idx) => {
            if (col?.name && idx >= 8) {
              initialHidden[col.name] = true;
            }
          });
          setHiddenColumns(initialHidden);
        } else {
          setHiddenColumns({});
        }
      } catch (e) {
        console.error("Failed to restore column visibility", e);
      }
      setCurrentPage(1);
      if (campaignData.workflow_id && activeWorkspace?.id) {
        try {
          const workflow = await workflowApi.get(campaignData.workflow_id, session.access_token, activeWorkspace.id);
          setLinkedWorkflowDefinition(workflow.definition);
        } catch (workflowErr) {
          console.error(workflowErr);
          setLinkedWorkflowDefinition(null);
        }
      } else {
        setLinkedWorkflowDefinition(null);
      }

      // 2. Fetch documents
      const resDocs = await fetch(`${API_BASE_URL}/api/dashboards/${campaignId}/documents`, {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      if (!resDocs.ok) throw new Error("Failed to load dashboard documents");
      const docsData: CampaignDocument[] = await resDocs.json();
      setDocuments(docsData);
      lastFullDocumentPollRef.current = Date.now();
      statusSummaryRef.current = {
        total: docsData.length,
        pending: docsData.filter((d) => d.status === "pending").length,
        processing: docsData.filter((d) => d.status === "processing").length,
        completed: docsData.filter((d) => d.status === "completed").length,
        failed: docsData.filter((d) => d.status === "failed").length,
      };

      // 3. Fetch usage breakdown stats
      const resUsage = await fetch(`${API_BASE_URL}/api/usage/stats?timeframe=all&campaign_id=${campaignId}`, {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      if (resUsage.ok) {
        const usageData = await resUsage.json();
        setUsageStats(usageData.breakdown || []);
      }

      // Check if polling is needed
      const pendingOrProcessing = docsData.some(d => d.status === "pending" || d.status === "processing");
      setIsPolling(pendingOrProcessing);

    } catch (err) {
      console.error(err);
      toast.error("Failed to load dashboard details");
    }
  };

  useEffect(() => {
    if (id) {
      void fetchCampaignDetails(id);
    } else {
      void fetchCampaigns();
      void fetchWorkflows();
      setCampaign(null);
      setLinkedWorkflowDefinition(null);
      setDocuments([]);
      setUsageStats([]);
      setParsedBenchmark(null);
      setBenchmarkAccuracy(null);
      setBenchmarkCoverage(null);
      setBenchmarkIdentifierHeader(null);
      setBenchmarkMappings([]);
      setSelectedBenchmarkStrategyByModel({});
    }
  }, [id, session, activeWorkspace?.id]);

  useEffect(() => {
    if (!showLinkDocumentsDialog) {
      setSelectedGlobalDocIds([]);
      setLinkSearchQuery("");
      return;
    }
    void fetchGlobalDocs().catch((err) => {
      console.error(err);
      toast.error("Failed to load workspace files");
    });
  }, [showLinkDocumentsDialog, session?.access_token, activeWorkspace?.id]);

  // Polling hook
  useEffect(() => {
    if (!isPolling || !id || !session?.access_token) return;
    const interval = setInterval(async () => {
      try {
        const resStatus = await fetch(`${API_BASE_URL}/api/dashboards/${id}/documents/status-summary`, {
          headers: { Authorization: `Bearer ${session.access_token}` },
        });
        if (!resStatus.ok) return;

        const summary: CampaignStatusSummary = await resStatus.json();
        const previous = statusSummaryRef.current;
        statusSummaryRef.current = summary;

        const stillRunning = summary.pending > 0 || summary.processing > 0;
        const now = Date.now();
        const finishedCountChanged =
          !previous ||
          previous.completed !== summary.completed ||
          previous.failed !== summary.failed ||
          previous.total !== summary.total;

        // Only fetch documents if counts actually changed or execution just completed
        if (finishedCountChanged || !stillRunning) {
          const resDocs = await fetch(`${API_BASE_URL}/api/dashboards/${id}/documents`, {
            headers: { Authorization: `Bearer ${session.access_token}` },
          });
          if (resDocs.ok) {
            const docsData: CampaignDocument[] = await resDocs.json();
            setDocuments(docsData);
            lastFullDocumentPollRef.current = now;
          }
        }

        setIsPolling(stillRunning);
        
        if (finishedCountChanged || !stillRunning || now - lastUsagePollRef.current > 30000) {
          const resUsage = await fetch(`${API_BASE_URL}/api/usage/stats?timeframe=all&campaign_id=${id}`, {
            headers: { Authorization: `Bearer ${session.access_token}` },
          });
          if (resUsage.ok) {
            const usageData = await resUsage.json();
            setUsageStats(usageData.breakdown || []);
            lastUsagePollRef.current = now;
          }
        }
      } catch (err) {
        console.error("Polling sync error", err);
      }
    }, 8000);
    return () => clearInterval(interval);
  }, [isPolling, id, session]);

  // Lazily fetch trace details for selected file workflow if not already present
  useEffect(() => {
    if (!selectedFileWorkflow || !campaign?.id || !session?.access_token) return;
    const model = selectedFileWorkflow.selectedModel;
    const run = getModelRun(selectedFileWorkflow.doc, model);
    if ((run.trace && run.trace.length > 0) || (selectedFileWorkflow.doc.workflow_trace && selectedFileWorkflow.doc.workflow_trace.length > 0)) {
      return;
    }

    let cancelled = false;
    const fetchLazyFileTrace = async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/api/dashboards/${campaign.id}/documents/${selectedFileWorkflow.doc.document_id}/trace`, {
          headers: { Authorization: `Bearer ${session.access_token}` },
        });
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled && data.workflow_trace) {
          setDocuments((prev) =>
            prev.map((d) =>
              d.document_id === selectedFileWorkflow.doc.document_id
                ? { ...d, workflow_trace: data.workflow_trace, workflow_context: data.workflow_context || d.workflow_context }
                : d
            )
          );
          setSelectedFileWorkflow((prev) =>
            prev
              ? {
                  ...prev,
                  doc: {
                    ...prev.doc,
                    workflow_trace: data.workflow_trace,
                    workflow_context: data.workflow_context || prev.doc.workflow_context,
                  },
                }
              : null
          );
        }
      } catch (err) {
        console.error("Failed to load file trace lazily", err);
      }
    };
    void fetchLazyFileTrace();
    return () => {
      cancelled = true;
    };
  }, [selectedFileWorkflow?.doc?.document_id, selectedFileWorkflow?.selectedModel, campaign?.id, session?.access_token]);

  // Handle campaign creation. When a workflow is selected, dashboard columns come
  // directly from workflow outputs instead of prompt schema extraction.
  const handleCreateCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    const hasWorkflow = Boolean(createWorkflowId);
    const trimmedPrompt = prompt.trim();
    if (!name.trim()) {
      toast.error("Campaign name is required.");
      return;
    }
    if (!hasWorkflow && !trimmedPrompt) {
      toast.error("Add a workflow or enter a system prompt.");
      return;
    }
    if (selectedModels.length === 0) {
      toast.error("Select at least one LLM model.");
      return;
    }

    setCreating(true);
    toast.info(
      hasWorkflow
        ? "Creating workflow-first evaluation campaign and deriving dashboard columns from workflow outputs..."
        : "Analyzing rubric codebook and building variable schema...",
      { duration: 4000 },
    );

    try {
      const res = await fetch(`${API_BASE_URL}/api/dashboards?workspace_id=${encodeURIComponent(activeWorkspace?.id ?? "")}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session?.access_token}` },
        body: JSON.stringify({
          name: name.trim(),
          prompt: trimmedPrompt,
          model: selectedModels.join(","),
          dashboard_type: "model_comparison",
          token_limit: 2500000,
          workflow_id: createWorkflowId || undefined,
        }),
      });
      if (!res.ok) {
        const errData = await res.json();
        throw new Error(errData.detail || "Failed to create comparison campaign");
      }
      const newCampaign = await res.json();
      toast.success(
        hasWorkflow
          ? "Workflow-first evaluation campaign created. Add files on the evaluation page to run them through the linked workflow."
          : "Model evaluation campaign created. You can still link a workflow later if you want.",
      );
      setShowCreateModal(false);
      setName("");
      setPrompt("");
      setCreateWorkflowId("");
      setSelectedModels(["gemini-1.5-flash", "gpt-4o-mini"]);
      navigate(`/evaluation/${newCampaign.id}`);
    } catch (err: any) {
      toast.error(err.message || "Failed to create comparison campaign");
    } finally {
      setCreating(false);
    }
  };

  // Handle linking/unlinking a workflow to the current campaign
  const handleLinkWorkflow = async () => {
    if (!campaign || !session) return;
    setLinkingWorkflow(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/dashboards/${campaign.id}/link-workflow`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ workflow_id: selectedWorkflowId || null }),
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.detail || "Failed to link workflow");
      }
      const updated = await res.json();
      setCampaign(updated);
      setShowLinkWorkflowDialog(false);
      toast.success(selectedWorkflowId ? "Workflow linked! New file uploads will run through this workflow." : "Workflow unlinked.");
    } catch (err: any) {
      toast.error(err.message || "Failed to link workflow");
    } finally {
      setLinkingWorkflow(false);
    }
  };

  // Execute delete campaign
  const executeDeleteCampaign = async () => {
    if (!deleteCampaignId || !session?.access_token) return;
    try {
      const res = await fetch(`${API_BASE_URL}/api/dashboards/${deleteCampaignId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      if (!res.ok) throw new Error("Failed to delete campaign");
      toast.success("Campaign deleted");
      setCampaigns((prev) => prev.filter((c) => c.id !== deleteCampaignId));
    } catch (err: any) {
      toast.error(err.message || "Failed to delete campaign");
    } finally {
      setDeleteCampaignId(null);
    }
  };

  // Toggle model selection
  const handleModelToggle = (modelId: string) => {
    setSelectedModels(prev => 
      prev.includes(modelId) 
        ? prev.filter(id => id !== modelId) 
        : [...prev, modelId]
    );
  };

  const handleLinkDocuments = async () => {
    if (!campaign || !session?.access_token) return;
    if (!campaign.workflow_id) {
      toast.error("Link a workflow first. Model evaluation files run through the linked workflow on this page.");
      return;
    }
    if (selectedGlobalDocIds.length === 0) {
      toast.error("Select at least one workspace file.");
      return;
    }
    const docIds = [...selectedGlobalDocIds];
    setLinkingDocs(true);
    try {
      const linkRes = await fetch(`${API_BASE_URL}/api/dashboards/${campaign.id}/documents/link`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify(docIds),
      });
      if (!linkRes.ok) throw new Error("Failed to link documents");
      toast.success(`Queued ${docIds.length} file${docIds.length === 1 ? "" : "s"} for workflow evaluation on this dashboard.`);
      setShowLinkDocumentsDialog(false);
      setSelectedGlobalDocIds([]);
      setIsPolling(true);
      void fetchCampaignDetails(campaign.id);
    } catch (err: any) {
      toast.error(err.message || "Failed to link documents");
    } finally {
      setLinkingDocs(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!campaign || !session?.access_token || !files || files.length === 0) return;
    if (!campaign.workflow_id) {
      toast.error("Link a workflow first. Model evaluation files run through the linked workflow on this page.");
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }

    setUploadingFiles(true);
    let successCount = 0;
    try {
      for (const file of Array.from(files)) {
        const formData = new FormData();
        formData.append("file", file);
        formData.append("workspace_id", activeWorkspace?.id ?? "");

        const res = await fetch(`${API_BASE_URL}/api/dashboards/${campaign.id}/documents/upload`, {
          method: "POST",
          headers: { Authorization: `Bearer ${session.access_token}` },
          body: formData,
        });

        if (!res.ok) {
          const errText = await res.text();
          throw new Error(errText || `Failed to upload ${file.name}`);
        }
        successCount += 1;
      }

      toast.success(`Queued ${successCount} uploaded file${successCount === 1 ? "" : "s"} for workflow evaluation.`);
      setIsPolling(true);
      void fetchCampaignDetails(campaign.id);
    } catch (err: any) {
      toast.error(err.message || "Failed to upload files");
    } finally {
      setUploadingFiles(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  // Retry failed runs for a specific model
  const handleRetryModel = async (modelName: string) => {
    if (!campaign || !session?.access_token) return;
    setRetryingModel(modelName);
    try {
      const res = await fetch(`${API_BASE_URL}/api/dashboards/${campaign.id}/documents/retry?model=${encodeURIComponent(modelName)}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      if (!res.ok) throw new Error(`Failed to retry model ${modelName}`);
      const body = await res.json();
      const queuedCount = Number(body?.queued_count || 0);
      if (queuedCount <= 0) {
        toast.info(body?.message || `No failed document classifications to retry on ${modelName}`);
        return;
      }
      const targetDocIds = documents
        .filter((doc) => {
          const status = getModelRunStatus(doc, modelName);
          return status === "failed" || status === "suspended_limit";
        })
        .map((doc) => doc.document_id);
      markModelRetryQueued(targetDocIds, modelName);
      toast.success(body?.message || `Triggered retry for all failed document classifications on ${modelName}`);
      setIsPolling(true);
      void fetchCampaignDetails(campaign.id);
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setRetryingModel(null);
    }
  };

  const handleRetryDocument = async (documentId: string, modelName?: string) => {
    if (!campaign || !session?.access_token) return;
    const retryKey = `${documentId}:${modelName || "all"}`;
    setRetryingDocumentKey(retryKey);
    try {
      const url = new URL(`${API_BASE_URL}/api/dashboards/${campaign.id}/documents/retry`);
      if (modelName) {
        url.searchParams.set("model", modelName);
      }
      const res = await fetch(url.toString(), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify([documentId]),
      });
      if (!res.ok) {
        throw new Error(modelName ? `Failed to retry ${modelName} for this file` : "Failed to retry file");
      }
      const body = await res.json();
      const queuedCount = Number(body?.queued_count || 0);
      if (queuedCount <= 0) {
        toast.info(body?.message || (modelName ? `No failed run found for ${modelName} on this file.` : "No failed run found for this file."));
        return;
      }
      markModelRetryQueued([documentId], modelName);
      toast.success(body?.message || (modelName ? `Queued ${modelName} to retry on this file.` : "Queued file for retry."));
      setIsPolling(true);
      void fetchCampaignDetails(campaign.id);
    } catch (err: any) {
      toast.error(err.message || "Failed to retry file");
    } finally {
      setRetryingDocumentKey(null);
    }
  };

  const handleRetryAllFailed = async () => {
    if (!campaign || !session?.access_token) return;
    setRetryingAllFailed(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/dashboards/${campaign.id}/documents/retry`, {
        method: "POST",
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      if (!res.ok) {
        throw new Error("Failed to retry all failed runs");
      }
      toast.success("Queued all failed model runs for retry.");
      setIsPolling(true);
      void fetchCampaignDetails(campaign.id);
    } catch (err: any) {
      toast.error(err.message || "Failed to retry all failed runs");
    } finally {
      setRetryingAllFailed(false);
    }
  };

  const handleRecoverActiveRuns = async () => {
    if (!campaign || !session?.access_token) return;
    setRetryingAllFailed(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/dashboards/${campaign.id}/documents/retry?include_active=true`, {
        method: "POST",
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      if (!res.ok) {
        throw new Error("Failed to recover active runs");
      }
      const body = await res.json();
      const queuedCount = Number(body?.queued_count || 0);
      if (queuedCount <= 0) {
        toast.info(body?.message || "No active runs found to recover.");
        return;
      }
      toast.success(body?.message || "Queued active runs for recovery.");
      setIsPolling(true);
      void fetchCampaignDetails(campaign.id);
    } catch (err: any) {
      toast.error(err.message || "Failed to recover active runs");
    } finally {
      setRetryingAllFailed(false);
    }
  };

  // Raise token safety limit
  const handleRaiseLimit = async () => {
    if (!campaign || !session?.access_token) return;
    setRaisingLimit(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/dashboards/${campaign.id}/raise-token-limit`, {
        method: "POST",
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      if (!res.ok) throw new Error("Failed to raise token safety limit");
      const data = await res.json();
      toast.success(`Increased token safety limit. New Limit: ${(data.new_limit / 1000000).toFixed(1)}M tokens. Resuming execution!`);
      setIsPolling(true);
      void fetchCampaignDetails(campaign.id);
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setRaisingLimit(false);
    }
  };

  // Add a new model to campaign on-the-fly
  const handleAddModelToCampaign = async () => {
    if (!campaign || !newModelToAdd.trim() || !session?.access_token) return;
    setAddingModel(true);
    try {
      const response = await fetch(`${API_BASE_URL}/api/dashboards/${campaign.id}/add-model?model=${encodeURIComponent(newModelToAdd.trim())}`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${session.access_token}`,
        }
      });
      if (!response.ok) {
        throw new Error(await response.text() || "Failed to add model to campaign");
      }
      const data = await response.json();
      if (data?.warning) {
        toast.warning(data.message || data.warning);
      } else {
        toast.success(data.message || `Successfully added ${newModelToAdd.trim()} to evaluation.`);
      }
      setShowAddModelDialog(false);
      setNewModelToAdd("");
      if (Number(data?.queued_count || 0) > 0) {
        setIsPolling(true);
      }
      void fetchCampaignDetails(campaign.id);
    } catch (err: any) {
      console.error(err);
      toast.error(err.message || "Failed to add model");
    } finally {
      setAddingModel(false);
    }
  };
  // Delete/remove a model from campaign on-the-fly
  const handleDeleteModelFromCampaign = async (modelName: string) => {
    if (!campaign || !modelName || !session?.access_token) return;
    if (!window.confirm(`Are you sure you want to delete "${modelName}"? This will permanently remove its evaluation results from this dashboard.`)) {
      return;
    }
    try {
      const response = await fetch(`${API_BASE_URL}/api/dashboards/${campaign.id}/delete-model?model=${encodeURIComponent(modelName.trim())}`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${session.access_token}`,
        }
      });
      if (!response.ok) {
        throw new Error(await response.text() || "Failed to delete model from campaign");
      }
      const data = await response.json();
      toast.success(data.message || `Successfully removed ${modelName} from campaign.`);
      void fetchCampaignDetails(campaign.id);
    } catch (err: any) {
      console.error(err);
      toast.error(err.message || "Failed to remove model");
    }
  };

  const clearBenchmarkState = () => {
    setParsedBenchmark(null);
    setPendingBenchmark(null);
    setBenchmarkIdentifierHeader(null);
    setBenchmarkMappings([]);
    setBenchmarkAccuracy(null);
    setBenchmarkCoverage(null);
    setShowBenchmarkMappingDialog(false);
    setSelectedBenchmarkStrategyByModel({});
  };

  // Parse benchmark CSV and open the mapping flow
  const handleBenchmarkUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const text = event.target?.result as string;
      if (!text) return;
      const parsed = parseBenchmarkFile(text);
      if (parsed.headers.length === 0 || parsed.rows.length === 0) {
        toast.error("The benchmark file is empty or could not be parsed.");
        return;
      }

      const identifierHeader = getBenchmarkIdentifierHeader(parsed.headers);
      if (!identifierHeader) {
        toast.error("Could not detect a filename or document identifier column in the benchmark CSV.");
        return;
      }

      setPendingBenchmark(parsed);
      setBenchmarkIdentifierHeader(identifierHeader);
      setBenchmarkMappings(createDefaultBenchmarkMappings(parsed.headers, identifierHeader));
      setShowBenchmarkMappingDialog(true);
    };
    reader.readAsText(file);
    e.target.value = "";
  };

  const handleBenchmarkTargetToggle = (csvHeader: string, targetKey: string) => {
    setBenchmarkMappings((current) =>
      current.map((mapping) =>
        mapping.csvHeader !== csvHeader
          ? mapping
          : {
              ...mapping,
              targetKeys: mapping.targetKeys.includes(targetKey)
                ? mapping.targetKeys.filter((item) => item !== targetKey)
                : [...mapping.targetKeys, targetKey],
            },
      ),
    );
  };

  const applyBenchmarkMappings = () => {
    if (!pendingBenchmark || !benchmarkIdentifierHeader) {
      toast.error("Load a benchmark file first.");
      return;
    }
    const hasMappings = benchmarkMappings.some((mapping) => mapping.targetKeys.length > 0);
    if (!hasMappings) {
      toast.error("Map at least one CSV column to a dashboard column before running the benchmark.");
      return;
    }

    setParsedBenchmark(pendingBenchmark);
    setShowBenchmarkMappingDialog(false);
    toast.success(`Loaded ${pendingBenchmark.rows.length} benchmark rows with custom column mappings.`);
  };

  // Compute accuracy statistics per model and per workflow strategy dynamically
  useEffect(() => {
    if (!parsedBenchmark || documents.length === 0 || !campaign || workflowStrategies.length === 0) {
      setBenchmarkAccuracy(null);
      setBenchmarkCoverage(null);
      return;
    }

    const modelStats: Record<string, BenchmarkModelMetrics> = {};
    let matchedDocuments = 0;

    campaignModels.forEach((model) => {
      const strategyMetrics: Record<string, BenchmarkStrategyMetrics> = {};

      workflowStrategies.forEach((strategy) => {
        const relevantTargets = getStrategyTargets(strategy)
          .map((target) => ({
            target,
            mapping: benchmarkMappings.find((entry) => entry.targetKeys.includes(target.key)),
          }))
          .filter((entry) => entry.mapping);

        const targets = relevantTargets.map(({ target, mapping }) => {
          let total = 0;
          let matches = 0;
          const numericErrors: number[] = [];

          documents.forEach((doc) => {
            const benchmarkRow = getBenchmarkRowForDocument(doc);
            if (!benchmarkRow) return;

            const run = getModelRun(doc, model);
            if (run.status !== "completed") return;

            const benchmarkValue = benchmarkRow[mapping!.csvHeader];
            if (benchmarkValue === undefined || benchmarkValue === null || benchmarkValue === "") return;

            const actualValue = run.values?.[target.key];
            total += 1;

            const benchmarkNormalized = normalizeValueForType(benchmarkValue, target.type);
            const actualNormalized = normalizeValueForType(actualValue, target.type);
            if (benchmarkNormalized === actualNormalized) {
              matches += 1;
            }

            const expectedNumber = numericValue(benchmarkValue);
            const actualNumber = numericValue(actualValue);
            if (expectedNumber !== null && actualNumber !== null) {
              numericErrors.push(Math.abs(expectedNumber - actualNumber));
            }
          });

          return {
            key: target.key,
            label: target.label,
            csvHeader: mapping!.csvHeader,
            total,
            matches,
            percent: total > 0 ? Math.round((matches / total) * 100) : 0,
            meanAbsoluteError: numericErrors.length > 0 ? Math.round((numericErrors.reduce((sum, item) => sum + item, 0) / numericErrors.length) * 100) / 100 : null,
          } satisfies BenchmarkTargetMetric;
        }).filter((metric) => metric.total > 0);

        const total = targets.reduce((sum, item) => sum + item.total, 0);
        const matches = targets.reduce((sum, item) => sum + item.matches, 0);
        strategyMetrics[strategy.id] = {
          strategyId: strategy.id,
          total,
          matches,
          percent: total > 0 ? Math.round((matches / total) * 100) : 0,
          targets,
        };
      });

      modelStats[model] = {
        strategyOrder: workflowStrategies.map((strategy) => strategy.id),
        strategies: strategyMetrics,
      };
    });

    documents.forEach((doc) => {
      if (getBenchmarkRowForDocument(doc)) matchedDocuments += 1;
    });

    setBenchmarkCoverage({
      matchedDocuments,
      unmatchedDocuments: Math.max(0, documents.length - matchedDocuments),
    });
    setBenchmarkAccuracy(modelStats);
    setSelectedBenchmarkStrategyByModel((current) => {
      let changed = false;
      const next = { ...current };
      campaignModels.forEach((model) => {
        if (!next[model] || !workflowStrategies.some((strategy) => strategy.id === next[model])) {
          next[model] = workflowStrategies[0]?.id || "";
          changed = true;
        }
      });
      return changed ? next : current;
    });
  }, [parsedBenchmark, documents, campaign, workflowStrategies, benchmarkMappings, campaignModels]);

  // Export spreadsheet matching standard benchmark requirement (Blob-safe)
  const handleExportComparisonCSV = () => {
    if (!campaign || documents.length === 0) return;

    const headers = [
      "Filename",
      ...schemaColumns.flatMap((col) =>
        campaignModels.flatMap((model) => [
          `${col.name} [${model}]`,
          `${col.name}_reasoning [${model}]`,
          `${col.name}_status [${model}]`,
          `${col.name}_error [${model}]`,
        ]),
      ),
    ];

    const rows = documents.map((doc) => [
      doc.filename,
      ...schemaColumns.flatMap((col) =>
        campaignModels.flatMap((model) => {
          const modelRun = doc.coded_values?.[model] || {};
          const modelVals = modelRun.values || {};
          return [
            modelVals[col.name] ?? "",
            modelVals[`${col.name}_reasoning`] ?? "",
            modelRun.status || "pending",
            modelRun.error_message || "",
          ];
        }),
      ),
    ]);

    downloadCsv(
      headers,
      rows,
      `${sanitizeFilename(campaign.name, "evaluation")}_evaluation_results.csv`,
    );
    toast.success("Comparison CSV Downloaded!");
  };

  // Export full replication-grade JSON bundle (workflow config + models + per-doc per-model runs)
  const handleExportReplicationBundle = () => {
    if (!campaign) return;
    const bundle = {
      exported_at: new Date().toISOString(),
      schema_version: "1.0.0",
      campaign_metadata: {
        id: campaign.id,
        name: campaign.name,
        description: campaign.description,
        dashboard_type: campaign.dashboard_type,
        prompt: campaign.prompt,
        schema: campaign.schema,
        token_limit: campaign.token_limit,
        workflow_id: campaign.workflow_id ?? null,
        created_at: campaign.created_at,
      },
      workflow_definition_snapshot: linkedWorkflowDefinition ?? null,
      models: campaignModels,
      usage_stats: usageStats,
      document_count: documents.length,
      documents: documents.map((doc) => ({
        document_id: doc.document_id,
        filename: doc.filename,
        file_size: doc.file_size,
        status: doc.status,
        error_type: doc.error_type ?? null,
        error_message: doc.error_message ?? null,
        model_runs: campaignModels.reduce<Record<string, unknown>>((acc, model) => {
          const run = getModelRun(doc, model);
          const vals = run.values || {};
          const rationales = Object.entries(vals).reduce<Record<string, unknown>>((rAcc, [k, v]) => {
            if (/rationale|reasoning|evidence/i.test(k)) {
              rAcc[k] = v;
            }
            return rAcc;
          }, {});
          acc[model] = {
            status: getModelRunStatus(doc, model),
            values: vals,
            rationales,
            cost: run.cost ?? null,
            input_tokens: run.input_tokens ?? null,
            output_tokens: run.output_tokens ?? null,
            error_type: run.error_type ?? null,
            error_message: run.error_message ?? null,
            timing: run.timing ?? null,
            trace: run.trace ?? null,
            context: run.context ?? null,
          };
          return acc;
        }, {}),
      })),
    };
    downloadJson(
      bundle,
      `${sanitizeFilename(campaign.name, "evaluation")}_replication_bundle.json`,
    );
    toast.success(`Exported replication bundle (${documents.length} files × ${campaignModels.length} models)`);
  };

  // Live analytics derived from multi-model evaluation rows
  const analyticsRankColumns = useMemo(() => {
    const rankCols = schemaColumns
      .map((col) => col.name)
      .filter((colName) => /discretion.*rank|\brank\b|_rank$/i.test(colName));
    if (rankCols.length > 0) return rankCols;
    return schemaColumns
      .filter((col) => col.type === "number" || col.type === "integer")
      .map((col) => col.name);
  }, [schemaColumns]);

  const activeAnalyticsRankColumn =
    selectedAnalyticsRankColumn && analyticsRankColumns.includes(selectedAnalyticsRankColumn)
      ? selectedAnalyticsRankColumn
      : analyticsRankColumns.includes("discretion_rank")
        ? "discretion_rank"
        : analyticsRankColumns[0] || "";

  const modelRankSeries = useMemo<ModelRankSeries[]>(() => {
    if (!activeAnalyticsRankColumn) return [];
    return campaignModels.map((model) => {
      const counts: Record<string, number> = { "0": 0, "1": 0, "2": 0, "3": 0, "4": 0 };
      let total = 0;
      for (const doc of documents) {
        const run = getModelRun(doc, model);
        if (getModelRunStatus(doc, model) !== "completed") continue;
        const parsed = numericValue(run.values?.[activeAnalyticsRankColumn]);
        if (parsed !== null && Number.isInteger(parsed) && parsed >= 0 && parsed <= 4) {
          counts[String(parsed)] += 1;
          total += 1;
        }
      }
      return { model, counts, total };
    });
  }, [campaignModels, documents, activeAnalyticsRankColumn]);

  const modelCostItems = useMemo<ModelCostItem[]>(() => {
    return campaignModels.map((model) => {
      const stat = matchUsageStat(model, usageStats);
      let completedRows = 0;
      let failedRows = 0;
      let runCostSum = 0;
      let runInputSum = 0;
      let runOutputSum = 0;
      const runDurations: number[] = [];

      for (const doc of documents) {
        const run = getModelRun(doc, model);
        const st = getModelRunStatus(doc, model);
        if (st === "completed") completedRows += 1;
        else if (st === "failed" || st === "suspended_limit") failedRows += 1;
        runCostSum += Number(run.cost || 0);
        runInputSum += Number(run.input_tokens || 0);
        runOutputSum += Number(run.output_tokens || 0);
        if (typeof run.timing?.total_run_ms === "number" && Number.isFinite(run.timing.total_run_ms)) {
          runDurations.push(run.timing.total_run_ms);
        }
      }

      const avgRunMs =
        runDurations.length > 0
          ? runDurations.reduce((a, b) => a + b, 0) / runDurations.length
          : null;

      return {
        model,
        cost: stat?.cost ?? runCostSum,
        completedRows,
        failedRows,
        totalRows: documents.length,
        inputTokens: stat?.input_tokens ?? runInputSum,
        outputTokens: stat?.output_tokens ?? runOutputSum,
        avgRunMs,
      };
    });
  }, [campaignModels, documents, usageStats]);

  // Determine if limit is exceeded in any document model run
  const hasSuspendedLimit = documents.some(d => {
    if (!d.coded_values) return false;
    return Object.values(d.coded_values).some((v: any) => v.status === "suspended_limit");
  });
  const hasAnyFailedRuns = documents.some((doc) =>
    campaignModels.some((model) => {
      const status = getModelRunStatus(doc, model);
      return status === "failed" || status === "suspended_limit";
    }),
  );
  const hasActiveRuns = documents.some((doc) =>
    campaignModels.some((model) => {
      const status = getModelRunStatus(doc, model);
      return status === "pending" || status === "processing";
    }),
  );

  return (
    <div className="workspace-layout flex h-dvh w-full min-w-0 overflow-hidden bg-background text-foreground animate-fade-in">
      <WorkspaceNavigation />

      {/* Main Container */}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        
        {/* Detail View Router */}
        {campaign ? (
          <div className="flex flex-col h-full overflow-hidden">
            {/* Header Detail Dashboard */}
            <div className="z-10 flex flex-col items-stretch justify-between gap-4 border-b border-border bg-card px-4 py-4 shadow-sm sm:flex-row sm:items-center sm:px-8 sm:py-5">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <Button variant="ghost" size="sm" onClick={() => navigate("/campaigns")} className="text-xs h-6 px-1.5 gap-1 text-muted-foreground hover:text-primary">
                    &larr; Campaigns
                  </Button>
                  <span className="text-[10px] uppercase font-extrabold tracking-widest text-primary bg-primary/10 px-2.5 py-0.5 rounded-full">
                    Model Evaluation Run
                  </span>
                </div>
                <h1 className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">{campaign.name}</h1>
                <p className="text-xs text-muted-foreground line-clamp-1">{campaign.description}</p>
              </div>

              <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                <input
                  type="file"
                  multiple
                  ref={fileInputRef}
                  onChange={handleFileUpload}
                  className="hidden"
                />
                <input
                  type="file"
                  accept=".csv,.tsv,.txt"
                  ref={benchmarkInputRef}
                  onChange={handleBenchmarkUpload}
                  className="hidden"
                />
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setShowLinkDocumentsDialog(true)}
                  className="gap-1.5 text-xs"
                >
                  <Layers size={13} /> Link Workspace Files
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploadingFiles}
                  className="gap-1.5 text-xs"
                >
                  {uploadingFiles ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />}
                  {uploadingFiles ? "Uploading..." : "Upload Local Files"}
                </Button>
                {supportsWorkflowBenchmark && (
                  <Button
                    variant={parsedBenchmark ? "destructive" : "outline"}
                    size="sm"
                    onClick={() => {
                      if (parsedBenchmark) {
                        clearBenchmarkState();
                        toast.info("Cleared benchmark comparison.");
                      } else {
                        benchmarkInputRef.current?.click();
                      }
                    }}
                    className="gap-1.5 text-xs"
                  >
                    {parsedBenchmark ? (
                      <>
                        <X size={13} /> Remove Benchmark
                      </>
                    ) : (
                      <>
                        <Upload size={13} /> Test with Benchmark
                      </>
                    )}
                  </Button>
                )}
                <Button variant="outline" size="sm" onClick={handleExportComparisonCSV} className="gap-1.5 text-xs text-primary border-primary/20 hover:bg-primary/5">
                  <BarChart2 size={13} /> Export CSV
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleExportReplicationBundle}
                  disabled={documents.length === 0}
                  className="gap-1.5 text-xs text-primary border-primary/20 hover:bg-primary/5"
                  title="Download replication-grade JSON bundle with workflow config, models, values, rationales, costs, tokens, errors, and timings"
                >
                  <FileJson size={13} /> Replication Bundle (JSON)
                </Button>
                <Button variant="outline" size="sm" onClick={() => setShowAddModelDialog(true)} className="gap-1.5 text-xs text-primary border-primary/20 hover:bg-primary/5">
                  <Plus size={13} /> Add Model
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    if (campaign?.workflow_id) return;
                    void fetchWorkflows();
                    setSelectedWorkflowId(campaign?.workflow_id || "");
                    setShowLinkWorkflowDialog(true);
                  }}
                  disabled={Boolean(campaign?.workflow_id)}
                  className={`gap-1.5 text-xs ${campaign?.workflow_id ? "text-primary border-primary/30 bg-primary/5 opacity-100 disabled:opacity-100" : "text-muted-foreground border-muted hover:bg-muted/30"}`}
                >
                  ⚡ {campaign?.workflow_id ? "Workflow Locked" : "Link Workflow"}
                </Button>
              </div>
            </div>

            {/* Content area */}
            <div className="flex-1 flex flex-col overflow-y-auto p-8 space-y-6">
              
              {/* Warnings & Notices */}
              {hasSuspendedLimit && (
                <div className="rounded-xl border border-destructive/20 bg-destructive/5 p-4 flex items-center justify-between gap-4 animate-pulse">
                  <div className="flex items-center gap-3">
                    <ShieldAlert className="text-destructive h-5 w-5 shrink-0" />
                    <div>
                      <h4 className="text-sm font-bold text-destructive">Token Limit Exceeded</h4>
                      <p className="text-xs text-muted-foreground">
                        Some evaluation runs were automatically paused to prevent runaway API billing because a model crossed the {(campaign.token_limit / 1000000).toFixed(1)}M tokens threshold.
                      </p>
                    </div>
                  </div>
                  <Button size="sm" variant="destructive" onClick={handleRaiseLimit} disabled={raisingLimit} className="gap-1.5 text-xs shrink-0 font-bold">
                    {raisingLimit ? <RefreshCw className="animate-spin h-3.5 w-3.5" /> : <ShieldAlert className="h-3.5 w-3.5" />}
                    Authorize raise (+5M tokens) & Resume
                  </Button>
                </div>
              )}

              <div className={`rounded-xl border p-4 text-xs ${campaign.workflow_id ? "border-primary/20 bg-primary/5" : "border-amber-500/30 bg-amber-500/10"}`}>
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <div className="font-bold uppercase tracking-wide text-[11px] mb-1">
                      {campaign.workflow_id ? "Workflow-driven evaluation dashboard" : "Workflow required"}
                    </div>
                    <p className="text-muted-foreground leading-relaxed">
                      {campaign.workflow_id
                        ? "Files added here run through the linked workflow once per selected model, and the results stay on this model evaluation dashboard. The workflow is now locked for this campaign so the column schema cannot drift later."
                        : "Link a workflow before adding files. This page now evaluates only the files you explicitly select or upload here, and it no longer auto-runs every workspace file."}
                    </p>
                  </div>
                  {campaign.workflow_id && (
                    <div className="shrink-0 rounded-full bg-primary/10 px-3 py-1 font-semibold text-primary">
                      Workflow attached
                    </div>
                  )}
                </div>
              </div>

              <div className="rounded-xl border border-border/40 bg-card/60 p-4">
                <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                  <div>
                    <div className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Active models on this dashboard</div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Add another LLM at any time. The new model will run across every file already linked to this dashboard.
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setShowAddModelDialog(true)}
                    className="gap-1.5 self-start text-xs text-primary border-primary/20 hover:bg-primary/5"
                  >
                    <Plus size={13} /> Add Another Model
                  </Button>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  {campaignModels.map((model) => (
                    <span
                      key={model}
                      className="inline-flex items-center rounded-full border border-primary/20 bg-primary/10 pl-3 pr-2 py-1 text-[11px] font-semibold text-primary gap-1"
                    >
                      {model}
                      <button
                        type="button"
                        onClick={() => handleDeleteModelFromCampaign(model)}
                        className="rounded-full p-0.5 hover:bg-primary/20 text-primary hover:text-destructive transition-colors focus:outline-none"
                        title={`Delete ${model}`}
                      >
                        <X size={10} />
                      </button>
                    </span>
                  ))}
                </div>
              </div>

              {parsedBenchmark && benchmarkCoverage && (
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-xs">
                  <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
                    <div>
                      <div className="font-bold uppercase tracking-wide text-[11px] text-emerald-700">Benchmark mode active</div>
                      <p className="mt-1 text-muted-foreground">
                        Comparing {parsedBenchmark.rows.length} benchmark row{parsedBenchmark.rows.length === 1 ? "" : "s"} against {benchmarkCoverage.matchedDocuments} matched dashboard file{benchmarkCoverage.matchedDocuments === 1 ? "" : "s"}.
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2 text-[11px]">
                      <span className="rounded-full border border-emerald-500/30 bg-card/90 px-3 py-1 font-semibold text-emerald-700">
                        Identifier: {benchmarkIdentifierHeader}
                      </span>
                      <span className="rounded-full border border-emerald-500/30 bg-card/90 px-3 py-1 font-semibold text-emerald-700">
                        Mapped columns: {benchmarkMappings.filter((mapping) => mapping.targetKeys.length > 0).length}
                      </span>
                      <span className="rounded-full border border-emerald-500/30 bg-card/90 px-3 py-1 font-semibold text-emerald-700">
                        Unmatched files: {benchmarkCoverage.unmatchedDocuments}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {/* Top Cost / Accuracy Cards */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5">
                {campaignModels.map(model => {
                  const stat = matchUsageStat(model, usageStats);
                  const accuracy = benchmarkAccuracy?.[model];
                  const selectedStrategyId = selectedBenchmarkStrategyByModel[model] || workflowStrategies[0]?.id || "";
                  const selectedStrategy = workflowStrategies.find((strategy) => strategy.id === selectedStrategyId) || workflowStrategies[0];
                  const selectedStrategyMetrics = selectedStrategy ? accuracy?.strategies?.[selectedStrategy.id] : null;
                  const processingDocs = documents.filter((doc) => {
                    const status = getModelRunStatus(doc, model);
                    return status === "processing" || status === "pending";
                  });
                  const failedDocs = documents.filter((doc) => {
                    const status = getModelRunStatus(doc, model);
                    return status === "failed" || status === "suspended_limit";
                  });
                  const missingDocs = documents.filter((doc) => getModelRunStatus(doc, model) === "missing");
                  return (
                    <Card key={model} className="border border-border/40 bg-card/10 backdrop-blur-sm shadow-sm hover:shadow-md transition-shadow">
                      <CardHeader className="pb-2 border-b border-border/10 bg-muted/5 py-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="font-bold text-xs truncate max-w-[180px]">{model}</div>
                            <div className="mt-1 text-[10px] text-muted-foreground">
                              {processingDocs.length > 0
                                ? `${processingDocs.length} file${processingDocs.length === 1 ? "" : "s"} in flight`
                                : failedDocs.length > 0
                                  ? `${failedDocs.length} failed`
                                  : missingDocs.length > 0
                                    ? `${missingDocs.length} missing result`
                                    : "All visible files synced"}
                            </div>
                          </div>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => handleRetryModel(model)}
                            disabled={retryingModel !== null || isPolling}
                            className="h-7 gap-1.5 px-2 text-[10px] font-semibold"
                          >
                            <RefreshCw className={`h-3 w-3 ${retryingModel === model ? 'animate-spin' : ''}`} />
                            Retry failed
                          </Button>
                        </div>
                      </CardHeader>
                      <CardContent className="pt-4 space-y-2.5">
                        <div className="flex justify-between items-center text-xs">
                          <span className="text-muted-foreground flex items-center gap-1"><DollarSign size={13} /> Overall Cost</span>
                          <span className="font-bold text-primary">${(stat?.cost || 0).toFixed(4)}</span>
                        </div>
                        <div className="flex justify-between items-center text-xs">
                          <span className="text-muted-foreground">Cumulative Tokens</span>
                          <span className="font-medium">{(((stat?.input_tokens || 0) + (stat?.output_tokens || 0)) / 1000).toFixed(1)}k</span>
                        </div>
                        <div className="flex justify-between items-center text-xs pl-3 border-l border-muted/50">
                          <span className="text-muted-foreground/80">└ Input Tokens</span>
                          <span className="font-medium text-muted-foreground">{(stat?.input_tokens || 0).toLocaleString()}</span>
                        </div>
                        <div className="flex justify-between items-center text-xs pl-3 border-l border-muted/50">
                          <span className="text-muted-foreground/80">└ Output Tokens</span>
                          <span className="font-medium text-muted-foreground">{(stat?.output_tokens || 0).toLocaleString()}</span>
                        </div>

                        {(processingDocs.length > 0 || failedDocs.length > 0 || missingDocs.length > 0) && (
                          <div className="border-t border-border/20 pt-3 space-y-2">
                            {processingDocs.length > 0 && (
                              <div className="space-y-1">
                                <div className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">In-flight files</div>
                                {processingDocs.slice(0, 3).map((doc) => (
                                  <div key={`${model}-${doc.document_id}-processing`} className="truncate text-[11px] text-primary">
                                    {basename(doc.filename)} · {statusLabel(getModelRunStatus(doc, model))}
                                  </div>
                                ))}
                                {processingDocs.length > 3 && (
                                  <div className="text-[10px] text-muted-foreground">
                                    +{processingDocs.length - 3} more
                                  </div>
                                )}
                              </div>
                            )}
                            {failedDocs.length > 0 && (
                              <div className="text-[11px] text-destructive">
                                {failedDocs.length} file{failedDocs.length === 1 ? "" : "s"} failed on this model.
                              </div>
                            )}
                            {missingDocs.length > 0 && (
                              <div className="text-[11px] text-amber-600">
                                {missingDocs.length} file{missingDocs.length === 1 ? "" : "s"} finished without a saved result on this model.
                              </div>
                            )}
                          </div>
                        )}

                        {accuracy && selectedStrategy && (
                          <div className="border-t border-border/20 pt-3 space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">Benchmark by strategy</span>
                              <span className="text-[10px] text-muted-foreground">
                                {selectedStrategyMetrics?.total || 0} mapped cells
                              </span>
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {workflowStrategies.map((strategy) => {
                                const strategyMetrics = accuracy.strategies[strategy.id];
                                const isActive = strategy.id === selectedStrategy.id;
                                return (
                                  <button
                                    key={`${model}-${strategy.id}`}
                                    type="button"
                                    onClick={() => setSelectedBenchmarkStrategyByModel((current) => ({ ...current, [model]: strategy.id }))}
                                    className={`rounded-full border px-2.5 py-1 text-[10px] font-semibold transition-colors ${
                                      isActive
                                        ? "border-primary/30 bg-primary/10 text-primary"
                                        : "border-border/60 bg-muted/20 text-muted-foreground hover:bg-muted/40"
                                    }`}
                                  >
                                    {strategy.label} {strategyMetrics ? `${strategyMetrics.percent}%` : ""}
                                  </button>
                                );
                              })}
                            </div>

                            {selectedStrategyMetrics && selectedStrategyMetrics.targets.length > 0 ? (
                              <div className="rounded-lg border border-border/30 bg-muted/10 p-2.5 space-y-2">
                                <div className="flex justify-between items-center text-xs">
                                  <span className="text-muted-foreground">{selectedStrategy.label} overall</span>
                                  <span className="font-bold text-green-600 dark:text-green-400">
                                    {selectedStrategyMetrics.percent}% ({selectedStrategyMetrics.matches}/{selectedStrategyMetrics.total})
                                  </span>
                                </div>
                                {selectedStrategyMetrics.targets.map((target) => (
                                  <div key={`${model}-${selectedStrategy.id}-${target.key}`} className="space-y-1 border-t border-border/20 pt-2 first:border-t-0 first:pt-0">
                                    <div className="flex justify-between items-center text-xs gap-3">
                                      <div className="min-w-0">
                                        <div className="truncate text-foreground">{target.label}</div>
                                        <div className="text-[10px] text-muted-foreground truncate">CSV: {target.csvHeader}</div>
                                      </div>
                                      <span className="font-bold text-green-600 dark:text-green-400 shrink-0">
                                        {target.percent}% ({target.matches}/{target.total})
                                      </span>
                                    </div>
                                    {target.meanAbsoluteError !== null && (
                                      <div className="flex justify-between items-center text-[11px]">
                                        <span className="text-muted-foreground">Mean Abs Error</span>
                                        <span className="font-medium text-amber-500">{target.meanAbsoluteError}</span>
                                      </div>
                                    )}
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <div className="rounded-lg border border-dashed border-border/40 px-3 py-2 text-[11px] text-muted-foreground">
                                No mapped benchmark columns are attached to the {selectedStrategy.label} strategy yet.
                              </div>
                            )}
                          </div>
                        )}
                      </CardContent>
                    </Card>
                  );
                })}
              </div>

              {/* Collapsible Analytics & Rank Distributions */}
              {campaignModels.length > 0 && documents.length > 0 && (
                <div className="rounded-xl border border-border bg-card shadow-sm overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowAnalyticsPanel((prev) => !prev)}
                    className="w-full flex items-center justify-between px-4 py-3 bg-muted/30 hover:bg-muted/50 transition-colors text-left"
                  >
                    <div className="flex items-center gap-2">
                      <BarChart2 size={15} className="text-primary" />
                      <span className="text-xs font-bold uppercase tracking-wide text-foreground">
                        Analytics &amp; Rank Distributions
                      </span>
                      <span className="text-[10px] rounded-full border border-border bg-card px-2 py-0.5 font-semibold text-muted-foreground">
                        {campaignModels.length} model{campaignModels.length === 1 ? "" : "s"} · {documents.length} file{documents.length === 1 ? "" : "s"}
                      </span>
                    </div>
                    {showAnalyticsPanel ? (
                      <ChevronUp size={15} className="text-muted-foreground" />
                    ) : (
                      <ChevronDown size={15} className="text-muted-foreground" />
                    )}
                  </button>
                  {showAnalyticsPanel && (
                    <div className="p-4 border-t border-border grid grid-cols-1 xl:grid-cols-2 gap-4 bg-background/40">
                      <ModelRankDistributionPanel
                        series={modelRankSeries}
                        rankColumns={analyticsRankColumns}
                        selectedRankColumn={activeAnalyticsRankColumn}
                        onRankColumnChange={setSelectedAnalyticsRankColumn}
                      />
                      <ModelCostOverviewChart items={modelCostItems} />
                    </div>
                  )}
                </div>
              )}

              {/* Grid Spreadsheet comparison table */}
              <div className="rounded-xl border border-border/40 bg-card shadow-sm w-full">
                <div className="p-4 border-b border-border/30 bg-muted/10 flex justify-between items-center text-xs text-muted-foreground">
                  <span className="font-medium">{documents.length} evaluation file{documents.length === 1 ? "" : "s"} on this dashboard</span>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setShowColumnPicker(true)}
                      className="h-7 gap-1.5 px-2 text-[10px] font-semibold"
                    >
                      <SlidersHorizontal className="h-3 w-3" />
                      Columns
                      <span className="rounded-full bg-muted px-1.5 py-0.5 text-[9px] font-bold text-muted-foreground">
                        {visibleColumnCount}/{schemaColumns.length}
                      </span>
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setShowModelPicker(true)}
                      className="h-7 gap-1.5 px-2 text-[10px] font-semibold"
                    >
                      <Layers className="h-3 w-3" />
                      Models
                      <span className="rounded-full bg-muted px-1.5 py-0.5 text-[9px] font-bold text-muted-foreground">
                        {visibleCampaignModels.length}/{campaignModels.length}
                      </span>
                    </Button>
                    {hasAnyFailedRuns && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleRetryAllFailed}
                        disabled={retryingAllFailed || isPolling}
                        className="h-7 gap-1.5 px-2 text-[10px] font-semibold"
                      >
                        <RefreshCw className={`h-3 w-3 ${retryingAllFailed ? "animate-spin" : ""}`} />
                        Retry all failed
                      </Button>
                    )}
                    {hasActiveRuns && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleRecoverActiveRuns}
                        disabled={retryingAllFailed}
                        className="h-7 gap-1.5 px-2 text-[10px] font-semibold"
                      >
                        <RefreshCw className={`h-3 w-3 ${retryingAllFailed ? "animate-spin" : ""}`} />
                        Recover running
                      </Button>
                    )}
                    {isPolling && (
                      <span className="flex items-center gap-1.5 text-primary animate-pulse font-semibold">
                        <RefreshCw className="animate-spin h-3.5 w-3.5" /> Workflow execution active...
                      </span>
                    )}
                  </div>
                </div>
                <Dialog open={showColumnPicker} onOpenChange={setShowColumnPicker}>
                  <DialogContent className="w-[95vw] sm:max-w-3xl max-h-[85vh] flex flex-col p-6">
                    <DialogHeader className="space-y-1 pb-3 border-b border-border/40">
                      <DialogTitle className="flex items-center gap-2 text-base font-semibold">
                        <SlidersHorizontal className="h-4 w-4 text-primary" />
                        Select visible columns
                      </DialogTitle>
                      <p className="text-xs text-muted-foreground">
                        Choose the columns you want to inspect. Preferences are automatically saved for this campaign.
                      </p>
                    </DialogHeader>

                    <div className="flex flex-col gap-2.5 pt-2">
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                        <div className="relative flex-1">
                          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                          <Input
                            value={columnPickerQuery}
                            onChange={(event) => setColumnPickerQuery(event.target.value)}
                            placeholder="Search columns by name or type..."
                            className="h-9 pl-9 text-xs"
                          />
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <Button type="button" variant="outline" size="sm" onClick={showKeyColumnsOnly} className="h-9 gap-1.5 text-xs text-primary border-primary/30 bg-primary/5 hover:bg-primary/10">
                            <Sparkles className="h-3.5 w-3.5" />
                            Key Variables ({Math.min(8, schemaColumns.length)})
                          </Button>
                          <Button type="button" variant="outline" size="sm" onClick={showAllColumns} className="h-9 gap-1.5 text-xs">
                            <Eye className="h-3.5 w-3.5" />
                            Show all ({schemaColumns.length})
                          </Button>
                          <Button type="button" variant="outline" size="sm" onClick={hideAllColumns} className="h-9 gap-1.5 text-xs">
                            <EyeOff className="h-3.5 w-3.5" />
                            Hide all
                          </Button>
                        </div>
                      </div>

                      <div className="max-h-[50vh] overflow-y-auto rounded-xl border border-border/50 bg-muted/20 p-2.5">
                        {filteredSchemaColumns.length > 0 ? (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            {filteredSchemaColumns.map((col) => {
                              const isHidden = Boolean(hiddenColumns[col.name]);
                              return (
                                <button
                                  key={col.name}
                                  type="button"
                                  onClick={() => toggleColumnVisibility(col.name)}
                                  className={`flex items-start gap-2.5 rounded-lg border px-3 py-2 text-left transition-all ${
                                    isHidden
                                      ? "border-border/60 bg-background/80 text-muted-foreground hover:bg-muted/40 opacity-70"
                                      : "border-primary/40 bg-primary/5 text-foreground hover:bg-primary/10 shadow-xs"
                                  }`}
                                  aria-pressed={!isHidden}
                                >
                                  <span
                                    className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors ${
                                      isHidden ? "border-muted-foreground/30 bg-background" : "border-primary bg-primary text-primary-foreground"
                                    }`}
                                  >
                                    {!isHidden && <Check className="h-2.5 w-2.5 stroke-[3]" />}
                                  </span>
                                  <div className="min-w-0 flex-1">
                                    <div className="truncate text-xs font-semibold leading-tight text-foreground">
                                      {normalizeLabel(col.name)}
                                    </div>
                                    <div className="mt-0.5 truncate text-[10px] text-muted-foreground font-mono">
                                      {col.name}
                                      {col.type ? ` · ${col.type}` : ""}
                                    </div>
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        ) : (
                          <div className="rounded-lg border border-dashed border-border/40 px-3 py-8 text-center text-xs text-muted-foreground">
                            No columns match &quot;{columnPickerQuery}&quot;
                          </div>
                        )}
                      </div>

                      <div className="flex items-center justify-between border-t border-border/40 pt-2.5">
                        <div className="text-xs font-medium text-muted-foreground">
                          <span className="font-semibold text-foreground">{visibleColumnCount}</span> of <span className="font-semibold text-foreground">{schemaColumns.length}</span> columns visible
                        </div>
                        <Button type="button" size="sm" onClick={() => setShowColumnPicker(false)} className="h-8 px-4 text-xs font-semibold">
                          Done
                        </Button>
                      </div>
                    </div>
                  </DialogContent>
                </Dialog>

                <Dialog open={showModelPicker} onOpenChange={setShowModelPicker}>
                  <DialogContent className="w-[92vw] sm:max-w-lg max-h-[80vh] flex flex-col p-6">
                    <DialogHeader className="space-y-1 pb-3 border-b border-border/40">
                      <DialogTitle className="flex items-center gap-2 text-base font-semibold">
                        <Layers className="h-4 w-4 text-primary" />
                        Select visible models
                      </DialogTitle>
                      <p className="text-xs text-muted-foreground">
                        Choose which model subcolumns appear in the evaluation grid.
                      </p>
                    </DialogHeader>

                    <div className="flex flex-col gap-2.5 pt-2">
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                        <div className="relative flex-1">
                          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                          <Input
                            value={modelPickerQuery}
                            onChange={(event) => setModelPickerQuery(event.target.value)}
                            placeholder="Search models..."
                            className="h-9 pl-9 text-xs"
                          />
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <Button type="button" variant="outline" size="sm" onClick={showAllModelColumns} className="h-9 gap-1.5 text-xs">
                            <Eye className="h-3.5 w-3.5" />
                            Show all ({campaignModels.length})
                          </Button>
                          <Button type="button" variant="outline" size="sm" onClick={hideAllModelColumns} className="h-9 gap-1.5 text-xs">
                            <EyeOff className="h-3.5 w-3.5" />
                            Hide all
                          </Button>
                        </div>
                      </div>

                      <div className="max-h-[50vh] overflow-y-auto rounded-xl border border-border/50 bg-muted/20 p-2.5">
                        <div className="space-y-1.5">
                          {filteredCampaignModels.length > 0 ? (
                            filteredCampaignModels.map((model) => {
                              const isHidden = Boolean(hiddenModelColumns[model]);
                              return (
                                <button
                                  key={model}
                                  type="button"
                                  onClick={() => toggleModelVisibility(model)}
                                  className={`flex w-full items-center gap-3 rounded-lg border px-3 py-2 text-left transition-all ${
                                    isHidden
                                      ? "border-border/60 bg-background/80 text-muted-foreground hover:bg-muted/40 opacity-70"
                                      : "border-primary/40 bg-primary/5 text-foreground hover:bg-primary/10 shadow-xs"
                                  }`}
                                  aria-pressed={!isHidden}
                                >
                                  <span
                                    className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors ${
                                      isHidden ? "border-muted-foreground/30 bg-background" : "border-primary bg-primary text-primary-foreground"
                                    }`}
                                  >
                                    {!isHidden && <Check className="h-2.5 w-2.5 stroke-[3]" />}
                                  </span>
                                  <div className="min-w-0 flex-1">
                                    <span className="block truncate text-xs font-semibold text-foreground font-mono">{model}</span>
                                  </div>
                                </button>
                              );
                            })
                          ) : (
                            <div className="rounded-lg border border-dashed border-border/40 px-3 py-6 text-center text-xs text-muted-foreground">
                              No models match that search.
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-between border-t border-border/40 pt-2.5">
                        <div className="text-xs font-medium text-muted-foreground">
                          <span className="font-semibold text-foreground">{visibleCampaignModels.length}</span> of <span className="font-semibold text-foreground">{campaignModels.length}</span> models visible
                        </div>
                        <Button type="button" size="sm" onClick={() => setShowModelPicker(false)} className="h-8 px-4 text-xs font-semibold">
                          Done
                        </Button>
                      </div>
                    </div>
                  </DialogContent>
                </Dialog>

                {documents.length === 0 ? (
                  <div className="flex-1 flex flex-col items-center justify-center gap-4 p-8 text-center max-w-2xl mx-auto my-auto">
                    <div className="w-full max-w-md mx-auto mb-2 p-3 rounded-xl bg-card border border-border/40 shadow-2xs">
                      <img 
                        src={workflowStepsSvg} 
                        alt="3-Step Evaluation Pipeline" 
                        className="w-full h-auto dark:invert dark:opacity-90 object-contain max-h-44 select-none pointer-events-none" 
                      />
                    </div>
                    <div className="space-y-1">
                      <h3 className="text-sm font-bold text-foreground">Step 1: Link or Upload Legal Documents</h3>
                      <p className="text-xs text-muted-foreground max-w-md">
                        Add statutes from your workspace or upload local text/PDF files. Each document is routed through the multi-model pipeline to extract delegation &amp; discretion variables.
                      </p>
                    </div>
                    <div className="flex items-center gap-2 pt-1">
                      <Button size="sm" variant="outline" onClick={() => setShowLinkDocumentsDialog(true)} className="gap-1.5 text-xs rounded-lg border-border">
                        <Layers size={13} /> Link Workspace Files
                      </Button>
                      <Button size="sm" onClick={() => fileInputRef.current?.click()} className="gap-1.5 text-xs rounded-lg bg-primary text-primary-foreground">
                        <Upload size={13} /> Upload Local Files
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex-1 flex flex-col min-h-0 w-full">
                    <div className="w-full overflow-x-auto flex-1">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="sticky top-0 z-20 bg-card border-b border-border/30">
                        <tr>
                          <th 
                            style={{ 
                              width: `${columnWidths["filename"] || 260}px`, 
                              minWidth: `${columnWidths["filename"] || 260}px`, 
                              maxWidth: `${columnWidths["filename"] || 260}px` 
                            }}
                            className="p-3.5 font-bold border-r border-border/20 relative group bg-card select-none"
                          >
                            <span>Filename</span>
                            <div
                              onMouseDown={(e) => startResize(e, "filename")}
                              className="absolute right-0 top-0 h-full w-1.5 cursor-col-resize hover:bg-primary/50 opacity-0 group-hover:opacity-100 transition-opacity select-none z-30"
                            />
                          </th>
                          {visibleSchemaColumns.map((col) => (
                            <th key={col.name} className="p-3.5 font-bold border-r border-border/20 text-center bg-card" colSpan={visibleCampaignModels.length || 1}>
                              {col.name}
                            </th>
                          ))}
                        </tr>
                        <tr className="border-b border-border/20 bg-muted/10">
                          <td 
                            style={{ 
                              width: `${columnWidths["filename"] || 260}px`, 
                              minWidth: `${columnWidths["filename"] || 260}px`, 
                              maxWidth: `${columnWidths["filename"] || 260}px` 
                            }}
                            className="p-2 border-r border-border/20 text-[10px] font-medium text-muted-foreground bg-muted/20"
                          >
                            Selected document
                          </td>
                          {visibleSchemaColumns.map((col) => (
                            visibleCampaignModels.map((model) => (
                              <td 
                                key={`${col.name}-${model}`} 
                                style={{ 
                                  width: `${columnWidths[`${col.name}-${model}`] || 180}px`, 
                                  minWidth: `${columnWidths[`${col.name}-${model}`] || 180}px`, 
                                  maxWidth: `${columnWidths[`${col.name}-${model}`] || 180}px` 
                                }}
                                className="p-2 text-center text-muted-foreground text-[10px] font-medium border-r border-border/20 relative group bg-muted/20 select-none"
                              >
                                <div className="flex items-center justify-center gap-1 group">
                                  <span className="truncate max-w-[100px] font-semibold text-foreground/90" title={model}>{model}</span>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleRetryModel(model);
                                    }}
                                    title={`Retry all failed runs for ${model}`}
                                    className="p-0.5 rounded hover:bg-muted text-muted-foreground/60 hover:text-primary transition-colors cursor-pointer"
                                    disabled={retryingModel === model}
                                  >
                                    <RefreshCw className={`h-2.5 w-2.5 ${retryingModel === model ? "animate-spin text-primary" : ""}`} />
                                  </button>
                                </div>
                                {(() => {
                                  const stats = getModelStatsForField(model, col.name);
                                  return (
                                    <div className="mt-1 text-[9px] text-muted-foreground/80 space-y-0.5 font-normal">
                                      <div>Values: <span className="font-bold text-foreground">{stats.completed}</span>/{stats.total}</div>
                                      <div className="text-[8px] flex items-center justify-center gap-1.5 opacity-80">
                                        <span className="text-primary">● {stats.running} run</span>
                                        <span className="text-destructive">● {stats.failed} fail</span>
                                      </div>
                                    </div>
                                  );
                                })()}
                                <div
                                  onMouseDown={(e) => startResize(e, `${col.name}-${model}`)}
                                  className="absolute right-0 top-0 h-full w-1.5 cursor-col-resize hover:bg-primary/50 opacity-0 group-hover:opacity-100 transition-opacity select-none z-30"
                                />
                              </td>
                            ))
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {displayedDocuments.map((doc) => (
                          <tr key={doc.document_id} className="border-b border-border/15 hover:bg-muted/5 transition-colors">
                            <td 
                              style={{ 
                                width: `${columnWidths["filename"] || 260}px`, 
                                minWidth: `${columnWidths["filename"] || 260}px`, 
                                maxWidth: `${columnWidths["filename"] || 260}px` 
                              }}
                              className="p-3 border-r border-border/20 align-top" 
                              title={doc.filename}
                            >
                              <div className="flex items-start justify-between gap-3">
                                <div className="min-w-0">
                                  <div 
                                    onClick={() => {
                                      setSelectedFileWorkflow({
                                        doc,
                                        selectedModel: visibleCampaignModels[0] || campaignModels[0] || "",
                                      });
                                      setIsGraphEnlarged(false);
                                    }}
                                    className="font-semibold max-w-[220px] truncate text-foreground hover:text-primary hover:underline cursor-pointer flex items-center gap-1.5 group"
                                    title={`Click to inspect workflow execution graph for ${basename(doc.filename)}`}
                                  >
                                    <GitBranch className="h-3.5 w-3.5 shrink-0 text-muted-foreground group-hover:text-primary transition-colors" />
                                    <span className="truncate">{basename(doc.filename)}</span>
                                  </div>
                                  <div className="mt-1 text-[10px] text-muted-foreground">
                                    {campaignModels.filter((model) => {
                                      const status = getModelRunStatus(doc, model);
                                      return status === "failed" || status === "suspended_limit";
                                    }).length} failed
                                    {" • "}
                                    {campaignModels.filter((model) => getModelRunStatus(doc, model) === "missing").length} missing
                                  </div>
                                  {(() => {
                                    const { totalTokens, totalCost } = getDocTokens(doc);
                                    if (totalTokens <= 0) return null;
                                    return (
                                      <div className="mt-1 flex items-center gap-1.5 text-[10px] text-muted-foreground font-mono">
                                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-muted/50 border border-border/40 text-foreground font-medium">
                                          ⚡ {totalTokens >= 1000 ? `${(totalTokens / 1000).toFixed(1)}k` : totalTokens} tokens
                                        </span>
                                        {totalCost > 0 && (
                                          <span className="text-muted-foreground">
                                            ${totalCost.toFixed(3)}
                                          </span>
                                        )}
                                      </div>
                                    );
                                  })()}
                                </div>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    void handleRetryDocument(doc.document_id);
                                  }}
                                  disabled={retryingDocumentKey === `${doc.document_id}:all`}
                                  className="h-7 shrink-0 gap-1.5 px-2 text-[10px] font-semibold"
                                >
                                  <RefreshCw className={`h-3 w-3 ${retryingDocumentKey === `${doc.document_id}:all` ? "animate-spin" : ""}`} />
                                  Retry file
                                </Button>
                              </div>
                            </td>
                          {visibleSchemaColumns.map((col) => (
                            visibleCampaignModels.map((model) => {
                                const run = getModelRun(doc, model);
                                const vals = run.values || {};
                                const value = vals[col.name];
                                const reasoning = vals[`${col.name}_reasoning`] || "No reasoning logged.";
                                const history = vals[`${col.name}_history`] || [];
                                const runStatus = getModelRunStatus(doc, model);
                                const isPending = runStatus === "processing" || runStatus === "pending";
                                const isFailed = runStatus === "failed" || runStatus === "suspended_limit";
                                const isMissing = runStatus === "missing";

                                const activeStrategyId = selectedBenchmarkStrategyByModel[model] || workflowStrategies[0]?.id || "";
                                const activeStrategy = workflowStrategies.find((strategy) => strategy.id === activeStrategyId) || workflowStrategies[0];
                                const targetBelongsToStrategy = activeStrategy
                                  ? isSharedBenchmarkTarget(col.name) || col.name === activeStrategy.rankKey || col.name.startsWith(activeStrategy.prefix)
                                  : true;
                                const benchmarkMatch = parsedBenchmark && targetBelongsToStrategy
                                  ? getBenchmarkTargetMatch(doc, model, col.name)
                                  : null;
                                const benchVal = benchmarkMatch?.benchmarkValue;
                                const isMismatch = benchmarkMatch?.mismatch || false;

                                return (
                                  <td
                                    key={`${doc.document_id}-${col.name}-${model}`}
                                    style={{ 
                                      width: `${columnWidths[`${col.name}-${model}`] || 180}px`, 
                                      minWidth: `${columnWidths[`${col.name}-${model}`] || 180}px`, 
                                      maxWidth: `${columnWidths[`${col.name}-${model}`] || 180}px` 
                                    }}
                                    onClick={() => {
                                      setSelectedCellView({
                                        documentId: doc.document_id,
                                        filename: basename(doc.filename),
                                        modelName: model,
                                        columnName: col.name,
                                        value: value !== undefined && value !== null && value !== "" ? String(value) : "—",
                                        reasoning,
                                        history,
                                        status: runStatus,
                                        errorMessage: run.error_message || "",
                                        trace: run.trace?.length ? run.trace : (doc.workflow_trace || []),
                                        context: run.context || {},
                                        cost: run.cost,
                                        inputTokens: run.input_tokens,
                                        outputTokens: run.output_tokens,
                                        timing: run.timing || {},
                                        rawDoc: doc,
                                      });
                                    }}
                                    className={`p-2 text-center border-r border-border/20 align-middle cursor-pointer hover:bg-muted/10 transition-colors ${
                                      isMismatch 
                                        ? "bg-rose-500/10 dark:bg-rose-950/20 text-rose-700 dark:text-rose-400 border-rose-300 dark:border-rose-900" 
                                        : isFailed 
                                          ? "bg-red-500/5" 
                                          : isMissing 
                                            ? "bg-amber-500/5" 
                                            : ""
                                    }`}
                                  >
                                    <div className="flex min-h-[44px] flex-col items-center justify-center overflow-hidden py-1">
                                      {isPending ? (
                                        <span className="flex items-center justify-center gap-1.5 text-muted-foreground animate-pulse text-[10px]">
                                          <RefreshCw className="h-3 w-3 animate-spin text-primary" /> {statusLabel(runStatus)}...
                                        </span>
                                      ) : isFailed ? (
                                        <div className="flex flex-col items-center gap-1.5 justify-center">
                                          <span className="flex items-center justify-center gap-1 text-destructive font-bold text-[10px]">
                                            <AlertTriangle size={12} /> {runStatus === "suspended_limit" ? "Suspended" : "Failed"}
                                          </span>
                                          <Button
                                            type="button"
                                            variant="ghost"
                                            size="sm"
                                            className="h-6 px-1.5 text-[9px] text-muted-foreground hover:text-primary hover:bg-muted font-medium flex items-center gap-1"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              void handleRetryDocument(doc.document_id, model);
                                            }}
                                            disabled={retryingDocumentKey === `${doc.document_id}:${model}`}
                                          >
                                            <RefreshCw className={`h-2.5 w-2.5 ${retryingDocumentKey === `${doc.document_id}:${model}` ? "animate-spin text-primary" : ""}`} />
                                            Retry
                                          </Button>
                                        </div>
                                      ) : isMissing ? (
                                        <div className="space-y-1.5 flex flex-col items-center justify-center">
                                          <span className="flex items-center justify-center gap-1 text-amber-600 font-bold text-[10px]">
                                            <AlertTriangle size={12} /> No result
                                          </span>
                                          <div className="text-[9px] text-muted-foreground">Run data was not saved.</div>
                                          <Button
                                            type="button"
                                            variant="ghost"
                                            size="sm"
                                            className="h-6 px-1.5 text-[9px] text-muted-foreground hover:text-primary hover:bg-muted font-medium flex items-center gap-1"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              void handleRetryDocument(doc.document_id, model);
                                            }}
                                            disabled={retryingDocumentKey === `${doc.document_id}:${model}`}
                                          >
                                            <RefreshCw className={`h-2.5 w-2.5 ${retryingDocumentKey === `${doc.document_id}:${model}` ? "animate-spin text-primary" : ""}`} />
                                            Retry
                                          </Button>
                                        </div>
                                      ) : (
                                        <>
                                          {isMismatch ? (
                                            <div className="flex flex-col justify-center w-full py-0.5">
                                              <div className="flex items-center justify-center gap-1 min-w-0">
                                                <span 
                                                  className="bg-rose-500 text-white rounded-full text-[9px] font-black h-4 w-4 flex items-center justify-center shrink-0 shadow-sm"
                                                  title={`Benchmark value: ${benchVal}\nLLM value: ${value}`}
                                                >
                                                  !
                                                </span>
                                                <span className="truncate font-semibold text-xs leading-4">
                                                  <span className="text-[10px] text-muted-foreground mr-1 select-none">LLM:</span>
                                                  {value !== undefined && value !== null && value !== "" ? String(value) : "—"}
                                                </span>
                                              </div>

                                              <div className="text-[10px] text-rose-600 dark:text-rose-400 font-sans mt-1.5 pt-1.5 border-t border-rose-200/50 dark:border-rose-900/30 flex items-center justify-center min-w-0">
                                                <span className="font-semibold mr-1 select-none">CSV:</span>
                                                <span className="font-mono truncate bg-rose-500/5 px-1.5 py-0.5 rounded">
                                                  {benchVal}
                                                </span>
                                              </div>
                                            </div>
                                          ) : (
                                            <div
                                              className={`max-w-[170px] overflow-hidden text-center font-medium hover:text-primary transition-colors ${
                                                isLongformColumn(col.name) ? "line-clamp-2 text-[11px] leading-4 text-foreground/90" : "line-clamp-2 break-words text-xs font-semibold text-foreground"
                                              }`}
                                            >
                                              {value !== undefined && value !== null && value !== "" ? String(value) : "—"}
                                            </div>
                                          )}
                                        </>
                                      )}
                                    </div>
                                  </td>
                                );
                              })
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Pagination Controls */}
                  <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-4 py-3 border-t border-border bg-card/60 shrink-0">
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <span>
                        Showing <span className="font-semibold text-foreground">{totalDocuments === 0 ? 0 : (currentPage - 1) * (pageSize === "all" ? totalDocuments : pageSize) + 1}</span> to{" "}
                        <span className="font-semibold text-foreground">
                          {pageSize === "all" ? totalDocuments : Math.min(currentPage * (typeof pageSize === "number" ? pageSize : 25), totalDocuments)}
                        </span>{" "}
                        of <span className="font-semibold text-foreground">{totalDocuments}</span> files
                      </span>
                      <div className="flex items-center gap-1.5 ml-4">
                        <span className="text-[11px]">Rows:</span>
                        <select
                          value={String(pageSize)}
                          onChange={(e) => {
                            const val = e.target.value === "all" ? "all" : Number(e.target.value);
                            setPageSize(val as any);
                            setCurrentPage(1);
                          }}
                          className="h-7 px-2 rounded-lg border border-border bg-background text-foreground text-xs"
                        >
                          <option value="25">25 per page</option>
                          <option value="50">50 per page</option>
                          <option value="100">100 per page</option>
                          <option value="all">All ({totalDocuments})</option>
                        </select>
                      </div>
                    </div>

                    {pageSize !== "all" && totalPages > 1 && (
                      <div className="flex items-center gap-1.5">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={currentPage <= 1}
                          onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                          className="h-7 px-2.5 text-xs rounded-lg border-border"
                        >
                          Previous
                        </Button>
                        <span className="text-xs text-muted-foreground px-2 font-medium">
                          Page {currentPage} of {totalPages}
                        </span>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={currentPage >= totalPages}
                          onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                          className="h-7 px-2.5 text-xs rounded-lg border-border"
                        >
                          Next
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              )}
              </div>

            </div>
          </div>
        ) : (
          /* List View Evaluation dashboards */
          <div className="mx-auto flex h-full w-full max-w-7xl flex-1 flex-col overflow-y-auto p-4 sm:p-8">
            <div className="mb-6 flex flex-col items-start justify-between gap-4 border-b border-border/40 pb-5 sm:mb-8 sm:flex-row sm:items-center sm:pb-6">
              <div>
                <h1 className="text-3xl font-extrabold tracking-tight bg-gradient-to-r from-primary to-primary/70 bg-clip-text text-transparent">
                  Workflow Evaluation Dashboard
                </h1>
                <p className="text-muted-foreground mt-1.5 text-sm">
                  Test and compare document classification accuracy and API costs across multiple LLMs side-by-side.
                </p>
              </div>
              <Button onClick={() => setShowCreateModal(true)} className="gap-2 shadow-sm">
                <Plus size={16} /> Create Evaluation
              </Button>
            </div>

            {loadingList ? (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {[1, 2, 3].map((n) => (
                  <div key={n} className="h-48 rounded-xl border bg-muted/20 animate-pulse" />
                ))}
              </div>
            ) : campaigns.length === 0 ? (
              <div className="flex flex-col items-center justify-center border-2 border-dashed border-muted/50 rounded-2xl p-16 text-center max-w-2xl mx-auto my-12 bg-muted/5">
                <div className="h-16 w-16 rounded-full bg-primary/10 flex items-center justify-center text-primary mb-4">
                  <BarChart2 size={28} />
                </div>
                <h3 className="text-lg font-bold">No evaluation comparison runs</h3>
                <p className="text-muted-foreground text-sm max-w-sm mt-2 mb-6">
                  Create a model comparison run to evaluate the classification outputs of multiple models side-by-side against a test set.
                </p>
                <Button onClick={() => setShowCreateModal(true)} className="gap-2">
                  <Plus size={16} /> Create Evaluation
                </Button>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 pb-12">
                {campaigns.map((c) => (
                  <Card 
                    key={c.id} 
                    className="group relative border border-border/50 hover:border-primary/40 hover:shadow-md hover:-translate-y-0.5 transition-all duration-200 cursor-pointer overflow-hidden flex flex-col justify-between"
                    onClick={() => navigate(`/evaluation/${c.id}`)}
                  >
                    <div className="p-6">
                      <div className="flex justify-between items-start gap-4 mb-3">
                        <div className="h-10 w-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center">
                          <BarChart2 size={20} />
                        </div>
                        <Button 
                          variant="ghost" 
                          size="icon" 
                          className="text-muted-foreground hover:text-destructive hover:bg-destructive/10 h-8 w-8 rounded-md"
                          onClick={(e) => {
                            e.stopPropagation();
                            setDeleteCampaignId(c.id);
                          }}
                        >
                          <Trash2 size={15} />
                        </Button>
                      </div>
                      
                      <CardTitle className="text-xl font-bold group-hover:text-primary transition-colors">
                        {c.name}
                      </CardTitle>
                      <CardDescription className="text-muted-foreground line-clamp-3 text-xs mt-2 leading-relaxed">
                        {c.description}
                      </CardDescription>
                    </div>

                    <div className="border-t border-border/30 bg-muted/10 px-6 py-4 flex justify-between items-center text-xs text-muted-foreground">
                      <span className="font-semibold text-primary/80">
                        Models: {c.model.split(",").length} LLMs selected
                      </span>
                      <span className="flex items-center gap-1 text-primary font-bold group-hover:underline">
                        Open
                      </span>
                    </div>
                  </Card>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Create Campaign Modal */}
        <Dialog
          open={showCreateModal}
          onOpenChange={(open) => {
            if (creating) return;
            setShowCreateModal(open);
            if (!open) {
              setName("");
              setPrompt("");
              setCreateWorkflowId("");
              setSearchModelQuery("");
            }
          }}
        >
          <DialogContent className="w-[96vw] sm:max-w-4xl lg:max-w-5xl max-h-[92vh] overflow-y-auto p-5">
            <DialogHeader>
              <DialogTitle className="text-2xl font-bold flex items-center gap-2">
                <Sparkles className="text-primary animate-pulse" size={20} />
                New Model Comparison Campaign
              </DialogTitle>
            </DialogHeader>

            <form onSubmit={handleCreateCampaign} className="space-y-5 mt-2">
              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                  Campaign Name
                </label>
                <Input
                  required
                  placeholder="e.g. Multi-Model Discretion Evaluation"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  disabled={creating}
                />
              </div>

              {/* Models selection tags & search dropdown */}
              <div className="space-y-2 relative">
                <label className="text-xs font-bold uppercase tracking-wider text-muted-foreground block">
                  Select Models to Compare
                </label>
                
                {/* Selected models badges */}
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {selectedModels.map(model => (
                    <span 
                      key={model} 
                      className="inline-flex items-center gap-1 bg-primary/10 text-primary border border-primary/20 rounded-md px-2 py-0.5 text-xs font-semibold"
                    >
                      {model}
                      <button 
                        type="button" 
                        onClick={() => handleModelToggle(model)}
                        className="text-primary hover:text-destructive transition-colors ml-0.5 font-bold"
                      >
                        &times;
                      </button>
                    </span>
                  ))}
                  {selectedModels.length === 0 && (
                    <span className="text-xs text-muted-foreground italic">No models selected. Search and add below.</span>
                  )}
                </div>

                {/* Model Search bar */}
                <div className="flex gap-2">
                  <Input 
                    type="text"
                    placeholder="Search or type a custom model name (e.g. gemini-3.5-flash)..."
                    value={searchModelQuery}
                    onChange={(e) => {
                      setSearchModelQuery(e.target.value);
                      setShowModelDropdown(true);
                    }}
                    onFocus={() => setShowModelDropdown(true)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && searchModelQuery.trim()) {
                        e.preventDefault();
                        const modelToAdd = searchModelQuery.trim();
                        if (!selectedModels.includes(modelToAdd)) {
                          setSelectedModels(prev => [...prev, modelToAdd]);
                        }
                        setSearchModelQuery("");
                        setShowModelDropdown(false);
                      }
                    }}
                  />
                  {searchModelQuery.trim() && (
                    <Button 
                      type="button" 
                      variant="outline"
                      onClick={() => {
                        const modelToAdd = searchModelQuery.trim();
                        if (!selectedModels.includes(modelToAdd)) {
                          setSelectedModels(prev => [...prev, modelToAdd]);
                        }
                        setSearchModelQuery("");
                        setShowModelDropdown(false);
                      }}
                    >
                      Add Custom
                    </Button>
                  )}
                </div>

                {/* Autocomplete Dropdown list */}
                {showModelDropdown && (
                  <div className="absolute left-0 right-0 mt-1 max-h-48 overflow-y-auto bg-card border rounded-lg shadow-lg z-50">
                    <div className="flex justify-between items-center px-3 py-1.5 border-b bg-muted/20 text-[10px] uppercase font-bold text-muted-foreground">
                      <span>Suggested Models</span>
                      <button 
                        type="button" 
                        onClick={() => setShowModelDropdown(false)}
                        className="text-muted-foreground hover:text-foreground text-xs"
                      >
                        Close
                      </button>
                    </div>
                    {selectableModels
                      .filter(m => m.toLowerCase().includes(searchModelQuery.toLowerCase()))
                      .map(model => {
                        const isSelected = selectedModels.includes(model);
                        return (
                          <div 
                            key={model}
                            onClick={() => {
                              handleModelToggle(model);
                              setShowModelDropdown(false);
                            }}
                            className={`px-3 py-2 text-xs cursor-pointer hover:bg-primary/5 flex items-center justify-between ${isSelected ? 'bg-primary/5 text-primary font-semibold' : ''}`}
                          >
                            <span>{model}</span>
                            {isSelected && <span className="text-[10px] text-primary">✓ Selected</span>}
                          </div>
                        );
                      })}
                    {selectableModels.filter(m => m.toLowerCase().includes(searchModelQuery.toLowerCase())).length === 0 && (
                      <div className="px-3 py-4 text-xs text-muted-foreground italic text-center">
                        {hasSavedKeys ? "No matches found." : "No saved API Keys found. Please configure provider keys in Settings."}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                  Attach Workflow
                </label>
                {workflows.length === 0 ? (
                  <div className="rounded-lg border border-dashed p-4 text-xs text-muted-foreground">
                    No workflows found in this workspace yet. If you continue without one, this campaign will fall back to prompt-based schema extraction.
                  </div>
                ) : (
                  <div className="space-y-2 max-h-56 overflow-y-auto rounded-lg border p-2">
                    {workflows.filter((wf: any) => wf.status === "published").map((wf: any) => {
                      const isSelected = createWorkflowId === wf.id;
                      return (
                        <button
                          key={wf.id}
                          type="button"
                          onClick={() => setCreateWorkflowId(isSelected ? "" : wf.id)}
                          className={`w-full rounded-lg border p-3 text-left transition-all ${isSelected ? "border-primary/40 bg-primary/5 shadow-sm" : "border-border hover:border-primary/20 hover:bg-muted/20"}`}
                        >
                          <div className="flex items-center justify-between gap-3">
                            <span className="text-xs font-semibold">{wf.name}</span>
                            {isSelected && (
                              <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-bold text-primary">Attached</span>
                            )}
                          </div>
                          {wf.description && (
                            <p className="mt-1 text-[11px] text-muted-foreground">{wf.description}</p>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
                <p className="text-[11px] text-muted-foreground">
                  If a workflow is attached here, the dashboard columns will be created from the workflow outputs immediately. The campaign will no longer depend on prompt analysis to decide its schema.
                </p>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                  {createWorkflowId ? "Campaign Notes (Optional)" : "System Prompt / Codebook"}
                </label>
                <Textarea
                  required={!createWorkflowId}
                  rows={8}
                  placeholder={
                    createWorkflowId
                      ? "Optional notes for humans. Schema will come from the attached workflow, not from this text."
                      : "Paste research rules or scoring rubrics here. The AI will extract discretion/delegation scores across all selected models based on these instructions."
                  }
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  disabled={creating}
                  className="font-mono text-sm leading-relaxed max-h-72 overflow-y-auto"
                />
                <p className="text-[11px] text-muted-foreground">
                  {createWorkflowId
                    ? "This text is optional metadata only for a workflow-first campaign. Files will run through the attached workflow once per selected model."
                    : "Without a workflow, this prompt is analyzed to create the campaign columns and coding rubric."}
                </p>
              </div>

              <div className="flex justify-end gap-3 pt-3 border-t">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShowCreateModal(false)}
                  disabled={creating}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={creating} className="gap-2">
                  {creating ? (
                    <>
                      <div className="h-4 w-4 border-2 border-background border-t-transparent rounded-full animate-spin" />
                      Analyzing...
                    </>
                  ) : (
                    "Create Evaluation Campaign"
                  )}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>

        {/* Add Model Modal */}
        <Dialog
          open={showBenchmarkMappingDialog}
          onOpenChange={(open) => {
            if (!open) {
              setShowBenchmarkMappingDialog(false);
              if (!parsedBenchmark) {
                setPendingBenchmark(null);
              }
            }
          }}
        >
          <DialogContent className="w-[96vw] sm:max-w-4xl max-h-[90vh] overflow-y-auto p-5">
            <DialogHeader>
              <DialogTitle className="text-xl font-bold flex items-center gap-2">
                <Upload size={18} /> Map Benchmark Columns
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-5 text-sm">
              <div className="rounded-xl border border-border/50 bg-muted/10 p-4 space-y-3">
                <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_220px] md:items-end">
                  <div>
                    <div className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Benchmark file</div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Pick the identifier column and map each CSV column to one or more dashboard outputs. Shared columns like `delegate_law` can appear in every strategy, and one CSV rank column can feed all three strategy ranks.
                    </p>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Identifier column</label>
                    <select
                      value={benchmarkIdentifierHeader || ""}
                      onChange={(event) => {
                        const nextIdentifier = event.target.value;
                        setBenchmarkIdentifierHeader(nextIdentifier);
                        if (pendingBenchmark) {
                          setBenchmarkMappings(createDefaultBenchmarkMappings(pendingBenchmark.headers, nextIdentifier));
                        }
                      }}
                      className="w-full rounded-lg border bg-background px-3 py-2 text-xs"
                    >
                      {(pendingBenchmark?.headers || []).map((header) => (
                        <option key={header} value={header}>
                          {header}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-border/50 overflow-hidden">
                <div className="grid grid-cols-[220px_minmax(0,1fr)] border-b bg-muted/20 text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
                  <div className="p-3 border-r">CSV Column</div>
                  <div className="p-3">Map To Dashboard Columns</div>
                </div>
                <div className="divide-y">
                  {benchmarkMappings.map((mapping) => (
                    <div key={mapping.csvHeader} className="grid grid-cols-[220px_minmax(0,1fr)]">
                      <div className="border-r bg-muted/10 p-3">
                        <div className="font-semibold text-xs break-words">{mapping.csvHeader}</div>
                        <div className="mt-1 text-[10px] text-muted-foreground">
                          {mapping.targetKeys.length === 0 ? "Not mapped yet" : `${mapping.targetKeys.length} target${mapping.targetKeys.length === 1 ? "" : "s"} selected`}
                        </div>
                      </div>
                      <div className="p-3">
                        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                          {benchmarkTargetOptions.map((target) => (
                            <label
                              key={`${mapping.csvHeader}-${target.key}`}
                              className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs transition-colors ${
                                mapping.targetKeys.includes(target.key)
                                  ? "border-primary/30 bg-primary/5"
                                  : "border-border/50 bg-background hover:bg-muted/20"
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={mapping.targetKeys.includes(target.key)}
                                onChange={() => handleBenchmarkTargetToggle(mapping.csvHeader, target.key)}
                                className="mt-0.5"
                              />
                              <span className="min-w-0">
                                <span className="block font-semibold">{target.label}</span>
                                <span className="block text-[10px] text-muted-foreground">{target.key}</span>
                              </span>
                            </label>
                          ))}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {workflowStrategies.length > 0 && (
                <div className="rounded-xl border border-primary/20 bg-primary/5 p-4">
                  <div className="text-[11px] font-bold uppercase tracking-wide text-primary">Detected workflow strategies</div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {workflowStrategies.map((strategy) => (
                      <span key={strategy.id} className="rounded-full border border-primary/20 bg-card/90 px-3 py-1 text-[11px] font-semibold text-primary">
                        {strategy.label} {"->"} {strategy.rankKey}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setShowBenchmarkMappingDialog(false);
                    if (!parsedBenchmark) setPendingBenchmark(null);
                  }}
                >
                  Cancel
                </Button>
                <Button type="button" onClick={applyBenchmarkMappings}>
                  Apply Benchmark Mapping
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>

        <Dialog open={showAddModelDialog} onOpenChange={(open) => !addingModel && setShowAddModelDialog(open)}>
          <DialogContent className="w-[90vw] sm:max-w-md max-h-[85vh] overflow-y-auto p-5">
            <DialogHeader>
              <DialogTitle className="text-xl font-bold flex items-center gap-2">
                <Plus className="text-primary" size={18} />
                Add LLM Model to Campaign
              </DialogTitle>
            </DialogHeader>

            <div className="space-y-4 mt-2">
              <p className="text-xs text-muted-foreground">
                Enter or search for a model to add to the evaluation dashboard. Adding a new model will trigger evaluations for it across all documents currently in the campaign.
              </p>
              
              <div className="space-y-1.5 relative">
                <label className="text-xs font-bold uppercase tracking-wider text-muted-foreground block">
                  Select Model to Add
                </label>
                <div className="flex gap-2">
                  <Input 
                    type="text"
                    placeholder="Search or type custom model..."
                    value={newModelToAdd}
                    onChange={(e) => {
                      setNewModelToAdd(e.target.value);
                      setShowModelDropdown(true);
                    }}
                    onFocus={() => setShowModelDropdown(true)}
                  />
                </div>

                {/* Autocomplete Dropdown list */}
                {showModelDropdown && (
                  <div className="absolute left-0 right-0 mt-1 max-h-48 overflow-y-auto bg-card border rounded-lg shadow-lg z-50">
                    <div className="flex justify-between items-center px-3 py-1.5 border-b bg-muted/20 text-[10px] uppercase font-bold text-muted-foreground">
                      <span>Suggested Models</span>
                      <button 
                        type="button" 
                        onClick={() => setShowModelDropdown(false)}
                        className="text-muted-foreground hover:text-foreground text-xs"
                      >
                        Close
                      </button>
                    </div>
                    {selectableModels
                      .filter(m => m.toLowerCase().includes(newModelToAdd.toLowerCase()))
                      .map(model => {
                        const isAlreadyPresent = campaign?.model ? campaign.model.split(",").map(m => m.trim()).includes(model) : false;
                        return (
                          <div 
                            key={model}
                            onClick={() => {
                              if (!isAlreadyPresent) {
                                setNewModelToAdd(model);
                              }
                              setShowModelDropdown(false);
                            }}
                            className={`px-3 py-2 text-xs cursor-pointer hover:bg-primary/5 flex items-center justify-between ${isAlreadyPresent ? 'opacity-50 cursor-not-allowed bg-muted/10' : ''}`}
                          >
                            <span>{model}</span>
                            {isAlreadyPresent && <span className="text-[10px] text-muted-foreground">Already in Campaign</span>}
                          </div>
                        );
                      })}
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-3 pt-3 border-t">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setShowAddModelDialog(false);
                    setNewModelToAdd("");
                  }}
                  disabled={addingModel}
                  className="text-xs"
                >
                  Cancel
                </Button>
                <Button 
                  onClick={handleAddModelToCampaign} 
                  disabled={addingModel || !newModelToAdd.trim()} 
                  className="gap-2 text-xs font-bold"
                >
                  {addingModel ? (
                    <>
                      <div className="h-3.5 w-3.5 border-2 border-background border-t-transparent rounded-full animate-spin" />
                      Queueing...
                    </>
                  ) : (
                    "Add & Start Evaluation"
                  )}
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>

        {/* Link Workflow Dialog */}
        <Dialog open={showLinkWorkflowDialog} onOpenChange={(open) => !linkingWorkflow && setShowLinkWorkflowDialog(open)}>
          <DialogContent className="w-[90vw] sm:max-w-lg max-h-[85vh] overflow-y-auto p-5">
            <DialogHeader>
              <DialogTitle className="text-xl font-bold flex items-center gap-2">
                ⚡ Link Workflow to Campaign
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-4 mt-2">
              <p className="text-xs text-muted-foreground">
                When a workflow is linked, every file uploaded to this dashboard will run through the workflow
                <strong> once per selected model</strong> (with model injected). Results populate the dashboard columns automatically.
              </p>

              {campaign?.workflow_id && (
                <div className="flex items-center justify-between border border-primary/20 bg-primary/5 rounded-lg px-3 py-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-primary">Currently linked:</span>
                    <span className="text-xs text-primary font-mono">{workflows.find((w: any) => w.id === campaign.workflow_id)?.name || campaign.workflow_id}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => { setSelectedWorkflowId(""); }}
                    className="text-[11px] text-destructive font-bold hover:underline"
                  >
                    Unlink
                  </button>
                </div>
              )}

              <div className="space-y-1">
                <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Select a Workflow</p>
                {workflows.length === 0 ? (
                  <div className="border rounded-lg p-6 text-center text-xs text-muted-foreground">
                    No workflows found in this workspace. Create one in the Workflows section first.
                  </div>
                ) : (
                  <div className="space-y-1.5 max-h-56 overflow-y-auto">
                    {workflows.filter((wf: any) => wf.status === "published").map((wf: any) => (
                      <div
                        key={wf.id}
                        onClick={() => setSelectedWorkflowId(selectedWorkflowId === wf.id ? "" : wf.id)}
                        className={`border rounded-lg p-3 cursor-pointer transition-all ${selectedWorkflowId === wf.id ? "border-primary/40 bg-primary/5 shadow-sm" : "border-border hover:border-primary/20 hover:bg-muted/20"}`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold">{wf.name}</span>
                          {selectedWorkflowId === wf.id && (
                            <span className="text-[10px] text-primary font-bold bg-primary/10 px-2 py-0.5 rounded-full">Selected</span>
                          )}
                        </div>
                        {wf.description && (
                          <p className="text-[11px] text-muted-foreground mt-0.5 truncate">{wf.description}</p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="bg-muted/30 rounded-lg p-3 space-y-1">
                <p className="text-[11px] text-muted-foreground font-semibold">How it works:</p>
                <ul className="text-[11px] text-muted-foreground space-y-0.5 list-disc list-inside">
                  <li>Each uploaded file runs through the workflow <strong>N times</strong> (once per model)</li>
                  <li>All N model runs happen <strong>in parallel</strong> — separate API keys, no waiting</li>
                  <li>Each run uses max 2 concurrent files (<em>Semaphore(2)</em>) per model</li>
                  <li>Results land in the dashboard columns, side-by-side per model</li>
                </ul>
              </div>

              <div className="flex justify-end gap-3 pt-2 border-t">
                <Button variant="outline" size="sm" onClick={() => setShowLinkWorkflowDialog(false)} disabled={linkingWorkflow}>
                  Cancel
                </Button>
                <Button
                  size="sm"
                  onClick={handleLinkWorkflow}
                  disabled={linkingWorkflow}
                  className="gap-2 font-bold"
                >
                  {linkingWorkflow ? (
                    <><div className="h-3.5 w-3.5 border-2 border-background border-t-transparent rounded-full animate-spin" /> Saving...</>
                  ) : selectedWorkflowId ? "Link Workflow" : "Unlink Workflow"}
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>

        <Dialog open={showLinkDocumentsDialog} onOpenChange={setShowLinkDocumentsDialog}>
          <DialogContent className="w-[96vw] sm:max-w-xl max-h-[85vh] flex flex-col p-5">
            <DialogHeader>
              <DialogTitle className="text-lg font-bold flex items-center gap-2 border-b pb-2">
                <Layers size={18} className="text-primary" />
                Link Workspace Files
              </DialogTitle>
            </DialogHeader>
            
            <p className="text-xs text-muted-foreground my-2">
              Choose the files you want to evaluate on this dashboard. Only the selected files will run through the linked workflow.
            </p>

            <div className="mb-3">
              <Input
                type="text"
                placeholder="Search workspace files by name..."
                value={linkSearchQuery}
                onChange={(e) => setLinkSearchQuery(e.target.value)}
                className="text-xs h-9"
              />
            </div>

            <div className="flex-grow overflow-y-auto border border-border/80 rounded-lg p-2 bg-muted/5 min-h-[300px] max-h-[45vh]">
              {globalDocs.length === 0 ? (
                <p className="text-center text-xs text-muted-foreground py-12">No workspace documents found.</p>
              ) : (() => {
                const unlinkedDocs = globalDocs.filter((gd) => !documents.some((d) => d.document_id === gd.id));
                const filteredUnlinkedDocs = unlinkedDocs.filter((gd) => {
                  if (!linkSearchQuery.trim()) return true;
                  const q = linkSearchQuery.toLowerCase();
                  const nameMatch = gd.filename.toLowerCase().includes(q);
                  const tags = gd.metadata?.tags || [];
                  const tagsMatch = tags.some((t: string) => t.toLowerCase().includes(q));
                  return nameMatch || tagsMatch;
                });

                if (filteredUnlinkedDocs.length === 0) {
                  return <p className="text-center text-xs text-muted-foreground py-12">No matching workspace documents found.</p>;
                }

                // Node definitions
                interface LinkFileNode {
                  type: "file";
                  name: string;
                  document: any;
                }

                interface LinkFolderNode {
                  type: "folder";
                  name: string;
                  path: string;
                  children: { [key: string]: LinkFileNode | LinkFolderNode };
                }

                // Build tree helper
                const root: LinkFolderNode = {
                  type: "folder",
                  name: "",
                  path: "",
                  children: {},
                };

                for (const doc of filteredUnlinkedDocs) {
                  const parts = doc.filename.split("/");
                  let current = root;
                  for (let i = 0; i < parts.length; i++) {
                    const part = parts[i];
                    const isLast = i === parts.length - 1;
                    const currentPath = current.path ? `${current.path}/${part}` : part;
                    if (isLast) {
                      current.children[part] = {
                        type: "file",
                        name: part,
                        document: doc,
                      };
                    } else {
                      if (!current.children[part]) {
                        current.children[part] = {
                          type: "folder",
                          name: part,
                          path: currentPath,
                          children: {},
                        };
                      }
                      current = current.children[part] as LinkFolderNode;
                    }
                  }
                }

                const getDocsInFolder = (node: LinkFolderNode): any[] => {
                  const docs: any[] = [];
                  const traverse = (n: LinkFolderNode) => {
                    for (const key in n.children) {
                      const child = n.children[key];
                      if (child.type === "file") {
                        docs.push(child.document);
                      } else {
                        traverse(child);
                      }
                    }
                  };
                  traverse(node);
                  return docs;
                };

                const toggleFolderSelection = (folderNode: LinkFolderNode) => {
                  const folderDocs = getDocsInFolder(folderNode);
                  const folderDocIds = folderDocs.map(d => d.id);
                  const allSelected = folderDocIds.every(id => selectedGlobalDocIds.includes(id));
                  if (allSelected) {
                    setSelectedGlobalDocIds(prev => prev.filter(id => !folderDocIds.includes(id)));
                  } else {
                    setSelectedGlobalDocIds(prev => {
                      const newSelection = [...prev];
                      folderDocIds.forEach(id => {
                        if (!newSelection.includes(id)) newSelection.push(id);
                      });
                      return newSelection;
                    });
                  }
                };

                const getFolderSelectionState = (folderNode: LinkFolderNode) => {
                  const folderDocs = getDocsInFolder(folderNode);
                  if (folderDocs.length === 0) return { checked: false, indeterminate: false };
                  const selectedCount = folderDocs.filter(d => selectedGlobalDocIds.includes(d.id)).length;
                  return {
                    checked: selectedCount === folderDocs.length,
                    indeterminate: selectedCount > 0 && selectedCount < folderDocs.length
                  };
                };

                const getSortedChildren = (children: { [key: string]: LinkFileNode | LinkFolderNode }) => {
                  return Object.values(children).sort((a, b) => {
                    if (a.type !== b.type) {
                      return a.type === "folder" ? -1 : 1;
                    }
                    return a.name.localeCompare(b.name);
                  });
                };

                // Collapsible folder states for link modal
                const renderTree = (node: LinkFolderNode, depth = 0): React.ReactNode[] => {
                  const sortedChildren = getSortedChildren(node.children);
                  const rows: React.ReactNode[] = [];

                  sortedChildren.forEach((child) => {
                    if (child.type === "folder") {
                      const isExpanded = expandedFolders[child.path] !== false; // default to true
                      const folderDocs = getDocsInFolder(child);
                      const { checked, indeterminate } = getFolderSelectionState(child);

                      rows.push(
                        <div 
                           key={child.path} 
                           className="flex items-center justify-between py-1.5 px-2 hover:bg-muted/40 rounded transition-colors text-xs select-none"
                           style={{ paddingLeft: `${depth * 16 + 8}px` }}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setExpandedFolders(prev => ({ ...prev, [child.path]: !isExpanded }));
                              }}
                              className="p-0.5 hover:bg-muted rounded text-muted-foreground transition-transform"
                            >
                              <svg
                                xmlns="http://www.w3.org/2000/svg"
                                width="12"
                                height="12"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2.5"
                                className={`transition-transform duration-200 ${isExpanded ? "rotate-90" : ""}`}
                              >
                                <polyline points="9 18 15 12 9 6" />
                              </svg>
                            </button>
                            <input
                              type="checkbox"
                              checked={checked}
                              ref={(el) => {
                                if (el) {
                                  el.indeterminate = indeterminate;
                                }
                              }}
                              onChange={() => toggleFolderSelection(child)}
                              className="rounded border-input text-primary focus:ring-ring shrink-0 h-3.5 w-3.5"
                            />
                            <div className="rounded-md bg-primary/10 p-0.5 text-primary">
                              <svg
                                xmlns="http://www.w3.org/2000/svg"
                                width="12"
                                height="12"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2"
                              >
                                <path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z" />
                              </svg>
                            </div>
                            <span className="font-semibold truncate text-foreground/95" title={child.name}>
                              {child.name}
                            </span>
                            <span className="text-[9px] text-muted-foreground bg-muted/80 px-1 rounded">
                              {folderDocs.length}
                            </span>
                          </div>
                        </div>
                      );

                      if (isExpanded) {
                        rows.push(...renderTree(child, depth + 1));
                      }
                    } else {
                      const doc = child.document;
                      const isSelected = selectedGlobalDocIds.includes(doc.id);
                      rows.push(
                        <div 
                          key={doc.id}
                          onClick={() => {
                            if (isSelected) {
                              setSelectedGlobalDocIds(selectedGlobalDocIds.filter((id) => id !== doc.id));
                            } else {
                              setSelectedGlobalDocIds([...selectedGlobalDocIds, doc.id]);
                            }
                          }}
                          className={`flex items-center gap-3 px-2 py-1.5 rounded cursor-pointer hover:bg-muted/40 transition-all text-xs ${
                            isSelected ? "bg-primary/5" : ""
                          }`}
                          style={{ paddingLeft: `${depth * 16 + 28}px` }}
                        >
                          <input 
                            type="checkbox" 
                            checked={isSelected}
                            readOnly
                            className="rounded border-input text-primary focus:ring-ring shrink-0 h-3.5 w-3.5"
                          />
                          <div className="flex-1 truncate">
                            <div className="flex items-center gap-1.5">
                              <div className="rounded bg-muted p-0.5 text-muted-foreground flex-shrink-0">
                                <svg
                                  xmlns="http://www.w3.org/2000/svg"
                                  width="12"
                                  height="12"
                                  viewBox="0 0 24 24"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth="2"
                                >
                                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                                  <polyline points="14 2 14 8 20 8" />
                                  <line x1="16" y1="13" x2="8" y2="13" />
                                  <line x1="16" y1="17" x2="8" y2="17" />
                                  <polyline points="10 9 9 9 8 9" />
                                </svg>
                              </div>
                              <span className="truncate font-medium text-foreground/90" title={doc.filename.split("/").pop()}>
                                {doc.filename.split("/").pop()}
                              </span>
                            </div>
                            {doc.metadata?.tags?.length ? (
                              <div className="text-[10px] text-muted-foreground mt-0.5 pl-6 flex items-center gap-1">
                                <span>Tags:</span>
                                <span className="italic">{doc.metadata.tags.join(", ")}</span>
                              </div>
                            ) : null}
                          </div>
                        </div>
                      );
                    }
                  });

                  return rows;
                };

                return <div className="divide-y divide-border/10">{renderTree(root)}</div>;
              })()}
            </div>

            <div className="flex justify-between items-center pt-3 mt-2 border-t">
              <div className="text-xs text-muted-foreground">
                {selectedGlobalDocIds.length} file{selectedGlobalDocIds.length === 1 ? "" : "s"} selected
              </div>
              <div className="flex gap-3">
                <Button variant="outline" size="sm" onClick={() => setShowLinkDocumentsDialog(false)} disabled={linkingDocs}>
                  Cancel
                </Button>
                <Button size="sm" onClick={handleLinkDocuments} disabled={linkingDocs || selectedGlobalDocIds.length === 0} className="gap-2 font-bold">
                  {linkingDocs ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Layers className="h-3.5 w-3.5" />}
                  Run Selected Files
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>

        {/* Inspect Coded Cell Modal */}
        <Dialog open={selectedCellView !== null} onOpenChange={(open) => !open && setSelectedCellView(null)}>
          <DialogContent className="w-[96vw] sm:max-w-2xl lg:max-w-3xl max-h-[90vh] overflow-y-auto p-6 rounded-xl">
            <DialogHeader className="border-b pb-3 mb-4">
              <DialogTitle className="text-base font-bold flex items-center gap-2">
                <FileText className="text-primary" size={16} />
                Variable Result &amp; Reasoning
              </DialogTitle>
            </DialogHeader>

            {selectedCellView && (
              <div className="space-y-4 text-sm">
                {/* Variable & Model Header Pill Bar */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div className="bg-muted/30 p-2.5 rounded-lg border border-border/30 text-center">
                    <span className="text-[10px] text-muted-foreground uppercase font-bold block mb-0.5">Variable</span>
                    <span className="font-bold text-xs truncate block text-foreground">{selectedCellView.columnName}</span>
                  </div>
                  <div className="bg-muted/30 p-2.5 rounded-lg border border-border/30 text-center">
                    <span className="text-[10px] text-muted-foreground uppercase font-bold block mb-0.5">Model</span>
                    <span className="font-bold text-xs truncate block text-primary">{selectedCellView.modelName}</span>
                  </div>
                  <div className="bg-muted/30 p-2.5 rounded-lg border border-border/30 text-center">
                    <span className="text-[10px] text-muted-foreground uppercase font-bold block mb-0.5">Status</span>
                    <span className="font-bold text-xs truncate block capitalize">{selectedCellView.status}</span>
                  </div>
                  <div className="bg-muted/30 p-2.5 rounded-lg border border-border/30 text-center">
                    <span className="text-[10px] text-muted-foreground uppercase font-bold block mb-0.5">Execution Time</span>
                    <span className="font-bold text-xs truncate block font-mono">
                      {formatDuration(selectedCellView.timing?.total_run_ms || selectedCellView.timing?.workflow_execute_ms)}
                    </span>
                  </div>
                </div>

                {/* Document File Card */}
                <div className="bg-muted/20 p-2.5 rounded-lg border border-border/30 flex items-center justify-between text-xs">
                  <div className="flex items-center gap-2 truncate">
                    <span className="text-[10px] text-muted-foreground uppercase font-bold">Document:</span>
                    <span className="font-medium text-foreground truncate">{selectedCellView.filename}</span>
                  </div>
                </div>

                {/* Economics / Token Usage for this Run */}
                <div className="grid grid-cols-3 gap-2.5 text-xs">
                  <div className="bg-muted/20 p-2 rounded-lg border border-border/20 text-center">
                    <span className="text-[10px] text-muted-foreground uppercase font-bold block mb-0.5">Input Tokens</span>
                    <span className="font-bold text-xs font-mono">{selectedCellView.inputTokens !== undefined && selectedCellView.inputTokens !== null ? selectedCellView.inputTokens.toLocaleString() : "—"}</span>
                  </div>
                  <div className="bg-muted/20 p-2 rounded-lg border border-border/20 text-center">
                    <span className="text-[10px] text-muted-foreground uppercase font-bold block mb-0.5">Output Tokens</span>
                    <span className="font-bold text-xs font-mono">{selectedCellView.outputTokens !== undefined && selectedCellView.outputTokens !== null ? selectedCellView.outputTokens.toLocaleString() : "—"}</span>
                  </div>
                  <div className="bg-muted/20 p-2 rounded-lg border border-border/20 text-center">
                    <span className="text-[10px] text-muted-foreground uppercase font-bold block mb-0.5">Estimated Cost</span>
                    <span className="font-bold text-xs font-mono text-emerald-600 dark:text-emerald-400">{selectedCellView.cost !== undefined && selectedCellView.cost !== null ? `$${selectedCellView.cost.toFixed(4)}` : "—"}</span>
                  </div>
                </div>

                {/* Predicted Value */}
                <div className="space-y-1.5">
                  <span className="text-xs font-bold text-muted-foreground uppercase tracking-wider block">Predicted Value</span>
                  <div className="bg-primary/5 text-primary border border-primary/20 rounded-lg p-3 font-semibold text-sm">
                    {selectedCellView.value}
                  </div>
                </div>

                {selectedCellView.errorMessage && (
                  <div className="space-y-1">
                    <span className="text-xs font-bold text-destructive uppercase tracking-wider block">Run Error</span>
                    <div className="bg-destructive/5 border border-destructive/20 rounded-lg p-3 text-xs whitespace-pre-wrap text-destructive">
                      {selectedCellView.errorMessage}
                    </div>
                  </div>
                )}

                {/* Specific AI Reasoning & Evidence for this column */}
                <div className="space-y-1.5">
                  <span className="text-xs font-bold text-muted-foreground uppercase tracking-wider block">Reasoning &amp; Citations</span>
                  <div className="bg-card border rounded-lg p-4 font-normal text-xs leading-relaxed whitespace-pre-wrap max-h-52 overflow-y-auto shadow-inner text-foreground/90">
                    {selectedCellView.reasoning}
                  </div>
                </div>

                {(selectedCellView.status === "failed" || selectedCellView.status === "suspended_limit" || selectedCellView.status === "missing") && (
                  <div className="flex justify-start">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void handleRetryDocument(selectedCellView.documentId, selectedCellView.modelName)}
                      disabled={retryingDocumentKey === `${selectedCellView.documentId}:${selectedCellView.modelName}`}
                      className="gap-2 text-xs font-bold"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${retryingDocumentKey === `${selectedCellView.documentId}:${selectedCellView.modelName}` ? "animate-spin" : ""}`} />
                      Retry this model for this file
                    </Button>
                  </div>
                )}

                {/* Audit trail history logs */}
                {selectedCellView.history && selectedCellView.history.length > 0 && (
                  <div className="space-y-2 pt-3 border-t">
                    <span className="text-xs font-bold text-muted-foreground uppercase tracking-wider block">Version Audit Trail</span>
                    <div className="space-y-2 max-h-36 overflow-y-auto">
                      {selectedCellView.history.map((h: any, idx: number) => (
                        <div key={idx} className="bg-muted/20 border border-border/10 p-2.5 rounded-md text-[11px] space-y-1">
                          <div className="flex justify-between font-bold text-muted-foreground">
                            <span>Version {h.version || (idx + 1)} ({h.source || "ai"})</span>
                            <span>{h.timestamp ? new Date(h.timestamp).toLocaleString() : ""}</span>
                          </div>
                          <div className="font-semibold text-foreground">Value: {String(h.value)}</div>
                          {h.reasoning && <div className="text-muted-foreground whitespace-pre-wrap">{h.reasoning}</div>}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Modal Footer with Direct Link to Full Workflow Graph */}
                <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-4 border-t border-border mt-4">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      if (selectedCellView.rawDoc) {
                        setSelectedFileWorkflow({
                          doc: selectedCellView.rawDoc,
                          selectedModel: selectedCellView.modelName,
                        });
                        setSelectedCellView(null);
                      }
                    }}
                    className="gap-2 text-xs font-semibold rounded-lg text-primary hover:bg-primary/5 border-primary/30"
                  >
                    <GitBranch className="h-3.5 w-3.5" />
                    Inspect Full Workflow Execution Graph
                    <ArrowRight className="h-3 w-3 text-muted-foreground" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setSelectedCellView(null)}
                    className="text-xs font-semibold px-4"
                  >
                    Close
                  </Button>
                </div>
              </div>
            )}
          </DialogContent>
        </Dialog>

        {/* Full Workflow Execution Graph Modal */}
        {selectedFileWorkflow && (
          <Dialog
            open={selectedFileWorkflow !== null}
            onOpenChange={(open) => {
              if (!open) {
                setSelectedFileWorkflow(null);
                setIsGraphEnlarged(false);
              }
            }}
          >
            <DialogContent
              className={
                isGraphEnlarged
                  ? "!w-[98vw] !max-w-[98vw] !h-[96vh] !max-h-[96vh] p-6 bg-card border rounded-xl shadow-2xl flex flex-col overflow-hidden"
                  : "!w-[94vw] sm:!max-w-4xl lg:!max-w-6xl !h-[88vh] !max-h-[88vh] flex flex-col p-6 overflow-hidden rounded-xl"
              }
            >
              {/* Header */}
              <DialogHeader className="border-b pb-3 mb-3 flex flex-row items-center justify-between gap-4 shrink-0">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="h-8 w-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
                    <GitBranch size={16} />
                  </div>
                  <div className="min-w-0">
                    <DialogTitle className="text-sm font-bold truncate">
                      Workflow Execution: {basename(selectedFileWorkflow.doc.filename)}
                    </DialogTitle>
                    <div className="text-[11px] text-muted-foreground truncate">
                      {selectedFileWorkflow.doc.filename}
                    </div>
                  </div>
                </div>

                {/* Model Selector Dropdown & Enlarge Button */}
                <div className="flex items-center gap-2 shrink-0">
                  <div className="flex items-center gap-1.5 text-xs bg-muted/40 px-2.5 py-1.5 rounded-lg border border-border">
                    <span className="text-[11px] text-muted-foreground font-semibold">Model:</span>
                    <select
                      value={selectedFileWorkflow.selectedModel}
                      onChange={(e) =>
                        setSelectedFileWorkflow((prev) =>
                          prev ? { ...prev, selectedModel: e.target.value } : null
                        )
                      }
                      className="bg-transparent text-xs font-bold text-primary focus:outline-none cursor-pointer"
                    >
                      {campaignModels.map((m) => (
                        <option key={m} value={m} className="bg-card text-foreground">
                          {m}
                        </option>
                      ))}
                    </select>
                  </div>

                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setIsGraphEnlarged(!isGraphEnlarged)}
                    className="h-8 gap-1.5 text-xs rounded-lg border-border"
                  >
                    {isGraphEnlarged ? (
                      <>
                        <Minimize2 size={13} /> Exit Fullscreen
                      </>
                    ) : (
                      <>
                        <Maximize2 size={13} /> Enlarge View
                      </>
                    )}
                  </Button>
                </div>
              </DialogHeader>

              {/* Execution Summary Bar */}
              {(() => {
                const run = getModelRun(selectedFileWorkflow.doc, selectedFileWorkflow.selectedModel);
                return isGraphEnlarged ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-1.5 mb-2 rounded-lg bg-muted/20 border border-border/40 text-[11px] shrink-0">
                    <div className="flex items-center gap-3">
                      <span className="font-semibold text-muted-foreground">Status: <span className="text-foreground capitalize font-bold">{run.status || selectedFileWorkflow.doc.status || "Completed"}</span></span>
                      <span className="text-muted-foreground/50">•</span>
                      <span className="font-semibold text-muted-foreground">Tokens: <span className="font-mono text-foreground">{run.input_tokens ? run.input_tokens.toLocaleString() : "—"} in / {run.output_tokens ? run.output_tokens.toLocaleString() : "—"} out</span></span>
                      <span className="text-muted-foreground/50">•</span>
                      <span className="font-semibold text-muted-foreground">Cost: <span className="font-mono text-emerald-600 dark:text-emerald-400 font-bold">{run.cost !== undefined ? `$${run.cost.toFixed(4)}` : "—"}</span></span>
                      <span className="text-muted-foreground/50">•</span>
                      <span className="font-semibold text-muted-foreground">Duration: <span className="font-mono text-foreground font-semibold">{formatDuration(run.timing?.total_run_ms || run.timing?.workflow_execute_ms)}</span></span>
                    </div>
                    <span className="text-[10px] text-muted-foreground">Hover nodes for thinking preview • Click node to inspect details</span>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pb-3 mb-3 border-b border-border text-xs shrink-0">
                    <div className="bg-muted/30 p-2 rounded-lg border border-border/30 text-center">
                      <span className="text-[10px] text-muted-foreground uppercase font-bold block mb-0.5">Status</span>
                      <span className="font-bold text-xs truncate block capitalize">{run.status || selectedFileWorkflow.doc.status || "Completed"}</span>
                    </div>
                    <div className="bg-muted/30 p-2 rounded-lg border border-border/30 text-center">
                      <span className="text-[10px] text-muted-foreground uppercase font-bold block mb-0.5">Input Tokens</span>
                      <span className="font-bold text-xs font-mono">{run.input_tokens ? run.input_tokens.toLocaleString() : "—"}</span>
                    </div>
                    <div className="bg-muted/30 p-2 rounded-lg border border-border/30 text-center">
                      <span className="text-[10px] text-muted-foreground uppercase font-bold block mb-0.5">Output Tokens</span>
                      <span className="font-bold text-xs font-mono">{run.output_tokens ? run.output_tokens.toLocaleString() : "—"}</span>
                    </div>
                    <div className="bg-muted/30 p-2 rounded-lg border border-border/30 text-center">
                      <span className="text-[10px] text-muted-foreground uppercase font-bold block mb-0.5">Cost</span>
                      <span className="font-bold text-xs font-mono text-emerald-600 dark:text-emerald-400">{run.cost !== undefined ? `$${run.cost.toFixed(4)}` : "—"}</span>
                    </div>
                    <div className="bg-muted/30 p-2 rounded-lg border border-border/30 text-center">
                      <span className="text-[10px] text-muted-foreground uppercase font-bold block mb-0.5">Duration</span>
                      <span className="font-bold text-xs font-mono">{formatDuration(run.timing?.total_run_ms || run.timing?.workflow_execute_ms)}</span>
                    </div>
                  </div>
                );
              })()}

              {/* The Visual Interactive Execution Graph */}
              {(() => {
                const run = getModelRun(selectedFileWorkflow.doc, selectedFileWorkflow.selectedModel);
                const trace = (run.trace && run.trace.length > 0) ? run.trace : (selectedFileWorkflow.doc.workflow_trace || []);
                const context = run.context && Object.keys(run.context).length > 0 ? run.context : (selectedFileWorkflow.doc.workflow_context || {});

                return (
                  <div className="flex-1 min-h-0 w-full rounded-xl border border-border bg-muted/10 overflow-hidden relative">
                    {linkedWorkflowDefinition ? (
                      <WorkflowTraceGraph
                        definition={linkedWorkflowDefinition}
                        trace={trace}
                        context={context}
                      />
                    ) : (
                      <div className="flex items-center justify-center h-full text-xs text-muted-foreground p-8 text-center">
                        Workflow definition is loading...
                      </div>
                    )}
                  </div>
                );
              })()}
            </DialogContent>
          </Dialog>
        )}

        <ConfirmationDialog
          open={deleteCampaignId !== null}
          onOpenChange={(open) => !open && setDeleteCampaignId(null)}
          title="Delete Model Comparison Campaign"
          description="Are you sure you want to delete this comparison campaign? All multi-model classifications and spreadsheet data will be lost."
          onConfirm={executeDeleteCampaign}
          confirmText="Delete"
          variant="destructive"
        />
      </main>
    </div>
  );
}
