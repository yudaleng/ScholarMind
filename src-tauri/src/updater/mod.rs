use std::cmp::Ordering;
use std::time::Duration;

use async_trait::async_trait;
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::models::UpdateCheckResult;

pub const UPDATE_CHECK_INTERVAL_MS: i64 = 24 * 60 * 60 * 1000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SemVer {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    pub pre_release: Option<String>,
}

impl SemVer {
    pub fn parse(raw: &str) -> Option<Self> {
        let trimmed = raw.trim().trim_start_matches(['v', 'V']);
        if trimmed.is_empty() {
            return None;
        }
        let without_build = trimmed.split('+').next()?.trim();
        let (core, pre_release) = match without_build.split_once('-') {
            Some((c, pre)) => {
                let p = pre.trim();
                (c, if p.is_empty() { None } else { Some(p.to_string()) })
            }
            None => (without_build, None),
        };
        let parts: Vec<&str> = core.split('.').collect();
        if parts.len() != 3 {
            return None;
        }
        let major = parts[0].parse::<u64>().ok()?;
        let minor = parts[1].parse::<u64>().ok()?;
        let patch = parts[2].parse::<u64>().ok()?;
        Some(Self {
            major,
            minor,
            patch,
            pre_release,
        })
    }

    pub fn canonical_string(&self) -> String {
        match &self.pre_release {
            Some(pre) => format!("{}.{}.{}-{}", self.major, self.minor, self.patch, pre),
            None => format!("{}.{}.{}", self.major, self.minor, self.patch),
        }
    }
}

fn compare_prerelease(a: &str, b: &str) -> Ordering {
    let a_parts: Vec<&str> = a.split('.').collect();
    let b_parts: Vec<&str> = b.split('.').collect();
    let max_len = a_parts.len().max(b_parts.len());

    for i in 0..max_len {
        match (a_parts.get(i), b_parts.get(i)) {
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(x), Some(y)) => {
                let ord = match (x.parse::<u64>(), y.parse::<u64>()) {
                    (Ok(nx), Ok(ny)) => nx.cmp(&ny),
                    (Ok(_), Err(_)) => Ordering::Less,
                    (Err(_), Ok(_)) => Ordering::Greater,
                    (Err(_), Err(_)) => x.cmp(y),
                };
                if ord != Ordering::Equal {
                    return ord;
                }
            }
            (None, None) => break,
        }
    }
    Ordering::Equal
}

impl Ord for SemVer {
    fn cmp(&self, other: &Self) -> Ordering {
        self.major
            .cmp(&other.major)
            .then_with(|| self.minor.cmp(&other.minor))
            .then_with(|| self.patch.cmp(&other.patch))
            .then_with(|| match (&self.pre_release, &other.pre_release) {
                (None, None) => Ordering::Equal,
                (None, Some(_)) => Ordering::Greater,
                (Some(_), None) => Ordering::Less,
                (Some(a), Some(b)) => compare_prerelease(a, b),
            })
    }
}

