# ScholarMind Desktop v1.0.1

**ScholarMind Desktop** 是一款面向科研人员与课题组的**本地优先（Local-first）桌面文献工作台**，专为 **macOS** 与 **Windows** 打造，基于 **Tauri 2 + Rust + React 19 + TypeScript + SQLite** 构建。

它将 **PubMed 在线检索（AI 生成布尔检索式）**、**6 格式本地题录导入**、**三层去重智能合并**、**EasyScholar 41 项期刊指标评估**、**自定义 JSON 模板与中英同步翻译**、**两阶段并发 AI 批量提取**、**全宽自定义列学术表与双栏翻篇精读弹窗**、**多格式导出** 与 **零密钥 `.scholarmind.zip` 项目分享** 收拢在同一套连贯顺手的原生桌面工作流中。

- 官方仓库与下载：<https://github.com/yudaleng/ScholarMind>
- 最新安装包发布页：<https://github.com/yudaleng/ScholarMind/releases>
- 课题组中文使用手册：[docs/USER_GUIDE.md](docs/USER_GUIDE.md)

---

## 核心特性

### 1. 连贯高效的一站式科研工作台（v1.0.1 全新交互）
- **首页工作台 Dashboard**：启动即览全局科研库核心统计（累计去重文献数、已缓存期刊数、复用省下分析次数）、正在运行的 PubMed 下载与待续跑 AI 批跑任务，以及最近活跃项目卡片；未配置 AI 时仅显示一行紧凑提醒条，配齐即自动隐藏。
- **项目内 4 步流程条**：在单个项目内以 **`1. 文献采集 → 2. 分析配置与进度 → 3. 论文表格 → 4. 导出与分享`** 闭环推进，顶栏集成折叠式 `完整度 XX%` 数据体检胶囊，将 **80%+ 垂直视口与 100% 宽度** 留给科研阅读。
- **全宽自定义列学术表 + 居中双栏精读弹窗**：
  - 默认横向直览论文标题、中文译文、期刊与 IF/分区徽章、发表年份与当前模板前 2 项 AI 提取结论；支持 **舒适双行 / 紧凑单行** 密度切换与自由开关任意模板/指标列（自动记忆）。
  - 点击任意文献打开 `88vw × 86vh` 居中左右双栏详情大弹窗：左栏题录、期刊指标与双语摘要对照阅读；右栏按模板字段展示 AI 结论、支持 Copy-on-Write 行内人工修订与一键还原、个人备注自动保存，顶栏支持 `← / →`、`↑ / ↓`、`j / k` 丝滑上下翻篇。
  - **文献初筛模式默认关闭**（按需一键开启），不强迫打标；开启后自动解锁纳入/排除/待定计数条、`1/2/3/0` 快捷键与可选「打标后自动翻下一篇」。
- **侧边栏双模型快切 & 全窗口拖放导入**：随时通过左下角芯片弹出切换检索式模型与批量分析模型，且可在应用任意页面直接拖入文献导出文件或导入/导出 `.scholarmind.zip` 项目包。

### 2. 多源文献采集与三层去重
- **PubMed 在线检索**：AI 将自然语言主题转为标准 PubMed 布尔检索式（完整保留引号短语与字段标签），POST `esearch` 规避长查询 URL 限制，80 篇/批可取消分片下载，全局持久化下载进度条切页不丢失；支持 `WebEnv` 过期自动刷新兜底。
- **6 格式本地文献解析**：Web of Science (`.xls`/`.xlsx`/`.txt`)、PubMed MEDLINE (`.nbib`/`.txt`)、PubMed 可读文本 (`.txt`)、ScienceDirect (`.txt`)、RIS (`.ris`，支持多段 `AB`/`N2` 拼接)、BibTeX (`.bib`)，支持 UTF-8 / UTF-16 LE·BE / GB18030 自动编码识别。
- **三层去重 & 零耗费跨项目缓存复用**：L1 精确 PMID/DOI → L2 归一化标题 → L3 语义 Jaccard 模糊去重与字段择优合并；跨项目复用同模板 AI 原值且严格隔离各项目人工修订。

### 3. 零明文 BYOK 多接入商与工业级批量引擎
- **零明文安全密钥架构**：优先调用系统原生钥匙串（macOS Keychain / Windows Credential Manager），不可用时降级为 `Argon2id + AES-256-GCM` 加密本地保险箱；任何 API Key / NCBI Key / EasyScholar Key **绝不写入 SQLite、日志或 `.scholarmind.zip`**。
- **多供应商双槽位**：内置硅基流动（免费模型置顶与定价参考）、DeepSeek、OpenAI、OpenRouter、阿里云百炼、智谱 AI、Moonshot Kimi、本地 Ollama 与任意 OpenAI 兼容接口；支持 19+ 推理模型 `enable_thinking: false` 保护与同步中英标题/摘要联合翻译。
- **EasyScholar 41 项期刊指标**：覆盖国际标准、中科院/JCR 分区、CCF 与 19 所高校认定（含西电 `xdu` 等），内置期刊全称 → 去括号地区后缀 → 期刊缩写多级回退匹配与 1 年本地缓存。
- **安全并发与防误扣费**：阶段一（期刊指标逐期刊推送进度）与阶段二（AI 并发提取）支持即时取消与安全暂停；`429`/`5xx` 指数退避重试，`401`/`402` 余额不足立即熔断；超时与异常在途标为 `unknown_billed` 防重复计费；重跑失败自动保留既有成功结果与人工修订；按币种分项统计费用（如 `CNY` / `USD` 独立核算）。

