# ScholarMind 桌面端 v1.0 完整设计蓝图与迭代路线

> 状态：4 轮 `/grill-me` 需求访谈 + 2 份全量只读代码盘点完成，待负责人终审确认  
> 适用范围：ScholarMind 全平台桌面端（Clean-Room 独立新工程）  
> 基准日期：2026-12-29

---

## 一、产品定位、核心目标与边界（v1.0 Scope & Non-Goals）

### 1.1 产品定位
面向个人与课题组高频自用的**本地优先（Local-first）全平台科研文献检索、多源导入、批量 AI 结构化提取、期刊指标评估与初筛导出桌面工作台**，全面平替并超越旧版 Web（Spring Boot + Vue 3）与旧版桌面原型（`desktop/`）。

### 1.2 核心原则（来自 4 轮对齐共识）
1. **三端桌面打透**：面向 macOS + Windows 10/11 + Linux 三端桌面，底层保留全平台与同步扩展能力；先在本机开发验证完，暂不折腾平台 CI。
2. **本地优先 + 同步友好**：安装即用、离线可读、数据归属本地 SQLite；首版不内置实时同步引擎，但数据结构严格做到同步友好（UUIDv7 主键 + 时间戳 + 软删除 + 密钥与数据分离），并提供整库/单项目导入导出。
3. **BYOK 多接入商自主选模**：用户自由选择接入商（如硅基流动、DeepSeek、OpenAI、OpenRouter、Ollama、自定义 OpenAI 兼容端点）填写自己的 Key；优先调用 `/models` 拉取模型勾选（无接口时兜底手填）；**检索式生成**与**批量文献分析**分为两个独立模型槽位，由用户自主选定。
4. **独立干净新建**：在全新独立目录从零搭建新版桌面端并初始化独立 Git 仓库，原有 `desktop/`、`backend/`、`frontend/` 100% 原封不动作为只读参考，不迁移旧库历史数据。

### 1.3 v1.0 明确不做（防范围蔓延）
- 不做服务端部署、账号登录、多人实时协同、商业化计费；
- 不做实时云同步引擎（WebDAV / S3 / 自建同步留到 v1.1+）；
- 不做本地 PDF 全文阅读/解析、PMC 全文抓取、RAG 向量知识库；
- 不做付费 Apple/Windows 代码签名公证（提供安装指引 + 应用内版本检测提醒）；
- 不在本轮配置 GitHub Actions / 平台 CI（本机开发与实测通过后再接入）。

---

## 二、总体技术架构（Clean-Room 工程设计）

| 架构层 | 选型与规范 | 解决的旧原型核心痛点 |
| :--- | :--- | :--- |
| **桌面外壳 & 后端引擎** | **Tauri 2.x** + **Rust**（Tokio 异步运行时，**所有 IPC 命令一律 `async fn`**） | 根治旧原型同步 Command 在主线程持 SQLite 锁与阻塞钥匙串弹窗的问题 |
| **前端框架 & UI** | **React 19 + TypeScript (strict) + Vite + Tailwind CSS v4 + shadcn/ui (Radix) + `@tanstack/react-table` + Zustand** | 替代 1,026 行单文件原生 DOM 拼接，高效承载多项目、大表格过滤、模板编辑器与实时进度看板 |
| **本地数据库** | **SQLite**（`rusqlite` bundled，WAL 模式 + `foreign_keys = ON` + `busy_timeout = 5000`）+ **版本化迁移引擎**（`PRAGMA user_version`） | 解决旧原型无版本迁移、批量入库逐篇 fsync 性能债 |
| **密钥安全存储** | **系统原生钥匙串优先 + 加密本地保险箱兜底**（`keyring` 启用 `apple-native` / `windows-native` / `sync-secret-service`；异常或无钥匙串环境降级为 Argon2id + AES-256-GCM 加密文件，**绝不明文落盘**） | 根治旧原型 `keyring` 漏配 feature 实际走内存 Mock 重启即全丢的 P0 致命缺陷；同时支持删除/清空已存密钥 |
| **安全与诊断** | **严格 CSP**（禁用 `csp: null`）+ `tauri-plugin-log` 滚动落盘日志 + 设置页一键打开日志目录/导出诊断包 | 修复旧原型零 CSP 防护与无日志排障盲区 |
| **外观与桌面集成** | 简体中文优先（接入 `react-i18next` 预留多语言）+ 浅色/深色/跟随系统 + 现代学术工作台风格 + 首次配置向导 + 定制 ScholarMind 品牌图标 + 窗口状态记忆 + 单实例聚焦 + 核心快捷键 | 补齐完整桌面软件体验与品牌辨识度 |

