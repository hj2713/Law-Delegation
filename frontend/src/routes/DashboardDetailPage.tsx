import { useState, useEffect, useRef, useMemo } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { AssistantRuntimeProvider, useExternalStoreRuntime, type ThreadMessageLike } from "@assistant-ui/react";
import { useAuthContext } from "@/context/AuthContext";
import { WorkspaceNavigation } from "@/components/workspace/WorkspaceNavigation";
import { useChat } from "@/hooks/useChat";
import { Thread, type ThreadComponents } from "@/components/assistant-ui/elements/thread.aui";
import { ResearchComposerContext, type ResearchDocument } from "@/components/chat/researchChat";
import { CampaignResearchWelcome, PinnedDocuments, ResearchComposerInput, ResearchRetrieval, ResearchUserText, ResearchWaiting } from "@/components/chat/ResearchChatSlots";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { Message } from "@/types/message";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "sonner";
import { API_BASE_URL } from "@/constants";
import { 
  ArrowLeft, RefreshCw, Download, MessageSquare, 
  Eye, AlertCircle, X, AlertTriangle,
  CheckCircle, Loader2, Sparkles, Plus, BookOpen, Layers, Edit, Info, GitBranch, Trash2, Coins, FileJson
} from "lucide-react";
import { cn } from "@/lib/utils";
import { ColumnDependencySelector } from "@/components/dashboard/ColumnDependencySelector";
import { useAvailableModels } from "@/hooks/useAvailableModels";
import { downloadCsv, downloadJson, sanitizeFilename } from "@/utils/download";
import { workflowApi } from "@/lib/workflowApi";
import {
  ConfusionMatrixHeatmap,
  DelegationConfusionCard,
  RankDistributionChart,
  StatisticalRigorBadges,
  type DelegationBinaryMetrics,
  type RankAgreementMetrics,
} from "@/components/analytics/BenchmarkCharts";

interface Campaign {
  id: string;
  workspace_id: string;
  name: string;
  description: string;
  prompt: string;
  schema: { name: string; type: string; description?: string; options?: string[]; prompt?: string; depends_on?: string[]; prompt_version?: number; prompt_history?: any[] }[];
  model?: string;
  dashboard_type?: "campaign" | "workflow";
  workflow_id?: string;
  workflow_source?: string;
  workflow_version?: number;
  workflow_revision?: number;
}

interface CampaignDocument {
  document_id: string;
  filename: string;
  file_size: number;
  status: "pending" | "processing" | "completed" | "failed";
  coded_values: Record<string, any>;
  error_message?: string;
  error_type?: "API_FAILURE" | "COMPREHENSION_FAILURE" | "EXTRACTION_FAILURE";
  tags: string[];
  current_step?: number;
  total_steps?: number;
  workflow_trace?: any[];
  workflow_context?: Record<string, any>;
}

type CampaignChatMessage = Pick<Message, "id" | "role" | "content" | "created_at" | "toolCall"> & {
  streaming?: boolean;
};

function toCampaignThreadMessage(message: CampaignChatMessage): ThreadMessageLike {
  return {
    id: message.id,
    role: message.role,
    content: message.content,
    createdAt: new Date(message.created_at),
    ...(message.role === "assistant" && {
      status: message.streaming ? { type: "running" } : { type: "complete", reason: "stop" },
      metadata: { custom: { toolCall: message.toolCall } },
    }),
  };
}

const campaignChatComponents: ThreadComponents = {
  Welcome: CampaignResearchWelcome,
  UserText: ResearchUserText,
  AssistantExtra: ResearchRetrieval,
  Indicator: ResearchWaiting,
  ComposerInput: ResearchComposerInput,
  ComposerDetails: PinnedDocuments,
};

interface CampaignStatusSummary {
  total: number;
  pending: number;
  processing: number;
  completed: number;
  failed: number;
}

type BenchmarkRow = Record<string, string>;

interface ProfessorBenchmarkMismatch {
  document_id: string;
  filename: string;
  split: string;
  expected_delegate_law: boolean | null;
  predicted_delegate_law: boolean | null;
  expected_discretion_rank: number | null;
  predicted_discretion_rank: number | null;
  rank_difference: number | null;
  exact_rank_match: boolean;
  within_one_rank: boolean;
  model_rationale?: string | null;
  likely_mismatch_reason: string;
}

interface ProfessorBenchmarkSplitMetrics {
  matched_rows: number;
  rank_total: number;
  exact_rank_matches: number;
  exact_rank_accuracy: number | null;
  within_one_rank_matches: number;
  within_one_rank_accuracy: number | null;
  mean_absolute_error: number | null;
}

interface ProfessorBenchmarkSummary {
  benchmark_name: string;
  benchmark_rows: number;
  dashboard_rows: number;
  matched_rows: number;
  missing_dashboard_rows: number;
  source_set: string;
  source_alignment: string;
  source_warning: string;
  delegate_total: number;
  delegate_matches: number;
  delegate_accuracy: number | null;
  rank_total: number;
  exact_rank_matches: number;
  exact_rank_accuracy: number | null;
  within_one_rank_matches: number;
  within_one_rank_accuracy: number | null;
  mean_absolute_error: number | null;
  split_metrics: Record<string, ProfessorBenchmarkSplitMetrics>;
  confusion_matrix: Record<string, Record<string, number>>;
  mismatches: ProfessorBenchmarkMismatch[];
  rank_agreement?: RankAgreementMetrics | null;
  delegation_metrics?: DelegationBinaryMetrics | null;
  expected_rank_distribution?: Record<string, number> | null;
  predicted_rank_distribution?: Record<string, number> | null;
}

function renderOutputs(outputs: Record<string, any>) {
  if (!outputs || Object.keys(outputs).length === 0) {
    return <div className="mt-2.5 text-[11px] text-muted-foreground italic bg-muted/20 rounded-lg p-3 border border-border/40">No output values generated by this node.</div>;
  }

  const formatKey = (key: string) => {
    return key
      .split(/[_-]/)
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(" ");
  };

  const renderValue = (value: any) => {
    if (value === null || value === undefined) {
      return <span className="text-muted-foreground italic">None</span>;
    }
    if (typeof value === "boolean") {
      return value ? (
        <span className="inline-flex items-center rounded bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-600 border border-emerald-500/20">
          True
        </span>
      ) : (
        <span className="inline-flex items-center rounded bg-destructive/10 px-2 py-0.5 text-[10px] font-semibold text-destructive border border-destructive/20">
          False
        </span>
      );
    }
    if (Array.isArray(value)) {
      if (value.length === 0) return <span className="text-muted-foreground italic">Empty List</span>;
      return (
        <ul className="list-disc pl-4 space-y-1 mt-1 text-muted-foreground text-[11px]">
          {value.map((item, idx) => (
            <li key={idx} className="break-words">
              {typeof item === "object" ? JSON.stringify(item) : String(item)}
            </li>
          ))}
        </ul>
      );
    }
    if (typeof value === "object") {
      return (
        <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded bg-muted/50 p-2 text-[10px] leading-relaxed font-mono">
          {JSON.stringify(value, null, 2)}
        </pre>
      );
    }
    const strValue = String(value);
    if (strValue.length > 80) {
      return <p className="mt-1 text-muted-foreground leading-relaxed whitespace-pre-wrap break-words text-[11px]">{strValue}</p>;
    }
    return <span className="font-semibold text-foreground break-words">{strValue}</span>;
  };

  return (
    <div className="mt-3 space-y-2.5 rounded-lg bg-muted/20 p-3 border border-border/40 text-xs">
      {Object.entries(outputs).map(([key, value]) => (
        <div key={key} className="flex flex-col gap-0.5 border-b border-border/10 pb-2 last:border-0 last:pb-0">
          <span className="font-bold text-[10px] tracking-wide text-muted-foreground uppercase">{formatKey(key)}</span>
          <div className="mt-0.5">{renderValue(value)}</div>
        </div>
      ))}
    </div>
  );
}

