import type { TemplateField } from "@/types/ipc";

export interface TemplateValidationResult {
  valid: boolean;
  errors: string[];
}

export function validateTemplateDraft(
  name: string,
  fields: TemplateField[],
): TemplateValidationResult {
  const errors: string[] = [];

  if (!name.trim()) {
    errors.push("模板名称不能为空");
  }
  if (fields.length === 0) {
    errors.push("至少需要定义 1 个结构化提取字段");
  }

  const seen = new Set<string>();
  fields.forEach((f, idx) => {
    const key = f.key.trim();
    if (!key) {
      errors.push(`第 ${idx + 1} 个字段缺少 JSON Key`);
      return;
    }
    if (!/^[A-Za-z0-9_-]+$/.test(key)) {
      errors.push(`字段 Key「${key}」仅支持英文字母、数字、下划线或短横线`);
    }
    const lower = key.toLowerCase();
    if (lower === "title_zh" || lower === "abstract_zh") {
      errors.push(`字段 Key「${key}」为系统内置翻译保留键，请更换其他名称`);
    }
    if (seen.has(lower)) {
      errors.push(`字段 Key「${key}」存在重复`);
    }
    seen.add(lower);

    if (!f.label.trim()) {
      errors.push(`第 ${idx + 1} 个字段缺少显示标签`);
    }
  });

  return {
    valid: errors.length === 0,
    errors,
  };
}

export function moveFieldItem(
  fields: TemplateField[],
  index: number,
  direction: -1 | 1,
): TemplateField[] {
  const target = index + direction;
  if (target < 0 || target >= fields.length) return fields;
  const copy = [...fields];
  const current = copy[index];
  const swapped = copy[target];
  if (!current || !swapped) return fields;
  copy[index] = swapped;
  copy[target] = current;
  return copy;
}