---

## 三、同步友好型 SQLite 数据模型（支持跨项目去重复用）

全表遵循同步友好规范：主键统一使用 **UUIDv7**（时间有序、全局唯一），带 `created_at` / `updated_at`（UTC ms）与软删除 `deleted_at`；**绝不在数据库中存储任何 API Key / NCBI Key / EasyScholar Key**。

### 核心数据表设计

1. **`papers`（全局文献主表 — 底层去重复用核心）**
   - 关键字段：`id`, `canonical_pmid`（局部唯一索引）, `canonical_doi`（小写去前缀，局部唯一索引）, `title_norm`, `title`, `authors_json`, `journal_full`（优先存期刊全称以提升 EasyScholar 命中率）, `journal_abbr`, `publication_year`, `doi`, `pmid`, `keywords_json`, `abstract_text`, `extra_fields_json`（WoS 19 项扩展字段 / MEDLINE 标签）, `raw_records_json`。
   - **三层去重 + 字段择优合并引擎（继承并修复旧版）**：
     - L1：精确 PMID 或归一化 DOI 匹配；
     - L2：精确归一化标题匹配；
     - L3：Token Jaccard 模糊匹配（`≥ 0.92`；或 `≥ 0.85` 且同年/同作者；或 `≥ 0.78` 且同年+同作者+同期刊）；
     - 合并策略：同篇文献跨文件/跨项目入库时，逐字段保留非空且信息更完整的版本（自动补全缺失摘要、DOI 或期刊全称）。

2. **`projects`（项目 / 任务表）**
   - 关键字段：`id`, `name`, `description`, `source_mode`（`pubmed_online` / `local_import` / `mixed`）, `query_question`, `ai_generated_query`, `executed_query`, `pubmed_hit_count`, `download_limit`（**默认 20**，可修改）, `template_id`, `template_version`, `selected_metrics_json`, `status`（`idle` / `downloading` / `running` / `paused` / `completed` / `failed`）, `pause_reason`, `total_prompt_tokens`, `total_completion_tokens`, `estimated_cost_usd`。
   - 支持左侧多项目列表、搜索、重命名、克隆配置、删除与随时切换，彻底解决旧原型「二次检索覆盖旧库视野」的问题。

3. **`project_papers`（项目-文献关联 & 初筛复核表）**
   - 唯一约束：`UNIQUE(project_id, paper_id)`。
   - 关键字段：`source_type`, `source_file`, `screening_status`（`unreviewed` / `include` / `exclude` / `maybe`）, `screening_note`（人工备注）, `active_analysis_id`, `reused_from_cache`（布尔，标注该条目是否命中跨项目同模板缓存）。
   - **跨项目缓存复用语义**：
     - 新项目纳入已在库文献时，默认自动关联已有 `papers` 元数据、`journal_metrics_cache` 期刊指标，以及**同 `(paper_id, template_id, template_version)` 且状态为 `succeeded` 的最新分析结果**，界面醒目标注「已复用缓存 · 零耗费」；
     - 支持在当前项目内对单篇或批量文献点击**「强制重跑」**，或对分析字段进行**「人工修订」**——产生的结果绑定当前项目的 `active_analysis_id`，**不污染其他历史项目快照**。

4. **`templates`（内置 + 自定义多字段 JSON 模板表）**
   - 唯一约束：`UNIQUE(slug, version)`。
   - 字段：`id`, `slug`, `name`, `version`, `is_builtin`, `description`, `output_language`（默认中文）, `fields_json`（`[{ key, label, description, dataType, required }]`）, `custom_instructions`。
   - **开箱内置 3 套科研默认模板**：
     1. **通用科研摘要精读**：研究背景与问题、核心方法、主要结果与数据、核心结论、研究局限、启发与备注；
     2. **临床与医学文献提取（PICO）**：研究设计类型、研究对象与样本量、干预/暴露措施、对照组、主要结局指标、核心结论；
     3. **综述文献快速初筛**：核心主题概述、主要创新点、初步纳入建议（纳入/排除/待定）、判断理由。
   - **自定义模板编辑器**：支持可视增删改/拖拽排序字段、设置输出语言、实时预览完整 System Prompt、复制派生系统模板、导入导出模板 `.json` 供课题组分享。

