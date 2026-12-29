import { describe, expect, it } from "vitest";

import { moveFieldItem, validateTemplateDraft } from "@/lib/templateValidation";
import type { TemplateField } from "@/types/ipc";

const fields: TemplateField[] = [
  {
    key: "background",
    label: "研究背景",
    description: "背景描述",
    dataType: "text",
    required: true,
  },
  {
    key: "methods",
    label: "研究方法",
    description: "方法描述",
    dataType: "text",
    required: true,
  },
];

describe("templateValidation helpers", () => {
  it("validates valid drafts and catches duplicate or invalid keys", () => {
    expect(validateTemplateDraft("临床提取", fields).valid).toBe(true);

    const dup = validateTemplateDraft("重复键", [
      fields[0]!,
      { ...fields[1]!, key: "Background" },
    ]);
    expect(dup.valid).toBe(false);
    expect(dup.errors.some((e) => e.includes("重复"))).toBe(true);

    const badKey = validateTemplateDraft("非法键", [
      { ...fields[0]!, key: "bad key!" },
    ]);
    expect(badKey.valid).toBe(false);

    // H8: Reserved translation keys must be rejected case-insensitively
    const reservedTitle = validateTemplateDraft("保留键1", [
      { ...fields[0]!, key: "title_zh" },
    ]);
    expect(reservedTitle.valid).toBe(false);
    expect(reservedTitle.errors.some((e) => e.includes("保留键"))).toBe(true);

    const reservedAbstract = validateTemplateDraft("保留键2", [
      { ...fields[0]!, key: "Abstract_Zh" },
    ]);
    expect(reservedAbstract.valid).toBe(false);
    expect(reservedAbstract.errors.some((e) => e.includes("保留键"))).toBe(true);
  });

  it("reorders template fields cleanly within bounds", () => {
    const movedDown = moveFieldItem(fields, 0, 1);
    expect(movedDown.map((f) => f.key)).toEqual(["methods", "background"]);
    expect(moveFieldItem(fields, 0, -1).map((f) => f.key)).toEqual([
      "background",
      "methods",
    ]);
  });
});
