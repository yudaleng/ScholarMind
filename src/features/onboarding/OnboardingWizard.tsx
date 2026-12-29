import * as React from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  ExternalLink,
  FlaskConical,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Zap,
} from "lucide-react";

import { BrandMark } from "@/components/BrandMark";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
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
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/tauri";
import { cn, extractErrorMessage, getAllProviderModels } from "@/lib/utils";
import { useAppStore } from "@/stores/useAppStore";
import type { ProviderDto, ProviderModelInfo } from "@/types/ipc";

export function OnboardingWizard() {
  const {
    onboardingOpen,
    setOnboardingOpen,
    presets,
    providers,
    settings,
    secretBackend,
    saveProvider,
    updateSettings,
  } = useAppStore();
  const { pushToast } = useToast();

  const [step, setStep] = React.useState<1 | 2 | 3>(1);

  // Step 1 state
  const [selectedPresetId, setSelectedPresetId] = React.useState("siliconflow");
  const [activeProvider, setActiveProvider] = React.useState<ProviderDto | null>(
    () => providers[0] ?? null,
  );
  const [baseUrl, setBaseUrl] = React.useState("https://api.siliconflow.cn/v1");
  const [apiKey, setApiKey] = React.useState("");
  const [manualModel, setManualModel] = React.useState("");
  const [fetchedModels, setFetchedModels] = React.useState<ProviderModelInfo[]>(
    [],
  );
  const [queryModel, setQueryModel] = React.useState(
    settings.queryGenerationSlot?.modelId ?? "",
  );
  const [batchModel, setBatchModel] = React.useState(
    settings.batchAnalysisSlot?.modelId ?? "",
  );
  const [busyStep1, setBusyStep1] = React.useState(false);
  const [pingStatus, setPingStatus] = React.useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  // Step 2 state
  const [pubmedEmail, setPubmedEmail] = React.useState(settings.pubmedEmail);
  const [ncbiKey, setNcbiKey] = React.useState("");
  const [esKey, setEsKey] = React.useState("");
  const [testingEs, setTestingEs] = React.useState(false);
  const [esStatus, setEsStatus] = React.useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  // Sync preset default URL when picking a preset
  const handleSelectPreset = (presetId: string) => {
    setSelectedPresetId(presetId);
    const existing = providers.find((p) => p.preset === presetId);
    const preset = presets.find((p) => p.id === presetId);
    setActiveProvider(existing ?? null);
    setBaseUrl(existing?.baseUrl ?? preset?.defaultBaseUrl ?? "");
    setFetchedModels([]);
    setPingStatus(null);
    const hint = existing
      ? getAllProviderModels(existing)[0] ?? preset?.defaultModelHint ?? ""
      : preset?.defaultModelHint ?? "";
    setQueryModel(hint);
    setBatchModel(hint);
  };

  // P0-2: Only initialize step=1 and form defaults on false -> true open edge;
  // NEVER reset step when saving providers/settings updates Zustand store!
  const wasOpenRef = React.useRef(false);
  React.useEffect(() => {
    const justOpened = onboardingOpen && !wasOpenRef.current;
    wasOpenRef.current = onboardingOpen;
    if (!justOpened) return;

    setStep(1);
    setPubmedEmail(settings.pubmedEmail);
    const first = providers[0] ?? null;
    if (first) {
      setActiveProvider(first);
      setSelectedPresetId(first.preset);
      setBaseUrl(first.baseUrl);
      const models = getAllProviderModels(first);
      setQueryModel(
        settings.queryGenerationSlot?.modelId ?? models[0] ?? "",
      );
      setBatchModel(settings.batchAnalysisSlot?.modelId ?? models[0] ?? "");
    } else {
      const sf = presets.find((p) => p.id === "siliconflow");
      if (sf) {
        setSelectedPresetId(sf.id);
        setBaseUrl(sf.defaultBaseUrl);
        setQueryModel(sf.defaultModelHint);
        setBatchModel(sf.defaultModelHint);
      }
    }
  }, [onboardingOpen, providers, presets, settings]);

  const currentPreset = presets.find((p) => p.id === selectedPresetId);

  const ensureProviderSaved = async (): Promise<ProviderDto> => {
    const modelsToSave = Array.from(
      new Set(
        [
          ...(activeProvider?.enabledModels ?? []),
          queryModel,
          batchModel,
          manualModel,
        ]
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    );

    const saved = await saveProvider({
      id: activeProvider?.id,
      preset: selectedPresetId,
      name: activeProvider?.name ?? currentPreset?.name ?? "自定义接入商",
      baseUrl: baseUrl.trim(),
      supportsModelsApi: currentPreset?.supportsModelsApi ?? true,
      enabledModels: modelsToSave,
      manualModels: manualModel.trim()
        ? Array.from(
            new Set([
              ...(activeProvider?.manualModels ?? []),
              manualModel.trim(),
            ]),
          )
        : activeProvider?.manualModels ?? [],
      isEnabled: true,
      apiKey: apiKey.trim().length > 0 ? apiKey.trim() : undefined,
    });
    setActiveProvider(saved);
    setApiKey("");
    return saved;
  };

  const handleFetchModels = async () => {
    setBusyStep1(true);
    try {
      const saved = await ensureProviderSaved();
      const res = await api.fetchProviderModels(saved.id);
      setFetchedModels(res.models);
      if (res.models.length > 0) {
        const first = res.models[0]?.id ?? "";
        if (!queryModel) setQueryModel(first);
        if (!batchModel) setBatchModel(first);
      }
      pushToast({
        title: `拉取成功：找到 ${res.models.length} 个对话模型`,
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "拉取模型失败，可在下方手动输入模型 ID",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setBusyStep1(false);
    }
  };

  const handlePing = async () => {
    const targetModel = (batchModel || queryModel || manualModel).trim();
    if (!targetModel) {
      pushToast({ title: "请先选择或输入一个模型 ID", variant: "error" });
      return;
    }
    setBusyStep1(true);
    setPingStatus(null);
    try {
      const saved = await ensureProviderSaved();
      const res = await api.pingProviderModel(saved.id, targetModel);
      setPingStatus({ ok: true, message: res.message });
    } catch (err) {
      setPingStatus({ ok: false, message: extractErrorMessage(err) });
    } finally {
      setBusyStep1(false);
    }
  };

  const handleStep1Next = async () => {
    const hasConfiguredInput =
      apiKey.trim().length > 0 ||
      activeProvider !== null ||
      !currentPreset?.requiresApiKey;
    if (hasConfiguredInput && baseUrl.trim()) {
      setBusyStep1(true);
      try {
        const saved = await ensureProviderSaved();
        const qModel = (queryModel || manualModel).trim();
        const bModel = (batchModel || manualModel || qModel).trim();
        await updateSettings({
          queryGenerationSlot: qModel
            ? { providerId: saved.id, modelId: qModel }
            : settings.queryGenerationSlot,
          batchAnalysisSlot: bModel
            ? { providerId: saved.id, modelId: bModel }
            : settings.batchAnalysisSlot,
        });
      } catch (err) {
        pushToast({
          title: "保存 AI 接入商配置失败",
          description: extractErrorMessage(err),
          variant: "error",
        });
        setBusyStep1(false);
        return;
      } finally {
        setBusyStep1(false);
      }
    }
    setStep(2);
  };

  const handleTestEs = async () => {
    setTestingEs(true);
    setEsStatus(null);
    try {
      const res = await api.testEasyScholarKey(
        esKey.trim().length > 0 ? esKey.trim() : undefined,
      );
      setEsStatus({
        ok: true,
        message: `${res.message}${res.rankSummary ? ` · ${res.rankSummary}` : ""}`,
      });
    } catch (err) {
      setEsStatus({ ok: false, message: extractErrorMessage(err) });
    } finally {
      setTestingEs(false);
    }
  };

  const handleStep2Next = async () => {
    try {
      await updateSettings({
        pubmedEmail,
        ncbiApiKey: ncbiKey.trim().length > 0 ? ncbiKey.trim() : undefined,
        easyscholarKey: esKey.trim().length > 0 ? esKey.trim() : undefined,
      });
      setNcbiKey("");
      setEsKey("");
      setStep(3);
    } catch (err) {
      pushToast({
        title: "保存数据源配置失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleComplete = async () => {
    try {
      await updateSettings({ onboardingCompleted: true });
      setOnboardingOpen(false);
      pushToast({
        title: "初始化配置完成，欢迎使用 ScholarMind",
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "完成引导失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleSkip = async () => {
    try {
      await updateSettings({ onboardingCompleted: true });
    } catch {
      // ignore error on skip
    }
    setOnboardingOpen(false);
  };

  const availableModelChoices = Array.from(
    new Set(
      [
        ...fetchedModels.map((m) => m.id),
        ...(activeProvider ? getAllProviderModels(activeProvider) : []),
        currentPreset?.defaultModelHint ?? "",
        manualModel.trim(),
      ].filter(Boolean),
    ),
  );

  const handleDialogOpenChange = (open: boolean) => {
    if (!open) {
      // M10: Persist onboardingCompleted=true when dismissing via Esc or overlay click
      void handleSkip();
    } else {
      setOnboardingOpen(true);
    }
  };

  return (
    <Dialog open={onboardingOpen} onOpenChange={handleDialogOpenChange}>
      <DialogContent className="max-w-2xl p-6" hideClose>
        <DialogHeader>
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-2.5">
              <BrandMark className="h-8 w-8" />
              <div>
                <DialogTitle>欢迎使用 ScholarMind 桌面工作台</DialogTitle>
                <DialogDescription>
                  三步完成 BYOK AI 接入商与科研数据源配置，所有密钥仅存本机安全存储
                </DialogDescription>
              </div>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void handleSkip()}
            >
              跳过向导
            </Button>
          </div>
        </DialogHeader>

        {/* Stepper Indicator */}
        <div className="grid grid-cols-3 gap-2 pt-1">
          {[
            { num: 1 as const, label: "1. AI 接入商与双槽位" },
            { num: 2 as const, label: "2. PubMed & EasyScholar" },
            { num: 3 as const, label: "3. 核对并进入工作台" },
          ].map((item) => (
            <div
              key={item.num}
              className={cn(
                "flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs font-medium",
                step === item.num
                  ? "border-[var(--accent-primary)] bg-[var(--accent-soft)] text-[var(--accent-soft-text)]"
                  : step > item.num
                    ? "border-[var(--status-success)]/30 bg-[var(--status-success-bg)] text-[var(--status-success)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-muted)]",
              )}
            >
              {step > item.num ? (
                <Check className="h-3.5 w-3.5 shrink-0" />
              ) : null}
              <span className="truncate">{item.label}</span>
            </div>
          ))}
        </div>

        {/* Step 1: Provider & Dual Model Slots */}
        {step === 1 && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {presets.slice(0, 6).map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => handleSelectPreset(preset.id)}
                  className={cn(
                    "rounded-lg border px-3 py-2 text-left transition-colors cursor-pointer",
                    selectedPresetId === preset.id
                      ? "border-[var(--accent-primary)] bg-[var(--accent-soft)]/70"
                      : "border-[var(--border-default)] hover:bg-[var(--bg-hover)]/60",
                  )}
                >
                  <div className="truncate text-xs font-semibold">
                    {preset.name}
                  </div>
                  <div className="font-mono-code mt-0.5 truncate text-[10px] text-[var(--text-muted)]">
                    {preset.defaultModelHint || preset.id}
                  </div>
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="wiz-base-url">接口 Base URL</Label>
                <Input
                  id="wiz-base-url"
                  className="font-mono-code"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label htmlFor="wiz-api-key">API Key</Label>
                  {currentPreset?.docsUrl && (
                    <button
                      type="button"
                      onClick={() =>
                        void api.openExternalUrl(currentPreset.docsUrl)
                      }
                      className="inline-flex items-center gap-0.5 text-[11px] text-[var(--accent-primary)] hover:underline cursor-pointer"
                    >
                      获取 Key
                      <ExternalLink className="h-2.5 w-2.5" />
                    </button>
                  )}
                </div>
                <Input
                  id="wiz-api-key"
                  type="password"
                  className="font-mono-code"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={
                    activeProvider?.hasApiKey
                      ? "••••••••（已安全保存）"
                      : currentPreset?.requiresApiKey
                        ? "粘贴 API Key"
                        : "本地模型可留空"
                  }
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={busyStep1}
                onClick={() => void handleFetchModels()}
              >
                {busyStep1 ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                自动拉取模型列表
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busyStep1}
                onClick={() => void handlePing()}
              >
                <Zap className="h-3.5 w-3.5" />
                一键 Ping 测通
              </Button>
              <Input
                className="font-mono-code h-7 max-w-[230px] text-xs"
                value={manualModel}
                onChange={(e) => {
                  setManualModel(e.target.value);
                  if (e.target.value.trim()) {
                    setQueryModel(e.target.value.trim());
                    setBatchModel(e.target.value.trim());
                  }
                }}
                placeholder="或手动填写模型 ID"
              />
            </div>

            {pingStatus && (
              <div
                className={cn(
                  "rounded-md border px-3 py-2 text-xs",
                  pingStatus.ok
                    ? "border-[var(--status-success)]/30 bg-[var(--status-success-bg)] text-[var(--status-success)]"
                    : "border-[var(--status-danger)]/30 bg-[var(--status-danger-bg)] text-[var(--status-danger)]",
                )}
              >
                {pingStatus.message}
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>检索式生成模型（槽位 1）</Label>
                <Select value={queryModel} onValueChange={setQueryModel}>
                  <SelectTrigger className="font-mono-code">
                    <SelectValue placeholder="选择或手填模型" />
                  </SelectTrigger>
                  <SelectContent>
                    {availableModelChoices.map((id) => (
                      <SelectItem key={id} value={id}>
                        {id}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>批量分析模型（槽位 2）</Label>
                <Select value={batchModel} onValueChange={setBatchModel}>
                  <SelectTrigger className="font-mono-code">
                    <SelectValue placeholder="选择或手填模型" />
                  </SelectTrigger>
                  <SelectContent>
                    {availableModelChoices.map((id) => (
                      <SelectItem key={id} value={id}>
                        {id}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                disabled={busyStep1}
                onClick={() => void handleStep1Next()}
              >
                下一步
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        )}

        {/* Step 2: PubMed & EasyScholar */}
        {step === 2 && (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="wiz-pubmed-email">
                PubMed 联系邮箱（推荐，遵守 NCBI E-utilities 礼仪规范）
              </Label>
              <Input
                id="wiz-pubmed-email"
                type="email"
                value={pubmedEmail}
                onChange={(e) => setPubmedEmail(e.target.value)}
                placeholder="researcher@university.edu"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="wiz-ncbi-key">NCBI API Key（可选，提速至 10 req/s）</Label>
                <button
                  type="button"
                  onClick={() =>
                    void api.openExternalUrl(
                      "https://account.ncbi.nlm.nih.gov/settings/",
                    )
                  }
                  className="inline-flex items-center gap-0.5 text-[11px] text-[var(--accent-primary)] hover:underline cursor-pointer"
                >
                  前往 NCBI 申请
                  <ExternalLink className="h-2.5 w-2.5" />
                </button>
              </div>
              <Input
                id="wiz-ncbi-key"
                type="password"
                className="font-mono-code"
                value={ncbiKey}
                onChange={(e) => setNcbiKey(e.target.value)}
                placeholder={
                  settings.hasNcbiApiKey
                    ? "••••••••（已安全保存）"
                    : "可留空，稍后随时补充"
                }
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="wiz-es-key">
                  EasyScholar Secret Key（可选，用于 41 项期刊分区与影响因子）
                </Label>
                <button
                  type="button"
                  onClick={() =>
                    void api.openExternalUrl(
                      "https://www.easyscholar.cc/console/user/open",
                    )
                  }
                  className="inline-flex items-center gap-0.5 text-[11px] text-[var(--accent-primary)] hover:underline cursor-pointer"
                >
                  EasyScholar 官网
                  <ExternalLink className="h-2.5 w-2.5" />
                </button>
              </div>
              <div className="flex gap-2">
                <Input
                  id="wiz-es-key"
                  type="password"
                  className="font-mono-code flex-1"
                  value={esKey}
                  onChange={(e) => setEsKey(e.target.value)}
                  placeholder={
                    settings.hasEasyscholarKey
                      ? "••••••••（已安全保存）"
                      : "可留空，不影响 AI 文献分析"
                  }
                />
                <Button
                  type="button"
                  variant="outline"
                  disabled={testingEs}
                  onClick={() => void handleTestEs()}
                >
                  {testingEs ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <FlaskConical className="h-3.5 w-3.5" />
                  )}
                  验证
                </Button>
              </div>
              {esStatus && (
                <p
                  className={cn(
                    "text-xs",
                    esStatus.ok
                      ? "text-[var(--status-success)]"
                      : "text-[var(--status-danger)]",
                  )}
                >
                  {esStatus.message}
                </p>
              )}
            </div>

            <div className="flex justify-between pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setStep(1)}
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                上一步
              </Button>
              <Button type="button" onClick={() => void handleStep2Next()}>
                下一步
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        )}

        {/* Step 3: Summary */}
        {step === 3 && (
          <div className="space-y-4">
            <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)]/60 p-4 space-y-2.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-[var(--text-muted)]">密钥安全存储</span>
                <Badge variant="success">
                  <ShieldCheck className="h-3 w-3" />
                  {secretBackend?.activeBackend === "os_keychain"
                    ? "系统原生钥匙串"
                    : "加密本地保险箱"}
                </Badge>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--text-muted)]">已配置接入商</span>
                <span className="font-medium">{providers.length} 个</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--text-muted)]">检索式生成模型</span>
                <span className="font-mono-code font-medium">
                  {settings.queryGenerationSlot?.modelId ?? "暂未选定"}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--text-muted)]">批量文献分析模型</span>
                <span className="font-mono-code font-medium">
                  {settings.batchAnalysisSlot?.modelId ?? "暂未选定"}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--text-muted)]">PubMed 联系邮箱</span>
                <span>{settings.pubmedEmail || "未填写（稍后可补充）"}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--text-muted)]">EasyScholar 指标 Key</span>
                <Badge
                  variant={settings.hasEasyscholarKey ? "success" : "secondary"}
                >
                  {settings.hasEasyscholarKey ? "已安全存储" : "未配置"}
                </Badge>
              </div>
            </div>

            <div className="flex justify-between pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setStep(2)}
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                上一步
              </Button>
              <Button type="button" onClick={() => void handleComplete()}>
                <CheckCircle2 className="h-4 w-4" />
                进入工作台
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
