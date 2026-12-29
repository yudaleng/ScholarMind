pub mod vault;

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use crate::error::{AppError, AppResult};
use crate::models::{
    SecretBackendKind, SecretBackendPreference, SecretBackendStatus, VaultProtectionMode,
};
use crate::secrets::vault::EncryptedVault;

pub const KEYRING_SERVICE_NAME: &str = "com.scholarmind.desktop";
const PROBE_ACCOUNT_NAME: &str = "__scholarmind_keyring_probe__";

pub const PUBMED_API_KEY_SECRET: &str = "pubmed:api_key";
pub const EASYSCHOLAR_SECRET_KEY: &str = "easyscholar:secret_key";

pub fn provider_secret_name(provider_id: &str) -> String {
    format!("provider:{provider_id}")
}

struct SecretState {
    preferred: SecretBackendPreference,
    active: SecretBackendKind,
    os_keychain_available: bool,
    fallback_reason: Option<String>,
    vault: EncryptedVault,
}

#[derive(Clone)]
pub struct SecretManager {
    inner: Arc<Mutex<SecretState>>,
}

impl SecretManager {
    /// Initialize SecretManager with a real OS keychain read-write-delete probe.
    /// Never uses an in-memory mock fallback; falls back exclusively to the
    /// Argon2id + AES-256-GCM encrypted local vault on disk.
    pub fn initialize(
        app_data_dir: PathBuf,
        preferred: SecretBackendPreference,
    ) -> AppResult<Self> {
        let vault = EncryptedVault::open(&app_data_dir)?;
        let (os_keychain_available, probe_error) = match preferred {
            SecretBackendPreference::EncryptedVault => {
                // P1-7: Skip OS keychain probe when user explicitly chose local encrypted vault
                // so unsigned macOS builds never pop keychain authorization dialogs on launch.
                (false, None)
            }
            _ => match probe_os_keychain() {
                Ok(()) => (true, None),
                Err(reason) => (false, Some(reason)),
            },
        };

        let (active, fallback_reason) = resolve_backend(preferred, os_keychain_available, probe_error);
        log::info!(
            "SecretManager initialized: preferred={:?}, active={:?}, os_available={}, fallback={:?}",
            preferred,
            active,
            os_keychain_available,
            fallback_reason
        );

        Ok(Self {
            inner: Arc::new(Mutex::new(SecretState {
                preferred,
                active,
                os_keychain_available,
                fallback_reason,
                vault,
            })),
        })
    }

    #[cfg(test)]
    pub fn new_vault_only_for_test(app_data_dir: PathBuf) -> AppResult<Self> {
        let vault = EncryptedVault::open(&app_data_dir)?;
        Ok(Self {
            inner: Arc::new(Mutex::new(SecretState {
                preferred: SecretBackendPreference::EncryptedVault,
                active: SecretBackendKind::EncryptedVault,
                os_keychain_available: false,
                fallback_reason: Some("测试环境强制使用加密本地保险箱".into()),
                vault,
            })),
        })
    }

    async fn run_blocking<F, T>(&self, f: F) -> AppResult<T>
    where
        F: FnOnce(&mut SecretState) -> AppResult<T> + Send + 'static,
        T: Send + 'static,
    {
        let inner = Arc::clone(&self.inner);
        tokio::task::spawn_blocking(move || {
            let mut guard = inner
                .lock()
                .map_err(|_| AppError::SecretStore("密钥管理器锁已损坏".into()))?;
            f(&mut guard)
        })
        .await
        .map_err(|err| AppError::Internal(format!("密钥操作后台任务异常: {err}")))?
    }

    pub async fn status(&self) -> AppResult<SecretBackendStatus> {
        self.run_blocking(|state| Ok(build_status(state))).await
    }

    pub async fn set_preference(
        &self,
        preferred: SecretBackendPreference,
    ) -> AppResult<SecretBackendStatus> {
        self.run_blocking(move |state| {
            let (os_ok, probe_err) = match preferred {
                SecretBackendPreference::EncryptedVault => (state.os_keychain_available, None),
                _ => match probe_os_keychain() {
                    Ok(()) => (true, None),
                    Err(reason) => (false, Some(reason)),
                },
            };
            state.preferred = preferred;
            state.os_keychain_available = os_ok;
            let (active, fallback_reason) = resolve_backend(preferred, os_ok, probe_err);
            state.active = active;
            state.fallback_reason = fallback_reason;
            Ok(build_status(state))
        })
        .await
    }

