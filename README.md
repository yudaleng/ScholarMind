# ScholarMind Desktop v1.0.0

**ScholarMind Desktop** 是一款面向科研人员与课题组的**本地优先（Local-first）跨平台桌面文献工作台**，基于 **Tauri 2 + Rust + React 19 + TypeScript + SQLite** 构建。它将 PubMed 在线检索、6 格式本地题录导入、三层去重智能合并、EasyScholar 41 项期刊指标评估、自定义多字段 JSON 模板、两阶段并发 AI 批量提取、虚拟化高速初筛审阅、多格式按需导出与零密钥整库迁移整合在一个轻量原生桌面应用中。

> 课题组成员上手请直接查阅中文使用手册：[docs/USER_GUIDE.md](docs/USER_GUIDE.md)

---

## 核心特性

- **零明文安全密钥架构（BYOK）**：
  - 优先使用系统原生钥匙串（macOS Keychain / Windows Credential Manager / Linux Secret Service），不可用时自动降级为 `Argon2id + AES-256-GCM` 加密本地保险箱（`secrets.vault.enc`，权限 `0600`）。
  - 任何 AI API Key、NCBI Key、EasyScholar Key **绝不写入 SQLite 数据库、日志或 `.scholarmind.zip` 备份包**。
- **多接入商 & 双模型槽位**：
  - 内置硅基流动（含免费模型置顶与参考定价）、DeepSeek、OpenAI、OpenRouter、阿里云百炼、智谱 AI、Moonshot Kimi、本地 Ollama 与任意 OpenAI 兼容端点。
  - 「检索式生成模型」与「批量文献分析模型」双槽位独立选配，并内置 19+ 推理/Thinking 模型家族保护（默认自动注入 `enable_thinking: false` 避免冗余思考消耗）。
- **多源文献采集与三层去重**：
  - PubMed 在线检索（AI 生成 Boolean 检索式、POST `esearch` 规避长检索式 414、可随时取消的 80 篇/批 `efetch` 分片下载、全局 NCBI 限速器）。
  - 6 格式本地文献解析：Web of Science (`.xls`/`.xlsx`)、PubMed MEDLINE (`.nbib`/`.txt`)、PubMed Readable Text (`.txt`)、ScienceDirect (`.txt`，兼容 Windows CRLF 且不因缺关键词/卷号丢文献)、RIS (`.ris`)、BibTeX (`.bib`)。
  - L1 精确 PMID/DOI → L2 归一化标题 → L3 Token Jaccard 语义模糊去重与字段择优合并，并自动预绑定跨项目同模板分析缓存。
- **自定义 JSON 模板中心 & EasyScholar 41 项期刊指标**：
  - 内置 3 套科研模板（通用精读 / 临床 PICO / 综述初筛），支持可视化编辑、版本冻结（不破坏既有缓存键）与课题组 `.json` 导入导出分享。
  - 完整覆盖 EasyScholar **41 项期刊指标**（国际标准 13 项 + 中国标准 7 项 + 国内核心 2 项 + 19 所高校认定含西电 `xdu` 等），500ms 节流去重查询 + 1 年本地缓存。
- **工业级两阶段并发批量引擎**：
  - 开跑前 Token 与费用防呆估算；阶段一（期刊指标）与阶段二（并发 AI 提取）解耦。
  - `429` + `Retry-After` / `5xx` 指数退避重试（最多 3 次）；`401` / 余额不足（`30001`）立即熔断整队暂停；超时与崩溃在途请求标为 `unknown_billed` 防重复扣费；关窗拦截 + 合盖/休眠看门狗自动安全暂停与一键断点续跑。
- **虚拟化审阅工作台、多格式导出与无密钥迁移**：
  - `@tanstack/react-table` + `@tanstack/react-virtual` 流畅承载 1,000+ 篇文献，支持多维过滤、键盘高速初筛（`j/k`/`↑/↓` + `1/2/3/0`）与逐字段人工修订（Copy-on-Write 跨项目隔离保护）。
  - 按「整项目 / 当前筛选 / 当前勾选」导出 Excel（标题 DOI 蓝色超链接 + $O(N)$ 线性超 32,767 字符「续表」）、CSV（UTF-8 with BOM）、RIS、BibTeX。
  - 整库与单项目 `.scholarmind.zip` 便携无密钥备份与 SHA-256 校验合并导入。
- **轻量应用内更新提醒**：
  - 支持可选配置 GitHub Releases API 或静态 `latest.json`，自动过滤 draft/prerelease、按 OS 与 CPU 架构匹配安装包；未配置时完全离线不报错。

---

## 技术架构

| 层级 | 技术栈 |
| --- | --- |
| 桌面宿主与并发运行时 | Tauri 2 (`src-tauri/`), Rust 2024 Edition, Tokio |
| 本地持久化 | SQLite (`rusqlite` bundled, WAL + Foreign Keys + 版本化迁移, 全表 UUIDv7) |
| 安全密钥存储 | `keyring` v3 (`apple-native` / `windows-native` / `sync-secret-service`) + `argon2` & `aes-gcm` 本地保险箱 |
| 文档与导出处理 | `calamine`, `roxmltree`, `rust_xlsxwriter`, `zip`, `sha2` |
| 前端界面 | React 19, TypeScript (`strict`), Vite 6, Tailwind CSS v4, Radix Primitives |
| 状态与表格虚拟化 | Zustand, `react-i18next`, `@tanstack/react-table` v9, `@tanstack/react-virtual` |

