import * as React from "react";
import {
  AlertTriangle,
  ArrowUpCircle,
  BookMarked,
  ChevronUp,
  Cpu,
  FileUp,
  FolderPlus,
  LayoutDashboard,
  Loader2,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  Sun,
} from "lucide-react";
import { useTranslation } from "react-i18next";

import { BrandMark } from "@/components/BrandMark";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PopoverPortal } from "@/components/ui/popover-portal";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { ProjectSidebarPanel } from "@/features/projects/ProjectSidebarPanel";
import { api } from "@/lib/tauri";
import {
  computeQuickToggleTheme,
  getSystemColorScheme,
  resolveEffectiveScheme,
} from "@/lib/theme";
import { hasUpdateAvailable } from "@/lib/updater";
import { cn, extractErrorMessage, getAllProviderModels } from "@/lib/utils";
import { useAppStore } from "@/stores/useAppStore";
import { useProjectStore } from "@/stores/useProjectStore";
import type { ModelSlot, ProviderDto } from "@/types/ipc";

// P2-3: Keep global drop whitelist strictly aligned with backend `importers::inspect_file`
const SUPPORTED_DROP_EXTS = new Set([
  "xls",
  "xlsx",
  "txt",
  "nbib",
  "ris",
  "bib",
]);

function getFileBaseName(filePath: string): string {
  const parts = filePath.split(/[\\/]/);
  return parts[parts.length - 1] || filePath;
}

