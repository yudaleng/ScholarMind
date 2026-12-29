import * as React from "react";
import { Monitor, Moon, Sun } from "lucide-react";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { getSystemColorScheme } from "@/lib/theme";
import { cn, extractErrorMessage } from "@/lib/utils";
import { useAppStore } from "@/stores/useAppStore";
import type { AppLanguage, ThemePreference } from "@/types/ipc";

export function AppearanceTab() {
  const { settings, updateSettings } = useAppStore();
  const { pushToast } = useToast();
  const [systemScheme, setSystemScheme] = React.useState<"light" | "dark">(() =>
    getSystemColorScheme(),
  );

  React.useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const listener = (e: MediaQueryListEvent) => {
      setSystemScheme(e.matches ? "dark" : "light");
    };
    mq.addEventListener("change", listener);
    return () => mq.removeEventListener("change", listener);
  }, []);

  const handleThemeChange = async (theme: ThemePreference) => {
    try {
      await updateSettings({ theme });
    } catch (err) {
      pushToast({
        title: "切换主题失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleLanguageChange = async (language: AppLanguage) => {
    try {
      await updateSettings({ language });
      pushToast({
        title: language === "zh-CN" ? "界面语言已切换为简体中文" : "Language switched to English",
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "切换语言失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const themeOptions: Array<{
    value: ThemePreference;
    label: string;
    detail: string;
    icon: React.ReactNode;
  }> = [
    {
      value: "system",
      label: `跟随系统（当前${systemScheme === "dark" ? "深色" : "浅色"}）`,
      detail: "自动响应操作系统深浅色切换",
      icon: <Monitor className="h-4 w-4" />,
    },
    {
      value: "light",
      label: "浅色模式",
      detail: "高对比度纸墨质感，适合日间长时阅读",
      icon: <Sun className="h-4 w-4" />,
    },
    {
      value: "dark",
      label: "深色模式",
      detail: "低眩光深灰蓝工作台，适合夜间科研",
      icon: <Moon className="h-4 w-4" />,
    },
  ];

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>界面外观</CardTitle>
          <CardDescription>
            全工作台及原生滚动条/表单控件均自动同步所选配色方案。
          </CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {themeOptions.map((option) => {
            const active = settings.theme === option.value;
            return (
              <button
                key={option.value}
                type="button"
                onClick={() => void handleThemeChange(option.value)}
                className={cn(
                  "flex flex-col items-start rounded-lg border p-3.5 text-left transition-colors cursor-pointer",
                  active
                    ? "border-[var(--accent-primary)] bg-[var(--accent-soft)]/60"
                    : "border-[var(--border-default)] hover:bg-[var(--bg-hover)]/60",
                )}
              >
                <div className="flex items-center gap-2 text-[var(--text-primary)]">
                  {option.icon}
                  <span className="text-[13px] font-medium">{option.label}</span>
                </div>
                <span className="mt-1.5 text-[11px] text-[var(--text-muted)]">
                  {option.detail}
                </span>
              </button>
            );
          })}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>界面语言</CardTitle>
          <CardDescription>
            v1.0 以简体中文为主力语言，并已通过 react-i18next 预留英文界面骨架。
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="max-w-xs">
            <Select
              value={settings.language}
              onValueChange={(v) => void handleLanguageChange(v as AppLanguage)}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="zh-CN">简体中文（推荐）</SelectItem>
                <SelectItem value="en-US">English (Preview)</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
