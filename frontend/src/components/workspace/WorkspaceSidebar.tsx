import { useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { toast } from "sonner";
import {
  BarChart3,
  GitBranch,
  FileText,
  MessagesSquare,
  CreditCard,
  HelpCircle,
  LogOut,
  Plus,
  ChevronDown,
  Scale,
  Sparkles,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAuthContext } from "@/context/AuthContext";
import { ThemeToggle } from "@/components/ui/ThemeToggle";
import { cn } from "@/lib/utils";

const isChatPath = (path: string) => path === "/chat" || path.startsWith("/chat/");

export function WorkspaceSidebar({ history, onNavigate }: { history?: ReactNode; onNavigate?: () => void } = {}) {
  const { pathname } = useLocation();
  const { session, signOut, workspaces, activeWorkspace, setActiveWorkspace, createWorkspace } =
    useAuthContext();
  const [showWorkspaceModal, setShowWorkspaceModal] = useState(false);
  const [newWorkspaceName, setNewWorkspaceName] = useState("");
  const [showHelpModal, setShowHelpModal] = useState(false);
  const [helpStep, setHelpStep] = useState(1);

  const isChatRoute = isChatPath(pathname);

  const handleCreateWorkspace = async () => {
    const name = newWorkspaceName.trim();
    if (!name) return;
    try {
      await createWorkspace(name);
      toast.success(`Workspace "${name.toUpperCase()}" created!`);
      setShowWorkspaceModal(false);
      setNewWorkspaceName("");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create workspace");
    }
  };

  const navItems = [
    { label: "Campaigns", path: "/campaigns", icon: BarChart3, active: /^\/(campaigns|evaluation)(\/|$)/.test(pathname) },
    { label: "Workflows", path: "/workflows", icon: GitBranch, active: pathname.startsWith("/workflows") },
    { label: "Law corpus", path: "/documents", icon: FileText, active: /^\/(documents|dashboard)(\/|$)/.test(pathname) },
    { label: "Chat", path: "/chat", icon: MessagesSquare, active: isChatRoute },
  ];

  const navLink = "flex min-h-10 w-full items-center gap-2.5 rounded-lg px-3 text-sm transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2";

  return (
    <aside className="flex h-full min-h-0 w-60 shrink-0 flex-col overflow-y-auto border-e border-sidebar-border bg-sidebar text-sidebar-foreground">
      <div className="flex min-h-16 shrink-0 items-center justify-between gap-2 px-4">
        <Link to="/campaigns" onClick={onNavigate} className="flex items-center gap-2.5 rounded-sm font-semibold focus-visible:outline-2">
          <Scale aria-hidden="true" className="size-5 text-primary" />
          <span>Law Delegation</span>
        </Link>
        <ThemeToggle />
      </div>

      <div className="shrink-0 px-3 pb-4">
        <span className="mb-1.5 block px-1 text-xs font-medium text-muted-foreground">Workspace</span>
        <DropdownMenu>
          <DropdownMenuTrigger render={
            <Button type="button" variant="outline" aria-label={activeWorkspace ? `Workspace: ${activeWorkspace.name}` : "Select workspace"} className="h-10 w-full justify-between bg-background px-3">
              <span className="truncate">{activeWorkspace?.name ?? "Select workspace"}</span>
              <ChevronDown aria-hidden="true" className="size-4 text-muted-foreground" />
            </Button>
          } />
          <DropdownMenuContent className="w-56" align="start">
            {workspaces.filter(({ id }) => id !== "QA" && id !== "TEST").map((workspace) => (
              <DropdownMenuItem key={workspace.id} onClick={() => setActiveWorkspace(workspace)} className={cn(activeWorkspace?.id === workspace.id && "font-semibold")}>
                <span className="truncate">{workspace.name}</span>
              </DropdownMenuItem>
            ))}
            <Separator className="my-1" />
            <DropdownMenuItem onClick={() => setShowWorkspaceModal(true)}>
              <Plus aria-hidden="true" className="size-4" />
              Create workspace
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <nav aria-label="Workspace navigation" className="shrink-0 space-y-1 px-3">
        {navItems.map(({ label, path, icon: Icon, active }) => (
          <Link to={path} key={path} onClick={onNavigate} aria-current={active ? "page" : undefined}
            className={cn(navLink, active ? "bg-sidebar-accent font-semibold text-sidebar-accent-foreground hover:bg-sidebar-accent" : "text-muted-foreground hover:text-foreground")}>
            <Icon aria-hidden="true" className="size-4" />
            {label}
          </Link>
        ))}
      </nav>

      {history && (
        <div className="mt-4 flex min-h-32 flex-1 flex-col border-t border-sidebar-border">{history}</div>
      )}

      <div className="mt-auto shrink-0 px-3 pt-5 pb-3">
        <nav aria-label="Resources and settings" className="space-y-1">
          <Link to="/settings" onClick={onNavigate} aria-current={pathname === "/settings" ? "page" : undefined}
            className={cn(navLink, pathname === "/settings" ? "bg-sidebar-accent font-semibold text-sidebar-accent-foreground hover:bg-sidebar-accent" : "text-muted-foreground hover:text-foreground")}>
            <CreditCard aria-hidden="true" className="size-4" /> Settings
          </Link>
          <button type="button" onClick={() => setShowHelpModal(true)} className={cn(navLink, "text-muted-foreground hover:text-foreground")}>
            <HelpCircle aria-hidden="true" className="size-4" /> Methodology
          </button>
        </nav>
        <div className="mt-3 flex items-center gap-2 border-t border-sidebar-border pt-3 pl-3">
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={session?.user?.email}>
            {session?.user?.email}
          </span>
          <Button type="button" variant="ghost" size="icon" aria-label="Sign out" title="Sign out" onClick={() => void signOut()} className="size-9 text-muted-foreground hover:text-destructive">
            <LogOut aria-hidden="true" className="size-4" />
          </Button>
        </div>
      </div>

      <Dialog open={showWorkspaceModal} onOpenChange={(open) => {
        setShowWorkspaceModal(open);
        if (!open) setNewWorkspaceName("");
      }}>
        <DialogContent className="sm:max-w-md">
          <DialogTitle>Create workspace</DialogTitle>
          <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void handleCreateWorkspace(); }}>
            <label className="block text-sm font-medium" htmlFor="new-workspace-name">Workspace identifier</label>
            <input id="new-workspace-name" required placeholder="Example: BANKING_LAWS"
              className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm uppercase"
              value={newWorkspaceName} onChange={(event) => setNewWorkspaceName(event.target.value)} />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => { setShowWorkspaceModal(false); setNewWorkspaceName(""); }}>Cancel</Button>
              <Button type="submit">Create</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Methodology & Help Modal (DARE-Style Interactive Tour / Guide) */}
      <Dialog open={showHelpModal} onOpenChange={setShowHelpModal}>
        <DialogContent className="sm:max-w-2xl rounded-2xl border border-border bg-card text-card-foreground p-0 overflow-hidden shadow-2xl">
          {/* Top Brand Header */}
          <div className="pt-6 pb-4 px-6 text-center border-b border-border/60">
            <div className="mx-auto h-10 w-10 rounded-xl bg-primary text-primary-foreground flex items-center justify-center font-bold text-base shadow-sm mb-2">
              <Scale className="h-5 w-5 text-accent" />
            </div>
            <DialogTitle className="text-lg font-semibold">Research methodology</DialogTitle>
            <p className="text-xs text-muted-foreground mt-0.5">
              Empirical legislative coding & discretion audit framework · Columbia SIPA
            </p>
          </div>

          {/* Carousel / Tab Content Area */}
          <div className="p-6 space-y-4 min-h-[300px]">
            {helpStep === 1 && (
              <div className="space-y-4 animate-in fade-in duration-200">
                <div className="rounded-xl bg-secondary/50 p-4 border border-border/60 space-y-2">
                  <div className="font-bold text-primary text-xs uppercase tracking-wider flex items-center gap-1.5">
                    <Sparkles className="h-3.5 w-3.5 text-accent" />
                    Academic Foundation
                  </div>
                  <h3 className="text-base font-bold text-foreground">
                    Auditing Legislative Delegation & Administrative Discretion
                  </h3>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    Based on the Standard Discretion &amp; Delegation Framework (<em>Delegating Powers: A Law and Economics Approach to Politics, Regulation, and the Economy</em>). This system automates the scientific audit of statutory language to determine whether, to whom, and under what constraints Congress delegates regulatory authority.
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-3 pt-1">
                  <div className="p-3.5 rounded-xl border border-border/60 bg-card">
                    <div className="font-bold text-foreground text-xs">Deterministic Coding</div>
                    <div className="text-[11px] text-muted-foreground mt-1 leading-relaxed">
                      Statutory conditions gate expensive LLM calls: non-delegating laws are deterministically assigned discretion 0.
                    </div>
                  </div>
                  <div className="p-3.5 rounded-xl border border-border/60 bg-card">
                    <div className="font-bold text-foreground text-xs">Reproducible Datasets</div>
                    <div className="text-[11px] text-muted-foreground mt-1 leading-relaxed">
                      Every prompt, model temperature, and intermediate rationale is recorded and exportable to CSV for peer-reviewed replication.
                    </div>
                  </div>
                </div>
              </div>
            )}

            {helpStep === 2 && (
              <div className="space-y-4 animate-in fade-in duration-200">
                <div>
                  <h3 className="text-base font-bold text-foreground">Core Research Variables</h3>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Standardized empirical coding outputs produced by the official benchmark pipeline.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div className="p-4 rounded-xl border-2 border-primary/20 bg-primary/5 space-y-1.5">
                    <div className="font-mono font-bold text-primary text-xs flex items-center justify-between">
                      <span>delegate_law</span>
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-primary/10">Binary (0 or 1)</span>
                    </div>
                    <p className="text-[11px] text-muted-foreground leading-relaxed">
                      Screens whether Congress delegates rulemaking, administrative, or adjudicative authority to an executive agency or commission.
                    </p>
                  </div>

                  <div className="p-4 rounded-xl border-2 border-accent/40 bg-accent/10 space-y-1.5">
                    <div className="font-mono font-bold text-accent-foreground text-xs flex items-center justify-between">
                      <span>discretion_rank</span>
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-accent/20">Scale 0 to 4</span>
                    </div>
                    <p className="text-[11px] text-muted-foreground leading-relaxed">
                      Rank 0: No delegation. Rank 1–2: Minimal or bounded authority. Rank 3–4: Substantial or high policy-shaping discretion.
                    </p>
                  </div>
                </div>

                <div className="p-3 rounded-xl border border-border/60 bg-secondary/30 text-[11px] text-muted-foreground">
                  <strong className="text-foreground">Audit Traces:</strong> Behind-the-scenes variables (administrative actors, statutory citations, constraint strength) are stored in the execution trace drawer for verification.
                </div>
              </div>
            )}

            {helpStep === 3 && (
              <div className="space-y-4 animate-in fade-in duration-200">
                <div>
                  <h3 className="text-base font-bold text-foreground">Deterministic 2-Stage Pipeline</h3>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    How the official Standard Discretion pipeline guarantees scientific rigor while saving API costs.
                  </p>
                </div>

                <div className="p-4 rounded-xl bg-secondary/50 border border-border/60 font-mono text-xs text-foreground space-y-2">
                  <div className="text-primary font-bold">1. Statute Ingestion (Raw Text / PDF)</div>
                  <div className="pl-4 border-l-2 border-primary/30 space-y-1 text-[11px] text-muted-foreground">
                    <div>↓ Node 1: Delegation Screening LLM → Extracts <code>delegate_law</code></div>
                    <div className="pl-4 border-l-2 border-accent/40 text-foreground">
                      ├─ If <code>delegate_law == 0</code> → Deterministic Node: Set <code>discretion_rank = 0</code> (0 LLM cost)
                    </div>
                    <div className="pl-4 border-l-2 border-accent/40 text-foreground">
                      └─ If <code>delegate_law == 1</code> → Node 2: Discretion Classifier (1–4 scale based on constraint rubrics)
                    </div>
                  </div>
                  <div className="text-accent font-bold pt-1">2. Published Table: Exact Columns + Full Audit Drawer</div>
                </div>

                <div className="text-xs text-muted-foreground leading-relaxed">
                  External researchers can replicate this exact workflow on their own statutes with 1-click in the <strong>Workflows → Library</strong> tab.
                </div>
              </div>
            )}
          </div>

          {/* DARE-Style Bottom Navigation Bar */}
          <div className="px-6 py-3.5 bg-secondary/30 border-t border-border/60 flex items-center justify-between">
            {/* Step Indicators */}
            <div className="flex items-center gap-1.5">
              {[1, 2, 3].map((step) => (
                <button
                  key={step}
                  onClick={() => setHelpStep(step)}
                  className={cn(
                    "h-2 rounded-full transition-all",
                    helpStep === step ? "w-6 bg-primary" : "w-2 bg-border hover:bg-muted-foreground"
                  )}
                  aria-label={`Go to slide ${step}`}
                />
              ))}
              <span className="text-[10px] text-muted-foreground font-medium ml-2">
                {helpStep} / 3
              </span>
            </div>

            {/* Action Buttons */}
            <div className="flex items-center gap-2">
              <Button
                variant="ghost"
                size="sm"
                className="text-xs text-muted-foreground hover:text-foreground h-8"
                onClick={() => {
                  setShowHelpModal(false);
                  setHelpStep(1);
                }}
              >
                Skip
              </Button>
              {helpStep > 1 && (
                <Button
                  variant="outline"
                  size="sm"
                  className="text-xs h-8"
                  onClick={() => setHelpStep((prev) => prev - 1)}
                >
                  Back
                </Button>
              )}
              {helpStep < 3 ? (
                <Button
                  size="sm"
                  className="text-xs font-semibold h-8 bg-primary text-primary-foreground hover:bg-primary/90"
                  onClick={() => setHelpStep((prev) => prev + 1)}
                >
                  Next
                </Button>
              ) : (
                <Button
                  size="sm"
                  className="text-xs font-semibold h-8 bg-primary text-primary-foreground hover:bg-primary/90"
                  onClick={() => {
                    setShowHelpModal(false);
                    setHelpStep(1);
                  }}
                >
                  Got it
                </Button>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </aside>
  );
}