---

## 本机开发与运行

### 环境要求

- **Node.js** >= 20（推荐 22 LTS）与 npm
- **Rust** >= 1.85（含 `cargo` 与 `clippy`）
- 平台桌面编译依赖：
  - **macOS**：Xcode Command Line Tools (`xcode-select --install`)
  - **Windows**：Visual Studio Build Tools（Desktop development with C++）+ Microsoft Edge WebView2 Runtime
  - **Linux (Debian/Ubuntu)**：`libwebkit2gtk-4.1-dev`、`libsecret-1-dev`、`libgtk-3-dev`、`libayatana-appindicator3-dev`、`librsvg2-dev`、`patchelf`

### 常用开发命令

```bash
# 1. 安装前端依赖
npm install

# 2. 启动 Tauri 桌面开发模式（热重载）
npm run tauri dev

# 3. 前端类型检查、代码规范、单元测试与生产构建
npm run typecheck
npm run lint
npm run test
npm run build

# 4. Rust 静态检查（零警告）与后端单元测试
cd src-tauri
cargo clippy --all-targets -- -D warnings
cargo test
```

---

## 三端生产打包指南

所有打包产物均输出在 `src-tauri/target/release/bundle/` 下（已在 `.gitignore` 中忽略，严禁提交到仓库）。

### macOS (Apple Silicon / Intel)

```bash
# 构建 .app 与 .dmg 安装包
npm run tauri build

# 若在无桌面 Finder 交互权限的终端/SSH 环境中 DMG 脚本报错，可单独构建 .app：
npm run tauri build -- --bundles app
```

- 目标产物：`src-tauri/target/release/bundle/macos/ScholarMind.app` 与 `src-tauri/target/release/bundle/dmg/ScholarMind_1.0.0_*.dmg`
- 最低支持系统：`macOS 12.0+`
- 如需为未配置 Apple 商业证书的 `.app` 生成通过 `codesign --verify --deep --strict` 校验的整包 ad-hoc 签名：

```bash
codesign --force --deep --sign - src-tauri/target/release/bundle/macos/ScholarMind.app
codesign --verify --deep --strict --verbose=4 src-tauri/target/release/bundle/macos/ScholarMind.app
```

#### macOS 未签名安装包首次打开指引

由于开源/课题组内部分发版本未购买 Apple Developer 商业公证签名，首次从网络下载并拖入「应用程序」后，macOS 可能会提示“已损坏，无法打开”或“无法验证开发者”。请在「终端 (Terminal)」中执行以下任意一步去除下载隔离属性（Quarantine）：

```bash
xattr -cr /Applications/ScholarMind.app
```

执行完毕后双击即可正常打开；也可在「系统设置 → 隐私与安全性」底部点击「仍要打开」。

### Windows (x64)

```powershell
# 构建 NSIS (.exe) 与 MSI (.msi) 安装包
npm run tauri build
```

- 已在 `src-tauri/tauri.conf.json` 中配置 `"webviewInstallMode": { "type": "downloadBootstrapper" }`，既保持安装包轻量（十余 MB，不捆绑 ~150MB 固定版 WebView2），又能在缺少 WebView2 Runtime 的 Windows 10 电脑上自动引导下载安装。
- **WebView2 运行时说明**：Windows 11 及绝大多数已更新的 Windows 10 电脑默认自带 Microsoft Edge WebView2 Runtime。若在精简版/离线 Windows 10 电脑上启动提示缺少 WebView2，请从微软官方下载并安装 **Evergreen Standalone Installer (x64)**：
  <https://developer.microsoft.com/en-us/microsoft-edge/webview2/>

### Linux (Debian/Ubuntu `.deb` & `AppImage`)

```bash
# 构建 .deb 与 .AppImage
npm run tauri build
```

- `.deb` 已声明运行时依赖：`libwebkit2gtk-4.1-0`、`libsecret-1-0`、`libgtk-3-0`。
- 若无桌面 Secret Service（如极简窗口管理器或无头会话），应用会自动降级启用 `AES-256-GCM` 加密本地保险箱并在「设置 → 安全与诊断」中提示。

---

## 可选：配置应用内更新源

在应用内打开 **设置 → 关于与更新**，填入以下任一格式地址即可启用后台 24h 静默版本检查与侧边栏新版本角标提醒（留空则保持完全离线）：

1. **GitHub Releases API**：`https://api.github.com/repos/<owner>/<repo>/releases/latest`
2. **自定义静态 `latest.json`**：

```json
{
  "version": "1.1.0",
  "name": "ScholarMind v1.1.0",
  "notes": "- 修复与新特性说明",
  "pub_date": "2026-06-01T12:00:00Z",
  "url": "https://example.org/releases/v1.1.0",
  "platforms": {
    "darwin-aarch64": { "url": "https://example.org/dl/ScholarMind_1.1.0_aarch64.dmg" },
    "windows-x86_64": { "url": "https://example.org/dl/ScholarMind_1.1.0_x64-setup.exe" },
    "linux-x86_64": { "url": "https://example.org/dl/ScholarMind_1.1.0_amd64.AppImage" }
  }
}
```
