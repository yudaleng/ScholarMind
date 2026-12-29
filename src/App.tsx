import * as React from "react";
import { AlertCircle, AlertTriangle, Loader2, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ToastProvider } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { DashboardPage } from "@/features/dashboard/DashboardPage";
import { AppShell } from "@/features/layout/AppShell";
import { UpdateDialog } from "@/features/layout/UpdateDialog";
import { OnboardingWizard } from "@/features/onboarding/OnboardingWizard";
import { SettingsPage } from "@/features/settings/SettingsPage";
import { TemplatesPage } from "@/features/templates/TemplatesPage";
import { ProjectWorkspacePage } from "@/features/workspace/ProjectWorkspacePage";
import { api } from "@/lib/tauri";
import { useAppStore } from "@/stores/useAppStore";
import { useProjectStore } from "@/stores/useProjectStore";

export function App() {
  const { t } = useTranslation();
  const {
    loading,
    initialized,
    initError,
    activeSection,
    settings,
    bootstrap,
    loadMetricCatalog,
    loadDashboardSummary,
    checkForUpdates,
  } = useAppStore();
  const {
    loadProjects,
    loadActiveDownloads,
    refreshActiveProject,
    setDownloadProgress,
    applyBatchSnapshot,
    appendBatchLog,
  } = useProjectStore();

  const [closeGuardOpen, setCloseGuardOpen] = React.useState(false);
  const [exiting, setExiting] = React.useState(false);

  React.useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  React.useEffect(() => {
    if (initialized) {
      void loadProjects().catch(() => {});
      void loadMetricCatalog().catch(() => {});
      void loadActiveDownloads().catch(() => {});
      void loadDashboardSummary().catch(() => {});
    }
  }, [
    initialized,
    loadProjects,
    loadMetricCatalog,
    loadActiveDownloads,
    loadDashboardSummary,
  ]);

  // Silent background update check on launch (uses official yudaleng/ScholarMind feed when updateFeedUrl is empty; backend enforces 24h throttle)
  const updateCheckedRef = React.useRef(false);
  React.useEffect(() => {
    if (initialized && !updateCheckedRef.current && settings.autoCheckUpdates) {
      updateCheckedRef.current = true;
      void checkForUpdates(false).catch(() => {});
    }
  }, [initialized, settings.autoCheckUpdates, checkForUpdates]);

  // Global Tauri event subscriptions (PubMed download, Batch monitor, Close guard)
  React.useEffect(() => {
    let disposed = false;
    const cleanups: Array<() => void> = [];
    const register = (promise: Promise<() => void>) => {
      void promise.then((fn) => {
        if (disposed) {
          fn();
        } else {
          cleanups.push(fn);
        }
      });
    };

    register(
      api.onPubMedDownloadProgress((payload) => {
        setDownloadProgress(payload);
        if (
          payload.status === "completed" ||
          payload.status === "cancelled" ||
          payload.status === "failed"
        ) {
          void refreshActiveProject().catch(() => {});
          void loadDashboardSummary().catch(() => {});
        }
      }),
    );

    register(
      api.onBatchProgress((payload) => {
        applyBatchSnapshot(payload);
      }),
    );

    register(
      api.onBatchState((payload) => {
        applyBatchSnapshot(payload);
        if (payload.status !== "running") {
          void refreshActiveProject().catch(() => {});
          void loadDashboardSummary().catch(() => {});
          // Auto-refresh open detail modal when single rerun or batch settles
          const st = useProjectStore.getState();
          if (st.activeProjectId === payload.projectId && st.selectedPaperId) {
            void st.selectPaper(st.selectedPaperId).catch(() => {});
          }
        }
      }),
    );

    register(
      api.onBatchLog(({ projectId, entry }) => {
        appendBatchLog(projectId, entry);
      }),
    );

    register(
      api.onCloseRequestedWhileRunning(() => {
        setCloseGuardOpen(true);
      }),
    );

    return () => {
      disposed = true;
      for (const fn of cleanups) {
        fn();
      }
    };
  }, [
    setDownloadProgress,
    applyBatchSnapshot,
    appendBatchLog,
    refreshActiveProject,
    loadDashboardSummary,
  ]);

  const handlePauseAndExit = async () => {
    setExiting(true);
    try {
      await api.pauseAllAndExit();
    } finally {
      setExiting(false);
      setCloseGuardOpen(false);
    }
  };

  if (loading) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-[var(--bg-canvas)] text-[var(--text-muted)]">
        <Loader2 className="h-5 w-5 animate-spin text-[var(--accent-primary)]" />
        <p className="text-xs">{t("app.loading")}</p>
      </div>
    );
  }

  if (initError) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-[var(--bg-canvas)] p-6 text-center">
        <AlertCircle className="h-8 w-8 text-[var(--status-danger)]" />
        <h2 className="text-sm font-semibold">无法初始化 ScholarMind 桌面后端</h2>
        <p className="max-w-md text-xs text-[var(--text-muted)]">{initError}</p>
        <Button size="sm" onClick={() => void bootstrap()}>
          <RefreshCw className="h-3.5 w-3.5" />
          重试连接
        </Button>
      </div>
    );
  }

  return (
    <TooltipProvider delayDuration={300}>
      <ToastProvider>
        <AppShell>
          {activeSection === "dashboard" && <DashboardPage />}
          {activeSection === "project" && <ProjectWorkspacePage />}
          {activeSection === "templates" && <TemplatesPage />}
          {activeSection === "settings" && <SettingsPage />}
        </AppShell>
        <OnboardingWizard />
        <UpdateDialog />

        <Dialog open={closeGuardOpen} onOpenChange={setCloseGuardOpen}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <div className="flex items-center gap-2 text-[var(--status-warning)]">
                <AlertTriangle className="h-4 w-4" />
                <DialogTitle>当前有正在运行的批量分析任务</DialogTitle>
              </div>
              <DialogDescription>
                直接关闭可能中断在途模型请求。点击「安全暂停并退出」将立即停止派发新篇目、保存当前进度并安全退出；下次打开后可一键继续仅跑未完成篇目。
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={exiting}
                onClick={() => setCloseGuardOpen(false)}
              >
                取消并继续运行
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={exiting}
                onClick={() => void handlePauseAndExit()}
              >
                {exiting ? "正在暂停并保存…" : "安全暂停并退出"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </ToastProvider>
    </TooltipProvider>
  );
}

export default App;