    pub async fn set_vault_mode(
        &self,
        mode: VaultProtectionMode,
        passphrase: Option<String>,
    ) -> AppResult<SecretBackendStatus> {
        self.run_blocking(move |state| {
            state.vault.set_protection_mode(mode, passphrase)?;
            Ok(build_status(state))
        })
        .await
    }

    pub async fn unlock_vault(&self, passphrase: String) -> AppResult<SecretBackendStatus> {
        self.run_blocking(move |state| {
            state.vault.unlock(&passphrase)?;
            Ok(build_status(state))
        })
        .await
    }

    pub async fn reset_vault(&self) -> AppResult<SecretBackendStatus> {
        self.run_blocking(|state| {
            state.vault.reset()?;
            Ok(build_status(state))
        })
        .await
    }

    pub async fn set_secret(&self, key: String, value: String) -> AppResult<()> {
        let trimmed = value.trim().to_string();
        if trimmed.is_empty() {
            return self.delete_secret(key).await;
        }
        self.run_blocking(move |state| {
            if state.active == SecretBackendKind::OsKeychain {
                match os_keychain_set(&key, &trimmed) {
                    Ok(()) => {
                        // Remove any stale shadow entry in the local vault so there is one source of truth.
                        let _ = state.vault.delete(&key);
                        return Ok(());
                    }
                    Err(err) => {
                        log::warn!(
                            "OS keychain write failed for key '{}', degrading to encrypted vault: {}",
                            key,
                            err
                        );
                        state.os_keychain_available = false;
                        state.active = SecretBackendKind::EncryptedVault;
                        state.fallback_reason = Some(format!("系统钥匙串写入失败，已自动切换至加密本地保险箱：{err}"));
                    }
                }
            }
            state.vault.set(&key, &trimmed)
        })
        .await
    }

    pub async fn get_secret(&self, key: String) -> AppResult<Option<String>> {
        self.run_blocking(move |state| {
            if state.active == SecretBackendKind::OsKeychain {
                match os_keychain_get(&key) {
                    Ok(Some(val)) if !val.is_empty() => return Ok(Some(val)),
                    Ok(_) => {
                        // Also check vault in case the secret was saved while in fallback mode.
                        if !state.vault.is_locked() {
                            if let Ok(Some(v)) = state.vault.get(&key) {
                                if !v.is_empty() {
                                    return Ok(Some(v));
                                }
                            }
                        }
                        return Ok(None);
                    }
                    Err(err) => {
                        log::warn!(
                            "OS keychain read failed for key '{}', falling back to vault: {}",
                            key,
                            err
                        );
                        state.os_keychain_available = false;
                        state.active = SecretBackendKind::EncryptedVault;
                        state.fallback_reason = Some(format!("系统钥匙串读取失败，已切换至加密本地保险箱：{err}"));
                    }
                }
            }
            state.vault.get(&key)
        })
        .await
    }

    pub async fn has_secret(&self, key: String) -> AppResult<bool> {
        self.run_blocking(move |state| {
            if state.active == SecretBackendKind::OsKeychain {
                match os_keychain_get(&key) {
                    Ok(Some(v)) if !v.is_empty() => return Ok(true),
                    Ok(_) => {
                        if !state.vault.is_locked() {
                            return state.vault.has(&key);
                        }
                        return Ok(false);
                    }
                    Err(_) => {
                        if !state.vault.is_locked() {
                            return state.vault.has(&key);
                        }
                        return Ok(false);
                    }
                }
            }
            if state.vault.is_locked() {
                return Ok(false);
            }
            state.vault.has(&key)
        })
        .await
    }

    pub async fn delete_secret(&self, key: String) -> AppResult<()> {
        self.run_blocking(move |state| {
            if state.os_keychain_available {
                let _ = os_keychain_delete(&key);
            }
            if !state.vault.is_locked() {
                state.vault.delete(&key)?;
            }
            Ok(())
        })
        .await
    }
}

fn build_status(state: &SecretState) -> SecretBackendStatus {
    let fallback_reason = state
        .vault
        .load_error()
        .map(str::to_string)
        .or_else(|| state.fallback_reason.clone());
    SecretBackendStatus {
        active_backend: state.active,
        preferred_backend: state.preferred,
        os_keychain_available: state.os_keychain_available,
        fallback_reason,
        vault_mode: state.vault.mode(),
        vault_locked: state.vault.is_locked(),
        vault_file_exists: state.vault.file_exists(),
    }
}

