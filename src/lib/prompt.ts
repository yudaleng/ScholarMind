import type { TemplateDto } from "@/types/ipc";

export function buildTemplateSystemPrompt(template: TemplateDto): string {
  const languageLabel =
    template.outputLanguage === "en-US" ? "English" : "简体中文";

  const schemaLines = template.fields.map((field) => {
    const reqTag = field.required ? "必填" : "可选";
    return `  "${field.key}": "<${field.label}（${field.dataType}，${reqTag}）：${field.description}>"`;
  });

  const sections = [
    `你是一位严谨的科研文献结构化提取助手。请严格依据用户提供的文献标题、题录信息与摘要，按照「${template.name}（v${template.version}）」模板输出合法的 JSON 对象。`,
    "",
    "核心要求：",
    `1. 输出语言：全部字段值使用 ${languageLabel} 表述（保留原始专业术语缩写、指标符号与数值）。`,
    "2. 严禁臆造：只能基于提供的文献信息提取；若摘要缺失或未提及某字段，请将该字段设为 null，不得凭空猜测。",
    "3. 严格 JSON：仅输出单个合法 JSON 对象，不要附加 Markdown 代码块包裹或多余解释文字。",
  ];

  if (template.customInstructions && template.customInstructions.trim()) {
    sections.push(`4. 模板补充指令：${template.customInstructions.trim()}`);
  }

  sections.push("", "目标 JSON 结构：", "{", schemaLines.join(",\n"), "}");

  return sections.join("\n");
}
