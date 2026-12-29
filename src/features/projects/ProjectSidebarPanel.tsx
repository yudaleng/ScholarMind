import * as React from "react";
import {
  Copy,
  FolderPlus,
  MoreHorizontal,
  PackageCheck,
  PackageOpen,
  Pencil,
  Search,
  Trash2,
} from "lucide-react";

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
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { sanitizeFileName } from "@/lib/reviewHelpers";
import { api } from "@/lib/tauri";
import { cn, extractErrorMessage } from "@/lib/utils";
import { useAppStore } from "@/stores/useAppStore";
import { useProjectStore } from "@/stores/useProjectStore";
import type { BackupArchivePreview, ProjectSummaryDto } from "@/types/ipc";

export function ProjectSidebarPanel() {
  const {
    templates,
    settings,
    activeSection,
    setActiveSection,
    reloadAfterImport,
    loadDashboardSummary,
  } = useAppStore();
  const {
    projects,
    activeProjectId,
    activeDownloads,
    selectProject,
    createProject,
    updateProject,
    cloneProjectConfig,
    deleteProject,
    loadProjects,
  } = useProjectStore();
  const { pushToast } = useToast();

  const [filter, setFilter] = React.useState("");
  const [createOpen, setCreateOpen] = React.useState(false);
  const [newName, setNewName] = React.useState("");
  const [newDesc, setNewDesc] = React.useState("");
  const [newTemplateId, setNewTemplateId] = React.useState<string>("");
  const [creating, setCreating] = React.useState(false);

  // Portal-anchored project context menu (M8)
  const [menuProject, setMenuProject] = React.useState<ProjectSummaryDto | null>(
    null,
  );
  const menuAnchorRef = React.useRef<HTMLButtonElement | null>(null);

  const [renameTarget, setRenameTarget] =
    React.useState<ProjectSummaryDto | null>(null);
  const [renameValue, setRenameValue] = React.useState("");
  const [deleteTarget, setDeleteTarget] =
    React.useState<ProjectSummaryDto | null>(null);

  // Quick .scholarmind.zip import dialog
  const [importPreview, setImportPreview] =
    React.useState<BackupArchivePreview | null>(null);
  const [importingBundle, setImportingBundle] = React.useState(false);

  React.useEffect(() => {
    if (!newTemplateId && templates[0]) {
      setNewTemplateId(templates[0].id);
    }
  }, [templates, newTemplateId]);

  const filtered = projects.filter((p) =>
    p.name.toLowerCase().includes(filter.trim().toLowerCase()),
  );

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setCreating(true);
    try {
      const created = await createProject(
        {
          name: newName.trim(),
          description: newDesc.trim(),
          sourceMode: "pubmed_online",
          templateId: newTemplateId || undefined,
          // L6: Respect settings.defaultDownloadLimit
          downloadLimit: settings.defaultDownloadLimit || 20,
        },
        { step: "ingest", ingestTab: "pubmed" },
      );
      setCreateOpen(false);
      setNewName("");
      setNewDesc("");
      setActiveSection("project");
      void loadDashboardSummary().catch(() => {});
      pushToast({ title: `已创建项目：${created.name}`, variant: "success" });
    } catch (err) {
      pushToast({
        title: "创建项目失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setCreating(false);
    }
  };

  const handlePickBundleToImport = async () => {
    try {
      const zipPath = await api.chooseBackupArchiveFile();
      if (!zipPath) return;
      const preview = await api.inspectBackupArchive(zipPath);
      setImportPreview(preview);
    } catch (err) {
      pushToast({
        title: "解析项目包失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleConfirmBundleImport = async () => {
    if (!importPreview) return;
    setImportingBundle(true);
    try {
      const res = await api.importBackupArchive(importPreview.archivePath);
      setImportPreview(null);
      await reloadAfterImport();
      const refreshed = await loadProjects();
      void loadDashboardSummary().catch(() => {});
      if (refreshed[0]) {
        await selectProject(refreshed[0].id);
        setActiveSection("project");
      }
      pushToast({
        title: "项目包导入完成",
        description: `导入 ${res.importedProjects} 个项目、${res.importedPapers} 篇文献、${res.importedAnalysisResults} 条分析结果。`,
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "导入项目包失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setImportingBundle(false);
    }
  };

  const handleExportProjectBundle = async (project: ProjectSummaryDto) => {
    setMenuProject(null);
    try {
      const defaultName = sanitizeFileName(project.name);
      const destPath = await api.chooseBackupSavePath(defaultName);
      if (!destPath) return;
      const res = await api.exportProjectBundle(project.id, destPath);
      pushToast({
        title: `已导出项目包：${project.name}`,
        description: `包含 ${res.counts.papers} 篇文献与 ${res.counts.analysisResults} 条分析结果（不含任何 API Key）。`,
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "导出项目包失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleRename = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameTarget || !renameValue.trim()) return;
    try {
      await updateProject(renameTarget.id, { name: renameValue.trim() });
      setRenameTarget(null);
      void loadDashboardSummary().catch(() => {});
      pushToast({ title: "项目名称已更新", variant: "success" });
    } catch (err) {
      pushToast({
        title: "重命名失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleClone = async (project: ProjectSummaryDto) => {
    setMenuProject(null);
    try {
      const cloned = await cloneProjectConfig(project.id);
      setActiveSection("project");
      void loadDashboardSummary().catch(() => {});
      pushToast({
        title: `已克隆配置为新项目：${cloned.name}`,
        description: "已复制检索式与模板配置（不含原项目文献）。",
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "克隆配置失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await deleteProject(deleteTarget.id);
      setDeleteTarget(null);
      void loadDashboardSummary().catch(() => {});
      pushToast({
        title: `已删除项目：${deleteTarget.name}`,
        description: "全局文献主库与历史分析缓存均已保留。",
        variant: "default",
      });
    } catch (err) {
      pushToast({
        title: "删除项目失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col border-t border-[var(--border-subtle)] px-2 pt-2.5 pb-1">
      <div className="flex items-center justify-between gap-1 px-1.5 pb-1.5">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
          我的项目 ({projects.length})
        </span>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => void handlePickBundleToImport()}
            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
            title="导入项目包 (.scholarmind.zip)"
            aria-label="导入项目包"
          >
            <PackageOpen className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
            title="新建项目"
            aria-label="新建项目"
          >
            <FolderPlus className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {projects.length > 3 && (
        <div className="relative mb-1.5 px-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]" />
          <Input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="筛选项目…"
            className="h-7 pl-7 text-[11px]"
          />
        </div>
      )}

      <div className="flex-1 space-y-0.5 overflow-y-auto pr-0.5">
        {filtered.length === 0 ? (
          <div className="px-2 py-3 text-center">
            <p className="text-[11px] text-[var(--text-muted)]">
              {projects.length === 0 ? "暂无文献项目" : "无匹配项目"}
            </p>
            {projects.length === 0 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-2 h-7 w-full text-[11px]"
                onClick={() => setCreateOpen(true)}
              >
                <FolderPlus className="h-3 w-3" />
                新建第一个项目
              </Button>
            )}
          </div>
        ) : (
          filtered.map((project) => {
            const active =
              activeSection === "project" && project.id === activeProjectId;
            const isMenuOpen = menuProject?.id === project.id;
            const isDownloading =
              Boolean(activeDownloads[project.id]) ||
              project.status === "downloading";

            return (
              <div
                key={project.id}
                className={cn(
                  "group relative rounded-md transition-colors",
                  active
                    ? "bg-[var(--accent-soft)]/70 text-[var(--text-primary)]"
                    : "hover:bg-[var(--bg-hover)]/70 text-[var(--text-secondary)]",
                )}
              >
                <button
                  type="button"
                  onClick={() => {
                    setMenuProject(null);
                    setActiveSection("project");
                    void selectProject(project.id);
                  }}
                  className="flex w-full items-center justify-between gap-1.5 px-2 py-1.5 pr-7 text-left cursor-pointer"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium leading-snug">
                      {project.name}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-[var(--text-muted)]">
                      <span>{project.paperCount} 篇</span>
                      {isDownloading && (
                        <Badge
                          variant="default"
                          className="px-1 py-0 text-[9px]"
                        >
                          下载中
                        </Badge>
                      )}
                      {project.status === "running" && (
                        <Badge
                          variant="default"
                          className="px-1 py-0 text-[9px]"
                        >
                          分析中
                        </Badge>
                      )}
                      {project.status === "paused" && (
                        <Badge
                          variant="warning"
                          className="px-1 py-0 text-[9px]"
                        >
                          已暂停
                        </Badge>
                      )}
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (isMenuOpen) {
                      setMenuProject(null);
                    } else {
                      menuAnchorRef.current = e.currentTarget;
                      setMenuProject(project);
                    }
                  }}
                  className={cn(
                    "absolute right-1 top-1.5 rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] cursor-pointer",
                    isMenuOpen
                      ? "opacity-100"
                      : "opacity-0 group-hover:opacity-100",
                  )}
                  aria-label={`操作项目 ${project.name}`}
                >
                  <MoreHorizontal className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })
        )}
      </div>

      {/* M8: Portal-rendered project action menu so bottom items are never clipped */}
      <PopoverPortal
        open={Boolean(menuProject)}
        onOpenChange={(open) => {
          if (!open) setMenuProject(null);
        }}
        anchorRef={menuAnchorRef}
        align="end"
        side="bottom"
        className="w-36 p-1"
      >
        {menuProject && (
          <div className="space-y-0.5">
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const target = menuProject;
                setMenuProject(null);
                setRenameTarget(target);
                setRenameValue(target.name);
              }}
              className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left text-[11px] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <Pencil className="h-3 w-3" />
              重命名
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => void handleClone(menuProject)}
              className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left text-[11px] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <Copy className="h-3 w-3" />
              克隆配置
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => void handleExportProjectBundle(menuProject)}
              className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left text-[11px] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <PackageCheck className="h-3 w-3" />
              导出项目包
            </button>
            <div className="my-0.5 border-t border-[var(--border-subtle)]" />
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const target = menuProject;
                setMenuProject(null);
                setDeleteTarget(target);
              }}
              className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left text-[11px] text-[var(--status-danger)] hover:bg-[var(--status-danger-bg)] cursor-pointer"
            >
              <Trash2 className="h-3 w-3" />
              删除项目
            </button>
          </div>
        )}
      </PopoverPortal>

      {/* Create Project Dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>新建文献项目</DialogTitle>
            <DialogDescription>
              每个项目独立管理文献集合，底层自动跨项目去重并复用同模板分析缓存。
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void handleCreate(e)} className="space-y-3.5">
            <div className="space-y-1.5">
              <Label htmlFor="new-project-name">项目名称</Label>
              <Input
                id="new-project-name"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="例如：肠道菌群与免疫治疗 2025"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="new-project-desc">项目说明（可选）</Label>
              <Textarea
                id="new-project-desc"
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                placeholder="研究背景、关注问题备注…"
                className="min-h-[64px]"
              />
            </div>
            <div className="space-y-1.5">
              <Label>默认绑定提取模板</Label>
              <Select value={newTemplateId} onValueChange={setNewTemplateId}>
                <SelectTrigger>
                  <SelectValue placeholder="选择提取模板" />
                </SelectTrigger>
                <SelectContent>
                  {templates.map((tpl) => (
                    <SelectItem key={tpl.id} value={tpl.id}>
                      {tpl.name} (v{tpl.version})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setCreateOpen(false)}
              >
                取消
              </Button>
              <Button type="submit" disabled={creating || !newName.trim()}>
                {creating ? "创建中…" : "创建并进入采集"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Import .scholarmind.zip Confirm Dialog */}
      <Dialog
        open={Boolean(importPreview)}
        onOpenChange={(open) => !open && setImportPreview(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>导入项目包（.scholarmind.zip）</DialogTitle>
            <DialogDescription>
              默认以「智能合并」模式导入，保留现有项目与全局缓存并自动按 DOI/PMID 去重。
            </DialogDescription>
          </DialogHeader>
          {importPreview && (
            <div className="space-y-2 rounded-md border border-[var(--border-default)] bg-[var(--bg-subtle)]/50 p-3 text-xs">
              <div className="flex justify-between">
                <span className="text-[var(--text-muted)]">备份类型</span>
                <span className="font-medium">
                  {importPreview.bundleType === "full_library"
                    ? "全库备份"
                    : "单项目分享包"}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--text-muted)]">包含项目</span>
                <span className="font-mono-code font-medium">
                  {importPreview.counts.projects} 个
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--text-muted)]">包含文献 / 分析</span>
                <span className="font-mono-code font-medium">
                  {importPreview.counts.papers} 篇 /{" "}
                  {importPreview.counts.analysisResults} 条
                </span>
              </div>
              {importPreview.projectName && (
                <div className="border-t border-[var(--border-subtle)] pt-1.5 text-[11px] text-[var(--text-secondary)]">
                  项目：{importPreview.projectName}
                </div>
              )}
            </div>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setImportPreview(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              disabled={importingBundle}
              onClick={() => void handleConfirmBundleImport()}
            >
              {importingBundle ? "导入中…" : "确认合并导入"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Rename Project Dialog */}
      <Dialog
        open={Boolean(renameTarget)}
        onOpenChange={(open) => !open && setRenameTarget(null)}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>重命名项目</DialogTitle>
          </DialogHeader>
          <form onSubmit={(e) => void handleRename(e)} className="space-y-3">
            <Input
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              required
            />
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setRenameTarget(null)}
              >
                取消
              </Button>
              <Button type="submit">保存</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete Project Confirm Dialog */}
      <Dialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>确认删除项目「{deleteTarget?.name}」？</DialogTitle>
            <DialogDescription>
              此操作将软删除该项目及其文献关联，但不会删除全局文献主库（papers）或已有 AI 分析缓存，其他项目不受影响。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteTarget(null)}>
              取消
            </Button>
            <Button variant="destructive" onClick={() => void handleDelete()}>
              确认删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