export function DashboardDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { session } = useAuthContext();
  const { availableModels, loading: modelsLoading } = useAvailableModels();
  const jwt = session?.access_token ?? "";

  // Data States
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [usageStats, setUsageStats] = useState<{ total_cost: number; input_tokens: number; output_tokens: number } | null>(null);
  const [docs, setDocs] = useState<CampaignDocument[]>([]);
  const [documentPage, setDocumentPage] = useState(1);
  const [documentPageCount, setDocumentPageCount] = useState(1);
  const [campaignDocumentTotal, setCampaignDocumentTotal] = useState(0);
  const [globalDocs, setGlobalDocs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [polling, setPolling] = useState(false);
  const [statusSummary, setStatusSummary] = useState<CampaignStatusSummary>({ total: 0, pending: 0, processing: 0, completed: 0, failed: 0 });
  const lastPageRefreshRef = useRef(0);
  const prevStatusSummaryRef = useRef<CampaignStatusSummary | null>(null);

  // Selection states
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [deletingDocs, setDeletingDocs] = useState(false);

  // Clear selection on page/docs change
  useEffect(() => {
    setSelectedDocIds([]);
  }, [docs, documentPage]);

  // Bulk unlink documents from campaign
  const handleDeleteSelectedDocs = async () => {
    if (selectedDocIds.length === 0) return;
    if (!window.confirm(`Are you sure you want to remove the ${selectedDocIds.length} selected document(s) from this campaign dashboard? This does not delete the original files from storage.`)) {
      return;
    }
    setDeletingDocs(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/dashboards/${id}/documents/bulk-delete`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${jwt}`,
        },
        body: JSON.stringify({ document_ids: selectedDocIds }),
      });
      if (!res.ok) throw new Error("Failed to delete documents");
      toast.success(`Removed ${selectedDocIds.length} document(s) from the dashboard`);
      setSelectedDocIds([]);
      fetchDocuments();
    } catch (err) {
      console.error(err);
      toast.error("Failed to remove selected documents");
    } finally {
      setDeletingDocs(false);
    }
  };

  // Inline single document unlink
  const handleDeleteIndividualDoc = async (docId: string, filename: string) => {
    const displayFilename = filename.split("/").pop() || "document";
    if (!window.confirm(`Are you sure you want to remove "${displayFilename}" from this campaign dashboard? This does not delete the original file from storage.`)) {
      return;
    }
    try {
      const res = await fetch(`${API_BASE_URL}/api/dashboards/${id}/documents/bulk-delete`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${jwt}`,
        },
        body: JSON.stringify({ document_ids: [docId] }),
      });
      if (!res.ok) throw new Error("Failed to delete document");
      toast.success(`Removed "${displayFilename}" from the dashboard`);
      setSelectedDocIds(prev => prev.filter(id => id !== docId));
      fetchDocuments();
    } catch (err) {
      console.error(err);
      toast.error(`Failed to remove "${displayFilename}"`);
    }
  };

  // UI Panels
  const [rightPanel, setRightPanel] = useState<"none" | "preview" | "chat">("none");
  const [previewDocId, setPreviewDocId] = useState<string | null>(null);
  const [previewText, setPreviewText] = useState<string>("");
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [showPromptModal, setShowPromptModal] = useState(false);

  // Link Modal State
  const [showLinkModal, setShowLinkModal] = useState(false);
  const [selectedGlobalDocIds, setSelectedGlobalDocIds] = useState<string[]>([]);
  const [linkSearchQuery, setLinkSearchQuery] = useState("");
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  const [errorDoc, setErrorDoc] = useState<CampaignDocument | null>(null);

  // Column Reordering state
  const [orderedColumns, setOrderedColumns] = useState<{ name: string; type: string; description?: string; options?: string[]; prompt?: string; depends_on?: string[] }[]>([]);

  // Column Widths for resizing
  const [colWidths, setColWidths] = useState<Record<string, number>>({
    filename: 250,
    status: 130,
  });

  // Campaign settings states (for Manage Columns modal)
  const [campaignName, setCampaignName] = useState("");
  const [campaignDesc, setCampaignDesc] = useState("");
  const [campaignPromptText, setCampaignPromptText] = useState("");
  const [showSchemaModal, setShowSchemaModal] = useState(false);
  const [selectedColumnInfo, setSelectedColumnInfo] = useState<{ name: string; type: string; description?: string; options?: string[]; prompt?: string; depends_on?: string[] } | null>(null);
  const [schemaFields, setSchemaFields] = useState<{ name: string; type: string; description?: string; options?: string[]; options_raw?: string; prompt?: string; depends_on?: string[] }[]>([]);

  // Cell override / editing state dialog modal
  const [showEditCellModal, setShowEditCellModal] = useState(false);
  const [editCellData, setEditCellData] = useState<{
    docId: string;
    colName: string;
    filename: string;
    value: string;
    reasoning: string;
    options?: string[];
    history?: any[];
  } | null>(null);
  const [editCellVal, setEditCellVal] = useState("");
  const [editCellReasoning, setEditCellReasoning] = useState("");
  const [editCellModalSize, setEditCellModalSize] = useState<'standard' | 'wide' | 'full'>('wide');
  const [reevalFeedback, setReevalFeedback] = useState("");
  const [reevalLoading, setReevalLoading] = useState(false);

  const [selectedCellView, setSelectedCellView] = useState<{ filename: string; columnName: string; value: string; reasoning?: string } | null>(null);
  const [workflowTraceDoc, setWorkflowTraceDoc] = useState<CampaignDocument | null>(null);
  const [loadingTraceDocId, setLoadingTraceDocId] = useState<string | null>(null);

  // Workflow Trace Resizable Modal States
  const [traceModalWidth, setTraceModalWidth] = useState<number>(() => typeof window !== "undefined" ? Math.min(1152, window.innerWidth * 0.94) : 1152);
  const [traceModalHeight, setTraceModalHeight] = useState<number>(() => typeof window !== "undefined" ? Math.min(800, window.innerHeight * 0.85) : 800);

  const handleModalResizeWidth = (e: React.MouseEvent, fromLeft = false) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startWidth = traceModalWidth;

    const handleMouseMove = (moveEvent: MouseEvent) => {
      const deltaX = moveEvent.clientX - startX;
      const multiplier = fromLeft ? -2 : 2;
      const newWidth = Math.max(500, Math.min(window.innerWidth * 0.98, startWidth + deltaX * multiplier));
      setTraceModalWidth(newWidth);
    };

    const handleMouseUp = () => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
    };

    document.addEventListener("mousemove", handleMouseMove);
    document.addEventListener("mouseup", handleMouseUp);
  };

  const handleModalResizeHeight = (e: React.MouseEvent, fromTop = false) => {
    e.preventDefault();
    e.stopPropagation();
    const startY = e.clientY;
    const startHeight = traceModalHeight;

    const handleMouseMove = (moveEvent: MouseEvent) => {
      const deltaY = moveEvent.clientY - startY;
      const multiplier = fromTop ? -2 : 2;
      const newHeight = Math.max(300, Math.min(window.innerHeight * 0.95, startHeight + deltaY * multiplier));
      setTraceModalHeight(newHeight);
    };

    const handleMouseUp = () => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
    };

    document.addEventListener("mousemove", handleMouseMove);
    document.addEventListener("mouseup", handleMouseUp);
  };

  const handleModalResizeCorner = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startY = e.clientY;
    const startWidth = traceModalWidth;
    const startHeight = traceModalHeight;

    const handleMouseMove = (moveEvent: MouseEvent) => {
      const deltaX = moveEvent.clientX - startX;
      const deltaY = moveEvent.clientY - startY;
      const newWidth = Math.max(500, Math.min(window.innerWidth * 0.98, startWidth + deltaX * 2));
      const newHeight = Math.max(300, Math.min(window.innerHeight * 0.95, startHeight + deltaY * 2));
      setTraceModalWidth(newWidth);
      setTraceModalHeight(newHeight);
    };

    const handleMouseUp = () => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
    };

    document.addEventListener("mousemove", handleMouseMove);
    document.addEventListener("mouseup", handleMouseUp);
  };

  // Chat State
  const [chatThreadId, setChatThreadId] = useState<string | null>(null);
  const [pinnedCampaignDocuments, setPinnedCampaignDocuments] = useState<ResearchDocument[]>([]);
  const { messages, loading: chatLoading, streaming, draftContent, activeTool, sendMessage, stopGeneration } = useChat(chatThreadId);
  const campaignResearchDocuments = useMemo<ResearchDocument[]>(() => docs
    .filter(({ status }) => status === "completed" || status === "failed")
    .map(({ document_id, filename, status }) => ({ id: document_id, filename, status })), [docs]);
  const campaignThreadMessages = useMemo<CampaignChatMessage[]>(() => {
    const lastMessage = messages.at(-1);
    if (!streaming || lastMessage?.role !== "user") return messages;
    return [...messages, {
      id: `draft:${lastMessage.id}`,
      role: "assistant",
      content: draftContent,
      created_at: lastMessage.created_at,
      streaming: true,
      toolCall: activeTool ?? undefined,
    }];
  }, [activeTool, draftContent, messages, streaming]);
  const campaignChatRuntime = useExternalStoreRuntime({
    messages: campaignThreadMessages,
    convertMessage: toCampaignThreadMessage,
    isRunning: streaming,
    isLoading: chatLoading,
    isDisabled: chatLoading || !jwt,
    onNew: async (message) => {
      const text = message.content.flatMap((part) => part.type === "text" ? [part.text] : []).join("").trim();
      if (!text) return;
      const pinnedNames = pinnedCampaignDocuments.map(({ filename }) => filename.split("/").pop()).join(", ");
      const messageText = pinnedNames
        ? `[Pinned Files: ${pinnedNames}]\n\n---PINNED_BOUNDARY---\n\n${text}`
        : text;
      try {
        const newThreadId = await sendMessage(
          messageText,
          chatThreadId ?? undefined,
          pinnedCampaignDocuments.map(({ id }) => id),
          id,
        );
        if (newThreadId && !chatThreadId) setChatThreadId(newThreadId);
        setPinnedCampaignDocuments([]);
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return;
        toast.error("Chat streaming failed");
      }
    },
    onCancel: async () => stopGeneration(),
  });
  const isWorkflowDashboard = campaign?.dashboard_type === "workflow";
  const dashboardWorkspaceId = campaign?.workspace_id || "PRODUCTION";

  // Drag and Drop Upload State
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [linkingDocs, setLinkingDocs] = useState(false);
  const [regeneratingSchema, setRegeneratingSchema] = useState(false);
  const [retryingFailed, setRetryingFailed] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Benchmark Comparison States
  const [parsedBenchmark, setParsedBenchmark] = useState<{ headers: string[]; rows: BenchmarkRow[] } | null>(null);
  const [benchmarkDocuments, setBenchmarkDocuments] = useState<CampaignDocument[]>([]);
  const [benchmarkCoverage, setBenchmarkCoverage] = useState<{ matched: number; missing: number } | null>(null);
  const [showBenchmarkComparison, setShowBenchmarkComparison] = useState(false);
  const [benchmarkAccuracy, setBenchmarkAccuracy] = useState<{
    total: number;
    matches: number;
    percent: number;
    columns?: Record<string, { matches: number; total: number; percent: number }>;
  } | null>(null);
  const [professorBenchmark, setProfessorBenchmark] = useState<ProfessorBenchmarkSummary | null>(null);
  const [loadingProfessorBenchmark, setLoadingProfessorBenchmark] = useState(false);
  const [exportingBundle, setExportingBundle] = useState(false);
  const benchmarkInputRef = useRef<HTMLInputElement>(null);

  // Intentional Hover Tooltip States
  const [hoveredCell, setHoveredCell] = useState<{ docId: string; colName: string } | null>(null);
  const hoverTimeoutRef = useRef<any>(null);


  // Duplicate file detection modal
  const [pendingUploadFiles, setPendingUploadFiles] = useState<File[]>([]);
  const [duplicateFiles, setDuplicateFiles] = useState<string[]>([]);
  const [showDuplicateModal, setShowDuplicateModal] = useState(false);
  const [selectedForRecompute, setSelectedForRecompute] = useState<Set<string>>(new Set());

  // Fetch campaign info
  const fetchCampaign = async () => {
    try {
      const res = await fetch(`${API_BASE_URL}/api/dashboards/${id}`, {
        headers: { Authorization: `Bearer ${jwt}` },
      });
      if (!res.ok) throw new Error("Campaign not found");
      const data = await res.json();
      setCampaign(data);
    } catch (err) {
      console.error(err);
      toast.error("Failed to load campaign metadata");
      navigate("/dashboard");
    }
  };

  // Fetch campaign usage stats
  const fetchCampaignUsage = async () => {
    if (!id || !jwt) return;
    try {
      const res = await fetch(`${API_BASE_URL}/api/usage/stats?timeframe=all&campaign_id=${id}`, {
        headers: { Authorization: `Bearer ${jwt}` },
      });
      if (res.ok) {
        const data = await res.json();
        setUsageStats(data.summary);
      }
    } catch (err) {
      console.error("Failed to load campaign usage stats:", err);
    }
  };

  // Fetch campaign's chat thread
  const fetchCampaignThread = async () => {
    try {
      const res = await fetch(`${API_BASE_URL}/api/threads/campaign/${id}`, {
        headers: { Authorization: `Bearer ${jwt}` },
      });
      if (!res.ok) throw new Error("Failed to fetch campaign thread");
      const data = await res.json();
      if (data && data.id) {
        setChatThreadId(data.id);
      } else {
        setChatThreadId(null);
      }
    } catch (err) {
      console.error("Failed to load campaign chat thread:", err);
      setChatThreadId(null);
    }
  };

  // Sync columns with campaign schema once loaded
  useEffect(() => {
    if (campaign) {
      if (campaign.schema) {
        setOrderedColumns(campaign.schema);
        setSchemaFields(campaign.schema);
      }
      setCampaignName(campaign.name || "");
      setCampaignDesc(campaign.description || "");
      setCampaignPromptText(campaign.prompt || "");
    }
  }, [campaign]);

  // Adjust trace modal size to window height/width dynamically on open
  useEffect(() => {
    if (workflowTraceDoc && typeof window !== "undefined") {
      const clampWidth = Math.min(1152, window.innerWidth * 0.94);
      const clampHeight = Math.min(800, window.innerHeight * 0.85);
      setTraceModalWidth(clampWidth);
      setTraceModalHeight(clampHeight);
    }
  }, [workflowTraceDoc]);

  // Fetch documents linked to campaign
  const fetchDocuments = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/dashboards/${id}/documents/page?page=${documentPage}&page_size=50`, {
        headers: { Authorization: `Bearer ${jwt}` },
      });
      if (!res.ok) throw new Error("Failed to fetch documents");
      const data = await res.json();
      setDocs(data.items);
      setCampaignDocumentTotal(data.total);
      setDocumentPageCount(data.pages);
      if (documentPage > data.pages) setDocumentPage(data.pages);
      lastPageRefreshRef.current = Date.now();
    } catch (err) {
      console.error(err);
      toast.error("Failed to load campaign documents");
    } finally {
      if (!silent) setLoading(false);
    }
  };

  const fetchStatusSummary = async (): Promise<CampaignStatusSummary | null> => {
    try {
      const res = await fetch(`${API_BASE_URL}/api/dashboards/${id}/documents/status-summary`, {
        headers: { Authorization: `Bearer ${jwt}` },
      });
      if (!res.ok) throw new Error("Failed to fetch campaign status");
      const summary: CampaignStatusSummary = await res.json();
      setStatusSummary(summary);
      setCampaignDocumentTotal(summary.total);
      setPolling(summary.pending > 0 || summary.processing > 0);
      return summary;
    } catch (err) {
      console.error("Failed to fetch campaign status summary", err);
      return null;
    }
  };

  // Fetch global workspace documents for Linking
  const fetchGlobalDocuments = async () => {
    try {
      const res = await fetch(`${API_BASE_URL}/api/documents?lightweight=true`, {
        headers: { Authorization: `Bearer ${jwt}` },
      });
      if (!res.ok) throw new Error("Failed to fetch global documents");
      const data = await res.json();
      setGlobalDocs(data);
    } catch (err) {
      console.error(err);
    }
  };

  // Initialization - campaign metadata, thread, and usage on load
  useEffect(() => {
    if (id && jwt) {
      void fetchCampaign();
      void fetchStatusSummary();
      void fetchCampaignThread();
      void fetchCampaignUsage();
    }
  }, [id, jwt]);

  // Fetch documents whenever campaign ID, token, or page changes
  useEffect(() => {
    if (id && jwt) {
      void fetchDocuments();
    }
  }, [id, jwt, documentPage]);

  // Fetch global workspace documents lazily only when link modal is opened
  useEffect(() => {
    if (showLinkModal && id && jwt) {
      void fetchGlobalDocuments();
    }
  }, [showLinkModal, id, jwt]);

  // Reset link search query on close
  useEffect(() => {
    if (!showLinkModal) {
      setLinkSearchQuery("");
    }
  }, [showLinkModal]);

  // Poll a tiny aggregate endpoint while coding is active. Refresh the visible
  // rows only when active items change or complete.
  useEffect(() => {
    let cancelled = false;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    if (!polling || !id || !jwt) return;

    const poll = async () => {
      const summary = await fetchStatusSummary();
      if (cancelled || !summary) return;
      const active = summary.pending > 0 || summary.processing > 0;
      const prev = prevStatusSummaryRef.current;
      prevStatusSummaryRef.current = summary;

      const now = Date.now();
      const finishedChanged =
        !prev ||
        prev.completed !== summary.completed ||
        prev.failed !== summary.failed ||
        prev.total !== summary.total;
      const periodicRefreshDue = now - lastPageRefreshRef.current > 20000;

      // Only re-fetch document rows if something finished, count changed, run completed, or 20s elapsed
      if (finishedChanged || !active || periodicRefreshDue) {
        await fetchDocuments(true);
        void fetchCampaignUsage();
        lastPageRefreshRef.current = now;
      }

      if (active && !cancelled) {
        timeoutId = setTimeout(poll, 5000);
      }
    };

    timeoutId = setTimeout(poll, 5000);
    return () => {
      cancelled = true;
      if (timeoutId) clearTimeout(timeoutId);
    };
  }, [polling, id, jwt]);

  // Fetch document plain text content for Preview
  const loadDocPreview = async (docId: string) => {
    setLoadingPreview(true);
    setPreviewDocId(docId);
    setRightPanel("preview");
    setPreviewText("");
    try {
      const res = await fetch(`${API_BASE_URL}/api/documents/${docId}/content`, {
        headers: { Authorization: `Bearer ${jwt}` },
      });
      if (!res.ok) throw new Error("Failed to load file");
      const blob = await res.blob();
      
      // Attempt plain text read
      const text = await blob.text();
      setPreviewText(text);
    } catch (err) {
      console.error(err);
      setPreviewText(`Error reading text extraction: File may not be fully ingested yet.`);
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleUpdateModel = async (newModel: string) => {
    if (!campaign) return;
    try {
      const res = await fetch(`${API_BASE_URL}/api/dashboards/${id}`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${jwt}`,
        },
        body: JSON.stringify({
          name: campaign.name,
          description: campaign.description,
          prompt: campaign.prompt,
          schema: campaign.schema,
          model: newModel,
        }),
      });
      if (!res.ok) throw new Error("Failed to update campaign model");
      const data = await res.json();
      setCampaign(data);
      toast.success(`Campaign model updated to ${newModel}`);
    } catch (err: any) {
      console.error(err);
      toast.error(err.message || "Failed to update campaign model");
    }
  };

  // Open Manage Columns / Schema modal
  const openSchemaModal = () => {
    if (campaign) {
      setCampaignName(campaign.name || "");
      setCampaignDesc(campaign.description || "");
      setCampaignPromptText(campaign.prompt || "");
      const mapped = (campaign.schema || []).map(col => ({
        ...col,
        options_raw: col.options ? col.options.join(", ") : "",
        depends_on: col.depends_on || []
      }));
      setSchemaFields(mapped as any);
      setShowSchemaModal(true);
    }
  };

  // Helper to update a schema field in the local state array
  const updateSchemaField = (index: number, key: string, value: any) => {
    setSchemaFields(prev => {
      const previousName = prev[index]?.name;
      return prev.map((col, idx) => {
        if (idx !== index) return col;
        return { ...col, [key]: value };
      }).map((col, idx) => {
        if (key !== "name" || idx <= index || !previousName) return col;
        return {
          ...col,
          depends_on: (col.depends_on || []).map((dependency) => dependency === previousName ? value : dependency),
        };
      });
    });
  };

  // Handle campaign schema and settings update
  const handleSchemaSave = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      // Validate column names
      const columnNames = schemaFields.map((col) => col.name.trim());
      if (new Set(columnNames).size !== columnNames.length) {
        toast.error("Every column must have a unique name.");
        return;
      }
      for (const [index, col] of schemaFields.entries()) {
        if (!col.name.trim()) {
          toast.error("Column names cannot be blank.");
          return;
        }
        if (!/^[a-zA-Z0-9_]+$/.test(col.name)) {
          toast.error(`Column name "${col.name}" is invalid. Use letters, numbers, and underscores only.`);
          return;
        }
        const priorNames = new Set(columnNames.slice(0, index));
        const invalidDependency = (col.depends_on || []).find((dependency) => !priorNames.has(dependency));
        if (invalidDependency) {
          toast.error(`"${col.name}" can only use outputs from an earlier step. Remove "${invalidDependency}" or move that rule earlier.`);
          return;
        }
      }

      const formattedSchema = schemaFields.map(col => {
        const { options_raw, ...rest } = col as any;
        const optionsList = options_raw
          ? options_raw.split(",").map((s: string) => s.trim()).filter((s: string) => s.length > 0)
          : col.options;
        return {
          ...rest,
          prompt: col.prompt?.trim() || undefined,
          options: optionsList && optionsList.length > 0 ? optionsList : null,
          depends_on: col.depends_on || []
        };
      });

      const res = await fetch(`${API_BASE_URL}/api/dashboards/${id}`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${jwt}`,
        },
        body: JSON.stringify({
          name: campaignName.trim(),
          description: campaignDesc.trim(),
          prompt: campaignPromptText.trim(),
          schema: formattedSchema,
        }),
      });

      if (!res.ok) {
        const body = await res.json();
        throw new Error(body.detail || "Failed to update columns");
      }
      
      const data = await res.json();
      setCampaign(data);
      setOrderedColumns(data.schema);
      setShowSchemaModal(false);
      toast.success("Campaign settings updated successfully!");
    } catch (err: any) {
      console.error(err);
      toast.error(err.message || "Failed to save schema fields");
    }
  };

  // Handle cell override submit
  const handleCellSave = async (docId: string, colName: string, value: string, reasoning: string) => {
    try {
      const res = await fetch(`${API_BASE_URL}/api/dashboards/${id}/documents/${docId}`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${jwt}`,
        },
        body: JSON.stringify({
          column_name: colName,
          value: value.trim(),
          reasoning: reasoning.trim(),
        }),
      });

      if (!res.ok) throw new Error("Override failed");
      const data = await res.json();
      
      // Update cell values locally
      setDocs((prev) =>
        prev.map((d) =>
          d.document_id === docId
            ? { ...d, coded_values: data.coded_values }
            : d
        )
      );

      // Update modal history dynamically
      if (editCellData && editCellData.docId === docId && editCellData.colName === colName) {
        setEditCellData(prev => prev ? {
          ...prev,
          history: data.coded_values[`${colName}_history`] || []
        } : null);
      }

      setShowEditCellModal(false);
      toast.success("Coded cell override saved.");
    } catch (err) {
      console.error(err);
      toast.error("Failed to save cell override");
    }
  };

  // Handle cell re-evaluate submit
  const handleCellReevaluate = async (docId: string, colName: string, userPrompt: string) => {
    if (!userPrompt.trim()) {
      toast.error("Please enter correction feedback or instructions for the AI.");
      return;
    }
    setReevalLoading(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/dashboards/${id}/documents/${docId}/re-evaluate`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${jwt}`,
        },
        body: JSON.stringify({
          column_name: colName,
          user_prompt: userPrompt.trim(),
        }),
      });

      if (!res.ok) {
        const errData = await res.json();
        throw new Error(errData.detail || "Re-evaluation failed");
      }
      const data = await res.json();
      
      // Update cell values locally
      setDocs((prev) =>
        prev.map((d) =>
          d.document_id === docId
            ? { ...d, coded_values: data.coded_values }
            : d
        )
      );

      // Update inputs with new AI-generated values
      const newVal = data.coded_values[colName];
      const newReasoning = data.coded_values[`${colName}_reasoning`] || "";
      setEditCellVal(newVal === undefined || newVal === null ? "" : String(newVal));
      setEditCellReasoning(newReasoning);
      setReevalFeedback(""); // Reset input

      // Update modal state dynamically
      if (editCellData && editCellData.docId === docId && editCellData.colName === colName) {
        setEditCellData(prev => prev ? {
          ...prev,
          value: newVal === undefined || newVal === null ? "" : String(newVal),
          reasoning: newReasoning,
          history: data.coded_values[`${colName}_history`] || []
        } : null);
      }

      toast.success("AI cell re-evaluation completed.");
    } catch (err: any) {
      console.error(err);
      toast.error(err.message || "Failed to re-evaluate cell");
    } finally {
      setReevalLoading(false);
    }
  };

  // Column-level re-evaluation states
  const [showColFeedbackModal, setShowColFeedbackModal] = useState(false);
  const [selectedColFeedback, setSelectedColFeedback] = useState<{ name: string; type: string; prompt_version?: number; prompt_history?: any[] } | null>(null);
  const [colFeedbackPrompt, setColFeedbackPrompt] = useState("");
  const [colFeedbackLoading, setColFeedbackLoading] = useState(false);

  // Row-level re-evaluation states
  const [showRowFeedbackModal, setShowRowFeedbackModal] = useState(false);
  const [selectedRowFeedback, setSelectedRowFeedback] = useState<CampaignDocument | null>(null);
  const [rowFeedbackPrompt, setRowFeedbackPrompt] = useState("");
  const [rowFeedbackLoading, setRowFeedbackLoading] = useState(false);

  // Handle column-level re-evaluation submit
  const handleColumnReevaluate = async () => {
    if (!selectedColFeedback || !colFeedbackPrompt.trim()) return;
    setColFeedbackLoading(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/dashboards/${id}/columns/${selectedColFeedback.name}/reevaluate`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${jwt}`,
        },
        body: JSON.stringify({ feedback_prompt: colFeedbackPrompt.trim() }),
      });

      if (!res.ok) {
        const errData = await res.json();
        throw new Error(errData.detail || "Column re-evaluation failed");
      }

      const updatedCampaign = await res.json();
      setCampaign(updatedCampaign);
      setShowColFeedbackModal(false);
      setColFeedbackPrompt("");
      toast.success(`Started AI re-evaluation for column "${selectedColFeedback.name}" across all documents!`);
      void fetchDocuments();
    } catch (err: any) {
      console.error(err);
      toast.error(err.message || "Failed to re-evaluate column");
    } finally {
      setColFeedbackLoading(false);
    }
  };

  // Handle row-level re-evaluation submit
  const handleRowReevaluate = async () => {
    if (!selectedRowFeedback || !rowFeedbackPrompt.trim()) return;
    setRowFeedbackLoading(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/dashboards/${id}/documents/${selectedRowFeedback.document_id}/reevaluate-row`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${jwt}`,
        },
        body: JSON.stringify({ feedback_prompt: rowFeedbackPrompt.trim() }),
      });

      if (!res.ok) {
        const errData = await res.json();
        throw new Error(errData.detail || "Row re-evaluation failed");
      }

      const data = await res.json();
      setDocs((prev) =>
        prev.map((d) =>
          d.document_id === selectedRowFeedback.document_id
            ? { ...d, coded_values: data.coded_values }
            : d
        )
      );
      setShowRowFeedbackModal(false);
      setRowFeedbackPrompt("");
      toast.success("AI row re-evaluation completed successfully!");
    } catch (err: any) {
      console.error(err);
      toast.error(err.message || "Failed to re-evaluate row");
    } finally {
      setRowFeedbackLoading(false);
    }
  };

  // Link existing global files to campaign
  const handleLinkDocuments = async () => {
    if (selectedGlobalDocIds.length === 0) return;
    const docIds = [...selectedGlobalDocIds];
    setLinkingDocs(true);
    try {
      const res = isWorkflowDashboard && campaign?.workflow_id
        ? await fetch(`${API_BASE_URL}/api/workflows/${campaign.workflow_id}/results-dashboard/run-documents?workspace_id=${encodeURIComponent(dashboardWorkspaceId)}`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${jwt}`,
            },
            body: JSON.stringify({ source: "draft", document_ids: docIds }),
          })
        : await fetch(`${API_BASE_URL}/api/dashboards/${id}/documents/link`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${jwt}`,
        },
        body: JSON.stringify(docIds),
      });

      if (!res.ok) throw new Error("Failed to link files");
      toast.success(isWorkflowDashboard ? "Documents linked and run through workflow." : "Documents linked and enqueued for LLM coding!");
      setShowLinkModal(false);
      setSelectedGlobalDocIds([]);
      void fetchDocuments();
      void fetchStatusSummary();
    } catch (err) {
      console.error(err);
      toast.error("Failed to link documents");
    } finally {
      setLinkingDocs(false);
    }
  };

  // Upload new local file directly
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    const fileArray = Array.from(files);
    const filenames = fileArray.map((f) => f.name);

    setUploadingFiles(true);

    // Step 1: Check which files already exist in this dashboard
    try {
      const checkRes = await fetch(`${API_BASE_URL}/api/dashboards/${id}/documents/check-duplicates`, {
        method: "POST",
        headers: { Authorization: `Bearer ${jwt}`, "Content-Type": "application/json" },
        body: JSON.stringify(filenames),
      });
      if (checkRes.ok) {
        const { duplicates } = await checkRes.json();
        if (duplicates.length > 0) {
          // Store pending files and show the duplicate modal
          setPendingUploadFiles(fileArray);
          setDuplicateFiles(duplicates);
          setSelectedForRecompute(new Set()); // default: none selected = skip all duplicates
          setShowDuplicateModal(true);
          // Reset file input so the same files can be selected again if dismissed
          if (fileInputRef.current) fileInputRef.current.value = "";
          setUploadingFiles(false);
          return;
        }
      }
    } catch {
      // If check fails, proceed normally (non-blocking)
    }

    // No duplicates — upload everything
    await doUploadFiles(fileArray, new Set());
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  // Called both from direct upload (no duplicates) and from duplicate modal confirm
  const doUploadFiles = async (fileArray: File[], recomputeSet: Set<string>) => {
    setUploadingFiles(true);
    const uploadedDocs = [];
    const failedFiles: { name: string; reason: string }[] = [];

    for (const file of fileArray) {
      // Skip duplicates that the user chose NOT to recompute
      if (duplicateFiles.includes(file.name) && !recomputeSet.has(file.name)) {
        continue;
      }

      const formData = new FormData();
      formData.append("file", file);
      formData.append("workspace_id", dashboardWorkspaceId);

      try {
        const res = isWorkflowDashboard && campaign?.workflow_id
          ? await (() => {
              const workflowData = new FormData();
              workflowData.append("files", file);
              return fetch(`${API_BASE_URL}/api/workflows/${campaign.workflow_id}/results-dashboard/run-files?workspace_id=${encodeURIComponent(dashboardWorkspaceId)}&source=draft&rerun_filenames=${encodeURIComponent(Array.from(recomputeSet).join(","))}`, {
                method: "POST",
                headers: { Authorization: `Bearer ${jwt}` },
                body: workflowData,
              });
            })()
          : await fetch(`${API_BASE_URL}/api/dashboards/${id}/documents/upload`, {
          method: "POST",
          headers: { Authorization: `Bearer ${jwt}` },
          body: formData,
        });

        if (!res.ok) {
          let reason = `HTTP ${res.status}`;
          try {
            const errBody = await res.json();
            reason = errBody.detail || errBody.message || reason;
          } catch {
            reason = res.statusText || reason;
          }
          failedFiles.push({ name: file.name, reason });
          continue;
        }

        const data = await res.json();
        uploadedDocs.push(data);
        void fetchDocuments(true);
        void fetchStatusSummary();
      } catch (err: any) {
        console.error(err);
        failedFiles.push({ name: file.name, reason: err?.message || "Network error" });
      }
    }

    if (uploadedDocs.length > 0) {
      toast.success(`${isWorkflowDashboard ? "Ran workflow for" : "Uploaded"} ${uploadedDocs.length} file${uploadedDocs.length > 1 ? "s" : ""}.`);
      void fetchDocuments();
      void fetchStatusSummary();
    }

    for (const failed of failedFiles) {
      toast.error(`Failed to upload "${failed.name}" — ${failed.reason}`, { duration: 8000 });
    }

    setUploadingFiles(false);
  };


  // Batch Retry Failed
  const handleRetryFailed = async () => {
    if (retryingFailed) return;
    setRetryingFailed(true);
    try {
      const failedDocIds = docs.filter((doc) => doc.status === "failed").map((doc) => doc.document_id);
      const res = isWorkflowDashboard && campaign?.workflow_id
        ? await fetch(`${API_BASE_URL}/api/workflows/${campaign.workflow_id}/results-dashboard/run-documents?workspace_id=${encodeURIComponent(dashboardWorkspaceId)}`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` },
            body: JSON.stringify({ source: "draft", document_ids: failedDocIds, rerun_document_ids: failedDocIds }),
          })
        : await fetch(`${API_BASE_URL}/api/dashboards/${id}/documents/retry`, {
        method: "POST",
        headers: { Authorization: `Bearer ${jwt}` },
      });
      if (!res.ok) throw new Error("Retry failed");
      toast.success("Queued all failed files for sequential retry.");
      void fetchDocuments();
      void fetchStatusSummary();
    } catch (err) {
      console.error(err);
      toast.error("Failed to enqueue retry");
    } finally {
      setRetryingFailed(false);
    }
  };

  // Retry individual file
  const handleRetryDoc = async (docId: string) => {
    try {
      const res = isWorkflowDashboard && campaign?.workflow_id
        ? await fetch(`${API_BASE_URL}/api/workflows/${campaign.workflow_id}/results-dashboard/run-documents?workspace_id=${encodeURIComponent(dashboardWorkspaceId)}`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${jwt}`,
            },
            body: JSON.stringify({ source: "draft", document_ids: [docId], rerun_document_ids: [docId] }),
          })
        : await fetch(`${API_BASE_URL}/api/dashboards/${id}/documents/retry`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${jwt}`,
        },
        body: JSON.stringify([docId]),
      });
      if (!res.ok) throw new Error("Retry failed");
      toast.success("Queued document for coding retry.");
      void fetchDocuments();
      void fetchStatusSummary();
    } catch (err) {
      console.error(err);
      toast.error("Failed to retry document");
    }
  };

  // Regenerate / Retry Schema extraction
  const handleRegenerateSchema = async () => {
    setRegeneratingSchema(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/dashboards/${id}/regenerate-schema`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${jwt}`,
        },
      });

      if (!res.ok) {
        const errData = await res.json();
        throw new Error(errData.detail || "Schema extraction failed");
      }

      const data = await res.json();
      setCampaign(data);
      if (data.schema) {
        setOrderedColumns(data.schema);
        setSchemaFields(data.schema);
      }
      if (Array.isArray(data.schema) && data.schema.length > 0) {
        toast.success("Schema regenerated successfully!");
      } else {
        toast.warning("Schema retry completed, but no variables were extracted. Review the prompt or define columns manually.");
      }
    } catch (err: any) {
      console.error(err);
      toast.error(err.message || "Failed to regenerate schema");
    } finally {
      setRegeneratingSchema(false);
    }
  };

  // Resize columns handler
  const handleResizeStart = (e: React.MouseEvent, columnName: string) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startWidth = columnName === "filename" 
      ? colWidths.filename 
      : columnName === "status" 
        ? colWidths.status 
        : (colWidths[columnName] || 180);

    const handleMouseMove = (moveEvent: MouseEvent) => {
      const deltaX = moveEvent.clientX - startX;
      const newWidth = Math.max(80, startWidth + deltaX);
      setColWidths((prev) => ({
        ...prev,
        [columnName]: newWidth,
      }));
    };

    const handleMouseUp = () => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
    };

    document.addEventListener("mousemove", handleMouseMove);
    document.addEventListener("mouseup", handleMouseUp);
  };

  // Helper to extract PL Number from filename
  const getPLNumFromFilename = (filename: string): string | null => {
    const match = /\d+-\d+/.exec(filename);
    return match ? match[0] : null;
  };


  // Auto-detect CSV/TSV parser
  const parseCSV = (text: string) => {
    const lines = text.split(/\r?\n/);
    if (lines.length === 0) return { headers: [], rows: [] };
    
    const firstLine = lines[0];
    const delimiter = firstLine.includes('\t') ? '\t' : ',';
    
    const splitLine = (line: string) => {
      const result: string[] = [];
      let current = "";
      let inQuotes = false;
      
      for (let i = 0; i < line.length; i++) {
        const char = line[i];
        if (char === '"') {
          inQuotes = !inQuotes;
        } else if (char === delimiter && !inQuotes) {
          result.push(current.trim().replace(/^["']|["']$/g, ''));
          current = "";
        } else {
          current += char;
        }
      }
      result.push(current.trim().replace(/^["']|["']$/g, ''));
      return result;
    };

    const headers = splitLine(firstLine);
    const rows: BenchmarkRow[] = [];
    
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      
      const cols = splitLine(line);
      const row: Record<string, string> = {};
      headers.forEach((header, idx) => {
        row[header] = cols[idx] || "";
      });
      rows.push(row);
    }
    return { headers, rows };
  };

  // Normalize column names for comparison
  const normalizeKey = (key: string): string => {
    return key.toLowerCase().replace(/[^a-z0-9]/g, "");
  };

  const getBenchmarkIdentifierHeader = (headers: string[]) => headers.find((header) =>
    ["filename", "document", "documentname", "plnum", "publiclaw"].includes(normalizeKey(header))
  );

  const getBenchmarkColumnHeader = (colName: string) => {
    if (!parsedBenchmark) return undefined;
    const normalized = normalizeKey(colName);
    const aliases: Record<string, string[]> = {
      delegatelaw: ["delegationlawyn", "delegationlaw", "delegatelawyn", "delegatelaw"],
      discreterank: ["rgdiscretionrank", "discretionrank", "discreterank"],
    };
    const accepted = new Set([normalized, ...(aliases[normalized] || [])]);
    return parsedBenchmark.headers.find((header) => accepted.has(normalizeKey(header)));
  };

  // Match by exact basename when a Filename column exists, falling back to PL number.
  const getMappedBenchmarkValue = (doc: CampaignDocument, colName: string) => {
    if (!parsedBenchmark) return undefined;
    const identifierHeader = getBenchmarkIdentifierHeader(parsedBenchmark.headers);
    if (!identifierHeader) return undefined;
    const documentBasename = doc.filename.split("/").pop()?.trim().toLowerCase() || "";
    const plNum = getPLNumFromFilename(doc.filename);
    const row = parsedBenchmark.rows.find((benchmarkRow) => {
      const identifier = (benchmarkRow[identifierHeader] || "").trim();
      if (normalizeKey(identifierHeader).includes("filename") || normalizeKey(identifierHeader).startsWith("document")) {
        return identifier.split("/").pop()?.trim().toLowerCase() === documentBasename;
      }
      return Boolean(plNum) && identifier === plNum;
    });
    if (!row) return undefined;
    const csvKey = getBenchmarkColumnHeader(colName);
    if (!csvKey) return undefined;
    return row[csvKey];
  };

  // Normalize according to the campaign column type so numeric ranks 0/1 are
  // never accidentally converted into boolean FALSE/TRUE.
  const normalizeValueForComparison = (val: any, columnType?: string): string => {
    if (val === undefined || val === null) return "";
    const s = String(val).trim().toUpperCase();
    if (columnType === "boolean") {
      if (s === "Y" || s === "YES" || s === "TRUE" || s === "1" || s === "-1") return "TRUE";
      if (s === "N" || s === "NO" || s === "FALSE" || s === "0") return "FALSE";
    }
    if (columnType === "number") {
      const number = Number(s);
      return Number.isFinite(number) ? String(number) : s;
    }
    return s;
  };

  // Handle benchmark upload
  const handleBenchmarkUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (event) => {
      const text = event.target?.result as string;
      try {
        const parsed = parseCSV(text);
        if (parsed.headers.length === 0 || parsed.rows.length === 0) {
          toast.error("Invalid CSV/TSV file. Content is empty.");
          return;
        }
        
        if (!getBenchmarkIdentifierHeader(parsed.headers)) {
          toast.error("Could not find a Filename, Document, PLNum, or Public Law column to match rows.");
          return;
        }

        const allDocumentsResponse = await fetch(`${API_BASE_URL}/api/dashboards/${id}/documents`, {
          headers: { Authorization: `Bearer ${jwt}` },
        });
        if (!allDocumentsResponse.ok) throw new Error("Could not load campaign rows for benchmark comparison");
        const allDocuments: CampaignDocument[] = await allDocumentsResponse.json();
        setParsedBenchmark(parsed);
        setBenchmarkDocuments(allDocuments);
        setShowBenchmarkComparison(true);
        toast.success(`Successfully loaded ${parsed.rows.length} benchmark rows. Benchmark Mode Active!`);
      } catch (err) {
        console.error("CSV parse error:", err);
        toast.error("Failed to parse CSV file.");
      }
    };
    reader.readAsText(file);
    e.target.value = "";
  };

  const loadWorkflowTrace = async (docId: string) => {
    setLoadingTraceDocId(docId);
    try {
      const res = await fetch(`${API_BASE_URL}/api/dashboards/${id}/documents/${docId}/trace`, {
        headers: {
          Authorization: `Bearer ${jwt}`,
        },
      });
      if (!res.ok) throw new Error("Failed to load trace");
      const data = await res.json();
      setWorkflowTraceDoc(data);
    } catch (err) {
      console.error(err);
      toast.error("Failed to load workflow trace details");
    } finally {
      setLoadingTraceDocId(null);
    }
  };

  const handleProfessorBenchmark = async () => {
    if (!id) return;
    setLoadingProfessorBenchmark(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/dashboards/${id}/benchmark/professor`, {
        headers: { Authorization: `Bearer ${jwt}` },
      });
      if (!res.ok) {
        const detail = await res.text();
        throw new Error(detail || "Could not compare professor benchmark");
      }
      const data: ProfessorBenchmarkSummary = await res.json();
      setProfessorBenchmark(data);
      toast.success(`Compared ${data.matched_rows} dashboard rows against professor benchmark`);
    } catch (err) {
      console.error(err);
      toast.error(err instanceof Error ? err.message : "Could not compare professor benchmark");
    } finally {
      setLoadingProfessorBenchmark(false);
    }
  };

  // Dynamic accuracy computation hook
  useEffect(() => {
    const comparisonDocuments = benchmarkDocuments.length > 0 ? benchmarkDocuments : docs;
    if (!showBenchmarkComparison || !parsedBenchmark || comparisonDocuments.length === 0) {
      setBenchmarkAccuracy(null);
      setBenchmarkCoverage(null);
      return;
    }

    let totalComparisons = 0;
    let matchCount = 0;
    const columnStats: Record<string, { matches: number; total: number; percent: number }> = {};

    orderedColumns.forEach(col => {
      columnStats[col.name] = { matches: 0, total: 0, percent: 0 };
    });

    let matchedDocuments = 0;
    comparisonDocuments.forEach(doc => {
      if (doc.status !== "completed") return;
      let documentMatched = false;
      orderedColumns.forEach(col => {
        const docVal = doc.coded_values[col.name];
        const benchVal = getMappedBenchmarkValue(doc, col.name);
        
        if (benchVal !== undefined && benchVal !== "") {
          documentMatched = true;
          totalComparisons++;
          columnStats[col.name].total++;

          const normDoc = normalizeValueForComparison(docVal, col.type);
          const normBench = normalizeValueForComparison(benchVal, col.type);
          if (normDoc === normBench) {
            matchCount++;
            columnStats[col.name].matches++;
          }
        }
      });
      if (documentMatched) matchedDocuments++;
    });

    orderedColumns.forEach(col => {
      const stats = columnStats[col.name];
      if (stats.total > 0) {
        stats.percent = Math.round((stats.matches / stats.total) * 100);
      }
    });

    setBenchmarkCoverage({ matched: matchedDocuments, missing: Math.max(0, parsedBenchmark.rows.length - matchedDocuments) });

    if (totalComparisons > 0) {
      setBenchmarkAccuracy({
        total: totalComparisons,
        matches: matchCount,
        percent: Math.round((matchCount / totalComparisons) * 100),
        columns: columnStats,
      });
    } else {
      setBenchmarkAccuracy(null);
    }
  }, [showBenchmarkComparison, parsedBenchmark, benchmarkDocuments, docs, orderedColumns]);

  // Export spreadsheet to CSV using Blob (preserves # and UTF-8 characters)
  const handleExportCSV = async () => {
    if (!campaign || statusSummary.total === 0) return;

    const exportResponse = await fetch(`${API_BASE_URL}/api/dashboards/${id}/documents`, {
      headers: { Authorization: `Bearer ${jwt}` },
    });
    if (!exportResponse.ok) {
      toast.error("Could not load all campaign rows for export");
      return;
    }
    const exportDocs: CampaignDocument[] = await exportResponse.json();

    const headers = ["Filename", "Status", ...campaign.schema.map((s) => s.name)];
    const rows = exportDocs.map((d) => [
      d.filename,
      d.status,
      ...campaign.schema.map((s) => d.coded_values?.[s.name] ?? ""),
    ]);

    downloadCsv(headers, rows, `${sanitizeFilename(campaign.name, "campaign")}_results.csv`);
    toast.success("CSV Downloaded");
  };

  // Export replication-grade JSON bundle (metadata + workflow snapshot + rows & traces)
  const handleExportReplicationBundle = async () => {
    if (!campaign || !id) return;
    setExportingBundle(true);
    try {
      const exportResponse = await fetch(`${API_BASE_URL}/api/dashboards/${id}/documents`, {
        headers: { Authorization: `Bearer ${jwt}` },
      });
      if (!exportResponse.ok) {
        throw new Error("Could not load all campaign rows for replication bundle");
      }
      const exportDocs: CampaignDocument[] = await exportResponse.json();

      let workflowDefinitionSnapshot: unknown = null;
      if (campaign.workflow_id && jwt) {
        try {
          const wf = await workflowApi.get(campaign.workflow_id, jwt, dashboardWorkspaceId);
          workflowDefinitionSnapshot = wf.definition ?? wf;
        } catch {
          workflowDefinitionSnapshot = {
            unavailable: true,
            workflow_id: campaign.workflow_id,
          };
        }
      }

      const bundle = {
        exported_at: new Date().toISOString(),
        schema_version: "1.0.0",
        dashboard_metadata: {
          id: campaign.id,
          workspace_id: campaign.workspace_id,
          name: campaign.name,
          description: campaign.description,
          dashboard_type: campaign.dashboard_type,
          model: campaign.model,
          prompt: campaign.prompt,
          schema: campaign.schema,
          workflow_id: campaign.workflow_id ?? null,
          workflow_source: campaign.workflow_source ?? null,
          workflow_version: campaign.workflow_version ?? null,
          workflow_revision: campaign.workflow_revision ?? null,
          usage_summary: usageStats,
        },
        workflow_definition_snapshot: workflowDefinitionSnapshot,
        professor_benchmark_summary: professorBenchmark ?? null,
        row_count: exportDocs.length,
        rows_with_coded_values_and_traces: exportDocs.map((d) => ({
          document_id: d.document_id,
          filename: d.filename,
          file_size: d.file_size,
          status: d.status,
          tags: d.tags,
          coded_values: d.coded_values,
          workflow_context: d.workflow_context ?? null,
          workflow_trace: d.workflow_trace ?? null,
          error_type: d.error_type ?? null,
          error_message: d.error_message ?? null,
        })),
      };

      downloadJson(bundle, `${sanitizeFilename(campaign.name, "campaign")}_replication_bundle.json`);
      toast.success(`Exported replication bundle (${exportDocs.length} rows)`);
    } catch (err) {
      console.error(err);
      toast.error(err instanceof Error ? err.message : "Failed to export replication bundle");
    } finally {
      setExportingBundle(false);
    }
  };

  const handleExportBenchmarkCsv = () => {
    if (!professorBenchmark || !campaign) return;
    const headers = [
      "Filename",
      "Split",
      "Expected Delegate Law",
      "Predicted Delegate Law",
      "Expected Discretion Rank",
      "Predicted Discretion Rank",
      "Rank Difference",
      "Exact Match",
      "Within One Rank",
      "Likely Mismatch Reason",
      "Model Rationale",
    ];
    const rows = professorBenchmark.mismatches.map((row) => [
      row.filename,
      row.split,
      row.expected_delegate_law ?? "",
      row.predicted_delegate_law ?? "",
      row.expected_discretion_rank ?? "",
      row.predicted_discretion_rank ?? "",
      row.rank_difference ?? "",
      row.exact_rank_match,
      row.within_one_rank,
      row.likely_mismatch_reason,
      row.model_rationale ?? "",
    ]);
    downloadCsv(headers, rows, `${sanitizeFilename(campaign.name, "campaign")}_benchmark_mismatches.csv`);
    toast.success("Benchmark mismatch report CSV downloaded");
  };

  const handleExportBenchmarkJson = () => {
    if (!professorBenchmark || !campaign) return;
    downloadJson(
      {
        exported_at: new Date().toISOString(),
        schema_version: "1.0.0",
        dashboard_id: campaign.id,
        dashboard_name: campaign.name,
        model: campaign.model,
        benchmark: professorBenchmark,
      },
      `${sanitizeFilename(campaign.name, "campaign")}_benchmark_report.json`,
    );
    toast.success("Benchmark statistical report JSON downloaded");
  };

  // Progress Stats calculations
  const total = statusSummary.total;
  const completed = statusSummary.completed;
  const failed = statusSummary.failed;
  const processing = statusSummary.processing;
  const pending = statusSummary.pending;

  return (
    <div className="workspace-layout flex h-dvh w-full min-w-0 overflow-hidden bg-background text-foreground">
      <WorkspaceNavigation />

      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Detail Page Header */}
        <div className="flex flex-col gap-3 border-b border-border bg-card px-3 py-3 shadow-sm sm:flex-row sm:items-center sm:justify-between sm:px-5 sm:py-4">
          <div className="flex min-w-0 items-start gap-3 sm:items-center sm:gap-4">
            <Button 
              variant="ghost" 
              size="icon" 
              onClick={() => navigate("/campaigns")}
              className="rounded-full hover:bg-muted text-muted-foreground"
            >
              <ArrowLeft size={18} />
            </Button>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="min-w-0 truncate text-lg font-semibold tracking-tight text-foreground sm:text-xl">{campaign?.name}</h2>
                <Button 
                  variant="outline" 
                  size="sm" 
                  onClick={() => setShowPromptModal(true)}
                  className="h-7 text-xs gap-1 border-border text-foreground hover:bg-muted/70 rounded-lg"
                >
                  <BookOpen size={12} className="text-primary" /> View Codebook
                </Button>
              </div>
              <div className="relative group/desc">
                <p 
                  className="text-muted-foreground text-xs line-clamp-1 mt-0.5 max-w-2xl cursor-pointer hover:text-foreground transition-colors pr-6 select-none"
                  title="Hover or click to view full description"
                >
                  {campaign?.description}
                </p>
                {/* Expand hover/click popover */}
                <div className="absolute left-0 top-full mt-1.5 hidden max-h-48 w-[min(24rem,calc(100vw-6rem))] overflow-y-auto rounded-xl border border-border bg-card p-3 text-xs leading-relaxed text-foreground shadow-2xl group-hover/desc:block">
                  <div className="font-semibold text-muted-foreground text-[10px] uppercase tracking-wider mb-1">Campaign Description</div>
                  {campaign?.description}
                </div>
              </div>
              {usageStats && (
                <div className="flex items-center gap-3 mt-2.5 text-[11px] text-muted-foreground flex-wrap">
                  <span className="flex items-center gap-1 bg-[#E6AA4C]/15 text-[#A26D19] px-2 py-0.5 rounded-lg border border-[#E6AA4C]/30 font-semibold shadow-sm">
                    <Coins size={11} /> Cost: ${usageStats.total_cost.toFixed(5)}
                  </span>
                  <span className="flex items-center gap-1 rounded-lg border border-border bg-muted px-2 py-0.5 text-muted-foreground shadow-sm">
                    Prompt Tokens: {usageStats.input_tokens.toLocaleString()}
                  </span>
                  <span className="flex items-center gap-1 rounded-lg border border-border bg-muted px-2 py-0.5 text-muted-foreground shadow-sm">
                    Completion Tokens: {usageStats.output_tokens.toLocaleString()}
                  </span>
                </div>
              )}
            </div>
          </div>

          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:justify-end sm:gap-3">
            {/* Export, Benchmark & Chat triggers */}
            {isWorkflowDashboard && (
              <Button
                variant={professorBenchmark ? "secondary" : "outline"}
                size="sm"
                onClick={handleProfessorBenchmark}
                disabled={loadingProfessorBenchmark}
                className="gap-1.5 text-xs"
              >
                {loadingProfessorBenchmark ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Sparkles size={14} className={professorBenchmark ? "text-amber-500 fill-amber-500" : ""} />
                )}
                Standard Benchmark
              </Button>
            )}
            <Button
              variant={showBenchmarkComparison ? "secondary" : "outline"}
              size="sm"
              onClick={() => {
                if (showBenchmarkComparison) {
                  setShowBenchmarkComparison(false);
                  setParsedBenchmark(null);
                  setBenchmarkDocuments([]);
                  setBenchmarkCoverage(null);
                  setBenchmarkAccuracy(null);
                } else {
                  benchmarkInputRef.current?.click();
                }
              }}
              className="gap-1.5 text-xs border-dashed"
            >
              <Sparkles size={14} className={showBenchmarkComparison ? "text-amber-500 fill-amber-500 animate-pulse" : ""} />
              {showBenchmarkComparison ? "Disable Benchmark Mode" : "Compare with Benchmark"}
            </Button>
            <input
              type="file"
              ref={benchmarkInputRef}
              onChange={handleBenchmarkUpload}
              accept=".csv,.tsv,.txt"
              className="hidden"
            />
            <Button variant="outline" size="sm" onClick={handleExportCSV} disabled={total === 0} className="gap-1.5 text-xs">
              <Download size={14} /> Export CSV
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleExportReplicationBundle}
              disabled={total === 0 || exportingBundle}
              className="gap-1.5 text-xs"
              title="Download full JSON replication bundle including metadata, workflow definition, coded values, and execution traces"
            >
              {exportingBundle ? <Loader2 size={14} className="animate-spin" /> : <FileJson size={14} />}
              Replication Bundle (JSON)
            </Button>
            <Button 
              variant={rightPanel === "chat" ? "secondary" : "outline"} 
              size="sm" 
              onClick={() => setRightPanel(rightPanel === "chat" ? "none" : "chat")}
              className="gap-1.5 text-xs"
            >
              <MessageSquare size={14} /> Ask Campaign Chatbot
            </Button>
          </div>
        </div>


        {/* Dashboard Progress Banner */}
        {total > 0 && (
          <div className="flex flex-col gap-2 border-b border-border bg-muted/70 px-3 py-2.5 text-xs text-foreground sm:flex-row sm:items-center sm:justify-between sm:px-6">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <span className="font-semibold text-muted-foreground">Sequential Coding Progress:</span>
              <div className="flex flex-wrap items-center gap-3">
                <span className="flex items-center gap-1 font-medium"><CheckCircle size={12} className="text-emerald-600" /> Completed: {completed}/{total}</span>
                {processing > 0 && <span className="flex items-center gap-1 text-primary font-medium"><Loader2 size={12} className="animate-spin" /> Processing: {processing}</span>}
                {pending > 0 && <span className="flex items-center gap-1 text-[#E6AA4C] font-medium"><Loader2 size={12} /> Pending: {pending}</span>}
                {failed > 0 && <span className="flex items-center gap-1 text-red-600 font-semibold"><AlertCircle size={12} /> Failed: {failed}</span>}
              </div>
            </div>

            <div className="flex items-center gap-2">
              {failed > 0 && (
                <Button 
                  variant="destructive" 
                  size="sm" 
                  onClick={handleRetryFailed} 
                  disabled={retryingFailed || pending > 0 || processing > 0} 
                  className="h-7 px-2.5 text-xs gap-1 shadow-sm"
                >
                  {retryingFailed || pending > 0 || processing > 0 ? (
                    <Loader2 size={11} className="animate-spin" />
                  ) : (
                    <RefreshCw size={11} />
                  )}
                  {retryingFailed || pending > 0 || processing > 0 ? "Retrying..." : `Retry ${failed} Failed`}
                </Button>
              )}
              {polling && (
                <span className="flex items-center gap-1.5 text-[10px] text-muted-foreground bg-muted border px-2 py-0.5 rounded-full font-medium">
                  <div className="h-1.5 w-1.5 rounded-full bg-primary animate-ping" /> Live Syncing...
                </span>
              )}
            </div>
          </div>
        )}

        {/* Benchmark Accuracy Banner */}
        {showBenchmarkComparison && benchmarkAccuracy && (
          <div className="px-6 py-2.5 bg-rose-500/10 dark:bg-rose-950/20 border-b flex justify-between items-center text-xs text-rose-700 dark:text-rose-400 font-medium">
            <div className="flex items-center gap-2 flex-wrap">
              <Sparkles size={14} className="text-amber-500 fill-amber-500" />
              <span>Benchmark Mode Active: <strong>{benchmarkAccuracy.matches} / {benchmarkAccuracy.total}</strong> cells match (<strong>{benchmarkAccuracy.percent}% accuracy</strong>).</span>
              {benchmarkCoverage && <span className="opacity-80">Matched {benchmarkCoverage.matched} campaign files; {benchmarkCoverage.missing} benchmark rows are not in this campaign.</span>}
              {benchmarkAccuracy.columns && (
                <div className="flex items-center gap-2.5 ml-2 border-l pl-2 border-rose-500/25 flex-wrap">
                  <span className="opacity-80 font-medium">Column-wise:</span>
                  {orderedColumns.map(col => {
                    const stats = benchmarkAccuracy.columns?.[col.name];
                    if (!stats || stats.total === 0) return null;
                    return (
                      <span key={col.name} className="bg-rose-500/20 dark:bg-rose-500/30 px-2 py-0.5 rounded text-[11px] font-semibold text-rose-800 dark:text-rose-300">
                        {col.name}: <strong>{stats.percent}%</strong> ({stats.matches}/{stats.total})
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
            <button
              onClick={() => {
                setShowBenchmarkComparison(false);
                setParsedBenchmark(null);
                setBenchmarkDocuments([]);
                setBenchmarkCoverage(null);
                setBenchmarkAccuracy(null);
              }}
              className="text-xs underline hover:text-rose-800 dark:hover:text-rose-300 cursor-pointer"
            >
              Close Benchmark Mode
            </button>
          </div>
        )}

        {professorBenchmark && (() => {
          const fallbackExpectedDist: Record<string, number> = { "0": 0, "1": 0, "2": 0, "3": 0, "4": 0 };
          const fallbackPredictedDist: Record<string, number> = { "0": 0, "1": 0, "2": 0, "3": 0, "4": 0 };
          for (let i = 0; i < 5; i++) {
            for (let j = 0; j < 5; j++) {
              const count = Number(professorBenchmark.confusion_matrix?.[String(i)]?.[String(j)] ?? 0);
              fallbackExpectedDist[String(i)] += count;
              fallbackPredictedDist[String(j)] += count;
            }
          }
          const expectedDist = professorBenchmark.expected_rank_distribution ?? fallbackExpectedDist;
          const predictedDist = professorBenchmark.predicted_rank_distribution ?? fallbackPredictedDist;
          return (
          <div className="border-b border-border bg-amber-500/5 px-4 sm:px-6 py-4 max-h-[65vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 flex-1 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Sparkles size={15} className="text-amber-500 fill-amber-500" />
                    <h3 className="text-sm font-bold text-foreground">Standard Benchmark Calibration</h3>
                    <span className="text-[10px] rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-semibold text-amber-700 dark:text-amber-300">
                      {professorBenchmark.matched_rows}/{professorBenchmark.benchmark_rows} matched by filename
                    </span>
                    <span className="text-[10px] rounded-full border border-border bg-card px-2 py-0.5 font-semibold text-muted-foreground">
                      Delegation: {professorBenchmark.delegate_accuracy ?? "—"}% ({professorBenchmark.delegate_matches}/{professorBenchmark.delegate_total})
                    </span>
                    <span className="text-[10px] rounded-full border border-border bg-card px-2 py-0.5 font-semibold text-muted-foreground">
                      {professorBenchmark.mismatches.length} mismatches
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button variant="outline" size="sm" onClick={handleExportBenchmarkCsv} className="h-7 px-2.5 text-[11px] gap-1">
                      <Download size={12} /> Mismatches CSV
                    </Button>
                    <Button variant="outline" size="sm" onClick={handleExportBenchmarkJson} className="h-7 px-2.5 text-[11px] gap-1">
                      <FileJson size={12} /> Report JSON
                    </Button>
                  </div>
                </div>
                <p className="text-[11px] text-muted-foreground leading-relaxed">
                  {professorBenchmark.source_warning}
                </p>

                <StatisticalRigorBadges
                  rankAgreement={professorBenchmark.rank_agreement}
                  meanAbsoluteError={professorBenchmark.mean_absolute_error}
                  exactRankAccuracy={professorBenchmark.exact_rank_accuracy}
                  exactRankMatches={professorBenchmark.exact_rank_matches}
                  withinOneAccuracy={professorBenchmark.within_one_rank_accuracy}
                  withinOneMatches={professorBenchmark.within_one_rank_matches}
                  rankTotal={professorBenchmark.rank_total}
                />

                <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
                  <ConfusionMatrixHeatmap matrix={professorBenchmark.confusion_matrix} />
                  <RankDistributionChart
                    expectedDistribution={expectedDist}
                    predictedDistribution={predictedDist}
                  />
                  {professorBenchmark.delegation_metrics ? (
                    <DelegationConfusionCard metrics={professorBenchmark.delegation_metrics} />
                  ) : (
                    <div className="rounded-lg border border-border bg-card p-3.5 flex flex-col justify-center items-center text-center text-xs text-muted-foreground">
                      Binary delegation matrix unavailable for this response. Re-run benchmark after backend restart.
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {(["calibration", "holdout"] as const).map((splitName) => {
                    const split = professorBenchmark.split_metrics?.[splitName];
                    return (
                      <div key={splitName} className="rounded-lg border border-border bg-card px-3 py-2">
                        <div className="flex items-center justify-between mb-1">
                          <div className="text-[10px] uppercase font-bold text-muted-foreground">{splitName} split</div>
                          <span className="text-[10px] text-muted-foreground">{split?.matched_rows ?? 0} matched rows</span>
                        </div>
                        <div className="flex flex-wrap gap-4 text-xs text-foreground">
                          <span><strong>{split?.exact_rank_accuracy ?? "—"}%</strong> exact</span>
                          <span><strong>{split?.within_one_rank_accuracy ?? "—"}%</strong> within ±1</span>
                          <span><strong>{split?.mean_absolute_error ?? "—"}</strong> MAE</span>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {professorBenchmark.mismatches.length > 0 && (
                  <div className="max-h-56 overflow-auto rounded-lg border border-border bg-card">
                    <table className="w-full text-left text-[11px]">
                      <thead className="sticky top-0 bg-muted text-muted-foreground uppercase tracking-wide">
                        <tr>
                          <th className="px-3 py-2">File</th>
                          <th className="px-3 py-2">Split</th>
                          <th className="px-3 py-2">Expected</th>
                          <th className="px-3 py-2">Predicted</th>
                          <th className="px-3 py-2">Diff</th>
                          <th className="px-3 py-2">Likely reason</th>
                          <th className="px-3 py-2">Trace</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {professorBenchmark.mismatches.map((row) => (
                          <tr key={row.document_id} className="hover:bg-muted/40">
                            <td className="px-3 py-2 font-semibold max-w-[260px] truncate" title={row.filename}>{row.filename.split("/").pop()}</td>
                            <td className="px-3 py-2">
                              <span className={cn(
                                "rounded-full px-2 py-0.5 font-semibold",
                                row.split === "holdout" ? "bg-blue-500/10 text-blue-600 dark:text-blue-400" : "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                              )}>
                                {row.split}
                              </span>
                            </td>
                            <td className="px-3 py-2 font-mono">
                              D:{String(row.expected_delegate_law)} · R:{row.expected_discretion_rank ?? "—"}
                            </td>
                            <td className="px-3 py-2 font-mono">
                              D:{String(row.predicted_delegate_law)} · R:{row.predicted_discretion_rank ?? "—"}
                            </td>
                            <td className={cn("px-3 py-2 font-bold", row.within_one_rank ? "text-amber-600 dark:text-amber-400" : "text-rose-600 dark:text-rose-400")}>
                              {row.rank_difference === null ? "—" : row.rank_difference > 0 ? `+${row.rank_difference}` : row.rank_difference}
                            </td>
                            <td className="px-3 py-2">
                              <span className="rounded-full bg-muted px-2 py-0.5 font-semibold text-muted-foreground">
                                {row.likely_mismatch_reason.replace(/_/g, " ")}
                              </span>
                            </td>
                            <td className="px-3 py-2">
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 px-2 text-xs"
                                onClick={() => loadWorkflowTrace(row.document_id)}
                                disabled={loadingTraceDocId === row.document_id}
                              >
                                {loadingTraceDocId === row.document_id ? <Loader2 size={12} className="animate-spin" /> : <GitBranch size={12} />}
                              </Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
              <button
                onClick={() => setProfessorBenchmark(null)}
                className="rounded-full p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground shrink-0"
                title="Close professor benchmark panel"
              >
                <X size={15} />
              </button>
            </div>
          </div>
          );
        })()}


        {/* Middle Work Area */}
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          {/* Main Grid Spreadsheet */}
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden p-3 sm:p-6">
            
            {/* Inner Dashboard Action Bar */}
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <h3 className="font-bold text-sm tracking-wide text-muted-foreground uppercase">Dataset Spreadsheet</h3>
              
              <div className="flex gap-2 items-center">
                <div className="flex items-center gap-1.5 border rounded-md px-2 bg-background h-9 text-xs">
                  <span className="text-muted-foreground font-medium">Coding Model:</span>
                  <select
                    value={campaign?.model || (availableModels[0]?.value || "")}
                    onChange={(e) => handleUpdateModel(e.target.value)}
                    className="bg-transparent border-none focus:outline-none pr-4 text-xs font-semibold cursor-pointer text-foreground"
                  >
                    {availableModels.length > 0 ? (
                      availableModels.map((m) => (
                        <option key={m.value} value={m.value}>
                          {m.label}
                        </option>
                      ))
                    ) : (
                      <option value="" disabled>
                        {modelsLoading ? "Loading models..." : "No Saved API Keys (Add in Settings)"}
                      </option>
                    )}
                  </select>
                </div>

                <Button 
                  variant="outline" 
                  size="sm" 
                  onClick={openSchemaModal} 
                  className="gap-1.5 text-xs"
                >
                  <Edit size={13} /> Manage Columns
                </Button>
                <Button 
                  variant="outline" 
                  size="sm" 
                  onClick={() => setShowLinkModal(true)} 
                  className="gap-1.5 text-xs"
                >
                  <Plus size={13} /> Link Workspace Files
                </Button>
                <Button 
                  variant="outline" 
                  size="sm" 
                  onClick={() => fileInputRef.current?.click()} 
                  disabled={uploadingFiles}
                  className="gap-1.5 text-xs"
                >
                  {uploadingFiles ? (
                    <>
                      <Loader2 size={13} className="animate-spin" /> Uploading...
                    </>
                  ) : (
                    <>
                      <Plus size={13} /> Upload Local Files
                    </>
                  )}
                </Button>
                {selectedDocIds.length > 0 && (
                  <Button 
                    variant="destructive" 
                    size="sm" 
                    onClick={handleDeleteSelectedDocs} 
                    disabled={deletingDocs}
                    className="gap-1.5 text-xs animate-in fade-in zoom-in-95 duration-100"
                  >
                    {deletingDocs ? (
                      <Loader2 size={13} className="animate-spin" />
                    ) : (
                      <Trash2 size={13} />
                    )}
                    Remove Selected ({selectedDocIds.length})
                  </Button>
                )}
                <input 
                  type="file" 
                  ref={fileInputRef} 
                  multiple 
                  onChange={handleFileUpload} 
                  className="hidden" 
                />
              </div>
            </div>

            {/* Warning when schema is empty */}
            {!loading && orderedColumns.length === 0 && (
              <div className="mb-4 p-4 border border-amber-500/25 bg-amber-500/5 rounded-xl text-amber-700 dark:text-amber-400 flex items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <AlertCircle className="h-5 w-5 shrink-0 mt-0.5" />
                  <div className="text-xs">
                    <span className="font-bold block mb-0.5">Variable Schema Empty</span>
                    Variable schema extraction from prompt is empty (this can happen if upstream LLM provider API rate-limited during dashboard generation). 
                    You can click <button onClick={openSchemaModal} className="underline font-bold hover:text-amber-800 dark:hover:text-amber-300">Manage Columns</button> to define variables/columns manually.
                  </div>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleRegenerateSchema}
                  disabled={regeneratingSchema}
                  className="h-7 text-xs border-amber-500/30 text-amber-700 hover:bg-amber-500/10 shrink-0 gap-1.5"
                >
                  {regeneratingSchema ? (
                    <>
                      <Loader2 size={11} className="animate-spin" /> Extracting...
                    </>
                  ) : (
                    <>
                      <RefreshCw size={11} /> Retry Schema Extraction
                    </>
                  )}
                </Button>
              </div>
            )}

            {/* Structured Coding Grid */}
            {loading ? (
              <div className="flex-1 flex flex-col gap-2 items-center justify-center bg-card border rounded-xl shadow-sm p-12">
                <Loader2 size={36} className="animate-spin text-primary" />
                <p className="text-muted-foreground text-sm font-semibold mt-2">Loading coding spreadsheet...</p>
              </div>
            ) : (
              <div className="flex-1 border border-border/80 rounded-xl overflow-hidden shadow-sm bg-card flex flex-col">
                {/* Table: header + rows in one shared scroll container */}
                {docs.length === 0 ? (
                  <>
                    {/* Scrollable header-only table — columns are still visible/browsable */}
                    <div className="overflow-x-auto flex-shrink-0 border-b">
                      <table className="w-full text-left border-collapse table-fixed">
                        <colgroup>
                          <col style={{ width: colWidths.filename }} />
                          <col style={{ width: colWidths.status }} />
                          {orderedColumns.map((col) => (
                            <col key={col.name} style={{ width: colWidths[col.name] || 180 }} />
                          ))}
                        </colgroup>
                        <thead className="bg-muted/60 text-xs font-bold uppercase tracking-wider text-muted-foreground">
                          <tr>
                            <th className="p-3 border-r bg-muted/70" style={{ width: colWidths.filename }}>Filename</th>
                            <th className="p-3 border-r bg-muted/70" style={{ width: colWidths.status }}>Coding Status</th>
                            {orderedColumns.map((col) => (
                              <th key={col.name} className="p-3 border-r bg-muted/70 truncate font-semibold" style={{ width: colWidths[col.name] || 180 }}>
                                {col.name}
                              </th>
                            ))}
                          </tr>
                        </thead>
                      </table>
                    </div>
                    {/* Empty state message — always centered on screen, never scrolls horizontally */}
                    <div className="flex-1 flex flex-col items-center justify-center p-12">
                      <Layers size={36} className="text-muted-foreground mb-3" />
                      <h3 className="font-bold text-base text-foreground">No documents coded yet</h3>
                      <p className="text-muted-foreground text-xs max-w-sm mt-1 mb-6 text-center">
                        Add local files or link documents already uploaded in your global workspace to extract structured columns.
                      </p>
                      <div className="flex gap-3 justify-center">
                        <Button variant="outline" size="sm" onClick={() => setShowLinkModal(true)}>
                          Link Existing
                        </Button>
                        <Button size="sm" onClick={() => fileInputRef.current?.click()}>
                          Upload New
                        </Button>
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                  {/* Full table with rows — single overflow-x-auto keeps header+body in sync */}
                  <div 
                    className="overflow-auto flex-1"
                    onScroll={() => {
                      if (hoverTimeoutRef.current) {
                        clearTimeout(hoverTimeoutRef.current);
                        hoverTimeoutRef.current = null;
                      }
                      setHoveredCell(null);
                    }}
                  >
                    <table className="w-full text-left border-collapse table-fixed">
                      <colgroup>
                        <col style={{ width: 40 }} />
                        <col style={{ width: colWidths.filename }} />
                        <col style={{ width: colWidths.status }} />
                        {orderedColumns.map((col) => (
                          <col key={col.name} style={{ width: colWidths[col.name] || 180 }} />
                        ))}
                      </colgroup>
                      <thead className="bg-muted/60 text-xs font-bold uppercase tracking-wider text-muted-foreground sticky top-0 border-b z-10">
                        <tr>
                          <th className="p-3 border-r bg-muted/70 text-center" style={{ width: 40 }}>
                            <input 
                              type="checkbox" 
                              checked={docs.length > 0 && selectedDocIds.length === docs.length}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setSelectedDocIds(docs.map(d => d.document_id));
                                } else {
                                  setSelectedDocIds([]);
                                }
                              }}
                              className="rounded border-gray-300 text-primary focus:ring-primary h-3.5 w-3.5 cursor-pointer"
                            />
                          </th>
                          <th className="p-3 border-r bg-muted/70 relative group/filename" style={{ width: colWidths.filename }}>
                            <span className="truncate">Filename</span>
                            <div 
                              className="absolute right-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-primary/50 active:bg-primary z-20"
                              onMouseDown={(e) => handleResizeStart(e, "filename")}
                            />
                          </th>
                          <th className="p-3 border-r bg-muted/70 relative group/status" style={{ width: colWidths.status }}>
                            <span className="truncate">Coding Status</span>
                            <div 
                              className="absolute right-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-primary/50 active:bg-primary z-20"
                              onMouseDown={(e) => handleResizeStart(e, "status")}
                            />
                          </th>
                          {orderedColumns.map((col, idx) => (
                            <th
                              key={col.name}
                              className="p-3 border-r bg-muted/70 cursor-move select-none relative group/header animate-in"
                              style={{ width: colWidths[col.name] || 180 }}
                              draggable
                              onDragStart={(e) => {
                                e.dataTransfer.setData("text/plain", idx.toString());
                                e.currentTarget.classList.add("opacity-50");
                              }}
                              onDragEnd={(e) => {
                                e.currentTarget.classList.remove("opacity-50");
                              }}
                              onDragOver={(e) => {
                                e.preventDefault();
                                e.currentTarget.classList.add("bg-muted-foreground/10");
                              }}
                              onDragLeave={(e) => {
                                e.currentTarget.classList.remove("bg-muted-foreground/10");
                              }}
                              onDrop={(e) => {
                                e.preventDefault();
                                e.currentTarget.classList.remove("bg-muted-foreground/10");
                                const dragIdxStr = e.dataTransfer.getData("text/plain");
                                if (dragIdxStr !== "") {
                                  const dragIdx = parseInt(dragIdxStr, 10);
                                  if (dragIdx !== idx) {
                                    const updated = [...orderedColumns];
                                    const [removed] = updated.splice(dragIdx, 1);
                                    updated.splice(idx, 0, removed);
                                    setOrderedColumns(updated);
                                  }
                                }
                              }}
                            >
                              <div className="flex items-center gap-1.5 justify-between">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="truncate font-semibold flex items-center gap-1">
                                    {col.name}
                                    {(() => {
                                      const totalCount = docs.length;
                                      const filledCount = docs.filter(
                                        (d) =>
                                          d.coded_values[col.name] !== undefined &&
                                          d.coded_values[col.name] !== null &&
                                          d.coded_values[col.name] !== ""
                                      ).length;
                                      return (
                                        <span className="text-[10px] text-muted-foreground/60 font-mono font-medium shrink-0 ml-0.5">
                                          ({filledCount}/{totalCount})
                                        </span>
                                      );
                                    })()}
                                    {showBenchmarkComparison && benchmarkAccuracy?.columns?.[col.name] && (() => {
                                      const stats = benchmarkAccuracy.columns[col.name];
                                      if (stats.total === 0) return null;
                                      return (
                                        <span className="text-[10px] text-rose-600 dark:text-rose-400 font-mono font-bold bg-rose-500/10 dark:bg-rose-500/20 px-1.5 py-0.5 rounded ml-1 shrink-0">
                                          {stats.percent}% acc
                                        </span>
                                      );
                                    })()}
                                  </span>
                                  {col.description && col.description.trim() ? (
                                    <button
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setSelectedColumnInfo(col);
                                      }}
                                      className="p-0.5 rounded hover:bg-muted-foreground/20 text-muted-foreground/70 hover:text-primary transition-colors cursor-pointer"
                                      title="Click to view full column criteria/description"
                                    >
                                      <Info size={12} className="shrink-0" />
                                    </button>
                                  ) : (
                                    <AlertTriangle className="text-amber-500 shrink-0 animate-pulse" size={13} />
                                  )}
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setSelectedColFeedback(col);
                                      setColFeedbackPrompt("");
                                      setShowColFeedbackModal(true);
                                    }}
                                    className="p-0.5 rounded hover:bg-muted-foreground/20 text-muted-foreground/70 hover:text-primary transition-colors cursor-pointer"
                                    title="Submit prompt/instructions to re-evaluate this column"
                                  >
                                    <Sparkles size={12} className="shrink-0" />
                                  </button>
                                </div>
                                <span className="text-[10px] text-muted-foreground/30 opacity-0 group-hover/header:opacity-100 transition-opacity shrink-0">
                                  ☰
                                </span>
                              </div>
                              <div 
                                className="absolute right-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-primary/50 active:bg-primary z-20"
                                onMouseDown={(e) => {
                                  e.stopPropagation();
                                  handleResizeStart(e, col.name);
                                }}
                              />
                              <div className="absolute left-1/2 top-full mt-1.5 hidden group-hover/header:block z-50 w-72 bg-card text-foreground border border-border rounded-lg p-3 text-xs shadow-2xl animate-in fade-in slide-in-from-top-1 duration-150 leading-relaxed -translate-x-1/2 normal-case font-normal select-text pointer-events-auto">
                                <div className="font-bold text-[9px] text-muted-foreground uppercase tracking-wider mb-1">
                                  Column Criteria ({col.type})
                                </div>
                                {(!col.description || !col.description.trim()) ? (
                                  <div className="text-amber-600 dark:text-amber-400 font-medium flex items-start gap-1 mb-1.5 leading-relaxed">
                                    <AlertTriangle size={12} className="shrink-0 mt-0.5" />
                                    <span>No description provided. The LLM may not code this column accurately. Open "Manage Columns" to write a description.</span>
                                  </div>
                                ) : (
                                  <p className="text-foreground font-medium mb-1.5 leading-relaxed">{col.description}</p>
                                )}
                                {col.options && col.options.length > 0 && (
                                  <div className="mt-2 pt-2 border-t border-border/60">
                                    <span className="font-semibold text-muted-foreground text-[9px] uppercase tracking-wider block mb-1">Allowed Categories:</span>
                                    <div className="flex flex-wrap gap-1">
                                      {col.options.map(opt => (
                                        <span key={opt} className="px-1.5 py-0.5 rounded bg-muted text-[10px] font-medium border border-border/40 text-muted-foreground">
                                          {opt}
                                        </span>
                                      ))}
                                    </div>
                                  </div>
                                )}
                              </div>
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y text-xs">
                        {docs.map((doc) => (
                          <tr key={doc.document_id} className="hover:bg-muted/30 transition-colors">
                            <td className="p-3 border-r text-center" style={{ width: 40 }}>
                              <input 
                                type="checkbox" 
                                checked={selectedDocIds.includes(doc.document_id)}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setSelectedDocIds(prev => [...prev, doc.document_id]);
                                  } else {
                                    setSelectedDocIds(prev => prev.filter(id => id !== doc.document_id));
                                  }
                                }}
                                className="rounded border-gray-300 text-primary focus:ring-primary h-3.5 w-3.5 cursor-pointer"
                              />
                            </td>
                            {/* File info cell */}
                             <td className="p-3 border-r font-medium truncate flex items-center justify-between gap-2">
                              <span 
                                className="cursor-pointer text-primary font-semibold hover:underline truncate" 
                                onClick={() => loadDocPreview(doc.document_id)}
                                draggable
                                onDragStart={(e) => {
                                  e.dataTransfer.setData("application/json", JSON.stringify({
                                    id: doc.document_id,
                                    filename: doc.filename.split("/").pop() || ""
                                  }));
                                }}
                              >
                                {doc.filename.split("/").pop()}
                              </span>
                              <div className="flex items-center gap-1">
                                <Button 
                                  variant="ghost" 
                                  size="icon" 
                                  className="h-5 w-5 rounded hover:bg-muted" 
                                  onClick={() => loadDocPreview(doc.document_id)}
                                >
                                  <Eye size={12} />
                                </Button>
                                {isWorkflowDashboard && (
                                   <Button
                                     variant="ghost"
                                     size="icon"
                                     className="h-5 w-5 rounded hover:bg-primary/10 text-primary"
                                     disabled={loadingTraceDocId === doc.document_id}
                                     onClick={() => loadWorkflowTrace(doc.document_id)}
                                     title="View workflow trace"
                                   >
                                     {loadingTraceDocId === doc.document_id ? (
                                       <Loader2 className="animate-spin" size={11} />
                                     ) : (
                                       <GitBranch size={11} />
                                     )}
                                   </Button>
                                 )}
                                 <Button 
                                   variant="ghost" 
                                   size="icon" 
                                   className="h-5 w-5 rounded hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors" 
                                   onClick={() => handleDeleteIndividualDoc(doc.document_id, doc.filename)}
                                   title="Remove document from campaign"
                                 >
                                   <Trash2 size={11} />
                                 </Button>
                                {(doc.status === "completed" || doc.status === "failed") && (
                                  <Button 
                                    variant="ghost" 
                                    size="icon" 
                                    className="h-5 w-5 rounded hover:bg-muted text-primary" 
                                    onClick={() => {
                                      setSelectedRowFeedback(doc);
                                      setRowFeedbackPrompt("");
                                      setShowRowFeedbackModal(true);
                                    }}
                                    title="Re-evaluate all variables in this row with corrective feedback"
                                  >
                                    <Sparkles size={11} />
                                  </Button>
                                )}
                              </div>
                            </td>
                            
                            {/* Status cell */}
                            <td className="p-3 border-r text-center">
                              {doc.status === "completed" && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 font-bold border border-emerald-500/20">
                                  Coded
                                </span>
                              )}
                              {doc.status === "processing" && (
                                <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-primary/10 text-primary font-bold border border-primary/20 relative group/status cursor-help">
                                  <Loader2 size={10} className="animate-spin shrink-0" /> 
                                  <span>Coding ({doc.current_step || 1}/{doc.total_steps || 7})</span>
                                  <div className="absolute left-1/2 bottom-full mb-1.5 hidden group-hover/status:block z-50 w-52 bg-slate-950 text-white rounded-lg p-2.5 text-[10px] leading-normal shadow-xl -translate-x-1/2 text-left border border-white/20 font-sans font-normal">
                                    <span className="font-bold block text-primary uppercase text-[8px] mb-1.5 tracking-wider border-b border-white/10 pb-0.5">Coding Pipeline Steps</span>
                                    <div className="space-y-1">
                                      <div className={doc.current_step === 1 ? "text-emerald-400 font-bold" : "text-slate-400"}>
                                        1. {doc.current_step === 1 ? "● " : ""}Loading Campaign Codebook
                                      </div>
                                      <div className={doc.current_step === 2 ? "text-emerald-400 font-bold" : "text-slate-400"}>
                                        2. {doc.current_step === 2 ? "● " : ""}Extracting Document Text
                                      </div>
                                      <div className={doc.current_step === 3 ? "text-emerald-400 font-bold" : "text-slate-400"}>
                                        3. {doc.current_step === 3 ? "● " : ""}Context Safety Truncation
                                      </div>
                                      <div className={doc.current_step === 4 ? "text-emerald-400 font-bold" : "text-slate-400"}>
                                        4. {doc.current_step === 4 ? "● " : ""}Preparing Dynamic Schema
                                      </div>
                                      <div className={doc.current_step === 5 ? "text-emerald-400 font-bold" : "text-slate-400"}>
                                        5. {doc.current_step === 5 ? "● " : ""}Structured LLM Analysis
                                      </div>
                                      <div className={doc.current_step === 6 ? "text-emerald-400 font-bold" : "text-slate-400"}>
                                        6. {doc.current_step === 6 ? "● " : ""}Saving Coded Cell Values
                                      </div>
                                      <div className={doc.current_step === 7 ? "text-emerald-400 font-bold" : "text-slate-400"}>
                                        7. {doc.current_step === 7 ? "● " : ""}Sequential Delay Safety
                                      </div>
                                    </div>
                                  </div>
                                </div>
                              )}
                              {doc.status === "pending" && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-600 font-bold border border-amber-500/20">
                                  Pending
                                </span>
                              )}
                              {doc.status === "failed" && (
                                <div className="inline-flex items-center gap-1.5">
                                  <span 
                                    className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-destructive/10 text-destructive font-bold border border-destructive/20 cursor-pointer hover:bg-destructive/20 transition-all select-none"
                                    onClick={() => setErrorDoc(doc)}
                                    title="Click to view error details"
                                  >
                                    Failed
                                  </span>
                                  <Button 
                                    variant="ghost" 
                                    size="icon" 
                                    className="h-5 w-5 rounded hover:bg-destructive/10 text-destructive shrink-0" 
                                    onClick={(e) => { e.stopPropagation(); handleRetryDoc(doc.document_id); }}
                                  >
                                    <RefreshCw size={10} />
                                  </Button>
                                </div>
                              )}
                            </td>
                            
                            {/* AI extracted variables & human overrides */}
                            {orderedColumns.map((col) => {
                              const val = doc.coded_values[col.name];
                              const reasoning = doc.coded_values[`${col.name}_reasoning`] ? String(doc.coded_values[`${col.name}_reasoning`]) : "";
                              const hasReasoning = !!reasoning;
                              
                              const benchVal = showBenchmarkComparison ? getMappedBenchmarkValue(doc, col.name) : undefined;
                              const hasBenchmark = benchVal !== undefined && benchVal !== "";
                              const isMismatch = hasBenchmark && normalizeValueForComparison(val, col.type) !== normalizeValueForComparison(benchVal, col.type);
                              
                              return (
                                <td 
                                  key={col.name} 
                                  className={cn(
                                    "p-2 border-r relative group/cell cursor-pointer select-none",
                                    isMismatch 
                                      ? "h-auto py-1.5 bg-rose-500/10 dark:bg-rose-950/20 text-rose-700 dark:text-rose-400 border-rose-300 dark:border-rose-900" 
                                      : "h-10"
                                  )}
                                  onMouseEnter={() => {
                                    if (hoverTimeoutRef.current) {
                                      clearTimeout(hoverTimeoutRef.current);
                                    }
                                    hoverTimeoutRef.current = setTimeout(() => {
                                      setHoveredCell({ docId: doc.document_id, colName: col.name });
                                    }, 900);
                                  }}
                                  onMouseLeave={() => {
                                    if (hoverTimeoutRef.current) {
                                      clearTimeout(hoverTimeoutRef.current);
                                      hoverTimeoutRef.current = null;
                                    }
                                    setHoveredCell(null);
                                  }}
                                  onDoubleClick={() => {
                                    if (doc.status !== "completed" && doc.status !== "failed") return;
                                    const history = doc.coded_values[`${col.name}_history`] || [];
                                    setEditCellData({
                                      docId: doc.document_id,
                                      colName: col.name,
                                      filename: doc.filename.split("/").pop() || "",
                                      value: val === undefined || val === null ? "" : String(val),
                                      reasoning: reasoning,
                                      options: col.options || undefined,
                                      history: history
                                    });
                                    setEditCellVal(val === undefined || val === null ? "" : String(val));
                                    setEditCellReasoning(reasoning);
                                    setReevalFeedback("");
                                    setShowEditCellModal(true);
                                  }}
                                >
                                  {isMismatch ? (
                                    <div className="flex flex-col justify-center w-full py-0.5">
                                      <div className="flex items-center justify-between w-full">
                                        <div className="flex items-center min-w-0">
                                          <span 
                                            className="mr-1 bg-rose-500 hover:bg-rose-600 text-white rounded-full text-[9px] font-black h-4 w-4 flex items-center justify-center cursor-help shrink-0 shadow-sm"
                                            title={`Benchmark value: ${benchVal}\nLLM value: ${val}`}
                                          >
                                            !
                                          </span>
                                          <span className={cn(
                                            "truncate font-mono text-xs",
                                            hasReasoning && "underline decoration-dotted decoration-muted-foreground/50 underline-offset-4"
                                          )}>
                                            <span className="text-[10px] text-muted-foreground font-sans mr-1 select-none">LLM:</span>
                                            {val === undefined || val === null ? (
                                              <span className="text-muted-foreground/30 italic font-sans">double-click</span>
                                            ) : typeof val === "boolean" ? (
                                              val ? (
                                                <span className="bg-emerald-500/10 text-emerald-600 px-1.5 py-0.5 rounded font-bold">True</span>
                                              ) : (
                                                <span className="bg-rose-500/10 text-rose-600 px-1.5 py-0.5 rounded font-bold">False</span>
                                              )
                                            ) : (
                                              String(val)
                                            )}
                                          </span>
                                        </div>
                                        
                                        <div className="flex items-center gap-0.5 shrink-0 ml-1">
                                          {(val !== undefined && val !== null) && (
                                            <button
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                setSelectedCellView({
                                                  filename: doc.filename.split("/").pop() || "",
                                                  columnName: col.name,
                                                  value: String(val),
                                                  reasoning: reasoning || undefined
                                                });
                                              }}
                                              className="hidden group-hover/cell:flex items-center justify-center p-0.5 rounded bg-muted hover:bg-primary/20 text-muted-foreground hover:text-primary"
                                              title="Click to inspect value and reasoning"
                                            >
                                              <Eye size={10} />
                                            </button>
                                          )}
                                          {(doc.status === "completed" || doc.status === "failed") && (
                                            <Edit size={10} className="text-muted-foreground/0 group-hover/cell:text-muted-foreground/60 transition-colors" />
                                          )}
                                        </div>
                                      </div>

                                      {/* Benchmark CSV Value */}
                                      <div className="text-[10px] text-rose-600 dark:text-rose-400 font-sans mt-1 pt-0.5 border-t border-rose-200/50 dark:border-rose-900/30 flex items-center min-w-0">
                                        <span className="font-semibold mr-1 select-none">CSV:</span>
                                        <span className="font-mono truncate bg-rose-500/5 px-1 py-0.2 rounded">
                                          {benchVal === undefined || benchVal === null || benchVal === "" ? (
                                            <span className="italic text-muted-foreground/50">empty</span>
                                          ) : (
                                            String(benchVal)
                                          )}
                                        </span>
                                      </div>
                                    </div>
                                  ) : (
                                    <div className="flex items-center justify-between w-full h-full">
                                      <span className={cn(
                                        "truncate block flex-1 leading-normal font-mono",
                                        hasReasoning && "underline decoration-dotted decoration-muted-foreground/50 underline-offset-4"
                                      )}>
                                        {val === undefined || val === null ? (
                                          <span className="text-muted-foreground/30 italic font-sans">double-click</span>
                                        ) : typeof val === "boolean" ? (
                                          val ? (
                                            <span className="bg-emerald-500/10 text-emerald-600 px-1.5 py-0.5 rounded font-bold">True</span>
                                          ) : (
                                            <span className="bg-rose-500/10 text-rose-600 px-1.5 py-0.5 rounded font-bold">False</span>
                                          )
                                        ) : (
                                          String(val)
                                        )}
                                      </span>
                                      
                                      <div className="flex items-center gap-0.5">
                                        {(val !== undefined && val !== null) && (
                                          <button
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              setSelectedCellView({
                                                filename: doc.filename.split("/").pop() || "",
                                                columnName: col.name,
                                                value: String(val),
                                                reasoning: reasoning || undefined
                                              });
                                            }}
                                            className="hidden group-hover/cell:flex items-center justify-center p-0.5 rounded bg-muted hover:bg-primary/20 text-muted-foreground hover:text-primary"
                                            title="Click to inspect value and reasoning"
                                          >
                                            <Eye size={10} />
                                          </button>
                                        )}
                                        {(doc.status === "completed" || doc.status === "failed") && (
                                          <Edit size={10} className="text-muted-foreground/0 group-hover/cell:text-muted-foreground/60 transition-colors" />
                                        )}
                                      </div>
                                    </div>
                                  )}
                                  
                                  {/* Premium reasoning tooltip */}
                                  {hasReasoning && hoveredCell?.docId === doc.document_id && hoveredCell?.colName === col.name && (
                                    <div className="absolute left-1/2 bottom-full mb-2.5 z-50 w-80 bg-slate-900 text-slate-100 border border-slate-700/80 rounded-lg p-3 text-xs shadow-2xl animate-in fade-in slide-in-from-bottom-1 duration-150 leading-relaxed -translate-x-1/2 normal-case font-normal select-text pointer-events-auto">
                                      <div className="font-bold text-[9px] text-primary uppercase tracking-wider mb-1">
                                        AI Reasoning & Evidence
                                      </div>
                                      <p className="leading-relaxed whitespace-pre-wrap">{reasoning}</p>
                                    </div>
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="flex items-center justify-between border-t px-4 py-3 text-xs text-muted-foreground">
                    <span>{campaignDocumentTotal} documents · page {documentPage} of {documentPageCount}</span>
                    <div className="flex gap-2">
                      <Button variant="outline" size="sm" disabled={documentPage <= 1 || loading} onClick={() => setDocumentPage(documentPage - 1)}>Previous</Button>
                      <Button variant="outline" size="sm" disabled={documentPage >= documentPageCount || loading} onClick={() => setDocumentPage(documentPage + 1)}>Next</Button>
                    </div>
                  </div>
                  </>
                )}
              </div>
            )}
          </div>

          {/* Right Panel: Side Tab Drawer (Preview or Chat) */}
          {rightPanel !== "none" && (
            <div className="absolute inset-0 z-20 flex h-full w-full flex-col border-l bg-card shadow-lg md:relative md:inset-auto md:z-auto md:h-full md:w-[420px] md:shrink-0">
              
              {/* Tab Header bar */}
              <div className="border-b px-4 py-3 bg-muted/30 flex justify-between items-center">
                <div className="flex gap-2">
                  <Button 
                    variant={rightPanel === "preview" ? "secondary" : "ghost"}
                    size="sm"
                    className="text-xs h-8 px-3 font-semibold"
                    onClick={() => {
                      if (previewDocId) setRightPanel("preview");
                      else toast.error("Click on a file name to preview its contents.");
                    }}
                  >
                    File Preview
                  </Button>
                  <Button 
                    variant={rightPanel === "chat" ? "secondary" : "ghost"}
                    size="sm"
                    className="text-xs h-8 px-3 font-semibold"
                    onClick={() => setRightPanel("chat")}
                  >
                    Campaign Chat
                  </Button>
                </div>
                
                <Button variant="ghost" size="icon" className="h-7 w-7 rounded-full hover:bg-muted" onClick={() => setRightPanel("none")}>
                  <X size={15} />
                </Button>
              </div>

              {/* Panel Content */}
              <div className="flex-1 overflow-hidden flex flex-col">
                
                {/* Content Case 1: Plain Text Document Preview */}
                {rightPanel === "preview" && (
                  <div className="flex-1 flex flex-col overflow-hidden">
                    <div className="px-4 py-2 border-b bg-muted/10 text-[10px] text-muted-foreground flex justify-between items-center">
                      <span>PREVIEW MODE (TEXT ONLY)</span>
                      {previewDocId && (
                        <span className="font-semibold text-primary">
                          {docs.find((d) => d.document_id === previewDocId)?.filename.split("/").pop()}
                        </span>
                      )}
                    </div>
                    <div className="flex-1 overflow-y-auto p-4 bg-muted/5 font-mono text-[11px] leading-relaxed select-text whitespace-pre-wrap">
                      {loadingPreview ? (
                        <div className="flex flex-col gap-2 items-center justify-center py-24">
                          <Loader2 size={24} className="animate-spin text-primary" />
                          <span>Extracting file view...</span>
                        </div>
                      ) : (
                        previewText || <span className="text-muted-foreground/40 italic">No document selected. Click a file name in the table to display content.</span>
                      )}
                    </div>
                  </div>
                )}

                {/* Content Case 2: Campaign Chatbot */}
                {rightPanel === "chat" && (
                  <AssistantRuntimeProvider runtime={campaignChatRuntime}>
                    <ResearchComposerContext.Provider value={{
                      documents: campaignResearchDocuments,
                      pinnedDocuments: pinnedCampaignDocuments,
                      setPinnedDocuments: setPinnedCampaignDocuments,
                      allowFailedDocuments: true,
                      documentHint: "Type @ to pin a campaign document.",
                    }}>
                      <TooltipProvider>
                        <div
                          className="flex min-h-0 flex-1 flex-col overflow-hidden"
                          onDragOver={(event) => event.preventDefault()}
                          onDrop={(event) => {
                            event.preventDefault();
                            try {
                              const data = event.dataTransfer.getData("application/json");
                              if (!data) return;
                              const dropped = JSON.parse(data) as { id?: string; filename?: string };
                              const document = campaignResearchDocuments.find(({ id }) => id === dropped.id);
                              if (!document || pinnedCampaignDocuments.some(({ id }) => id === document.id)) return;
                              setPinnedCampaignDocuments((current) => [...current, document]);
                              toast.info(`Pinned "${dropped.filename || document.filename}" for this chat.`);
                            } catch (error) {
                              console.error("Could not pin the dropped campaign document:", error);
                            }
                          }}
                        >
                          <Thread components={campaignChatComponents} autoFocus={false} />
                        </div>
                      </TooltipProvider>
                    </ResearchComposerContext.Provider>
                  </AssistantRuntimeProvider>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Modal: View Prompt Codebook */}
        <Dialog open={showPromptModal} onOpenChange={setShowPromptModal}>
          <DialogContent className="w-[96vw] sm:max-w-2xl max-h-[80vh] flex flex-col">
            <DialogHeader>
              <DialogTitle className="text-xl font-bold flex items-center gap-2 border-b pb-2">
                <BookOpen size={18} className="text-primary" />
                Campaign Codebook / Guidelines
              </DialogTitle>
            </DialogHeader>
            <div className="flex-1 overflow-y-auto mt-4 pr-3 bg-muted/5 rounded p-4 font-mono text-xs leading-relaxed select-text whitespace-pre-wrap">
              {campaign?.prompt}
            </div>
            <div className="flex justify-end pt-3 mt-2 border-t">
              <Button onClick={() => setShowPromptModal(false)}>Close</Button>
            </div>
          </DialogContent>
        </Dialog>

        {/* Modal: Workflow Trace */}
        <Dialog open={!!workflowTraceDoc} onOpenChange={(open) => { if (!open) setWorkflowTraceDoc(null); }}>
          <DialogContent 
            className="w-[94vw] sm:max-w-none lg:max-w-none max-h-none overflow-hidden flex flex-col p-0"
            style={{ width: `${traceModalWidth}px`, height: `min(${traceModalHeight}px, 90vh)`, maxWidth: '98vw', maxHeight: '96vh' }}
          >
            {/* Resize Handles */}
            <div 
              className="absolute top-0 right-0 w-1.5 h-full cursor-ew-resize hover:bg-primary/10 active:bg-primary/25 transition-colors z-50"
              onMouseDown={(e) => handleModalResizeWidth(e, false)}
            />
            <div 
              className="absolute top-0 left-0 w-1.5 h-full cursor-ew-resize hover:bg-primary/10 active:bg-primary/25 transition-colors z-50"
              onMouseDown={(e) => handleModalResizeWidth(e, true)}
            />
            <div 
              className="absolute bottom-0 left-0 w-full h-1.5 cursor-ns-resize hover:bg-primary/10 active:bg-primary/25 transition-colors z-50"
              onMouseDown={(e) => handleModalResizeHeight(e, false)}
            />
            <div 
              className="absolute bottom-0 right-0 w-4 h-4 cursor-se-resize hover:bg-primary/20 active:bg-primary/30 z-50 flex items-center justify-center"
              onMouseDown={handleModalResizeCorner}
            >
              <svg width="8" height="8" viewBox="0 0 10 10" className="text-muted-foreground opacity-60">
                <path d="M10,0 L0,10 M10,4 L4,10 M10,8 L8,10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
            </div>

            <DialogHeader>
              <div className="border-b px-6 py-4">
                <DialogTitle className="flex items-center gap-2 text-xl font-bold">
                  <span className="rounded-lg bg-primary/10 p-2 text-primary">
                    <GitBranch size={18} />
                  </span>
                  Workflow Trace
                </DialogTitle>
                <p className="mt-2 break-all font-mono text-xs text-muted-foreground">
                  {workflowTraceDoc?.filename.split("/").pop()}
                </p>
              </div>
            </DialogHeader>
            <div className="grid min-h-0 flex-1 gap-0 overflow-hidden lg:grid-cols-[320px_1fr]">
              <aside className="min-h-0 overflow-y-auto border-r bg-muted/20 p-5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Final outputs</p>
                <div className="mt-3 space-y-2">
                  {Object.entries(workflowTraceDoc?.coded_values || {}).map(([key, value]) => (
                    <div key={key} className="rounded-lg border bg-background p-3">
                      <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">{key}</p>
                      <p className="mt-1 break-words font-mono text-sm font-semibold">
                        {typeof value === "boolean" ? (value ? "True" : "False") : String(value)}
                      </p>
                    </div>
                  ))}
                  {Object.keys(workflowTraceDoc?.coded_values || {}).length === 0 && (
                    <div className="rounded-lg border border-dashed p-4 text-xs text-muted-foreground">No final outputs saved.</div>
                  )}
                </div>
                {workflowTraceDoc?.error_message && (
                  <div className="mt-4 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
                    <p className="mb-1 font-bold uppercase">Error</p>
                    {workflowTraceDoc.error_message}
                  </div>
                )}
              </aside>

              <section className="min-h-0 overflow-y-auto p-5">
                <div className="mb-4 flex items-center justify-between gap-3">
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Execution trace</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Node-by-node outputs, hidden audit details, validation, and skipped branches.
                    </p>
                  </div>
                  <span className="rounded-full bg-muted px-2 py-1 text-[10px] font-bold uppercase text-muted-foreground">
                    {workflowTraceDoc?.workflow_trace?.length || 0} nodes
                  </span>
                </div>
                {(!workflowTraceDoc?.workflow_trace || workflowTraceDoc.workflow_trace.length === 0) ? (
                  <div className="rounded-xl border border-dashed py-16 text-center text-xs text-muted-foreground">No workflow trace was stored for this row yet.</div>
                ) : workflowTraceDoc.workflow_trace.map((item: any, index: number) => (
                  <div key={`${item.node_id}-${index}`} className={`mb-3 rounded-xl border bg-card p-4 shadow-sm ${item.status === "skipped" ? "opacity-65" : ""}`}>
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded bg-primary/10 px-2 py-1 text-[9px] font-bold uppercase text-primary">
                            {String(item.kind || "").replace("_", " ")}
                          </span>
                          <span className="font-mono text-[10px] text-muted-foreground">{item.node_id}</span>
                        </div>
                        <p className="mt-2 break-words text-sm font-bold">{item.name}</p>
                      </div>
                      <span className={`shrink-0 rounded-full px-2.5 py-1 text-[9px] font-bold uppercase ${item.status === "completed" ? "bg-emerald-500/10 text-emerald-600" : item.status === "skipped" ? "bg-muted text-muted-foreground" : "bg-destructive/10 text-destructive"}`}>{item.status}</span>
                    </div>
                    {item.message && <p className="mt-2 text-[10px] text-muted-foreground">{item.message}</p>}
                    {renderOutputs(item.outputs || {})}
                  </div>
                ))}
              </section>
            </div>
          </DialogContent>
        </Dialog>

        {/* Modal: Duplicate File Detection */}
        <Dialog open={showDuplicateModal} onOpenChange={(open) => { if (!open) setShowDuplicateModal(false); }}>
          <DialogContent className="w-[96vw] sm:max-w-lg">
            <DialogHeader>
              <DialogTitle className="text-lg font-bold flex items-center gap-2">
                <AlertCircle size={18} className="text-amber-500" />
                Duplicate Files Detected
              </DialogTitle>
            </DialogHeader>

            <p className="text-sm text-muted-foreground mt-1">
              {duplicateFiles.length === 1
                ? "1 file is already in this dashboard."
                : `${duplicateFiles.length} files are already in this dashboard.`}
              {" "}Select which ones you want to <strong>re-run through the LLM</strong> to recompute values. Unselected files will be skipped.
            </p>

            {/* New files summary */}
            {(() => {
              const newFiles = pendingUploadFiles.filter(f => !duplicateFiles.includes(f.name));
              return newFiles.length > 0 ? (
                <div className="mt-3 text-xs text-muted-foreground bg-muted/40 rounded-lg p-3 border border-border/50">
                  <span className="font-semibold text-foreground">{newFiles.length} new file{newFiles.length > 1 ? "s" : ""}</span> will always be uploaded: {newFiles.map(f => f.name).join(", ")}
                </div>
              ) : null;
            })()}

            {/* Duplicate file checkboxes */}
            <div className="mt-3 max-h-64 overflow-y-auto space-y-2 pr-1">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Already in dashboard</span>
                <button
                  className="text-xs text-primary hover:underline"
                  onClick={() => {
                    if (selectedForRecompute.size === duplicateFiles.length) {
                      setSelectedForRecompute(new Set());
                    } else {
                      setSelectedForRecompute(new Set(duplicateFiles));
                    }
                  }}
                >
                  {selectedForRecompute.size === duplicateFiles.length ? "Deselect all" : "Select all"}
                </button>
              </div>
              {duplicateFiles.map(filename => (
                <label
                  key={filename}
                  className="flex items-center gap-3 p-2.5 rounded-lg border border-border/60 bg-muted/30 hover:bg-muted/60 cursor-pointer transition-colors"
                >
                  <input
                    type="checkbox"
                    className="rounded accent-primary h-4 w-4 flex-shrink-0"
                    checked={selectedForRecompute.has(filename)}
                    onChange={(e) => {
                      const next = new Set(selectedForRecompute);
                      if (e.target.checked) next.add(filename); else next.delete(filename);
                      setSelectedForRecompute(next);
                    }}
                  />
                  <span className="text-sm font-mono truncate text-foreground">{filename}</span>
                  {selectedForRecompute.has(filename) && (
                    <span className="ml-auto text-[10px] font-bold text-amber-600 bg-amber-500/10 border border-amber-500/20 px-1.5 py-0.5 rounded shrink-0">
                      Re-run LLM
                    </span>
                  )}
                </label>
              ))}
            </div>

            <div className="flex gap-3 justify-end pt-4 border-t mt-2">
              <Button
                variant="outline"
                disabled={uploadingFiles}
                onClick={() => {
                  setShowDuplicateModal(false);
                  setPendingUploadFiles([]);
                  setDuplicateFiles([]);
                }}
              >
                Cancel
              </Button>
              <Button
                variant="ghost"
                disabled={uploadingFiles}
                onClick={async () => {
                  setUploadingFiles(true);
                  setShowDuplicateModal(false);
                  // Upload only the genuinely new files, skip all duplicates
                  const newOnly = pendingUploadFiles.filter(f => !duplicateFiles.includes(f.name));
                  setPendingUploadFiles([]);
                  setDuplicateFiles([]);
                  if (newOnly.length > 0) {
                    await doUploadFiles(newOnly, new Set());
                  } else {
                    toast.info("All files were already present — nothing to upload.");
                    setUploadingFiles(false);
                  }
                }}
              >
                Skip All Duplicates
              </Button>
              <Button
                disabled={uploadingFiles}
                onClick={async () => {
                  setUploadingFiles(true);
                  setShowDuplicateModal(false);
                  const recompute = new Set(selectedForRecompute);
                  const files = [...pendingUploadFiles];
                  setPendingUploadFiles([]);
                  setDuplicateFiles([]);
                  setSelectedForRecompute(new Set());
                  await doUploadFiles(files, recompute);
                }}
              >
                Confirm
                {selectedForRecompute.size > 0 && (
                  <span className="ml-1.5 bg-card/20 text-white text-[10px] font-bold px-1.5 py-0.5 rounded">
                    +{selectedForRecompute.size} re-run
                  </span>
                )}
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        {/* Modal: Link Workspace Documents */}
        <Dialog open={showLinkModal} onOpenChange={setShowLinkModal}>
          <DialogContent className="w-[96vw] sm:max-w-xl max-h-[85vh] flex flex-col">
            <DialogHeader>
              <DialogTitle className="text-lg font-bold flex items-center gap-2 border-b pb-2">
                <Layers size={18} className="text-primary" />
                Link Workspace Files
              </DialogTitle>
            </DialogHeader>
            
            <p className="text-xs text-muted-foreground my-2">
              Select files from your global workspace library to code in this campaign dashboard.
            </p>

             <div className="mb-3">
              <Input
                type="text"
                placeholder="Search by file name or tag..."
                value={linkSearchQuery}
                onChange={(e) => setLinkSearchQuery(e.target.value)}
                className="text-xs h-9"
              />
            </div>

            <div className="flex-grow overflow-y-auto border border-border/80 rounded-lg p-2 bg-muted/5 min-h-[300px] max-h-[45vh]">
              {globalDocs.length === 0 ? (
                <p className="text-center text-xs text-muted-foreground py-12">No workspace documents found.</p>
              ) : (() => {
                const unlinkedDocs = globalDocs.filter((gd) => !docs.some((d) => d.document_id === gd.id));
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
                                  strokeWidth="2.5"
                                >
                                  <path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" />
                                  <polyline points="14 2 14 8 20 8" />
                                </svg>
                              </div>
                              <span className="font-medium truncate text-foreground/95" title={child.name}>
                                {child.name}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 mt-0.5 ml-5">
                              <span className="text-[9px] text-muted-foreground/75">
                                {(doc.file_size / 1024).toFixed(1)} KB
                              </span>
                              {doc.metadata?.tags && doc.metadata.tags.length > 0 && (
                                <div className="flex flex-wrap gap-1">
                                  {doc.metadata.tags.map((tag: string) => (
                                    <span key={tag} className="px-1 py-0.2 rounded bg-primary/10 text-primary text-[8px] font-bold border border-primary/20">
                                      {tag}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    }
                  });

                  return rows;
                };

                return <div className="space-y-0.5">{renderTree(root)}</div>;
              })()}
            </div>

            <div className="flex justify-end gap-3 pt-3 border-t mt-4">
              <Button 
                variant="outline" 
                disabled={linkingDocs}
                onClick={() => { setShowLinkModal(false); setSelectedGlobalDocIds([]); }}
              >
                Cancel
              </Button>
              <Button 
                onClick={handleLinkDocuments} 
                disabled={selectedGlobalDocIds.length === 0 || linkingDocs}
              >
                {linkingDocs ? (
                  <>
                    <Loader2 size={13} className="animate-spin mr-1.5" />
                    Linking...
                  </>
                ) : (
                  `Link ${selectedGlobalDocIds.length} Selected`
                )}
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        {/* Modal: View Column Information */}
        <Dialog open={!!selectedColumnInfo} onOpenChange={(open) => !open && setSelectedColumnInfo(null)}>
          <DialogContent className="w-[96vw] sm:max-w-md bg-card border border-border shadow-2xl rounded-lg text-foreground">
            <DialogHeader>
              <DialogTitle className="text-lg font-bold flex items-center gap-2 border-b pb-2">
                <Info size={20} className="text-primary" />
                Column Information
              </DialogTitle>
            </DialogHeader>
            <div className="mt-4 space-y-4 text-xs leading-normal">
              <div>
                <span className="font-bold text-muted-foreground block uppercase text-[10px] tracking-wider mb-1">Column Name</span>
                <span className="font-mono text-foreground font-semibold bg-muted px-2 py-1 rounded text-sm block w-fit border">{selectedColumnInfo?.name}</span>
              </div>
              <div>
                <span className="font-bold text-muted-foreground block uppercase text-[10px] tracking-wider mb-1">Type</span>
                <span className="capitalize font-semibold text-foreground bg-muted px-2 py-0.5 rounded border block w-fit text-[11px]">{selectedColumnInfo?.type}</span>
              </div>
              <div>
                <span className="font-bold text-muted-foreground block uppercase text-[10px] tracking-wider mb-1">Description / Coding Criteria</span>
                <div className="p-3 bg-muted/30 border rounded-lg text-sm text-foreground leading-relaxed whitespace-pre-wrap">
                  {selectedColumnInfo?.description || <span className="text-amber-500 italic">No description provided.</span>}
                </div>
              </div>
              {selectedColumnInfo?.options && selectedColumnInfo.options.length > 0 && (
                <div>
                  <span className="font-bold text-muted-foreground block uppercase text-[10px] tracking-wider mb-1.5">Allowed Categories</span>
                  <div className="flex flex-wrap gap-1.5">
                    {selectedColumnInfo.options.map(opt => (
                      <span key={opt} className="px-2 py-1 rounded bg-muted text-[11px] font-semibold border text-muted-foreground">
                        {opt}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <div className="flex justify-end pt-3 border-t mt-4">
              <Button variant="outline" size="sm" onClick={() => setSelectedColumnInfo(null)}>
                Close
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        {/* Modal: View Coding Failure Details */}
        <Dialog open={!!errorDoc} onOpenChange={(open) => !open && setErrorDoc(null)}>
          <DialogContent className="w-[96vw] sm:max-w-md">
            <DialogHeader>
              <DialogTitle className="text-base font-bold flex items-center gap-2 text-destructive border-b pb-2">
                <AlertCircle size={18} />
                Coding Failure Details
              </DialogTitle>
            </DialogHeader>
            <div className="mt-3 space-y-3 text-xs leading-normal">
              <div>
                <span className="font-bold text-muted-foreground block uppercase text-[10px]">File Name</span>
                <span className="font-mono text-foreground font-semibold">{errorDoc?.filename.split("/").pop()}</span>
              </div>
              <div>
                <span className="font-bold text-muted-foreground block uppercase text-[10px]">Error Type</span>
                <span className="inline-flex px-2 py-0.5 rounded bg-destructive/10 text-destructive font-bold text-[10px] mt-0.5">
                  {errorDoc?.error_type || "EXTRACTION_FAILURE"}
                </span>
              </div>
              <div>
                <span className="font-bold text-muted-foreground block uppercase text-[10px]">Error Message</span>
                <div className="mt-1 bg-muted/60 border rounded p-3 font-mono text-[10px] whitespace-pre-wrap max-h-60 overflow-y-auto select-text leading-relaxed">
                  {errorDoc?.error_message || "No error message provided."}
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t mt-4">
              <Button variant="outline" onClick={() => setErrorDoc(null)}>
                Close
              </Button>
              {errorDoc && (
                <Button 
                  onClick={() => {
                    const docId = errorDoc.document_id;
                    setErrorDoc(null);
                    void handleRetryDoc(docId);
                  }}
                  className="gap-1.5"
                >
                  <RefreshCw size={12} /> Retry Coding
                </Button>
              )}
            </div>
          </DialogContent>
        </Dialog>

        {/* Modal: View Coded Cell Text Details */}
        <Dialog open={!!selectedCellView} onOpenChange={(open) => !open && setSelectedCellView(null)}>
          <DialogContent className="w-[96vw] sm:max-w-lg max-h-[80vh] flex flex-col">
            <DialogHeader>
              <DialogTitle className="text-base font-bold flex items-center gap-2 border-b pb-2">
                <Eye size={18} className="text-primary" />
                Value Inspector: {selectedCellView?.columnName}
              </DialogTitle>
            </DialogHeader>
            <div className="mt-2 space-y-3 text-xs leading-normal flex-1 overflow-hidden flex flex-col">
              <div className="flex-shrink-0">
                <span className="font-bold text-muted-foreground block uppercase text-[10px]">File Name</span>
                <span className="font-mono text-foreground font-semibold">{selectedCellView?.filename}</span>
              </div>
              <div className="flex-1 flex flex-col min-h-0 space-y-3 overflow-y-auto">
                <div className="flex-1 flex flex-col min-h-[100px]">
                  <span className="font-bold text-muted-foreground block uppercase text-[10px] mb-1">Full Value</span>
                  <div className="flex-1 bg-muted/65 border rounded p-3 font-mono text-[11px] whitespace-pre-wrap select-text leading-relaxed">
                    {selectedCellView?.value}
                  </div>
                </div>
                {selectedCellView?.reasoning && (
                  <div className="flex-1 flex flex-col min-h-[120px]">
                    <span className="font-bold text-muted-foreground block uppercase text-[10px] mb-1">AI Reasoning & Evidence</span>
                    <div className="flex-1 bg-primary/5 border border-primary/20 rounded p-3 font-sans text-xs whitespace-pre-wrap select-text leading-relaxed">
                      {selectedCellView.reasoning}
                    </div>
                  </div>
                )}
              </div>
            </div>
            <div className="flex justify-end pt-3 border-t mt-4 flex-shrink-0">
              <Button variant="outline" onClick={() => setSelectedCellView(null)}>
                Close
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        {/* Modal: Manage Columns & Campaign Settings */}
        <Dialog open={showSchemaModal} onOpenChange={setShowSchemaModal}>
          <DialogContent className="w-[96vw] sm:max-w-5xl lg:max-w-6xl h-[92vh] max-h-[92vh] flex flex-col overflow-hidden p-5">
            <DialogHeader>
              <DialogTitle className="text-base font-bold flex items-center gap-2 border-b pb-2">
                <Edit size={18} className="text-primary" />
                Manage Campaign Settings & Columns
              </DialogTitle>
            </DialogHeader>
            <form onSubmit={handleSchemaSave} className="flex-1 flex flex-col min-h-0">
              <div className="mt-2 space-y-5 flex-1 overflow-y-auto pr-2">
                {/* Basic info section */}
                <div className="space-y-3 p-4 bg-muted/30 border rounded-lg">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">General Info</h4>
                  <div>
                    <label className="text-[10px] font-bold text-muted-foreground uppercase">Campaign Name</label>
                    <Input 
                      value={campaignName}
                      onChange={(e) => setCampaignName(e.target.value)}
                      placeholder="E.g. Financial Regulation Audit"
                      className="mt-1 text-xs"
                      required
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-bold text-muted-foreground uppercase">Description</label>
                    <Input 
                      value={campaignDesc}
                      onChange={(e) => setCampaignDesc(e.target.value)}
                      placeholder="E.g. Quantifying delegation of agency discretion..."
                      className="mt-1 text-xs"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-bold text-muted-foreground uppercase">System Prompt / Codebook</label>
                    <textarea 
                      value={campaignPromptText}
                      onChange={(e) => setCampaignPromptText(e.target.value)}
                      placeholder="Paste your system prompt instructions/codebook rules..."
                      className="w-full bg-background border border-input rounded mt-1 p-2 text-xs min-h-[100px] focus:outline-none focus:ring-2 focus:ring-primary"
                      required
                    />
                  </div>
                </div>

                {/* Variable Schema columns list section */}
                <div className="space-y-3">
                  <div className="flex justify-between items-center">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Extracted Variables (Columns)</h4>
                    <Button 
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setSchemaFields([...schemaFields, { name: "new_column_" + (schemaFields.length + 1), type: "string", description: "", options_raw: "", prompt: "", depends_on: [] }])}
                      className="h-7 text-xs gap-1"
                    >
                      <Plus size={11} /> Add Column
                    </Button>
                  </div>
                  
                  {schemaFields.length === 0 ? (
                    <p className="text-xs text-muted-foreground italic text-center p-4 border border-dashed rounded-lg">No columns defined. Click Add Column to start.</p>
                  ) : (
                    <div className="space-y-3">
                      {schemaFields.map((col, idx) => (
                        <div key={idx} className="p-4 border rounded-xl bg-card shadow-sm space-y-3 relative">
                          <div className="flex justify-between items-center border-b pb-1.5">
                            <div className="flex items-center gap-2">
                              <span className="rounded-full bg-primary/10 px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-primary">Step {idx + 1}</span>
                              <span className="text-[11px] font-semibold text-muted-foreground">Define and evaluate this column</span>
                              {!col.description?.trim() && (
                                <span className="flex items-center gap-1 text-[9px] text-amber-500 font-semibold bg-amber-500/10 border border-amber-500/20 px-1.5 py-0.5 rounded animate-pulse">
                                  <AlertTriangle size={10} /> Missing Description
                                </span>
                              )}
                            </div>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              onClick={() => setSchemaFields(schemaFields.filter((_, i) => i !== idx))}
                              className="h-5 w-5 hover:bg-destructive/15 text-destructive rounded"
                            >
                              <X size={12} />
                            </Button>
                          </div>
                          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                            <div className="col-span-1">
                              <label className="text-[9px] font-bold text-muted-foreground uppercase">Variable Name (snake_case)</label>
                              <Input 
                                value={col.name}
                                onChange={(e) => updateSchemaField(idx, "name", e.target.value)}
                                placeholder="E.g. discretion_level"
                                className="mt-0.5 text-xs h-8"
                                required
                              />
                            </div>
                            <div className="col-span-1">
                              <label className="text-[9px] font-bold text-muted-foreground uppercase">Data Type</label>
                              <select
                                value={col.type}
                                onChange={(e) => updateSchemaField(idx, "type", e.target.value)}
                                className="w-full bg-background border border-input rounded mt-0.5 px-2 h-8 text-xs focus:outline-none focus:ring-1 focus:ring-primary"
                              >
                                <option value="string">String</option>
                                <option value="number">Number</option>
                                <option value="boolean">Boolean</option>
                              </select>
                            </div>
                            <div className="col-span-1">
                              <label className="text-[9px] font-bold text-muted-foreground uppercase">Allowed Options (Categorical)</label>
                              <Input 
                                value={col.options_raw || ""}
                                onChange={(e) => updateSchemaField(idx, "options_raw", e.target.value)}
                                placeholder="Comma separated, e.g. Y, N, Unclear"
                                className="mt-0.5 text-xs h-8"
                              />
                            </div>
                          </div>
                          <div>
                            <label className="text-[9px] font-bold text-muted-foreground uppercase">Instructions / Criteria for LLM Decision</label>
                            <textarea
                              value={col.description || ""}
                              onChange={(e) => updateSchemaField(idx, "description", e.target.value)}
                              placeholder="Explain exactly how the LLM should evaluate and score this variable..."
                              className="w-full bg-background border border-input rounded mt-0.5 p-2 text-xs min-h-[50px] focus:outline-none focus:ring-1 focus:ring-primary font-sans leading-normal"
                            />
                          </div>
                          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                            <div className="space-y-1">
                              <label className="text-[9px] font-bold text-muted-foreground uppercase">Column Prompt / Rubric</label>
                              <textarea
                                value={col.prompt || ""}
                                onChange={(e) => updateSchemaField(idx, "prompt", e.target.value)}
                                placeholder="Optional detailed prompt used specifically for this column..."
                                className="w-full bg-background border border-input rounded mt-0.5 p-2 text-xs min-h-[70px] focus:outline-none focus:ring-1 focus:ring-primary font-sans leading-normal"
                              />
                            </div>
                            <div className="rounded-lg border bg-muted/20 p-3">
                              <ColumnDependencySelector
                                columns={schemaFields}
                                columnIndex={idx}
                                value={col.depends_on || []}
                                onChange={(dependencies) => updateSchemaField(idx, "depends_on", dependencies)}
                              />
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex justify-end gap-3 pt-3 border-t mt-4 flex-shrink-0">
                <Button type="button" variant="outline" onClick={() => setShowSchemaModal(false)}>
                  Cancel
                </Button>
                <Button type="submit">
                  Save Changes
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>

        {/* Modal: Edit Cell Value & Reasoning */}
        <Dialog open={showEditCellModal} onOpenChange={setShowEditCellModal}>
          <DialogContent 
            className={cn(
              "flex flex-col p-6 overflow-hidden transition-all duration-200",
              editCellModalSize === 'standard' && "sm:max-w-3xl md:max-w-4xl h-[85vh] max-h-[85vh] w-[95vw] sm:w-full",
              editCellModalSize === 'wide' && "sm:max-w-5xl md:max-w-6xl lg:max-w-7xl h-[90vh] max-h-[90vh] w-[95vw] sm:w-full",
              editCellModalSize === 'full' && "sm:max-w-[96vw] md:max-w-[96vw] lg:max-w-[96vw] w-[96vw] h-[96vh] max-h-[96vh]"
            )}
          >
            <DialogHeader className="flex-shrink-0">
              <DialogTitle className="text-base font-bold flex items-center justify-between border-b pb-2">
                <div className="flex items-center gap-2">
                  <Edit size={18} className="text-primary animate-pulse" />
                  <span>Inspect & Correct Cell: <span className="font-mono text-primary lowercase">{editCellData?.colName}</span></span>
                </div>
                <div className="flex items-center gap-3">
                  <div className="flex items-center bg-muted/70 p-0.5 rounded-lg border border-border/60 text-xs">
                    <button
                      type="button"
                      onClick={() => setEditCellModalSize('standard')}
                      className={cn(
                        "px-2.5 py-1 rounded-md font-medium text-[11px] transition-all",
                        editCellModalSize === 'standard'
                          ? "bg-background text-foreground shadow-sm font-semibold"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      Standard
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditCellModalSize('wide')}
                      className={cn(
                        "px-2.5 py-1 rounded-md font-medium text-[11px] transition-all",
                        editCellModalSize === 'wide'
                          ? "bg-background text-foreground shadow-sm font-semibold"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      Widescreen
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditCellModalSize('full')}
                      className={cn(
                        "px-2.5 py-1 rounded-md font-medium text-[11px] transition-all",
                        editCellModalSize === 'full'
                          ? "bg-background text-foreground shadow-sm font-semibold"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      Fullscreen
                    </button>
                  </div>
                  <span className="text-xs font-mono font-medium text-muted-foreground bg-muted px-2 py-0.5 rounded max-w-[150px] truncate">
                    {editCellData?.filename}
                  </span>
                </div>
              </DialogTitle>
            </DialogHeader>

            <div className="flex-1 overflow-y-auto pr-1 space-y-6 py-2">
              {/* Split layout: Manual Override vs AI Re-evaluation */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-stretch">
                {/* Left Side: Manual Override */}
                <div className="border border-border/60 bg-muted/10 rounded-xl p-5 flex flex-col justify-between shadow-sm">
                  <div>
                    <h4 className="font-bold text-xs uppercase tracking-wider text-muted-foreground mb-4 flex items-center gap-1.5 border-b pb-2">
                      <span className="h-2 w-2 rounded-full bg-blue-500 shadow-sm shadow-blue-500/50" />
                      Manual Value Override
                    </h4>
                    <div className="space-y-4 text-xs">
                      {showBenchmarkComparison && parsedBenchmark && (() => {
                        const doc = docs.find(d => d.document_id === editCellData?.docId);
                        if (!doc || !editCellData) return null;
                        const benchVal = getMappedBenchmarkValue(doc, editCellData.colName);
                        if (benchVal === undefined || benchVal === "") return null;
                        return (
                          <div className="bg-rose-500/10 dark:bg-rose-950/20 text-rose-700 dark:text-rose-400 p-3 rounded-lg border border-rose-200 dark:border-rose-900 text-xs">
                            <span className="font-bold block uppercase text-[10px] tracking-wider mb-1 flex items-center gap-1.5">
                              <Sparkles size={11} className="text-amber-500 fill-amber-500 animate-pulse" />
                              Standard Benchmark Value
                            </span>
                            <span className="font-mono text-xs font-bold">{String(benchVal)}</span>
                          </div>
                        );
                      })()}

                      <div>
                        <span className="font-bold text-muted-foreground block uppercase text-[10px] tracking-wider mb-1.5">
                          Override Value
                        </span>
                        {editCellData?.options && editCellData.options.length > 0 ? (
                          <select
                            className="w-full bg-background border border-input rounded px-3 py-2 text-xs focus:outline-none focus:ring-1 focus:ring-primary h-9 font-medium"
                            value={editCellVal}
                            onChange={(e) => setEditCellVal(e.target.value)}
                          >
                            <option value="">-- Select Option --</option>
                            {editCellData.options.map(opt => (
                              <option key={opt} value={opt}>{opt}</option>
                            ))}
                          </select>
                        ) : (
                          <textarea
                            className="w-full bg-background border border-input rounded px-3 py-2 text-xs focus:outline-none focus:ring-1 focus:ring-primary min-h-[90px] font-mono leading-normal"
                            value={editCellVal}
                            onChange={(e) => setEditCellVal(e.target.value)}
                            placeholder="Enter column value..."
                          />
                        )}
                      </div>

                      <div>
                        <span className="font-bold text-muted-foreground block uppercase text-[10px] tracking-wider mb-1.5">
                          Override Rationale / Evidence
                        </span>
                        <textarea
                          className="w-full bg-background border border-input rounded px-3 py-2 text-xs focus:outline-none focus:ring-1 focus:ring-primary min-h-[140px] font-sans leading-relaxed"
                          value={editCellReasoning}
                          onChange={(e) => setEditCellReasoning(e.target.value)}
                          placeholder="Explain the rationale or evidence for this override..."
                        />
                      </div>
                    </div>
                  </div>
                  <div className="flex justify-end pt-4 border-t border-border/40 mt-5">
                    <Button 
                      size="sm"
                      onClick={() => {
                        if (editCellData) {
                          void handleCellSave(editCellData.docId, editCellData.colName, editCellVal, editCellReasoning);
                        }
                      }}
                    >
                      Save Manual Override
                    </Button>
                  </div>
                </div>

                {/* Right Side: AI Re-evaluation */}
                <div className="border border-border/60 bg-primary/5 rounded-xl p-5 flex flex-col justify-between shadow-sm">
                  <div>
                    <h4 className="font-bold text-xs uppercase tracking-wider text-primary mb-4 flex items-center gap-1.5 border-b pb-2 border-primary/20">
                      <span className="h-2 w-2 rounded-full bg-primary animate-pulse shadow-sm shadow-primary/50" />
                      AI Re-evaluation & Correction
                    </h4>
                    <div className="space-y-4 text-xs">
                      <p className="text-xs text-muted-foreground/90 leading-relaxed">
                        Identify what the AI got wrong or instruct it on how to score this document. The AI will re-read the file, campaign rules, previous value/reasoning, and your correction feedback to decide a new value.
                      </p>
                      <div>
                        <span className="font-bold text-primary block uppercase text-[10px] tracking-wider mb-1.5">
                          Corrective Feedback / Critique for AI
                        </span>
                        <textarea
                          className="w-full bg-background border border-input rounded px-3 py-2 text-xs focus:outline-none focus:ring-1 focus:ring-primary min-h-[160px] font-sans leading-relaxed"
                          value={reevalFeedback}
                          onChange={(e) => setReevalFeedback(e.target.value)}
                          disabled={reevalLoading}
                          placeholder="Example: 'You rated this a 4 (high discretion) because of rulemaking, but the law states this is purely a narrow procedural rule with no policymaking authority. It should be minimal discretion (1).'"
                        />
                      </div>
                    </div>
                  </div>
                  <div className="flex justify-end pt-4 border-t border-primary/10 mt-5">
                    <Button 
                      size="sm"
                      onClick={() => {
                        if (editCellData) {
                          void handleCellReevaluate(editCellData.docId, editCellData.colName, reevalFeedback);
                        }
                      }}
                      disabled={reevalLoading || !reevalFeedback.trim()}
                    >
                      {reevalLoading ? (
                        <>
                          <Loader2 size={13} className="animate-spin mr-1.5" />
                          Reevaluating...
                        </>
                      ) : (
                        "Reevaluate with AI"
                      )}
                    </Button>
                  </div>
                </div>
              </div>

              {/* Version History Log timeline */}
              <div className="border border-border/60 rounded-xl p-4 bg-muted/5">
                <h4 className="font-bold text-xs uppercase tracking-wider text-muted-foreground mb-3 flex items-center gap-1.5 border-b pb-1.5">
                  📁 Version History & Audit Log
                </h4>
                {editCellData?.history && editCellData.history.length > 0 ? (
                  <div className="space-y-3 max-h-[220px] overflow-y-auto pr-1">
                    {[...editCellData.history].reverse().map((h) => {
                      const dateStr = h.timestamp ? new Date(h.timestamp).toLocaleString() : "";
                      return (
                        <div key={h.version} className="border border-border/40 bg-card rounded-lg p-3 text-xs leading-normal relative">
                          <div className="flex justify-between items-center mb-1.5">
                            <div className="flex items-center gap-2">
                              <span className="font-bold text-foreground">Version {h.version}</span>
                              <span className={`px-2 py-0.5 rounded-full text-[9px] font-semibold uppercase tracking-wider ${
                                h.source === "ai" 
                                  ? "bg-emerald-500/10 text-emerald-600 border border-emerald-500/20"
                                  : h.source === "user_override"
                                    ? "bg-blue-500/10 text-blue-600 border border-blue-500/20"
                                    : "bg-primary/10 text-primary border border-primary/20"
                              }`}>
                                {h.source === "ai" ? "Initial AI" : h.source === "user_override" ? "Manual Override" : "AI Reevaluated"}
                              </span>
                            </div>
                            <div className="flex items-center gap-2">
                              <span className="text-[10px] text-muted-foreground font-mono">{dateStr}</span>
                              <button
                                type="button"
                                className="text-[10px] text-primary font-bold hover:underline bg-primary/5 hover:bg-primary/10 px-1.5 py-0.5 rounded"
                                onClick={() => {
                                  setEditCellVal(h.value === null || h.value === undefined ? "" : String(h.value));
                                  setEditCellReasoning(h.reasoning || "");
                                  toast.info(`Loaded Version ${h.version} data into manual editor.`);
                                }}
                              >
                                Load
                              </button>
                            </div>
                          </div>

                          <div className="grid grid-cols-1 md:grid-cols-4 gap-2 border-t border-border/40 pt-2">
                            <div className="md:col-span-1">
                              <span className="font-bold text-muted-foreground text-[9px] uppercase tracking-wider block">Value</span>
                              <span className="font-mono font-semibold bg-muted px-1.5 py-0.5 rounded inline-block mt-0.5">{h.value === null || h.value === undefined ? "null" : String(h.value)}</span>
                            </div>
                            <div className="md:col-span-3">
                              <span className="font-bold text-muted-foreground text-[9px] uppercase tracking-wider block">AI Reasoning / Evidence</span>
                              <p className="text-muted-foreground text-[11px] mt-0.5 whitespace-pre-wrap">{h.reasoning || "No reasoning logged."}</p>
                            </div>
                          </div>

                          {h.feedback_prompt && (
                            <div className="mt-2 bg-primary/5 border border-primary/10 rounded p-2 text-[11px]">
                              <span className="font-bold text-primary text-[9px] uppercase tracking-wider block">Feedback / Critique Submitted:</span>
                              <p className="text-foreground italic mt-0.5">"{h.feedback_prompt}"</p>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="text-center py-6 text-muted-foreground text-xs italic">
                    No history logged yet. History begins when a cell value is overridden or re-evaluated.
                  </div>
                )}
              </div>
            </div>

            <div className="flex justify-end gap-3 pt-3 border-t mt-4 flex-shrink-0">
              <Button variant="outline" size="sm" onClick={() => setShowEditCellModal(false)}>
                Close
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        {/* Modal: Column feedback re-evaluation */}
        <Dialog open={showColFeedbackModal} onOpenChange={setShowColFeedbackModal}>
          <DialogContent className="w-[96vw] sm:max-w-lg">
            <DialogHeader>
              <DialogTitle className="text-base font-bold flex items-center gap-2 border-b pb-2">
                <Sparkles size={18} className="text-primary animate-pulse" />
                <span>Re-evaluate Column: <span className="font-mono text-primary lowercase">{selectedColFeedback?.name}</span></span>
              </DialogTitle>
            </DialogHeader>
            <div className="mt-2 space-y-4 text-xs leading-normal">
              <p className="text-muted-foreground">
                Submit corrective feedback or prompt instructions for this column. The AI will re-evaluate <strong>all documents</strong> in this campaign using your updated guidelines.
              </p>

              <div>
                <span className="font-bold text-muted-foreground block uppercase text-[10px] tracking-wider mb-1">
                  Column Instruction / Corrective Feedback
                </span>
                <textarea
                  className="w-full bg-background border border-input rounded px-3 py-2 text-xs focus:outline-none focus:ring-1 focus:ring-primary min-h-[120px] font-sans leading-relaxed mt-1"
                  value={colFeedbackPrompt}
                  onChange={(e) => setColFeedbackPrompt(e.target.value)}
                  placeholder="e.g. 'Ensure that TimeLimits is only set to True if there is a sunset date or statutory authority expiration. Do not mark True for reporting deadlines.'"
                  disabled={colFeedbackLoading}
                />
              </div>

              {selectedColFeedback?.prompt_history && selectedColFeedback.prompt_history.length > 0 && (
                <div className="mt-3">
                  <span className="font-bold text-muted-foreground block uppercase text-[10px] tracking-wider mb-2">
                    Prompt Version History
                  </span>
                  <div className="space-y-2 max-h-40 overflow-y-auto pr-1">
                    {[...selectedColFeedback.prompt_history].reverse().map((hist: any) => (
                      <div key={hist.version} className="p-2 border border-border bg-muted/40 rounded text-[11px]">
                        <div className="flex justify-between font-bold text-foreground mb-1">
                          <span>Version {hist.version}</span>
                          <span className="text-[10px] text-muted-foreground font-mono">{new Date(hist.timestamp).toLocaleString()}</span>
                        </div>
                        <p className="text-muted-foreground italic">"{hist.prompt}"</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <div className="flex justify-end gap-3 pt-3 border-t mt-4">
              <Button variant="outline" size="sm" onClick={() => setShowColFeedbackModal(false)} disabled={colFeedbackLoading}>
                Cancel
              </Button>
              <Button size="sm" onClick={handleColumnReevaluate} disabled={colFeedbackLoading || !colFeedbackPrompt.trim()}>
                {colFeedbackLoading ? (
                  <>
                    <Loader2 size={13} className="animate-spin mr-1.5" /> Reevaluating Dataset...
                  </>
                ) : (
                  "Reevaluate Column"
                )}
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        {/* Modal: Row feedback re-evaluation */}
        <Dialog open={showRowFeedbackModal} onOpenChange={setShowRowFeedbackModal}>
          <DialogContent className="w-[96vw] sm:max-w-lg">
            <DialogHeader>
              <DialogTitle className="text-base font-bold flex items-center gap-2 border-b pb-2">
                <Sparkles size={18} className="text-primary animate-pulse" />
                <span>Re-evaluate Document: <span className="font-mono text-primary truncate max-w-[250px]">{selectedRowFeedback?.filename.split("/").pop()}</span></span>
              </DialogTitle>
            </DialogHeader>
            <div className="mt-2 space-y-4 text-xs leading-normal">
              <p className="text-muted-foreground">
                Explain what the AI got wrong or what specific criteria it should use when coding all variables for this law/document.
              </p>

              <div>
                <span className="font-bold text-muted-foreground block uppercase text-[10px] tracking-wider mb-1">
                  Document Corrective Feedback / Critique
                </span>
                <textarea
                  className="w-full bg-background border border-input rounded px-3 py-2 text-xs focus:outline-none focus:ring-1 focus:ring-primary min-h-[140px] font-sans leading-relaxed mt-1"
                  value={rowFeedbackPrompt}
                  onChange={(e) => setRowFeedbackPrompt(e.target.value)}
                  placeholder="e.g. 'DirectOversight was marked True because of an SRO audit, but that is self-regulation. We only want True when Congress or GAO performs the audit. Re-evaluate variables accordingly.'"
                  disabled={rowFeedbackLoading}
                />
              </div>
            </div>
            <div className="flex justify-end gap-3 pt-3 border-t mt-4">
              <Button variant="outline" size="sm" onClick={() => setShowRowFeedbackModal(false)} disabled={rowFeedbackLoading}>
                Cancel
              </Button>
              <Button size="sm" onClick={handleRowReevaluate} disabled={rowFeedbackLoading || !rowFeedbackPrompt.trim()}>
                {rowFeedbackLoading ? (
                  <>
                    <Loader2 size={13} className="animate-spin mr-1.5" /> Reevaluating Row...
                  </>
                ) : (
                  "Reevaluate Row"
                )}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </main>
    </div>
  );
}
