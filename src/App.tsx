import * as React from "react";
import { AlertCircle, Loader2, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { ToastProvider } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AppShell } from "@/features/layout/AppShell";
import { OnboardingWizard } from "@/features/onboarding/OnboardingWizard";
import { SearchImportPage } from "@/features/search/SearchImportPage";
import { SettingsPage } from "@/features/settings/SettingsPage";
import { TemplatesPage } from "@/features/templates/TemplatesPage";
import { WorkspacePage } from "@/features/workspace/WorkspacePage";
import { api } from "@/lib/tauri";
import { useAppStore } from "@/stores/useAppStore";
import { useProjectStore } from "@/stores/useProjectStore";

export function App() {
  const { t } = useTranslation();
  const { loading, initialized, initError, activeSection, bootstrap } =
    useAppStore();
  const { loadProjects, setDownloadProgress } = useProjectStore();

  React.useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  React.useEffect(() => {
    if (initialized) {
      void loadProjects().catch(() => {
        // Handled cleanly in individual views
      });
    }
  }, [initialized, loadProjects]);

  React.useEffect(() => {
    let unlisten: (() => void) | undefined;
    void api
      .onPubMedDownloadProgress((payload) => {
        setDownloadProgress(payload);
      })
      .then((fn) => {
        unlisten = fn;
      });
    return () => {
      if (unlisten) unlisten();
    };
  }, [setDownloadProgress]);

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
          {activeSection === "workspace" && <WorkspacePage />}
          {activeSection === "search" && <SearchImportPage />}
          {activeSection === "templates" && <TemplatesPage />}
          {activeSection === "settings" && <SettingsPage />}
        </AppShell>
        <OnboardingWizard />
      </ToastProvider>
    </TooltipProvider>
  );
}

export default App;