### 4. 多格式导出、无密钥迁移与内置 GitHub 更新
- 按「整项目 / 当前筛选 / 当前勾选」导出 **Excel (`.xlsx`)**（含 DOI 蓝色超链接与超长文本线性续表）、**CSV**（UTF-8 BOM + 安全公式中和）、**RIS**、**BibTeX**，自动记住导出格式与自定义列偏好。
- 支持整库及单项目 `.scholarmind.zip` 无密钥备份（SHA-256 校验 + 事务内幂等合并）。
- 内置对接 `yudaleng/ScholarMind` 的轻量版本提醒（优先读取静态 `latest.json` 并自动回退 GitHub Releases API，按平台匹配 macOS `.dmg` 与 Windows `.exe`）。

---

## 安装与下载（macOS & Windows）

前往 [GitHub Releases](https://github.com/yudaleng/ScholarMind/releases) 下载对应平台安装包：

| 平台 | 架构 | 安装包文件 |
| --- | --- | --- |
| **macOS 12.0+** | Apple Silicon (M1–M4) | `ScholarMind_<version>_aarch64.dmg` |
| **macOS 12.0+** | Intel (x64) | `ScholarMind_<version>_x64.dmg` |
| **Windows 10 / 11** | x64 | `ScholarMind_<version>_x64-setup.exe` |

### macOS 首次打开指引

由于开源/课题组内部分发版本采用 ad-hoc 整包签名（未经 Apple 商业公证），首次从网络下载并将 `ScholarMind.app` 拖入「应用程序」后，macOS 可能会提示“已损坏，无法打开”或“无法验证开发者”。请在「终端 (Terminal)」执行以下命令去除下载隔离属性（Quarantine）：

```bash
xattr -cr /Applications/ScholarMind.app
```

执行后双击即可正常启动（如弹出钥匙串授权提示，请点击「始终允许」以安全保管 API Key）。

### Windows 环境说明

- 直接双击 `ScholarMind_<version>_x64-setup.exe` 即可完成当前用户安装，无需管理员权限。
- 安装包配置了 `downloadBootstrapper`，Windows 11 与绝大多数 Windows 10 系统开箱即用；如在精简版/离线 Windows 10 上提示缺少 WebView2，请安装微软官方 **Evergreen Standalone Installer (x64)**：<https://developer.microsoft.com/en-us/microsoft-edge/webview2/>。

---

## 技术栈

| 层级 | 技术选型 |
| --- | --- |
| 桌面宿主与并发后端 | Tauri 2 (`src-tauri/`), Rust 2024 Edition, Tokio |
| 本地持久化 | SQLite (`rusqlite` bundled, WAL + Foreign Keys + 版本迁移, 全表 UUIDv7) |
| 安全密钥存储 | `keyring` v3 (`apple-native` / `windows-native`) + `argon2` & `aes-gcm` 本地保险箱 |
| 文档解析与导出 | `calamine`, `roxmltree`, `rust_xlsxwriter`, `zip`, `sha2` |
| 前端界面 | React 19, TypeScript (`strict`), Vite 6, Tailwind CSS v4, Radix Primitives |
| 状态与虚拟表格 | Zustand, `react-i18next`, `@tanstack/react-table` v9, `@tanstack/react-virtual` |

---

## 本地开发与构建

### 环境要求

- **Node.js** >= 20（推荐 22 LTS）与 `npm`
- **Rust** >= 1.85（含 `cargo` 与 `clippy`）
- **macOS**：Xcode Command Line Tools (`xcode-select --install`)
- **Windows**：Visual Studio Build Tools（Desktop development with C++）+ Microsoft Edge WebView2 Runtime

### 开发与门禁命令

```bash
# 安装依赖
npm install

# 启动 Tauri 桌面热重载开发模式
npm run tauri dev

# 前端全量门禁
npm run typecheck
npm run lint
npm run test
npm run build

# Rust 全量门禁（0 警告）
cd src-tauri
cargo clippy --all-targets -- -D warnings
cargo test
```

### 双端本地打包

```bash
# macOS：构建 .app 并整包 ad-hoc 签名
npm run tauri build -- --bundles app
codesign --force --deep --sign - src-tauri/target/release/bundle/macos/ScholarMind.app
codesign --verify --deep --strict --verbose=4 src-tauri/target/release/bundle/macos/ScholarMind.app

# Windows (PowerShell)：构建 NSIS (.exe) 安装包
npm run tauri build -- --bundles nsis
```

### GitHub Actions 自动发版（`v*` 标签）

仓库内置 [.github/workflows/release.yml](.github/workflows/release.yml) 双端自动发布工作流，推送符合 `vX.Y.Z` 格式的标签（且与 `src-tauri/tauri.conf.json` 版本号一致）或手动触发 `workflow_dispatch` 即可自动完成：

1. 在 `macos-latest` 并行构建 **Apple Silicon (`aarch64`)** 与 **Intel (`x64`)** `.app`、执行 `codesign --force --deep --sign -` 签名与严格校验，并封装 `.dmg`；
2. 在 `windows-latest` 构建 **Windows x64 NSIS (`.exe`)** 安装包；
3. 自动生成 `SHA256SUMS.txt` 与精确匹配应用内更新引擎格式的 `latest.json`，并统一发布至 [GitHub Releases](https://github.com/yudaleng/ScholarMind/releases)。
