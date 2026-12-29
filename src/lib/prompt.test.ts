import { describe, expect, it } from "vitest";

import { buildTemplateSystemPrompt } from "@/lib/prompt";
import type { TemplateDto } from "@/types/ipc";

describe("buildTemplateSystemPrompt", () => {
  it("generates strict JSON instructions including all template fields", () => {
    const template: TemplateDto = {
      id: "tpl-1",
      slug: "clinical-pico",
      name: "临床与医学文献提取（PICO）",
      version: 1,
      isBuiltin: true,
      description: "PICO 临床提取",
      outputLanguage: "zh-CN",
      customInstructions: "保留样本量 n 与 p 值。",
      createdAt: 1,
      updatedAt: 1,
      fields: [
        {
          key: "study_design",
          label: "研究设计类型",
          description: "RCT / 队列研究等",
          dataType: "text",
          required: true,
        },
        {
          key: "primary_outcomes",
          label: "主要结局指标",
          description: "OS / PFS / HR",
          dataType: "text",
          required: true,
        },
      ],
    };

    const prompt = buildTemplateSystemPrompt(template);
    expect(prompt).toContain("临床与医学文献提取（PICO）");
    expect(prompt).toContain('"study_design"');
    expect(prompt).toContain('"primary_outcomes"');
    expect(prompt).toContain("保留样本量 n 与 p 值。");
    expect(prompt).toContain("严禁臆造");
  });
});