5. **`analysis_results`（AI 分析记录与版本表）**
   - 字段：`id`, `paper_id`, `project_id`（首次生成所属项目）, `template_id`, `template_version`, `provider_id`, `model_id`, `status`（`pending` / `running` / `succeeded` / `failed` / `unknown_billed`）, `attempts`, `raw_response`, `structured_json`, `edited_json`（人工修订层，保留原始 AI 输出可一键还原）, `prompt_tokens`, `completion_tokens`, `estimated_cost`, `error_code`, `error_message`, `next_retry_at`。

6. **`journal_metrics_cache`（EasyScholar 41 项指标本地缓存表）**
   - 主键：`journal_norm`（归一化期刊名，附存原始查询名与 ISSN）；
   - 存储 `official_rank_json`、`custom_rank_json` 及全部 **41 项标准化指标**（含 13 国际 + 7 中国 + 北大/南大核心 + **完整修复旧版漏转的西电 `xdu` 等 19 所高校认定**）；
   - 有效期默认 **1 年**（支持手动刷新；接口失败或未配 Key 时若有历史缓存则降级复用，绝不阻断或重做 AI 分析）。

7. **`providers` & `app_settings`（BYOK 供应商与双槽位配置表）**
   - 存储多供应商元数据（预设标识、名称、Base URL、是否支持 `/models`、自动拉取与手动添加的模型清单、可选参考单价）、**双任务模型槽位**（`query_generation_model` 与 `batch_analysis_model`，各自独立指定 `provider_id + model_id`）、PubMed 联系邮箱/工具名、EasyScholar 默认勾选指标组合、上次记忆配置与主题/语言偏好。

---

## 四、核心业务模块详细规格

### 4.1 多源文献获取与导入（PubMed 在线 + 6 种本地格式）
- **PubMed 在线检索**：
  - 支持「自然语言 → 检索式生成模型产出检索式 → 用户自由编辑」与「手写检索式」双模式；
  - `esearch`（`usehistory=y`，长查询自动走 POST 避免 HTTP 414）先展示精确命中数；
  - 下载条数**默认填 20**（上限可由用户自行修改）；
  - 分片拉取 `efetch` XML，遵守 NCBI 限速（无 Key 3 req/s，有 Key 10 req/s），每批分片使用**单 SQLite 事务批量写入**，实时推送进度并支持随时取消；同步提取 `JT`（期刊全称）与 `TA`（缩写）。
- **本地多格式批量导入**（拖拽/选择多文件、自动识别来源并允许手工切换）：
  1. **Web of Science**（`.xls`, `.xlsx`）：完整 26 列映射 + 19 项扩展字段，容忍大小写与空白差异；
  2. **PubMed 本地文件**（`.txt`, `.nbib`）：自动识别 MEDLINE/NBIB 与网页可读双格式，统一处理 UTF-8 BOM 与 Windows CRLF；MEDLINE 优先取 `JT` 作为期刊全称（备存 `TA`），优化可读格式提取期刊名与年份；
  3. **ScienceDirect**（`.txt`）：彻底修复旧版 Windows `\r\n\r\n` 切分失败及缺少 `Keywords`/`Volume` 静默丢弃的问题；
  4. **RIS**（`.ris`）：标准标签解析（标题、作者、期刊、年份、DOI、PMID、摘要、关键词）；
  5. **BibTeX**（`.bib`）：支持常见文献条目解析与基础 LaTeX 花括号/转义清理。
- **导入后数据质量体检面板**：展示总导入数、去重合并数、跨项目复用命中数，以及 **标题 / 作者 / 期刊 / DOI / 摘要** 五项完整度进度条，支持入批前预览检查。