function isSupportedCitationPath(filePath: string): boolean {
  const dot = filePath.lastIndexOf(".");
  if (dot < 0) return false;
  const ext = filePath.slice(dot + 1).toLowerCase();
  return SUPPORTED_DROP_EXTS.has(ext);
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation();
  const {
    appVersion,
    activeSection,
    setActiveSection,
    openSettingsTab,
    sidebarCollapsed,
    toggleSidebar,
    settings,
    providers,
    templates,
    updateSettings,
    updateResult,
    setUpdateDialogOpen,
    loadDashboardSummary,
  } = useAppStore();
  const {
    projects,
    activeProjectId,
    createProject,
    selectProject,
    refreshActiveProject,
  } = useProjectStore();
  const { pushToast } = useToast();

  const [systemScheme, setSystemScheme] = React.useState<"light" | "dark">(() =>
    getSystemColorScheme(),
  );

  // Dual-model quick switcher popover state
  const [slotPopoverOpen, setSlotPopoverOpen] = React.useState(false);
  const slotChipRef = React.useRef<HTMLButtonElement | null>(null);
  const [savingSlot, setSavingSlot] = React.useState(false);

  // Global window file drop state
  const [dropHovering, setDropHovering] = React.useState(false);
  const [droppedPaths, setDroppedPaths] = React.useState<string[]>([]);
  const [dropNewProjectName, setDropNewProjectName] = React.useState("");
  const [importingDrop, setImportingDrop] = React.useState(false);

  React.useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (e: MediaQueryListEvent) => {
      setSystemScheme(e.matches ? "dark" : "light");
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      if (event.key.toLowerCase() === "b") {
        event.preventDefault();
        toggleSidebar();
      } else if (event.key === ",") {
        event.preventDefault();
        setActiveSection("settings");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleSidebar, setActiveSection]);

  // Global Tauri window drag-and-drop listener
  React.useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void api
      .onWindowFileDrop((paths, eventType) => {
        if (disposed) return;
        if (eventType === "over" || eventType === "enter") {
          setDropHovering(true);
        } else if (eventType === "leave") {
          setDropHovering(false);
        } else if (eventType === "drop") {
          setDropHovering(false);
          const supported = (paths ?? []).filter(isSupportedCitationPath);
          if (supported.length > 0) {
            setDroppedPaths(supported);
            const firstPath = supported[0] ?? "";
            const firstBase = getFileBaseName(firstPath).replace(
              /\.[^.]+$/,
              "",
            );
            setDropNewProjectName(firstBase || "本地导入文献项目");
          } else if ((paths ?? []).length > 0) {
            pushToast({
              title: "暂不支持该文件格式",
              description:
                "请拖入 .xls / .xlsx / .txt / .nbib / .ris / .bib 文献导出文件。",
              variant: "error",
            });
          }
        }
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [pushToast]);

  const effectiveScheme =
    settings.theme === "system"
      ? systemScheme
      : resolveEffectiveScheme(settings.theme);

  const handleQuickThemeToggle = () => {
    const nextTheme = computeQuickToggleTheme(settings.theme, systemScheme);
    void updateSettings({ theme: nextTheme });
  };

  const enabledProviders = providers.filter((p) => p.isEnabled);
  const activeProject =
    projects.find((p) => p.id === activeProjectId) ?? null;

  const queryBoundProvider = providers.find(
    (p) => p.id === settings.queryGenerationSlot?.providerId,
  );
  const batchBoundProvider = providers.find(
    (p) => p.id === settings.batchAnalysisSlot?.providerId,
  );
  const hasDisabledBoundSlot =
    Boolean(queryBoundProvider && !queryBoundProvider.isEnabled) ||
    Boolean(batchBoundProvider && !batchBoundProvider.isEnabled);

  const handleQuickUpdateSlot = async (
    slotKind: "query" | "batch",
    binding: ModelSlot | null,
  ) => {
    setSavingSlot(true);
    try {
      await updateSettings(
        slotKind === "query"
          ? { queryGenerationSlot: binding }
          : { batchAnalysisSlot: binding },
      );
      pushToast({
        title:
          slotKind === "query"
            ? "已切换检索式生成模型"
            : "已切换批量分析模型",
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "切换模型失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setSavingSlot(false);
    }
  };

  const handleConfirmGlobalDrop = async (target: "current" | "new") => {
    if (droppedPaths.length === 0) return;
    setImportingDrop(true);
    try {
      let projectId = activeProjectId;
      if (target === "new" || !projectId) {
        const created = await createProject(
          {
            name: dropNewProjectName.trim() || "本地导入文献项目",
            description: "通过全窗口拖放快速导入",
            sourceMode: "local_import",
            templateId: templates[0]?.id,
            downloadLimit: settings.defaultDownloadLimit || 20,
          },
          { step: "review" },
        );
        projectId = created.id;
      }

      const inspected = await api
        .inspectImportFiles(droppedPaths)
        .catch(() =>
          droppedPaths.map((p) => ({
            path: p,
            fileName: getFileBaseName(p),
            sizeBytes: 0,
            detectedSourceType: "auto",
            supported: true,
            note: null,
          })),
        );
      const validFiles = inspected.filter((f) => f.supported);
      const skippedCount = inspected.length - validFiles.length;
      if (validFiles.length === 0) {
        setDroppedPaths([]);
        pushToast({
          title: "拖入的文件均不受支持",
          description:
            "请拖入 .xls / .xlsx / .txt / .nbib / .ris / .bib 文献导出文件。",
          variant: "error",
        });
        return;
      }
      const items = validFiles.map((f) => ({
        path: f.path,
        sourceType: f.detectedSourceType || "auto",
      }));

      const summary = await api.importLocalFiles(projectId, items);
      setDroppedPaths([]);
      setActiveSection("project");
      await selectProject(projectId, {
        step: summary.insertedNew > 0 ? "analyze" : "review",
      });
      await refreshActiveProject();
      void loadDashboardSummary().catch(() => {});
      pushToast({
        title: `导入完成：新增 ${summary.insertedNew} 篇`,
        description: `共解析 ${summary.totalParsed} 篇 · 跳过重复 ${summary.deduplicatedMerged} 篇${skippedCount > 0 ? ` · 已跳过 ${skippedCount} 个不支持文件` : ""}`,
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "拖放导入失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setImportingDrop(false);
    }
  };

  const isProjectView = activeSection === "project";

  return (
    <div className="relative flex h-full w-full overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Left Collapsible Sidebar */}
      <aside
        className={cn(
          "flex h-full shrink-0 flex-col border-r border-[var(--border-default)] bg-[var(--bg-sidebar)] transition-[width] duration-150",
          sidebarCollapsed ? "w-[60px]" : "w-[244px]",
        )}
      >
        {/* Brand Header */}
        <div className="flex h-13 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <BrandMark className="h-7 w-7 shrink-0" />
            {!sidebarCollapsed && (
              <div className="min-w-0">
                <div className="truncate text-[13px] font-semibold leading-tight tracking-tight">
                  {t("app.name")}
                </div>
                <div className="truncate text-[10px] text-[var(--text-muted)]">
                  v{appVersion} · Local-first
                </div>
              </div>
            )}
          </div>
          {!sidebarCollapsed && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7"
                  onClick={toggleSidebar}
                  aria-label={t("nav.collapseSidebar")}
                >
                  <PanelLeftClose className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right">
                {t("nav.collapseSidebar")}
              </TooltipContent>
            </Tooltip>
          )}
        </div>

        {/* Primary Top Nav: Dashboard */}
        <nav className="shrink-0 space-y-0.5 p-2" aria-label="主导航">
          {sidebarCollapsed && (
            <div className="mb-2 flex justify-center">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8"
                    onClick={toggleSidebar}
                    aria-label={t("nav.expandSidebar")}
                  >
                    <PanelLeftOpen className="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="right">
                  {t("nav.expandSidebar")}
                </TooltipContent>
              </Tooltip>
            </div>
          )}

          <SidebarNavButton
            collapsed={sidebarCollapsed}
            active={activeSection === "dashboard"}
            label={t("nav.dashboard")}
            icon={LayoutDashboard}
            onClick={() => setActiveSection("dashboard")}
          />
        </nav>

        {/* Multi-project list panel */}
        {!sidebarCollapsed ? (
          <ProjectSidebarPanel />
        ) : (
          <div className="flex-1" />
        )}

        {/* Bottom Nav: Templates & Settings */}
        <div className="shrink-0 space-y-0.5 border-t border-[var(--border-subtle)] p-2">
          <SidebarNavButton
            collapsed={sidebarCollapsed}
            active={activeSection === "templates"}
            label={t("nav.templates")}
            icon={BookMarked}
            onClick={() => setActiveSection("templates")}
          />
          <SidebarNavButton
            collapsed={sidebarCollapsed}
            active={activeSection === "settings"}
            label={t("nav.settings")}
            icon={Settings}
            shortcut="⌘,"
            onClick={() => setActiveSection("settings")}
          />
        </div>

        {/* Bottom Utility: Update Pill + Clickable Dual Model Slot Switcher + Theme Toggle */}
        <div className="shrink-0 space-y-2 border-t border-[var(--border-subtle)] p-2.5">
          {hasUpdateAvailable(updateResult) &&
            (sidebarCollapsed ? (
              <div className="flex justify-center">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-[var(--accent-primary)]"
                      onClick={() => setUpdateDialogOpen(true)}
                      aria-label={`新版本 v${updateResult.latestVersion}`}
                    >
                      <ArrowUpCircle className="h-4 w-4" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="right">
                    新版本 v{updateResult.latestVersion}
                  </TooltipContent>
                </Tooltip>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setUpdateDialogOpen(true)}
                className="flex w-full items-center justify-between gap-2 rounded-md border border-[var(--accent-primary)]/35 bg-[var(--accent-soft)]/70 px-2.5 py-1.5 text-left text-[11px] font-medium text-[var(--accent-primary)] transition-colors hover:bg-[var(--accent-soft)] cursor-pointer"
              >
                <span className="flex items-center gap-1.5 truncate">
                  <ArrowUpCircle className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">
                    新版本 v{updateResult.latestVersion}
                  </span>
                </span>
                <span className="shrink-0 text-[10px] opacity-80">查看</span>
              </button>
            ))}

          {!sidebarCollapsed && (
            <button
              ref={slotChipRef}
              type="button"
              onClick={() => setSlotPopoverOpen((v) => !v)}
              className="w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-2 text-left transition-colors hover:border-[var(--border-strong)] cursor-pointer"
              aria-label="快速切换双模型槽位"
            >
              <div className="flex items-center justify-between gap-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                <span className="flex items-center gap-1.5">
                  <Cpu className="h-3 w-3 text-[var(--accent-primary)]" />
                  双模型快切
                </span>
                <span className="flex items-center gap-1">
                  {hasDisabledBoundSlot && (
                    <AlertTriangle className="h-3 w-3 text-[var(--status-warning)]" />
                  )}
                  <ChevronUp className="h-3 w-3" />
                </span>
              </div>
              <div className="mt-1.5 space-y-1 text-[11px]">
                <SlotChipRow
                  label={t("nav.querySlot")}
                  modelId={settings.queryGenerationSlot?.modelId}
                  disabled={Boolean(
                    queryBoundProvider && !queryBoundProvider.isEnabled,
                  )}
                  emptyText={t("nav.unconfigured")}
                />
                <SlotChipRow
                  label={t("nav.batchSlot")}
                  modelId={settings.batchAnalysisSlot?.modelId}
                  disabled={Boolean(
                    batchBoundProvider && !batchBoundProvider.isEnabled,
                  )}
                  emptyText={t("nav.unconfigured")}
                />
              </div>
            </button>
          )}

          <div
            className={cn(
              "flex items-center",
              sidebarCollapsed ? "justify-center" : "justify-between px-1",
            )}
          >
            {!sidebarCollapsed && (
              <span className="text-[11px] text-[var(--text-muted)]">
                {effectiveScheme === "dark" ? "深色外观" : "浅色外观"}
              </span>
            )}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7"
                  onClick={handleQuickThemeToggle}
                  aria-label={t("nav.switchTheme")}
                >
                  {effectiveScheme === "dark" ? (
                    <Sun className="h-3.5 w-3.5" />
                  ) : (
                    <Moon className="h-3.5 w-3.5" />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right">
                {t("nav.switchTheme")}
              </TooltipContent>
            </Tooltip>
          </div>
        </div>
      </aside>

      {/* Main Content Area: Full-height flex container for project workbench; padded canvas for other views */}
      <main
        className={cn(
          "min-w-0 flex-1",
          isProjectView
            ? "flex h-full flex-col overflow-hidden"
            : "overflow-y-auto px-6 py-5 md:px-8",
        )}
      >
        {children}
      </main>

      {/* Dual Model Slot Quick Switcher Portal */}
      <PopoverPortal
        open={slotPopoverOpen}
        onOpenChange={setSlotPopoverOpen}
        anchorRef={slotChipRef}
        align="start"
        side="top"
        role="dialog"
        className="w-[310px] p-3.5"
      >
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold">快速切换双模型槽位</span>
            <button
              type="button"
              onClick={() => {
                setSlotPopoverOpen(false);
                openSettingsTab("models");
              }}
              className="text-[11px] text-[var(--accent-primary)] hover:underline cursor-pointer"
            >
              管理接入商 →
            </button>
          </div>

          {enabledProviders.length === 0 ? (
            <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-2.5 text-[11px] text-[var(--text-muted)]">
              暂无已启用的 AI 接入商，请前往「设置 → AI 模型与槽位」添加。
            </div>
          ) : (
            <>
              <QuickSlotPicker
                title="检索式生成模型"
                binding={settings.queryGenerationSlot}
                providers={providers}
                disabled={savingSlot}
                onChange={(binding) =>
                  void handleQuickUpdateSlot("query", binding)
                }
              />
              <QuickSlotPicker
                title="批量分析模型"
                binding={settings.batchAnalysisSlot}
                providers={providers}
                disabled={savingSlot}
                onChange={(binding) =>
                  void handleQuickUpdateSlot("batch", binding)
                }
              />
            </>
          )}
        </div>
      </PopoverPortal>

      {/* Global Drag-Over Visual Overlay */}
      {dropHovering && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-canvas)]/80 backdrop-blur-xs">
          <div className="flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-[var(--accent-primary)] bg-[var(--bg-surface)] px-10 py-8 shadow-xl">
            <FileUp className="h-9 w-9 text-[var(--accent-primary)]" />
            <div className="text-sm font-semibold">松开即可导入文献文件</div>
            <div className="text-xs text-[var(--text-muted)]">
              支持 Web of Science、PubMed MEDLINE/NBIB、ScienceDirect、RIS、BibTeX
            </div>
          </div>
        </div>
      )}

      {/* Global File Drop Confirmation Dialog */}
      <Dialog
        open={droppedPaths.length > 0}
        onOpenChange={(open) => {
          if (!open && !importingDrop) setDroppedPaths([]);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>导入拖入的 {droppedPaths.length} 个文献文件</DialogTitle>
            <DialogDescription>
              请选择将这些文件导入当前项目，或直接新建一个文献项目。
            </DialogDescription>
          </DialogHeader>

          <div className="max-h-36 space-y-1 overflow-y-auto rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-2.5">
            {droppedPaths.map((p) => (
              <div
                key={p}
                className="truncate font-mono-code text-[11px] text-[var(--text-secondary)]"
              >
                {getFileBaseName(p)}
              </div>
            ))}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="global-drop-project-name">
              新建项目名称（选择新建时生效）
            </Label>
            <Input
              id="global-drop-project-name"
              value={dropNewProjectName}
              onChange={(e) => setDropNewProjectName(e.target.value)}
              placeholder="输入新项目名称"
            />
          </div>

          <DialogFooter className="flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={importingDrop}
              onClick={() => setDroppedPaths([])}
            >
              取消
            </Button>
            {activeProject && (
              <Button
                type="button"
                variant="secondary"
                disabled={importingDrop}
                onClick={() => void handleConfirmGlobalDrop("current")}
              >
                {importingDrop ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FileUp className="h-3.5 w-3.5" />
                )}
                导入到「{activeProject.name}」
              </Button>
            )}
            <Button
              type="button"
              disabled={importingDrop}
              onClick={() => void handleConfirmGlobalDrop("new")}
            >
              {importingDrop ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <FolderPlus className="h-3.5 w-3.5" />
              )}
              新建项目并导入
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function SidebarNavButton({
  collapsed,
  active,
  label,
  icon: Icon,
  shortcut,
  onClick,
}: {
  collapsed: boolean;
  active: boolean;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  shortcut?: string;
  onClick: () => void;
}) {
  const button = (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-[13px] font-medium transition-colors cursor-pointer",
        collapsed && "justify-center px-0 py-2",
        active
          ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xs ring-1 ring-[var(--border-default)]"
          : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
      )}
    >
      <Icon
        className={cn(
          "h-4 w-4 shrink-0",
          active ? "text-[var(--accent-primary)]" : "text-[var(--text-muted)]",
        )}
      />
      {!collapsed && (
        <>
          <span className="flex-1 truncate text-left">{label}</span>
          {shortcut && (
            <span className="font-mono-code text-[10px] text-[var(--text-muted)]">
              {shortcut}
            </span>
          )}
        </>
      )}
    </button>
  );

  if (collapsed) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>{button}</TooltipTrigger>
        <TooltipContent side="right">{label}</TooltipContent>
      </Tooltip>
    );
  }
  return button;
}