impl PartialOrd for SemVer {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

#[derive(Debug, Clone)]
pub struct ReleaseAsset {
    pub name: String,
    pub download_url: String,
}

#[derive(Debug, Clone)]
pub struct ParsedRelease {
    pub version: SemVer,
    pub release_name: Option<String>,
    pub release_notes: Option<String>,
    pub published_at: Option<String>,
    pub release_page_url: Option<String>,
    pub assets: Vec<ReleaseAsset>,
}

#[async_trait]
pub trait ReleaseFeedClient: Send + Sync {
    async fn fetch_feed_json(&self, url: &str) -> AppResult<Value>;
}

pub struct HttpReleaseFeedClient {
    http: reqwest::Client,
}

impl HttpReleaseFeedClient {
    pub fn new(http: reqwest::Client) -> Self {
        Self { http }
    }
}

#[async_trait]
impl ReleaseFeedClient for HttpReleaseFeedClient {
    async fn fetch_feed_json(&self, url: &str) -> AppResult<Value> {
        let trimmed = url.trim();
        if !trimmed.starts_with("https://")
            && !trimmed.starts_with("http://127.0.0.1")
            && !trimmed.starts_with("http://localhost")
        {
            return Err(AppError::Validation(
                "更新源地址必须使用 https:// 协议".into(),
            ));
        }

        let resp = self
            .http
            .get(trimmed)
            .timeout(Duration::from_secs(15))
            .header(
                reqwest::header::USER_AGENT,
                format!("ScholarMind/{}", env!("CARGO_PKG_VERSION")),
            )
            .header(
                reqwest::header::ACCEPT,
                "application/vnd.github+json, application/json",
            )
            .send()
            .await
            .map_err(|err| AppError::Network(format!("请求更新源失败：{err}")))?;

        let status = resp.status();
        if !status.is_success() {
            return Err(AppError::Network(format!(
                "更新源返回异常 HTTP 状态码：{}",
                status.as_u16()
            )));
        }

        resp.json::<Value>()
            .await
            .map_err(|err| AppError::Network(format!("解析更新源 JSON 失败：{err}")))
    }
}

/// Parses either a standard GitHub Releases JSON object/array or a static `latest.json` manifest,
/// automatically filtering out `draft` and `prerelease` entries.
pub fn parse_release_feed(payload: &Value) -> AppResult<Option<ParsedRelease>> {
    if let Some(arr) = payload.as_array() {
        let mut best: Option<ParsedRelease> = None;
        for item in arr {
            if let Some(parsed) = parse_single_release_object(item)? {
                let replace = match &best {
                    None => true,
                    Some(prev) => parsed.version > prev.version,
                };
                if replace {
                    best = Some(parsed);
                }
            }
        }
        return Ok(best);
    }

    parse_single_release_object(payload)
}

/// Validates that a release/download URL from an external feed uses an allowed safe scheme:
/// strictly `https://`, or `http://127.0.0.1` / `http://localhost` for local testing.
pub fn sanitize_release_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let parsed = reqwest::Url::parse(trimmed).ok()?;
    let host = parsed.host_str().unwrap_or("");
    match parsed.scheme() {
        "https" if !host.is_empty() => Some(parsed.to_string()),
        "http" if host == "127.0.0.1" || host == "localhost" => Some(parsed.to_string()),
        _ => None,
    }
}

