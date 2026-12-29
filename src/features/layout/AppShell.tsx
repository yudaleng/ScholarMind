import * as React from "react";
import {
  ArrowUpCircle,
  BookMarked,
  Cpu,
  FolderKanban,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
  Sun,
} from "lucide-react";
import { useTranslation } from "react-i18next";

import { BrandMark } from "@/components/BrandMark";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { ProjectSidebarPanel } from "@/features/projects/ProjectSidebarPanel";
import {
  computeQuickToggleTheme,
  getSystemColorScheme,
  resolveEffectiveScheme,
} from "@/lib/theme";
import { hasUpdateAvailable } from "@/lib/updater";
import { cn } from "@/lib/utils";
import { type NavSection, useAppStore } from "@/stores/useAppStore";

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
    updateSettings,
    updateResult,
    setUpdateDialogOpen,
  } = useAppStore();

  const [systemScheme, setSystemScheme] = React.useState<"light" | "dark">(() =>
    getSystemColorScheme(),
  );

  React.useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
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

  const effectiveScheme =
    settings.theme === "system"
      ? systemScheme
      : resolveEffectiveScheme(settings.theme);

  const handleQuickThemeToggle = () => {
    const nextTheme = computeQuickToggleTheme(settings.theme, systemScheme);
    void updateSettings({ theme: nextTheme });
  };

  const navItems: Array<{
    id: NavSection;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    shortcut?: string;
  }> = [
    { id: "workspace", label: t("nav.workspace"), icon: FolderKanban },
    { id: "search", label: t("nav.searchImport"), icon: Search },
    { id: "templates", label: t("nav.templates"), icon: BookMarked },
    { id: "settings", label: t("nav.settings"), icon: Settings, shortcut: "⌘," },
  ];

  return (
    <div className="flex h-full w-full overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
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

        {/* Navigation Links */}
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

          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeSection === item.id;
            const button = (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveSection(item.id)}
                className={cn(
                  "flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-[13px] font-medium transition-colors cursor-pointer",
                  sidebarCollapsed && "justify-center px-0 py-2",
                  active
                    ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xs ring-1 ring-[var(--border-default)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
                )}
              >
                <Icon
                  className={cn(
                    "h-4 w-4 shrink-0",
                    active
                      ? "text-[var(--accent-primary)]"
                      : "text-[var(--text-muted)]",
                  )}
                />
                {!sidebarCollapsed && (
                  <>
                    <span className="flex-1 truncate text-left">
                      {item.label}
                    </span>
                    {item.shortcut && (
                      <span className="font-mono-code text-[10px] text-[var(--text-muted)]">
                        {item.shortcut}
                      </span>
                    )}
                  </>
                )}
              </button>
            );

            if (sidebarCollapsed) {
              return (
                <Tooltip key={item.id}>
                  <TooltipTrigger asChild>{button}</TooltipTrigger>
                  <TooltipContent side="right">{item.label}</TooltipContent>
                </Tooltip>
              );
            }
            return button;
          })}
        </nav>

        {/* Multi-project list panel */}
        {!sidebarCollapsed ? <ProjectSidebarPanel /> : <div className="flex-1" />}

        {/* Bottom-left: Optional Update Pill + Dual Model Slot Chips + Quick Theme Switch */}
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
              type="button"
              onClick={() => openSettingsTab("slots")}
              className="w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-2 text-left transition-colors hover:border-[var(--border-strong)] cursor-pointer"
            >
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                <Cpu className="h-3 w-3 text-[var(--accent-primary)]" />
                双模型槽位状态
              </div>
              <div className="mt-1.5 space-y-1 text-[11px]">
                <SlotChipRow
                  label={t("nav.querySlot")}
                  modelId={settings.queryGenerationSlot?.modelId}
                  emptyText={t("nav.unconfigured")}
                />
                <SlotChipRow
                  label={t("nav.batchSlot")}
                  modelId={settings.batchAnalysisSlot?.modelId}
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
              <TooltipContent side="right">{t("nav.switchTheme")}</TooltipContent>
            </Tooltip>
          </div>
        </div>
      </aside>

      {/* Main Content Scroll Canvas */}
      <main className="flex-1 overflow-y-auto px-6 py-5 md:px-8">{children}</main>
    </div>
  );
}

function SlotChipRow({
  label,
  modelId,
  emptyText,
}: {
  label: string;
  modelId?: string;
  emptyText: string;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="shrink-0 text-[var(--text-muted)]">{label}</span>
      <span
        className={cn(
          "font-mono-code truncate rounded px-1.5 py-0.5 text-[10px]",
          modelId
            ? "bg-[var(--accent-soft)] text-[var(--accent-soft-text)]"
            : "bg-[var(--bg-subtle)] text-[var(--text-muted)]",
        )}
        title={modelId ?? emptyText}
      >
        {modelId ?? emptyText}
      </span>
    </div>
  );
}
