import * as React from "react";
import { Brain, Cpu, SearchCode, Sparkles } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { extractErrorMessage, getAllProviderModels } from "@/lib/utils";
import { useAppStore } from "@/stores/useAppStore";
import type { ModelSlot, ProviderDto } from "@/types/ipc";

const UNSET_VALUE = "__unset__";

export function ModelSlotsTab() {
  const { providers, settings, updateSettings } = useAppStore();
  const { pushToast } = useToast();

  const [querySlot, setQuerySlot] = React.useState<ModelSlot | null>(
    settings.queryGenerationSlot,
  );
  const [batchSlot, setBatchSlot] = React.useState<ModelSlot | null>(
    settings.batchAnalysisSlot,
  );
  const [disableThinking, setDisableThinking] = React.useState(
    settings.disableThinkingForReasoningModels,
  );
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    setQuerySlot(settings.queryGenerationSlot);
    setBatchSlot(settings.batchAnalysisSlot);
    setDisableThinking(settings.disableThinkingForReasoningModels);
  }, [settings]);

  const activeProviders = providers.filter(
    (p) => p.isEnabled && getAllProviderModels(p).length > 0,
  );

  const handleSave = async () => {
    setSaving(true);
    try {
      await updateSettings({
        queryGenerationSlot: querySlot,
        batchAnalysisSlot: batchSlot,
        disableThinkingForReasoningModels: disableThinking,
      });
      pushToast({
        title: "双模型槽位配置已保存",
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "保存失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      {activeProviders.length === 0 && (
        <Card className="border-[var(--status-warning)]/40 bg-[var(--status-warning-bg)]">
          <CardContent className="flex items-center justify-between gap-4 py-3.5">
            <p className="text-xs text-[var(--status-warning)]">
              尚未添加带有可用模型的已启用 AI 接入商。请在下方「已配置接入商」中添加或启用接入商并勾选至少一个模型。
            </p>
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <SlotCard
          title="检索式生成模型"
          description="将自然语言研究问题转换为规范的 PubMed 布尔检索式，建议使用高指令遵循度、低延迟模型。"
          icon={<SearchCode className="h-4 w-4 text-[var(--accent-primary)]" />}
          providers={providers.filter(
            (p) =>
              (p.isEnabled && getAllProviderModels(p).length > 0) ||
              p.id === querySlot?.providerId,
          )}
          slot={querySlot}
          onChange={setQuerySlot}
        />

        <SlotCard
          title="批量文献分析模型"
          description="对大批量文献标题与摘要执行结构化 JSON 提取，支持跨供应商独立选配高性价比或免费模型。"
          icon={<Cpu className="h-4 w-4 text-[var(--accent-primary)]" />}
          providers={providers.filter(
            (p) =>
              (p.isEnabled && getAllProviderModels(p).length > 0) ||
              p.id === batchSlot?.providerId,
          )}
          slot={batchSlot}
          onChange={setBatchSlot}
        />
      </div>

      <Card>
        <CardHeader className="flex-row items-center justify-between space-y-0">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 rounded-md bg-[var(--accent-soft)] p-2 text-[var(--accent-soft-text)]">
              <Brain className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <CardTitle>Thinking 推理模型结构化保护</CardTitle>
                <Badge variant="default">
                  <Sparkles className="h-2.5 w-2.5" />
                  推荐开启
                </Badge>
              </div>
              <CardDescription className="mt-1">
                针对硅基流动 / 阿里云百炼上的 Qwen3 / Qwen3.5、DeepSeek-V3.1 / V3.2、GLM-4.5~5 等思考模型自动注入{" "}
                <span className="font-mono-code">enable_thinking: false</span>，防止冗长思考链破坏 JSON 格式；DeepSeek 官方 / OpenAI / OpenRouter 等接口会自动跳过该私有字段。
              </CardDescription>
            </div>
          </div>
          <Switch
            checked={disableThinking}
            onCheckedChange={setDisableThinking}
          />
        </CardHeader>
      </Card>

      <div className="flex justify-end">
        <Button onClick={() => void handleSave()} disabled={saving}>
          {saving ? "保存中…" : "保存双槽位设置"}
        </Button>
      </div>
    </div>
  );
}

function SlotCard({
  title,
  description,
  icon,
  providers,
  slot,
  onChange,
}: {
  title: string;
  description: string;
  icon: React.ReactNode;
  providers: ProviderDto[];
  slot: ModelSlot | null;
  onChange: (slot: ModelSlot | null) => void;
}) {
  const selectedProvider = providers.find((p) => p.id === slot?.providerId);
  const models = selectedProvider ? getAllProviderModels(selectedProvider) : [];

  const handleProviderChange = (val: string) => {
    if (val === UNSET_VALUE) {
      onChange(null);
      return;
    }
    const target = providers.find((p) => p.id === val);
    if (!target) return;
    const firstModel = getAllProviderModels(target)[0] ?? "";
    onChange(firstModel ? { providerId: target.id, modelId: firstModel } : null);
  };

  const handleModelChange = (modelId: string) => {
    if (!selectedProvider) return;
    onChange({ providerId: selectedProvider.id, modelId });
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          {icon}
          <CardTitle>{title}</CardTitle>
        </div>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="space-y-1.5">
          <Label>接入商</Label>
          <Select
            value={slot?.providerId ?? UNSET_VALUE}
            onValueChange={handleProviderChange}
          >
            <SelectTrigger>
              <SelectValue placeholder="选择接入商" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={UNSET_VALUE}>未指定</SelectItem>
              {providers.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.name}
                  {!p.isEnabled ? "（已停用）" : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {selectedProvider && !selectedProvider.isEnabled && (
            <p className="text-[11px] text-[var(--status-warning)]">
              当前绑定的接入商已停用，请更换接入商或在下方重新启用后保存。
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <Label>目标模型</Label>
          <Select
            value={slot?.modelId ?? ""}
            onValueChange={handleModelChange}
            disabled={!selectedProvider || models.length === 0}
          >
            <SelectTrigger className="font-mono-code">
              <SelectValue placeholder="先选择接入商" />
            </SelectTrigger>
            <SelectContent>
              {models.map((modelId) => (
                <SelectItem key={modelId} value={modelId}>
                  {modelId}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </CardContent>
    </Card>
  );
}
