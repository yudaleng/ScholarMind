import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

import type { ModelPricing, ProviderDto } from "@/types/ipc";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function getAllProviderModels(provider: ProviderDto): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const id of [...provider.enabledModels, ...provider.manualModels]) {
    const trimmed = id.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(trimmed);
    }
  }
  return merged;
}

export function formatPricing(pricing: ModelPricing | null | undefined): string | null {
  if (!pricing) return null;
  if (pricing.isFree || (pricing.inputPerMillion === 0 && pricing.outputPerMillion === 0)) {
    return "免费";
  }
  const symbol = pricing.currency === "USD" ? "$" : "¥";
  return `${symbol}${pricing.inputPerMillion.toFixed(2)} / ${symbol}${pricing.outputPerMillion.toFixed(2)} (每百万 tokens)`;
}

export function extractErrorMessage(err: unknown): string {
  if (typeof err === "string") return err;
  if (err && typeof err === "object") {
    const obj = err as Record<string, unknown>;
    if (typeof obj.message === "string" && obj.message.trim().length > 0) {
      return obj.message;
    }
    if (typeof obj.error === "string" && obj.error.trim().length > 0) {
      return obj.error;
    }
  }
  return "操作失败，请查看日志获取详情";
}