fn parse_single_release_object(obj: &Value) -> AppResult<Option<ParsedRelease>> {
    let Some(map) = obj.as_object() else {
        return Err(AppError::Validation("更新源响应不是有效的 JSON 对象".into()));
    };

    if map.get("draft").and_then(Value::as_bool).unwrap_or(false)
        || map
            .get("prerelease")
            .and_then(Value::as_bool)
            .unwrap_or(false)
    {
        return Ok(None);
    }

    let raw_version = map
        .get("tag_name")
        .or_else(|| map.get("version"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();

    let Some(version) = SemVer::parse(raw_version) else {
        return Err(AppError::Validation(format!(
            "更新源中缺少合法 SemVer 版本号（原始值：'{raw_version}'）"
        )));
    };

    // Treat semver pre-release tags as non-stable releases as well
    if version.pre_release.is_some() {
        return Ok(None);
    }

    let release_name = map
        .get("name")
        .or_else(|| map.get("title"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    let release_notes = map
        .get("body")
        .or_else(|| map.get("notes"))
        .or_else(|| map.get("releaseNotes"))
        .or_else(|| map.get("release_notes"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    let published_at = map
        .get("published_at")
        .or_else(|| map.get("pub_date"))
        .or_else(|| map.get("publishedAt"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    let release_page_url = map
        .get("html_url")
        .or_else(|| map.get("releasePageUrl"))
        .or_else(|| map.get("release_page_url"))
        .or_else(|| map.get("url"))
        .and_then(Value::as_str)
        .and_then(sanitize_release_url);

    let mut assets = Vec::new();

    if let Some(arr) = map.get("assets").and_then(Value::as_array) {
        for item in arr {
            let name = item
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let dl = item
                .get("browser_download_url")
                .or_else(|| item.get("url"))
                .and_then(Value::as_str)
                .and_then(sanitize_release_url);
            if !name.is_empty() {
                if let Some(safe_url) = dl {
                    assets.push(ReleaseAsset {
                        name: name.to_string(),
                        download_url: safe_url,
                    });
                }
            }
        }
    }

    // Also support Tauri-style `platforms: { "darwin-aarch64": { "url": "..." }, ... }`
    if let Some(platforms) = map.get("platforms").and_then(Value::as_object) {
        for (plat_key, val) in platforms {
            let Some(safe_url) = val
                .get("url")
                .and_then(Value::as_str)
                .and_then(sanitize_release_url)
            else {
                continue;
            };
            let file_name = safe_url
                .rsplit('/')
                .next()
                .filter(|s| !s.is_empty())
                .map(|f| format!("{plat_key}-{f}"))
                .unwrap_or_else(|| plat_key.clone());
            assets.push(ReleaseAsset {
                name: file_name,
                download_url: safe_url,
            });
        }
    }

    Ok(Some(ParsedRelease {
        version,
        release_name,
        release_notes,
        published_at,
        release_page_url,
        assets,
    }))
}

/// Selects the best installer asset matching the current OS and CPU architecture.
pub fn select_best_asset_for_platform<'a>(
    assets: &'a [ReleaseAsset],
    os: &str,
    arch: &str,
) -> Option<&'a ReleaseAsset> {
    let mut best: Option<(i32, &'a ReleaseAsset)> = None;

    for asset in assets {
        let lower = asset.name.to_ascii_lowercase();
        if lower.ends_with(".sig")
            || lower.ends_with(".sha256")
            || lower.ends_with(".asc")
            || lower.ends_with(".json")
        {
            continue;
        }

        let score = score_asset(&lower, os, arch);
        if score <= 0 {
            continue;
        }
        if best.is_none_or(|(prev, _)| score > prev) {
            best = Some((score, asset));
        }
    }

    best.map(|(_, asset)| asset)
}

fn score_asset(lower: &str, os: &str, arch: &str) -> i32 {
    let is_arm = arch == "aarch64" || arch == "arm64";
    let is_x64 = arch == "x86_64" || arch == "amd64";

    let has_arm = lower.contains("aarch64") || lower.contains("arm64") || lower.contains("apple");
    let has_x64 =
        lower.contains("x86_64") || lower.contains("x64") || lower.contains("amd64") || lower.contains("intel");
    let has_universal = lower.contains("universal");

    match os {
        "macos" => {
            let ext_score = if lower.ends_with(".dmg") {
                100
            } else if lower.ends_with(".app.tar.gz") || lower.ends_with(".pkg") {
                80
            } else if lower.contains("darwin") || lower.contains("macos") {
                60
            } else {
                return 0;
            };
            if is_arm {
                if has_arm {
                    ext_score + 40
                } else if has_universal {
                    ext_score + 25
                } else if has_x64 {
                    ext_score - 50
                } else {
                    ext_score
                }
            } else if is_x64 {
                if has_x64 {
                    ext_score + 40
                } else if has_universal {
                    ext_score + 25
                } else if has_arm {
                    ext_score - 50
                } else {
                    ext_score
                }
            } else {
                ext_score
            }
        }
        "windows" => {
            let ext_score = if lower.ends_with(".exe") {
                100
            } else if lower.ends_with(".msi") {
                90
            } else if lower.contains("windows") || lower.contains("win") {
                60
            } else {
                return 0;
            };
            if is_x64 {
                if has_x64 {
                    ext_score + 40
                } else if has_arm {
                    ext_score - 50
                } else {
                    ext_score + 10
                }
            } else if is_arm {
                if has_arm {
                    ext_score + 40
                } else if has_x64 {
                    ext_score - 20
                } else {
                    ext_score
                }
            } else {
                ext_score
            }
        }
        "linux" => {
            let ext_score = if lower.ends_with(".appimage") {
                100
            } else if lower.ends_with(".deb") {
                90
            } else if lower.ends_with(".rpm") {
                70
            } else if lower.contains("linux") {
                50
            } else {
                return 0;
            };
            if is_x64 {
                if has_x64 {
                    ext_score + 40
                } else if has_arm {
                    ext_score - 50
                } else {
                    ext_score + 10
                }
            } else if is_arm {
                if has_arm {
                    ext_score + 40
                } else if has_x64 {
                    ext_score - 50
                } else {
                    ext_score
                }
            } else {
                ext_score
            }
        }
        _ => 0,
    }
}

pub struct CheckUpdateParams<'a> {
    pub current_version: &'a str,
    pub feed_url: &'a str,
    pub auto_check_enabled: bool,
    pub last_checked_at: Option<i64>,
    pub now_ms: i64,
    pub force: bool,
    pub os: &'a str,
    pub arch: &'a str,
}

/// Evaluates whether an update check should execute, fetches and parses the feed via `client`,
/// and returns a structured, UI-ready `UpdateCheckResult` without panicking on network errors.
pub async fn check_for_updates(
    client: &dyn ReleaseFeedClient,
    params: CheckUpdateParams<'_>,
) -> UpdateCheckResult {
    let trimmed_url = params.feed_url.trim();
    if trimmed_url.is_empty() {
        return UpdateCheckResult {
            status: "unconfigured".into(),
            current_version: params.current_version.to_string(),
            latest_version: None,
            release_name: None,
            release_notes: None,
            published_at: None,
            download_url: None,
            release_page_url: None,
            matched_asset_name: None,
            checked_at: params.last_checked_at,
            message: "当前为本机开发版，填入 Releases 地址后即可开启在线检查".into(),
        };
    }

    if !params.force {
        if !params.auto_check_enabled {
            return UpdateCheckResult {
                status: "throttled".into(),
                current_version: params.current_version.to_string(),
                latest_version: None,
                release_name: None,
                release_notes: None,
                published_at: None,
                download_url: None,
                release_page_url: None,
                matched_asset_name: None,
                checked_at: params.last_checked_at,
                message: "已关闭启动自动检查更新".into(),
            };
        }
        if let Some(last) = params.last_checked_at {
            if params.now_ms.saturating_sub(last) < UPDATE_CHECK_INTERVAL_MS {
                return UpdateCheckResult {
                    status: "throttled".into(),
                    current_version: params.current_version.to_string(),
                    latest_version: None,
                    release_name: None,
                    release_notes: None,
                    published_at: None,
                    download_url: None,
                    release_page_url: None,
                    matched_asset_name: None,
                    checked_at: Some(last),
                    message: "距离上次自动检查未满 24 小时，已跳过静默检查".into(),
                };
            }
        }
    }

    let payload = match client.fetch_feed_json(trimmed_url).await {
        Ok(val) => val,
        Err(err) => {
            return UpdateCheckResult {
                status: "error".into(),
                current_version: params.current_version.to_string(),
                latest_version: None,
                release_name: None,
                release_notes: None,
                published_at: None,
                download_url: None,
                release_page_url: None,
                matched_asset_name: None,
                checked_at: params.last_checked_at,
                message: format!("检查更新失败：{err}"),
            };
        }
    };

    let parsed = match parse_release_feed(&payload) {
        Ok(Some(rel)) => rel,
        Ok(None) => {
            return UpdateCheckResult {
                status: "up_to_date".into(),
                current_version: params.current_version.to_string(),
                latest_version: Some(params.current_version.to_string()),
                release_name: None,
                release_notes: None,
                published_at: None,
                download_url: None,
                release_page_url: None,
                matched_asset_name: None,
                checked_at: Some(params.now_ms),
                message: "暂无正式发布版本（已忽略草稿或预发布版本）".into(),
            };
        }
        Err(err) => {
            return UpdateCheckResult {
                status: "error".into(),
                current_version: params.current_version.to_string(),
                latest_version: None,
                release_name: None,
                release_notes: None,
                published_at: None,
                download_url: None,
                release_page_url: None,
                matched_asset_name: None,
                checked_at: params.last_checked_at,
                message: format!("解析更新源内容失败：{err}"),
            };
        }
    };

    let current = SemVer::parse(params.current_version).unwrap_or(SemVer {
        major: 0,
        minor: 0,
        patch: 0,
        pre_release: None,
    });

    let latest_str = parsed.version.canonical_string();
    let matched_asset = select_best_asset_for_platform(&parsed.assets, params.os, params.arch);
    let download_url = matched_asset
        .map(|a| a.download_url.clone())
        .or_else(|| parsed.release_page_url.clone());

    if parsed.version > current {
        UpdateCheckResult {
            status: "update_available".into(),
            current_version: params.current_version.to_string(),
            latest_version: Some(latest_str.clone()),
            release_name: parsed.release_name,
            release_notes: parsed.release_notes,
            published_at: parsed.published_at,
            download_url,
            release_page_url: parsed.release_page_url,
            matched_asset_name: matched_asset.map(|a| a.name.clone()),
            checked_at: Some(params.now_ms),
            message: format!("发现新版本 v{latest_str}"),
        }
    } else {
        UpdateCheckResult {
            status: "up_to_date".into(),
            current_version: params.current_version.to_string(),
            latest_version: Some(latest_str),
            release_name: parsed.release_name,
            release_notes: parsed.release_notes,
            published_at: parsed.published_at,
            download_url,
            release_page_url: parsed.release_page_url,
            matched_asset_name: matched_asset.map(|a| a.name.clone()),
            checked_at: Some(params.now_ms),
            message: format!("当前已是最新版本 v{}", params.current_version),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering as AtomicOrdering};

    struct MockFeedClient {
        result: Result<Value, String>,
        calls: AtomicUsize,
    }

    impl MockFeedClient {
        fn ok(val: Value) -> Self {
            Self {
                result: Ok(val),
                calls: AtomicUsize::new(0),
            }
        }

        fn err(msg: &str) -> Self {
            Self {
                result: Err(msg.to_string()),
                calls: AtomicUsize::new(0),
            }
        }

        fn call_count(&self) -> usize {
            self.calls.load(AtomicOrdering::SeqCst)
        }
    }

    #[async_trait]
    impl ReleaseFeedClient for MockFeedClient {
        async fn fetch_feed_json(&self, _url: &str) -> AppResult<Value> {
            self.calls.fetch_add(1, AtomicOrdering::SeqCst);
            match &self.result {
                Ok(v) => Ok(v.clone()),
                Err(msg) => Err(AppError::Network(msg.clone())),
            }
        }
    }

    #[test]
    fn semver_parsing_and_comparison_is_strict() {
        let v100 = SemVer::parse("1.0.0").unwrap();
        let v101 = SemVer::parse("v1.0.1").unwrap();
        let v110 = SemVer::parse("V1.1.0+2026").unwrap();
        let v100_beta = SemVer::parse("1.0.0-beta.2").unwrap();
        let v100_beta10 = SemVer::parse("1.0.0-beta.10").unwrap();

        assert!(v101 > v100);
        assert!(v110 > v101);
        assert!(v100 > v100_beta10);
        assert!(v100_beta10 > v100_beta);
        assert!(SemVer::parse("not-a-ver").is_none());
    }

    #[test]
    fn parses_github_releases_filtering_draft_and_prerelease_and_matches_platform_assets() {
        let payload = json!([
            {
                "tag_name": "v2.0.0-rc.1",
                "prerelease": true,
                "draft": false,
                "html_url": "https://github.com/org/scholarmind/releases/tag/v2.0.0-rc.1"
            },
            {
                "tag_name": "v1.3.0",
                "draft": true,
                "prerelease": false,
                "html_url": "https://github.com/org/scholarmind/releases/tag/v1.3.0"
            },
            {
                "tag_name": "v1.2.0",
                "name": "ScholarMind v1.2.0",
                "body": "- 新增全文 PDF 辅助阅读\n- 修复若干导入兼容问题",
                "published_at": "2026-06-01T12:00:00Z",
                "html_url": "https://github.com/org/scholarmind/releases/tag/v1.2.0",
                "draft": false,
                "prerelease": false,
                "assets": [
                    { "name": "ScholarMind_1.2.0_aarch64.dmg", "browser_download_url": "https://dl/mac-arm.dmg" },
                    { "name": "ScholarMind_1.2.0_x64.dmg", "browser_download_url": "https://dl/mac-x64.dmg" },
                    { "name": "ScholarMind_1.2.0_x64-setup.exe", "browser_download_url": "https://dl/win-x64.exe" },
                    { "name": "ScholarMind_1.2.0_amd64.AppImage", "browser_download_url": "https://dl/linux-x64.AppImage" },
                    { "name": "ScholarMind_1.2.0_amd64.deb", "browser_download_url": "https://dl/linux-x64.deb" },
                    { "name": "ScholarMind_1.2.0_aarch64.dmg.sha256", "browser_download_url": "https://dl/mac-arm.sha256" }
                ]
            }
        ]);

        let parsed = parse_release_feed(&payload).unwrap().unwrap();
        assert_eq!(parsed.version.canonical_string(), "1.2.0");

        let mac_arm = select_best_asset_for_platform(&parsed.assets, "macos", "aarch64").unwrap();
        assert_eq!(mac_arm.download_url, "https://dl/mac-arm.dmg");

        let mac_x64 = select_best_asset_for_platform(&parsed.assets, "macos", "x86_64").unwrap();
        assert_eq!(mac_x64.download_url, "https://dl/mac-x64.dmg");

        let win_x64 = select_best_asset_for_platform(&parsed.assets, "windows", "x86_64").unwrap();
        assert_eq!(win_x64.download_url, "https://dl/win-x64.exe");

        let linux_x64 = select_best_asset_for_platform(&parsed.assets, "linux", "x86_64").unwrap();
        assert_eq!(linux_x64.download_url, "https://dl/linux-x64.AppImage");
    }

    #[tokio::test]
    async fn handles_unconfigured_24h_throttle_static_json_and_network_errors_gracefully() {
        // 1. Unconfigured returns cleanly with 0 network calls
        let client = MockFeedClient::ok(json!({}));
        let unconf = check_for_updates(
            &client,
            CheckUpdateParams {
                current_version: "1.0.0",
                feed_url: "   ",
                auto_check_enabled: true,
                last_checked_at: None,
                now_ms: 1_000_000_000,
                force: false,
                os: "macos",
                arch: "aarch64",
            },
        )
        .await;
        assert_eq!(unconf.status, "unconfigured");
        assert_eq!(client.call_count(), 0);

        // 2. Within 24h non-forced check is throttled with 0 network calls
        let static_feed = MockFeedClient::ok(json!({
            "version": "1.1.0",
            "notes": "支持 Zotero 双向同步",
            "pub_date": "2026-05-20T08:00:00Z",
            "url": "https://example.org/releases/v1.1.0",
            "platforms": {
                "darwin-aarch64": { "url": "https://example.org/dl/ScholarMind-1.1.0-arm64.dmg" }
            }
        }));
        let throttled = check_for_updates(
            &static_feed,
            CheckUpdateParams {
                current_version: "1.0.0",
                feed_url: "https://example.org/latest.json",
                auto_check_enabled: true,
                last_checked_at: Some(1_000_000_000),
                now_ms: 1_000_000_000 + 3_600_000, // 1h later
                force: false,
                os: "macos",
                arch: "aarch64",
            },
        )
        .await;
        assert_eq!(throttled.status, "throttled");
        assert_eq!(static_feed.call_count(), 0);

        // 3. Forced check bypasses 24h throttle and parses static latest.json
        let available = check_for_updates(
            &static_feed,
            CheckUpdateParams {
                current_version: "1.0.0",
                feed_url: "https://example.org/latest.json",
                auto_check_enabled: true,
                last_checked_at: Some(1_000_000_000),
                now_ms: 1_000_000_000 + 3_600_000,
                force: true,
                os: "macos",
                arch: "aarch64",
            },
        )
        .await;
        assert_eq!(available.status, "update_available");
        assert_eq!(available.latest_version.as_deref(), Some("1.1.0"));
        assert_eq!(
            available.download_url.as_deref(),
            Some("https://example.org/dl/ScholarMind-1.1.0-arm64.dmg")
        );
        assert_eq!(static_feed.call_count(), 1);

        // 4. Network error degrades gracefully without crashing
        let err_client = MockFeedClient::err("DNS lookup failed");
        let err_res = check_for_updates(
            &err_client,
            CheckUpdateParams {
                current_version: "1.0.0",
                feed_url: "https://example.org/latest.json",
                auto_check_enabled: true,
                last_checked_at: None,
                now_ms: 2_000_000_000,
                force: true,
                os: "macos",
                arch: "aarch64",
            },
        )
        .await;
        assert_eq!(err_res.status, "error");
        assert!(err_res.message.contains("DNS lookup failed"));
    }

    #[test]
    fn rejects_insecure_http_javascript_and_file_release_urls() {
        assert!(sanitize_release_url("https://github.com/org/repo/releases").is_some());
        assert!(sanitize_release_url("http://127.0.0.1:8080/dl.dmg").is_some());
        assert!(sanitize_release_url("http://insecure.example.com/app.dmg").is_none());
        assert!(sanitize_release_url("javascript:alert(1)").is_none());
        assert!(sanitize_release_url("file:///Applications/Calculator.app").is_none());

        let payload = json!({
            "tag_name": "v1.5.0",
            "html_url": "javascript:alert(1)",
            "assets": [
                { "name": "ScholarMind_1.5.0_aarch64.dmg", "browser_download_url": "http://evil.example/app.dmg" },
                { "name": "ScholarMind_1.5.0_x64.dmg", "browser_download_url": "https://github.com/org/repo/releases/download/v1.5.0/app.dmg" }
            ]
        });
        let parsed = parse_release_feed(&payload).unwrap().unwrap();
        assert_eq!(parsed.release_page_url, None);
        assert_eq!(parsed.assets.len(), 1);
        assert!(parsed.assets[0].download_url.starts_with("https://"));
    }
}
