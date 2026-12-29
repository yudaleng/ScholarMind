import * as React from "react";
import {
  Check,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Zap,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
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
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/tauri";
import {
  cn,
  extractErrorMessage,
  formatPricing,
  getAllProviderModels,
} from "@/lib/utils";
import { useAppStore } from "@/stores/useAppStore";
import type {
  PingResult,
  ProviderDto,
  ProviderModelInfo,
  ProviderPresetInfo,
} from "@/types/ipc";

export function ProvidersTab() {
  const { presets, providers, saveProvider, deleteProvider } = useAppStore();
  const { pushToast } = useToast();

  const [selectedId, setSelectedId] = React.useState<string | null>(
    () => providers[0]?.id ?? null,
  );
  const [addDialogOpen, setAddDialogOpen] = React.useState(false);

  // Sync selection when providers list changes
  React.useEffect(() => {
    if (providers.length === 0) {
      setSelectedId(null);
    } else if (!selectedId || !providers.some((p) => p.id === selectedId)) {
      setSelectedId(providers[0]?.id ?? null);
    }
  }, [providers, selectedId]);

  const selectedProvider = providers.find((p) => p.id === selectedId) ?? null;

  const handleCreateFromPreset = async (preset: ProviderPresetInfo) => {
    try {
      const saved = await saveProvider({
        preset: preset.id,
        name: preset.name,
        baseUrl:
          preset.defaultBaseUrl || "https://api.example.com/v1",
        supportsModelsApi: preset.supportsModelsApi,
        enabledModels: preset.defaultModelHint ? [preset.defaultModelHint] : [],
        manualModels: [],
        isEnabled: true,
      });
      setSelectedId(saved.id);
      setAddDialogOpen(false);
      pushToast({
        title: `已添加接入商：${saved.name}`,
        description: "请填写 API Key 并拉取或测试可用模型。",
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "添加接入商失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[270px_minmax(0,1fr)]">
      {/* Left: Provider Roster */}
      <Card className="h-fit">
        <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
          <div>
            <CardTitle>已配置接入商</CardTitle>
            <CardDescription className="mt-0.5">
              BYOK 本地密钥，支持多供应商混搭
            </CardDescription>
          </div>
          <Button
            size="sm"
            onClick={() => setAddDialogOpen(true)}
            data-testid="add-provider-btn"
          >
            <Plus className="h-3.5 w-3.5" />
            添加
          </Button>
        </CardHeader>
        <CardContent className="space-y-1.5">
          {providers.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[var(--border-default)] p-4 text-center">
              <p className="text-xs text-[var(--text-muted)]">
                尚未添加任何 AI 接入商
              </p>
              <Button
                size="sm"
                variant="secondary"
                className="mt-3"
                onClick={() => setAddDialogOpen(true)}
              >
                从预设一键添加
              </Button>
            </div>
          ) : (
            providers.map((provider) => {
              const modelCount = getAllProviderModels(provider).length;
              const isSelected = provider.id === selectedId;
              return (
                <button
                  key={provider.id}
                  type="button"
                  onClick={() => setSelectedId(provider.id)}
                  className={cn(
                    "w-full rounded-lg border px-3 py-2.5 text-left transition-colors cursor-pointer",
                    isSelected
                      ? "border-[var(--accent-primary)] bg-[var(--accent-soft)]/60"
                      : "border-transparent hover:bg-[var(--bg-hover)]",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                      {provider.name}
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      {!provider.isEnabled && (
                        <Badge variant="warning">已停用</Badge>
                      )}
                      {!provider.requiresApiKey ? (
                        <Badge variant="secondary">免 Key</Badge>
                      ) : provider.hasApiKey ? (
                        <Badge variant="success">已存 Key</Badge>
                      ) : (
                        <Badge variant="warning">未填 Key</Badge>
                      )}
                    </div>
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                    <span className="font-mono-code truncate">{provider.preset}</span>
                    <span>{modelCount} 个模型</span>
                  </div>
                </button>
              );
            })
          )}
        </CardContent>
      </Card>

      {/* Right: Provider Editor */}
      {selectedProvider ? (
        <ProviderEditor
          key={selectedProvider.id}
          provider={selectedProvider}
          presetInfo={presets.find((p) => p.id === selectedProvider.preset)}
          onDelete={async () => {
            await deleteProvider(selectedProvider.id);
            pushToast({
              title: `已删除接入商：${selectedProvider.name}`,
              description: "关联密钥已同步从安全存储移除。",
              variant: "default",
            });
          }}
        />
      ) : (
        <Card className="flex min-h-[340px] flex-col items-center justify-center p-8 text-center">
          <KeyRound className="h-8 w-8 text-[var(--text-muted)]" />
          <h4 className="mt-3 text-sm font-semibold">选择一个接入商开始配置</h4>
          <p className="mt-1 max-w-md text-xs text-[var(--text-muted)] leading-relaxed">
            支持硅基流动（内置免费模型优先排序与定价参考）、DeepSeek、OpenAI、OpenRouter、阿里云百炼、智谱、Moonshot、Ollama 本地模型及任意 OpenAI 兼容端点。
          </p>
          <Button className="mt-4" onClick={() => setAddDialogOpen(true)}>
            <Plus className="h-4 w-4" />
            添加第一个接入商
          </Button>
        </Card>
      )}

      {/* Preset Selection Dialog */}
      <Dialog open={addDialogOpen} onOpenChange={setAddDialogOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>添加 AI 接入商</DialogTitle>
            <DialogDescription>
              选择常用预设一键填入官方端点，或选择「自定义 OpenAI 兼容」接入私有部署。
            </DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {presets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => void handleCreateFromPreset(preset)}
                className="flex flex-col items-start rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-3.5 text-left transition-colors hover:border-[var(--accent-primary)] hover:bg-[var(--bg-hover)]/60 cursor-pointer"
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                    {preset.name}
                  </span>
                  {!preset.requiresApiKey && (
                    <Badge variant="success">本机免 Key</Badge>
                  )}
                </div>
                <p className="mt-1 text-[11px] text-[var(--text-muted)] leading-relaxed">
                  {preset.description}
                </p>
                {preset.defaultBaseUrl && (
                  <span className="font-mono-code mt-2 truncate text-[10px] text-[var(--text-muted)] max-w-full">
                    {preset.defaultBaseUrl}
                  </span>
                )}
              </button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

interface ProviderEditorProps {
  provider: ProviderDto;
  presetInfo?: ProviderPresetInfo;
  onDelete: () => Promise<void>;
}

function ProviderEditor({
  provider,
  presetInfo,
  onDelete,
}: ProviderEditorProps) {
  const { saveProvider } = useAppStore();
  const { pushToast } = useToast();

  const [name, setName] = React.useState(provider.name);
  const [baseUrl, setBaseUrl] = React.useState(provider.baseUrl);
  const [supportsModelsApi, setSupportsModelsApi] = React.useState(
    provider.supportsModelsApi,
  );
  const [isEnabled, setIsEnabled] = React.useState(provider.isEnabled);
  const [enabledModels, setEnabledModels] = React.useState<string[]>(
    provider.enabledModels,
  );
  const [manualModels, setManualModels] = React.useState<string[]>(
    provider.manualModels,
  );

  const [apiKeyInput, setApiKeyInput] = React.useState("");
  const [showKey, setShowKey] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = React.useState(false);

  const [fetchingModels, setFetchingModels] = React.useState(false);
  const [remoteModels, setRemoteModels] = React.useState<ProviderModelInfo[]>([]);
  const [modelSearch, setModelSearch] = React.useState("");
  const [manualModelInput, setManualModelInput] = React.useState("");

  const [pingingModel, setPingingModel] = React.useState<string | null>(null);
  const [pingResults, setPingResults] = React.useState<
    Record<string, { ok: boolean; message: string; latencyMs?: number }>
  >({});

  const persistProvider = async (overrides?: {
    apiKey?: string;
    enabledModels?: string[];
    manualModels?: string[];
  }): Promise<boolean> => {
    setSaving(true);
    try {
      await saveProvider({
        id: provider.id,
        preset: provider.preset,
        name,
        baseUrl,
        supportsModelsApi,
        enabledModels: overrides?.enabledModels ?? enabledModels,
        manualModels: overrides?.manualModels ?? manualModels,
        modelPricing: provider.modelPricing,
        isEnabled,
        sortOrder: provider.sortOrder,
        apiKey: overrides?.apiKey,
      });
      if (overrides?.apiKey !== undefined) {
        setApiKeyInput("");
      }
      pushToast({
        title: "接入商配置已保存",
        variant: "success",
      });
      return true;
    } catch (err) {
      pushToast({
        title: "保存失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    const apiKeyParam = apiKeyInput.trim().length > 0 ? apiKeyInput.trim() : undefined;
    await persistProvider({ apiKey: apiKeyParam });
  };

  const handleClearKey = async () => {
    await persistProvider({ apiKey: "" });
    pushToast({
      title: "已清除保存的 API Key",
      description: "密钥已从系统钥匙串/本地保险箱永久移除。",
      variant: "default",
    });
  };

  // M13: Include isEnabled & supportsModelsApi in unsaved changes detection
  const hasUnsavedChanges =
    apiKeyInput.trim().length > 0 ||
    baseUrl.trim() !== provider.baseUrl ||
    name.trim() !== provider.name ||
    isEnabled !== provider.isEnabled ||
    supportsModelsApi !== provider.supportsModelsApi;

  const handleFetchModels = async () => {
    // Save unsaved URL, key, enabled state or models API flag first so backend uses latest values
    if (hasUnsavedChanges) {
      const ok = await persistProvider({
        apiKey: apiKeyInput.trim().length > 0 ? apiKeyInput.trim() : undefined,
      });
      if (!ok) return;
    }
    setFetchingModels(true);
    try {
      const result = await api.fetchProviderModels(provider.id);
      setRemoteModels(result.models);
      pushToast({
        title: `已拉取 ${result.models.length} 个文本对话模型`,
        description:
          result.filteredOut > 0
            ? `已自动过滤 ${result.filteredOut} 个非文本对话模型（如视觉/向量/语音模型）`
            : undefined,
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "拉取模型列表失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setFetchingModels(false);
    }
  };

  const toggleRemoteModel = async (modelId: string) => {
    const exists = enabledModels.includes(modelId);
    const next = exists
      ? enabledModels.filter((m) => m !== modelId)
      : [...enabledModels, modelId];
    setEnabledModels(next);
    await persistProvider({ enabledModels: next });
  };

  const handleAddManualModel = async () => {
    const id = manualModelInput.trim();
    if (!id) return;
    if (manualModels.includes(id) || enabledModels.includes(id)) {
      setManualModelInput("");
      return;
    }
    const next = [...manualModels, id];
    setManualModels(next);
    setManualModelInput("");
    await persistProvider({ manualModels: next });
  };

  const handleRemoveConfiguredModel = async (modelId: string) => {
    const nextEnabled = enabledModels.filter((m) => m !== modelId);
    const nextManual = manualModels.filter((m) => m !== modelId);
    setEnabledModels(nextEnabled);
    setManualModels(nextManual);
    await persistProvider({
      enabledModels: nextEnabled,
      manualModels: nextManual,
    });
  };

  const handlePingModel = async (modelId: string) => {
    // Save unsaved form fields (including isEnabled) first so Ping tests the latest state
    if (hasUnsavedChanges) {
      const ok = await persistProvider({
        apiKey: apiKeyInput.trim().length > 0 ? apiKeyInput.trim() : undefined,
      });
      if (!ok) return;
    }
    setPingingModel(modelId);
    try {
      const res: PingResult = await api.pingProviderModel(provider.id, modelId);
      setPingResults((prev) => ({
        ...prev,
        [modelId]: {
          ok: res.ok,
          message: res.message,
          latencyMs: res.latencyMs,
        },
      }));
      pushToast({
        title: `模型连通正常 (${res.latencyMs} ms)`,
        description: res.thinkingProtected
          ? `${modelId} · 已自动启用 Thinking 保护 (enable_thinking=false)`
          : modelId,
        variant: "success",
      });
    } catch (err) {
      const msg = extractErrorMessage(err);
      setPingResults((prev) => ({
        ...prev,
        [modelId]: { ok: false, message: msg },
      }));
      pushToast({
        title: `模型测试失败：${modelId}`,
        description: msg,
        variant: "error",
      });
    } finally {
      setPingingModel(null);
    }
  };

  const configuredModels = Array.from(
    new Set([...enabledModels, ...manualModels]),
  );

  const filteredRemote = remoteModels.filter((m) =>
    m.id.toLowerCase().includes(modelSearch.trim().toLowerCase()),
  );

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex-row items-start justify-between space-y-0">
          <div>
            <div className="flex items-center gap-2">
              <CardTitle>{provider.name}</CardTitle>
              <Badge variant="outline" className="font-mono-code">
                {provider.preset}
              </Badge>
            </div>
            {presetInfo?.description && (
              <CardDescription className="mt-1">
                {presetInfo.description}
              </CardDescription>
            )}
          </div>
          <div className="flex items-center gap-2">
            {presetInfo?.docsUrl && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => void api.openExternalUrl(presetInfo.docsUrl)}
              >
                获取 Key
                <ExternalLink className="h-3 w-3" />
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-[var(--status-danger)] hover:text-[var(--status-danger)]"
              onClick={() => setConfirmDeleteOpen(true)}
            >
              <Trash2 className="h-3.5 w-3.5" />
              删除
            </Button>
          </div>
        </CardHeader>

        <CardContent>
          <form onSubmit={(e) => void handleSaveForm(e)} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="provider-name">显示名称</Label>
                <Input
                  id="provider-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：硅基流动（主账号）"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="provider-base-url">OpenAI 兼容 Base URL</Label>
                <Input
                  id="provider-base-url"
                  className="font-mono-code"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="https://api.siliconflow.cn/v1"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="provider-api-key">
                  API Key{" "}
                  {!provider.requiresApiKey && (
                    <span className="font-normal text-[var(--text-muted)]">
                      （本机回环地址可选留空）
                    </span>
                  )}
                </Label>
                {provider.hasApiKey && (
                  <button
                    type="button"
                    onClick={() => void handleClearKey()}
                    className="text-[11px] text-[var(--status-danger)] hover:underline cursor-pointer"
                  >
                    清空已存密钥
                  </button>
                )}
              </div>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Input
                    id="provider-api-key"
                    type={showKey ? "text" : "password"}
                    className="font-mono-code pr-9"
                    value={apiKeyInput}
                    onChange={(e) => setApiKeyInput(e.target.value)}
                    placeholder={
                      provider.hasApiKey
                        ? "••••••••••••••••（已安全存储，输入新 Key 可覆盖）"
                        : "粘贴 API Key（绝不写入 SQLite 或日志）"
                    }
                    autoComplete="off"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                    aria-label={showKey ? "隐藏密钥" : "显示密钥"}
                  >
                    {showKey ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
                <Button type="submit" disabled={saving}>
                  {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  保存配置
                </Button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-6 pt-1">
              <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
                <Switch
                  checked={supportsModelsApi}
                  onCheckedChange={setSupportsModelsApi}
                />
                支持自动拉取 <span className="font-mono-code">/models</span> 接口
              </label>
              <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
                <Switch checked={isEnabled} onCheckedChange={setIsEnabled} />
                启用该接入商
              </label>
              {hasUnsavedChanges && (
                <Badge variant="warning" className="text-[10px]">
                  有未保存更改，请点击「保存配置」生效
                </Badge>
              )}
            </div>
          </form>
        </CardContent>
      </Card>

      {/* Models Management Card */}
      <Card>
        <CardHeader className="flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle>可用模型清单与连通测试</CardTitle>
            <CardDescription className="mt-0.5">
              优先拉取 <span className="font-mono-code">/models</span> 勾选启用；无接口或自定义部署可直接手动填写模型 ID。
            </CardDescription>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={!supportsModelsApi || fetchingModels}
            onClick={() => void handleFetchModels()}
          >
            {fetchingModels ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            拉取模型列表
          </Button>
        </CardHeader>

        <CardContent className="space-y-4">
          {/* Configured models with Ping */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-[var(--text-secondary)]">
                已加入工作台的模型（{configuredModels.length}）
              </span>
            </div>
            {configuredModels.length === 0 ? (
              <p className="rounded-md border border-dashed border-[var(--border-default)] px-3 py-3 text-xs text-[var(--text-muted)]">
                尚未勾选或添加模型。请点击右上角「拉取模型列表」或在下方手动添加模型 ID。
              </p>
            ) : (
              <div className="divide-y divide-[var(--border-subtle)] rounded-lg border border-[var(--border-default)]">
                {configuredModels.map((modelId) => {
                  const pricing =
                    provider.modelPricing[modelId.toLowerCase()] ??
                    provider.modelPricing[modelId];
                  const priceLabel = formatPricing(pricing);
                  const ping = pingResults[modelId];
                  return (
                    <div
                      key={modelId}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono-code truncate text-xs font-medium">
                            {modelId}
                          </span>
                          {pricing?.isFree && (
                            <Badge variant="success">免费</Badge>
                          )}
                          {priceLabel && !pricing?.isFree && (
                            <Badge variant="secondary">{priceLabel}</Badge>
                          )}
                          {manualModels.includes(modelId) && (
                            <Badge variant="outline">手动</Badge>
                          )}
                        </div>
                        {ping && (
                          <p
                            className={cn(
                              "mt-1 text-[11px]",
                              ping.ok
                                ? "text-[var(--status-success)]"
                                : "text-[var(--status-danger)]",
                            )}
                          >
                            {ping.message}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={pingingModel === modelId}
                          onClick={() => void handlePingModel(modelId)}
                        >
                          {pingingModel === modelId ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Zap className="h-3 w-3" />
                          )}
                          Ping
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 text-[var(--text-muted)] hover:text-[var(--status-danger)]"
                          onClick={() => void handleRemoveConfiguredModel(modelId)}
                          aria-label={`移除模型 ${modelId}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Manual add */}
          <div className="flex gap-2">
            <Input
              className="font-mono-code"
              value={manualModelInput}
              onChange={(e) => setManualModelInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleAddManualModel();
                }
              }}
              placeholder="手动输入模型 ID，例如 deepseek-chat 或 Qwen/Qwen2.5-14B-Instruct"
            />
            <Button
              type="button"
              variant="secondary"
              onClick={() => void handleAddManualModel()}
            >
              <Plus className="h-3.5 w-3.5" />
              手动添加
            </Button>
          </div>

          {/* Remote fetched models browser */}
          {remoteModels.length > 0 && (
            <>
              <Separator />
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs font-medium text-[var(--text-secondary)]">
                    远端拉取结果（{filteredRemote.length} / {remoteModels.length}）
                  </span>
                  <div className="relative w-64">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                    <Input
                      className="h-7 pl-8 text-xs"
                      value={modelSearch}
                      onChange={(e) => setModelSearch(e.target.value)}
                      placeholder="按模型名称筛选…"
                    />
                  </div>
                </div>
                <div className="max-h-64 overflow-y-auto divide-y divide-[var(--border-subtle)] rounded-lg border border-[var(--border-default)]">
                  {filteredRemote.map((m) => {
                    const checked = enabledModels.includes(m.id);
                    const priceText = formatPricing(m.pricing);
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => void toggleRemoteModel(m.id)}
                        className={cn(
                          "flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors cursor-pointer",
                          checked
                            ? "bg-[var(--accent-soft)]/50"
                            : "hover:bg-[var(--bg-hover)]/60",
                        )}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className={cn(
                              "flex h-4 w-4 shrink-0 items-center justify-center rounded border",
                              checked
                                ? "border-[var(--accent-primary)] bg-[var(--accent-primary)] text-white"
                                : "border-[var(--border-strong)]",
                            )}
                          >
                            {checked && <Check className="h-3 w-3" />}
                          </span>
                          <span className="font-mono-code truncate text-xs">
                            {m.id}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {m.isFree && <Badge variant="success">免费</Badge>}
                          {m.isThinking && (
                            <Badge variant="default">
                              <Sparkles className="h-2.5 w-2.5" />
                              推理保护
                            </Badge>
                          )}
                          {priceText && !m.isFree && (
                            <span className="text-[11px] text-[var(--text-muted)]">
                              {priceText}
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <Dialog open={confirmDeleteOpen} onOpenChange={setConfirmDeleteOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>确认删除接入商？</DialogTitle>
            <DialogDescription>
              将软删除「{provider.name}」并同步清除其在钥匙串/本地保险箱中的 API Key。若该接入商已绑定至双模型槽位，槽位将自动清空。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setConfirmDeleteOpen(false)}
            >
              取消
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setConfirmDeleteOpen(false);
                void onDelete();
              }}
            >
              确认删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