### 4.2 BYOK 多接入商与科研 AI 调用护城河
- **内置主流预设**：硅基流动（SiliconFlow，保留免费模型标注与置顶排序）、DeepSeek、OpenAI、OpenRouter、阿里云百炼、智谱、Moonshot、Ollama（本地免 Key）、自定义 OpenAI 兼容接入商；
- **模型选择体验**：支持优先调用 `/models`（适配硅基流动 `type=text&sub_type=chat` 过滤视觉/向量模型）拉取供搜索勾选，并支持单模型一键 `ping` 测通；平台不支持 `/models` 或接口失败时，支持**手动输入模型 ID**；
- **关键隐性护城河（继承旧版并强化）**：
  - **Thinking 模型保护**：对 Qwen3/3.5、DeepSeek-V3.1/V3.2、GLM-4.5~5 等推理模型默认自动传 `enable_thinking: false`（可在模型高级选项按需关闭/开启），避免思考链耗尽 `max_tokens` 或破坏 JSON 结构；
  - **无摘要智能兜底**：缺失摘要时不直接标失败，基于完整题录提取并严禁臆造（无法判断必须填 `null`）；
  - **三级 JSON 宽容解析**：整段 JSON 解析 → 截取首个 `{...}` 解析 → 兜底存 `raw_response` 并提示，绝不丢失已付费响应。

### 4.3 批量并发调度、EasyScholar 与可靠性状态机
- **开跑前防呆确认弹窗**：展示总篇数、跨项目缓存命中免跑篇数、本次待调模型篇数、预估 Token/费用区间、所选分析模型与模板、是否开启 EasyScholar 指标，确认后再启动。
- **两阶段解耦流水线（Rust 后台 + Tauri Event 实时推送）**：
  - **阶段一（可选）EasyScholar 期刊指标**：按期刊全称去重查询（严格 500ms 间隔 ≤2 req/s），未配 Key 自动跳过；支持全部 41 项指标按「国际 / 中国 / 核心库 / 19 所高校」分类勾选 + 一键「推荐配置 / 全选 / 清空」；失败不影响 AI 分析。
  - **阶段二 批量并发 AI 分析**：
    - 并发数可调（默认 `2`，支持 `1–10`），单次超时 `90s`（可调）；
    - HTTP `429` / `5xx`：**指数退避 + 随机抖动**，严格遵从 `Retry-After`，最多重试 3 次；
    - HTTP `401` / Key 无效 / 余额不足（如 `30001`、`insufficient_balance`）：**立即熔断并暂停整个队列**；
    - 写结果与更新成功状态在**同一 SQLite 事务**提交，已成功篇永不重跑；请求发出后超时/强杀记为 **`unknown_billed`（结果未知 · 可能已计费）**，由用户手动决定是否重试；
  - **关窗 / 合盖休眠保护与断点续跑**：
    - 拦截关窗提示安全暂停；监听 OS 休眠/锁屏事件自动暂停队列；
    - **重启安全底线**：应用从休眠唤醒或重开后，所有未完成任务一律恢复为 **`paused`（已暂停）**，绝不自动偷跑扣费，用户点击「一键继续」仅续跑未完成篇目。
- **实时看板与失败治理**：两阶段独立进度条、当前处理篇目、实时 Token 与费用累计、最近 200 条滚动日志、Top 失败原因聚合 + **一键重跑所有失败篇**。

### 4.4 文献审阅、初筛、多格式导出与整库备份
- **三栏学术工作台**：
  - 左侧：可折叠导航（项目工作区 / 检索与导入 / 模板中心 / 供应商与设置）+ 历史项目快速切换；
  - 中间：基于 `@tanstack/react-table` 的虚拟化高性能大表格，支持按关键词、初筛状态（纳入/排除/待定/未筛）、分析状态（成功/缓存复用/失败/结果未知）、EasyScholar 期刊指标区间与年份多维筛选排序；
  - 右侧：抽屉式详情审阅面板——展示完整题录、可点击 DOI/PubMed 原文外链、摘要、期刊指标标签、结构化分析字段（支持逐项**人工修订**与一键恢复 AI 原值）、**初筛状态快捷按钮 + 人工备注**、单篇强制重跑。