fn resolve_backend(
    preferred: SecretBackendPreference,
    os_available: bool,
    probe_error: Option<String>,
) -> (SecretBackendKind, Option<String>) {
    match preferred {
        SecretBackendPreference::EncryptedVault => (
            SecretBackendKind::EncryptedVault,
            Some("用户已选择使用加密本地保险箱".into()),
        ),
        SecretBackendPreference::Auto | SecretBackendPreference::OsKeychain => {
            if os_available {
                (SecretBackendKind::OsKeychain, None)
            } else {
                (
                    SecretBackendKind::EncryptedVault,
                    Some(probe_error.unwrap_or_else(|| {
                        "系统原生钥匙串不可用，已自动降级为 AES-256-GCM 加密本地保险箱".into()
                    })),
                )
            }
        }
    }
}

fn probe_os_keychain() -> Result<(), String> {
    let token = format!("probe-{}", uuid::Uuid::now_v7());
    let entry = keyring::Entry::new(KEYRING_SERVICE_NAME, PROBE_ACCOUNT_NAME)
        .map_err(|err| format!("无法初始化系统钥匙串条目: {err}"))?;

    entry
        .set_password(&token)
        .map_err(|err| format!("系统钥匙串写入探针失败: {err}"))?;

    let read_back = entry
        .get_password()
        .map_err(|err| format!("系统钥匙串读取探针失败: {err}"))?;

    let _ = entry.delete_credential();

    if read_back != token {
        return Err("系统钥匙串持久化探针校验不一致".into());
    }

    Ok(())
}

fn os_keychain_set(account: &str, secret: &str) -> Result<(), String> {
    let entry = keyring::Entry::new(KEYRING_SERVICE_NAME, account)
        .map_err(|err| format!("创建钥匙串条目失败: {err}"))?;
    entry
        .set_password(secret)
        .map_err(|err| format!("写入钥匙串失败: {err}"))
}

fn os_keychain_get(account: &str) -> Result<Option<String>, String> {
    let entry = keyring::Entry::new(KEYRING_SERVICE_NAME, account)
        .map_err(|err| format!("创建钥匙串条目失败: {err}"))?;
    match entry.get_password() {
        Ok(secret) => Ok(Some(secret)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(err) => Err(format!("读取钥匙串失败: {err}")),
    }
}

fn os_keychain_delete(account: &str) -> Result<(), String> {
    let entry = keyring::Entry::new(KEYRING_SERVICE_NAME, account)
        .map_err(|err| format!("创建钥匙串条目失败: {err}"))?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(err) => Err(format!("删除钥匙串条目失败: {err}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[tokio::test]
    async fn secret_manager_async_roundtrip_on_vault() {
        let dir = tempdir().unwrap();
        let manager = SecretManager::new_vault_only_for_test(dir.path().to_path_buf()).unwrap();

        let key = provider_secret_name("test-provider-1");
        assert!(!manager.has_secret(key.clone()).await.unwrap());

        manager
            .set_secret(key.clone(), "sk-test-token-777".into())
            .await
            .unwrap();
        assert!(manager.has_secret(key.clone()).await.unwrap());
        assert_eq!(
            manager.get_secret(key.clone()).await.unwrap().as_deref(),
            Some("sk-test-token-777")
        );

        // Empty string deletes the secret cleanly
        manager.set_secret(key.clone(), "".into()).await.unwrap();
        assert!(!manager.has_secret(key.clone()).await.unwrap());
        assert_eq!(manager.get_secret(key).await.unwrap(), None);
    }

    #[tokio::test]
    async fn corrupted_vault_does_not_crash_initialize_and_recovers_on_reset() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("secrets.vault.enc"), b"{corrupted json").unwrap();

        let manager = SecretManager::initialize(
            dir.path().to_path_buf(),
            SecretBackendPreference::EncryptedVault,
        )
        .expect("corrupted vault must never crash startup");

        let status = manager.status().await.unwrap();
        assert!(status.vault_locked);
        assert!(status
            .fallback_reason
            .as_deref()
            .unwrap_or("")
            .contains("重置保险箱"));

        let recovered = manager.reset_vault().await.unwrap();
        assert!(!recovered.vault_locked);
        manager
            .set_secret(provider_secret_name("p1"), "sk-after-reset".into())
            .await
            .unwrap();
        assert_eq!(
            manager
                .get_secret(provider_secret_name("p1"))
                .await
                .unwrap()
                .as_deref(),
            Some("sk-after-reset")
        );
    }
}