function SlotChipRow({
  label,
  modelId,
  disabled,
  emptyText,
}: {
  label: string;
  modelId?: string;
  disabled?: boolean;
  emptyText: string;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="shrink-0 text-[var(--text-muted)]">{label}</span>
      <span
        className={cn(
          "font-mono-code truncate rounded px-1.5 py-0.5 text-[10px]",
          disabled
            ? "bg-[var(--status-warning-bg)] text-[var(--status-warning)]"
            : modelId
              ? "bg-[var(--accent-soft)] text-[var(--accent-soft-text)]"
              : "bg-[var(--bg-subtle)] text-[var(--text-muted)]",
        )}
        title={disabled ? `${modelId ?? ""}（接入商已停用）` : (modelId ?? emptyText)}
      >
        {disabled ? `${modelId ?? ""} (停用)` : (modelId ?? emptyText)}
      </span>
    </div>
  );
}

function QuickSlotPicker({
  title,
  binding,
  providers,
  disabled,
  onChange,
}: {
  title: string;
  binding: ModelSlot | null;
  providers: ProviderDto[];
  disabled: boolean;
  onChange: (binding: ModelSlot | null) => void;
}) {
  const currentProvider = providers.find((p) => p.id === binding?.providerId);
  const selectableProviders = providers.filter(
    (p) => p.isEnabled || p.id === binding?.providerId,
  );
  const models = currentProvider ? getAllProviderModels(currentProvider) : [];
  const modelChoices = Array.from(
    new Set([binding?.modelId ?? "", ...models].filter(Boolean)),
  );

  return (
    <div className="space-y-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-2.5">
      <div className="flex items-center justify-between text-[11px] font-medium">
        <span>{title}</span>
        {currentProvider && !currentProvider.isEnabled && (
          <Badge variant="warning" className="px-1 py-0 text-[9px]">
            已停用
          </Badge>
        )}
      </div>
      <div className="grid grid-cols-1 gap-1.5">
        <Select
          value={binding?.providerId ?? ""}
          disabled={disabled}
          onValueChange={(providerId) => {
            const nextProv = providers.find((p) => p.id === providerId);
            const nextModels = nextProv ? getAllProviderModels(nextProv) : [];
            onChange({
              providerId,
              modelId: nextModels[0] ?? "",
            });
          }}
        >
          <SelectTrigger className="h-7 text-[11px]">
            <SelectValue placeholder="选择接入商" />
          </SelectTrigger>
          <SelectContent>
            {selectableProviders.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name}
                {!p.isEnabled ? "（已停用）" : ""}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {binding?.providerId && (
          <Select
            value={binding.modelId}
            disabled={disabled}
            onValueChange={(modelId) =>
              onChange({ providerId: binding.providerId, modelId })
            }
          >
            <SelectTrigger className="h-7 font-mono-code text-[11px]">
              <SelectValue placeholder="选择模型" />
            </SelectTrigger>
            <SelectContent>
              {modelChoices.map((m) => (
                <SelectItem key={m} value={m}>
                  {m}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>
    </div>
  );
}