- **多格式按需导出**（支持「整项目 / 当前筛选结果 / 勾选文献」三种范围）：
  1. **Excel（`.xlsx`）**：标题列带蓝色可点击 DOI 超链接、自定义勾选导出列、中文指标列头、`AI分析状态` + `AI原始分析` 兜底列、超 32,767 字符拆入「续表」（采用 $O(N)$ 线性算法，修复旧原型 $O(N^2)$ 性能 Bug）；
  2. **CSV（`.csv`）**：UTF-8 with BOM，Excel 双击打开中文不乱码；
  3. **RIS（`.ris`）与 BibTeX（`.bib`）**：支持一键仅导出「已纳入」文献，无缝衔接 Zotero / EndNote / LaTeX 写作。
- **整库备份与单项目分享包**：一键导出 `.scholarmind.zip`（不含任何密钥），支持导入合并整库或单个课题组分享项目/模板（自动按 UUID/DOI 去重）。

### 4.5 三端打包与版本提醒（本机开发优先）
- 预配 macOS（`.app`/`.dmg`）、Windows（NSIS/MSI + `webviewInstallMode: skip`，包体控制在十余 MB 级）、Linux（AppImage/`.deb`）打包清单与定制品牌图标；
- 内置轻量异步版本检测（比对 Releases 元数据），有新版时应用内提示更新日志与下载链接；
- 本机开发验证全部通过后，再按需补充 GitHub Actions 三端自动构建工作流。

---

## 五、分阶段迭代与验收路线图（M1 – M5）

| 里程碑 | 核心交付内容 | 验收标准 |
| :--- | :--- | :--- |
| **M1：工程底座、安全钥匙串与 BYOK 配置** | 新建独立目录与 Git 仓库；搭起 Tauri 2 + Rust 异步 IPC + React 19/TS/Tailwind/shadcn 骨架；SQLite UUIDv7 版本化迁移；**三端原生钥匙串 + 加密保险箱兜底**；严格 CSP + 日志落盘；主题/i18n/定制图标/首次引导；多接入商管理（预设 + `/models` 拉取 + 手填 + `ping` + 检索/分析双槽位） | 重启应用后 API Key / NCBI Key / EasyScholar Key 100% 持久不丢；支持删除清空；能用硅基流动等接入商拉模型并分别为检索与分析选定不同模型 |
| **M2：多源导入、PubMed 检索与去重项目库** | 多项目管理与切换；PubMed AI/手写检索式 + `esearch` 命中数 + 默认 20 篇分片下载与取消；6 格式本地导入（WoS `.xls/.xlsx`、PubMed `.txt/.nbib`、SD `.txt`、`.ris`、`.bib`）；三层去重智能合并；导入数据质量体检面板 | 6 种格式样本实测解析通过（含 Windows CRLF 与缺字段 SD 样本）；多文件跨项目导入自动去重补全字段；二次新建项目不丢失旧项目 |
| **M3：模板体系、EasyScholar 与批量调度引擎** | 内置 3 套科研模板 + 自定义多字段 JSON 模板编辑器与预览；EasyScholar 41 项全量指标（含西电等 19 所高校）+ 1 年缓存；两阶段并发调度器（并发可调 + 429/5xx 退避 + 401/余额不足熔断 + 跨项目同模板缓存复用 + Thinking 保护 + 无摘要兜底）；合盖/关窗暂停与重启断点续跑；开跑确认、费用估算与一键重跑失败篇 | 自动化测试通过模拟 429/500/401/超时/强杀重启全场景（核对 `attempts`、零重复计费与启动自动暂停）；跨项目复用零耗费标注准确；41 项指标含高校等级完整可查 |
| **M4：文献审阅初筛、多格式导出与整库迁移** | 虚拟化可多维筛选大表格；右侧详情审阅、人工修订、初筛状态（纳入/排除/待定）与备注；Excel（DOI 超链接 + 线性超长续表）/ CSV / RIS / BibTeX 按筛选导出；整库备份与单项目导入导出 | 1,000+ 篇文献筛选滚动流畅；筛选「已纳入」一键导出 `.xlsx`/`.bib`；整库导出包不含密钥，清空库后导入 100% 还原 |
| **M5：跨平台打磨、异常回归与本机发版校验** | 应用内版本检测提醒；三端打包配置核查（含 Win WebView2 `skip`）；Rust 单测 + Mock 集成测试 + 前端核心测试全绿；本机 macOS 实包构建试跑 | 本机实包启动、引导、检索、导入、批跑、合盖恢复、筛查、导出全闭环零阻断 |
