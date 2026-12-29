import * as React from "react";
import {
  Copy,
  FolderPlus,
  MoreHorizontal,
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { cn, extractErrorMessage } from "@/lib/utils";
import { useAppStore } from "@/stores/useAppStore";
import { useProjectStore } from "@/stores/useProjectStore";
import type { ProjectSummaryDto } from "@/types/ipc";

export function ProjectSidebarPanel() {
  const { templates, setActiveSection } = useAppStore();
  const {
    projects,
    activeProjectId,
    selectProject,
    createProject,
    updateProject,
    cloneProjectConfig,
    deleteProject,
  } = useProjectStore();
  const { pushToast } = useToast();

  const [filter, setFilter] = React.useState("");
  const [createOpen, setCreateOpen] = React.useState(false);
  const [newName, setNewName] = React.useState("");
  const [newDesc, setNewDesc] = React.useState("");
  const [newTemplateId, setNewTemplateId] = React.useState<string>("");
  const [creating, setCreating] = React.useState(false);

  const [menuProjectId, setMenuProjectId] = React.useState<string | null>(null);
  const [renameTarget, setRenameTarget] = React.useState<ProjectSummaryDto | null>(null);
  const [renameValue, setRenameValue] = React.useState("");
  const [deleteTarget, setDeleteTarget] = React.useState<ProjectSummaryDto | null>(null);

  React.useEffect(() => {
    if (!newTemplateId && templates[0]) {
      setNewTemplateId(templates[0].id);
    }
  }, [templates, newTemplateId]);

  // P2-6: Close project action menu on outside click or Escape key
  React.useEffect(() => {
    if (!menuProjectId) return;
    const onMouseDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && target.closest('[data-project-menu="true"]')) return;
      setMenuProjectId(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuProjectId(null);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [menuProjectId]);

  const filtered = projects.filter((p) =>
    p.name.toLowerCase().includes(filter.trim().toLowerCase()),
  );

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setCreating(true);
    try {
      const created = await createProject({
        name: newName.trim(),
        description: newDesc.trim(),
        sourceMode: "pubmed_online",
        templateId: newTemplateId || undefined,
        downloadLimit: 20,
      });
      setCreateOpen(false);
      setNewName("");
      setNewDesc("");
      setActiveSection("workspace");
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

  const handleRename = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameTarget || !renameValue.trim()) return;
    try {
      await updateProject(renameTarget.id, { name: renameValue.trim() });
      setRenameTarget(null);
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
    setMenuProjectId(null);
    try {
      const cloned = await cloneProjectConfig(project.id);
      setActiveSection("workspace");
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
      <div className="flex items-center justify-between px-1.5 pb-1.5">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
          项目列表 ({projects.length})
        </span>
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
            const active = project.id === activeProjectId;
            const menuOpen = menuProjectId === project.id;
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
                    setMenuProjectId(null);
                    setActiveSection("workspace");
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
                      {project.status === "downloading" && (
                        <Badge variant="default" className="px-1 py-0 text-[9px]">
                          下载中
                        </Badge>
                      )}
                      {project.status === "running" && (
                        <Badge variant="default" className="px-1 py-0 text-[9px]">
                          分析中
                        </Badge>
                      )}
                      {project.status === "paused" && (
                        <Badge variant="warning" className="px-1 py-0 text-[9px]">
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
                    setMenuProjectId(menuOpen ? null : project.id);
                  }}
                  className={cn(
                    "absolute right-1 top-1.5 rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] cursor-pointer",
                    menuOpen ? "opacity-100" : "opacity-0 group-hover:opacity-100",
                  )}
                  aria-label={`操作项目 ${project.name}`}
                >
                  <MoreHorizontal className="h-3.5 w-3.5" />
                </button>

                {menuOpen && (
                  <div
                    data-project-menu="true"
                    className="absolute right-1 top-8 z-30 w-32 rounded-md border border-[var(--border-default)] bg-[var(--bg-elevated)] p-1 shadow-md"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setMenuProjectId(null);
                        setRenameTarget(project);
                        setRenameValue(project.name);
                      }}
                      className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-[11px] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <Pencil className="h-3 w-3" />
                      重命名
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleClone(project)}
                      className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-[11px] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <Copy className="h-3 w-3" />
                      克隆配置
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMenuProjectId(null);
                        setDeleteTarget(project);
                      }}
                      className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-[11px] text-[var(--status-danger)] hover:bg-[var(--status-danger-bg)] cursor-pointer"
                    >
                      <Trash2 className="h-3 w-3" />
                      删除项目
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Create Project Dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>新建文献项目</DialogTitle>
            <DialogDescription>
              每个项目独立管理文献集合与初筛状态，底层自动跨项目去重并复用同模板分析缓存。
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
                placeholder="研究背景、纳入标准备注…"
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
                {creating ? "创建中…" : "创建项目"}
              </Button>
            </DialogFooter>
          </form>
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
