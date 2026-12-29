use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use argon2::Argon2;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use rand::rngs::OsRng;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::error::{AppError, AppResult};
use crate::models::VaultProtectionMode;

const VAULT_VERSION: u32 = 1;
const VAULT_KDF: &str = "argon2id-v19";
const VAULT_CIPHER: &str = "aes-256-gcm";
const VAULT_AAD_PREFIX: &str = "scholarmind-desktop-vault-v1:";
const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 12;

#[derive(Debug, Serialize, Deserialize)]
struct VaultEnvelope {
    version: u32,
    mode: VaultProtectionMode,
    kdf: String,
    cipher: String,
    salt: String,
    nonce: String,
    ciphertext: String,
}

#[derive(Debug, Serialize, Deserialize, Default)]
struct VaultPayload {
    secrets: BTreeMap<String, String>,
}

pub struct EncryptedVault {
    path: PathBuf,
    app_data_dir: PathBuf,
    mode: VaultProtectionMode,
    passphrase: Option<Zeroizing<String>>,
    /// In-memory cache of decrypted entries (only when unlocked).
    entries: Option<BTreeMap<String, String>>,
    /// Non-fatal startup open/decrypt error (allows UI to open and let user reset vault).
    load_error: Option<String>,
}

impl EncryptedVault {
    pub fn open(app_data_dir: impl AsRef<Path>) -> AppResult<Self> {
        let app_data_dir = app_data_dir.as_ref().to_path_buf();
        fs::create_dir_all(&app_data_dir)?;
        let path = app_data_dir.join("secrets.vault.enc");

        if !path.exists() {
            return Ok(Self {
                path,
                app_data_dir,
                mode: VaultProtectionMode::MachineDerived,
                passphrase: None,
                entries: Some(BTreeMap::new()),
                load_error: None,
            });
        }

        let envelope = match read_envelope(&path) {
            Ok(env) => env,
            Err(err) => {
                log::warn!("EncryptedVault envelope corrupted on startup: {}", err);
                return Ok(Self {
                    path,
                    app_data_dir,
                    mode: VaultProtectionMode::MachineDerived,
                    passphrase: None,
                    entries: None,
                    load_error: Some(format!(
                        "加密本地保险箱文件已损坏，请前往「设置 → 安全与诊断」点击重置保险箱：{err}"
                    )),
                });
            }
        };
        match envelope.mode {
            VaultProtectionMode::MachineDerived => {
                let material = machine_key_material(&app_data_dir);
                match decrypt_envelope(&envelope, material.as_bytes()) {
                    Ok(payload) => Ok(Self {
                        path,
                        app_data_dir,
                        mode: VaultProtectionMode::MachineDerived,
                        passphrase: None,
                        entries: Some(payload.secrets),
                        load_error: None,
                    }),
                    Err(err) => {
                        log::warn!(
                            "EncryptedVault machine-derived decrypt failed on startup: {}",
                            err
                        );
                        Ok(Self {
                            path,
                            app_data_dir,
                            mode: VaultProtectionMode::MachineDerived,
                            passphrase: None,
                            entries: None,
                            load_error: Some(format!(
                                "加密本地保险箱解密失败（可能因设备指纹变更或文件被篡改），请前往「设置 → 安全与诊断」点击重置保险箱：{err}"
                            )),
                        })
                    }
                }
            }
            VaultProtectionMode::MasterPassphrase => Ok(Self {
                path,
                app_data_dir,
                mode: VaultProtectionMode::MasterPassphrase,
                passphrase: None,
                entries: None,
                load_error: None,
            }),
        }
    }

    pub fn load_error(&self) -> Option<&str> {
        self.load_error.as_deref()
    }

    pub fn mode(&self) -> VaultProtectionMode {
        self.mode
    }

    pub fn is_locked(&self) -> bool {
        self.entries.is_none()
    }

    pub fn file_exists(&self) -> bool {
        self.path.exists()
    }

    pub fn unlock(&mut self, passphrase: &str) -> AppResult<()> {
        if self.mode != VaultProtectionMode::MasterPassphrase {
            return Err(AppError::Validation(
                "当前为本机自动加密模式，无需主口令解锁；如保险箱已损坏请直接重置保险箱".into(),
            ));
        }
        if passphrase.is_empty() {
            return Err(AppError::Validation("主口令不能为空".into()));
        }
        if !self.path.exists() {
            self.passphrase = Some(Zeroizing::new(passphrase.to_string()));
            self.entries = Some(BTreeMap::new());
            return Ok(());
        }
        let envelope = read_envelope(&self.path)?;
        let payload = decrypt_envelope(&envelope, passphrase.as_bytes())?;
        self.passphrase = Some(Zeroizing::new(passphrase.to_string()));
        self.entries = Some(payload.secrets);
        Ok(())
    }

    pub fn set_protection_mode(
        &mut self,
        mode: VaultProtectionMode,
        passphrase: Option<String>,
    ) -> AppResult<()> {
        if self.entries.is_none() {
            return Err(AppError::SecretStore(
                "本地保险箱当前已锁定，请先解锁后再更改保护模式".into(),
            ));
        }

        match mode {
            VaultProtectionMode::MachineDerived => {
                self.mode = VaultProtectionMode::MachineDerived;
                self.passphrase = None;
            }
            VaultProtectionMode::MasterPassphrase => {
                let pass = passphrase.unwrap_or_default();
                if pass.chars().count() < 6 {
                    return Err(AppError::Validation("主口令长度至少需要 6 个字符".into()));
                }
                self.mode = VaultProtectionMode::MasterPassphrase;
                self.passphrase = Some(Zeroizing::new(pass));
            }
        }

        self.persist()
    }

    pub fn get(&self, key: &str) -> AppResult<Option<String>> {
        let entries = self
            .entries
            .as_ref()
            .ok_or_else(|| AppError::SecretStore("加密本地保险箱已锁定，请先输入主口令解锁".into()))?;
        Ok(entries.get(key).cloned())
    }

    pub fn has(&self, key: &str) -> AppResult<bool> {
        let entries = self
            .entries
            .as_ref()
            .ok_or_else(|| AppError::SecretStore("加密本地保险箱已锁定，请先输入主口令解锁".into()))?;
        Ok(entries.get(key).is_some_and(|v| !v.is_empty()))
    }

    pub fn set(&mut self, key: &str, value: &str) -> AppResult<()> {
        let entries = self
            .entries
            .as_mut()
            .ok_or_else(|| AppError::SecretStore("加密本地保险箱已锁定，请先输入主口令解锁".into()))?;
        entries.insert(key.to_string(), value.to_string());
        self.persist()
    }

    pub fn delete(&mut self, key: &str) -> AppResult<()> {
        let Some(entries) = self.entries.as_mut() else {
            return Ok(());
        };
        if entries.remove(key).is_some() {
            self.persist()?;
        }
        Ok(())
    }

    pub fn reset(&mut self) -> AppResult<()> {
        if self.path.exists() {
            fs::remove_file(&self.path)?;
        }
        self.mode = VaultProtectionMode::MachineDerived;
        self.passphrase = None;
        self.entries = Some(BTreeMap::new());
        self.load_error = None;
        Ok(())
    }

    fn persist(&self) -> AppResult<()> {
        let entries = self
            .entries
            .as_ref()
            .ok_or_else(|| AppError::SecretStore("无法保存已锁定的保险箱".into()))?;

        let payload = VaultPayload {
            secrets: entries.clone(),
        };

        let key_material = match self.mode {
            VaultProtectionMode::MachineDerived => machine_key_material(&self.app_data_dir),
            VaultProtectionMode::MasterPassphrase => {
                let pass = self.passphrase.as_ref().ok_or_else(|| {
                    AppError::SecretStore("缺少保险箱主口令，无法加密保存".into())
                })?;
                Zeroizing::new(pass.as_str().to_string())
            }
        };

        let envelope = encrypt_payload(&payload, self.mode, key_material.as_bytes())?;
        let serialized = serde_json::to_vec_pretty(&envelope)?;
        write_file_atomic_0600(&self.path, &serialized)?;
        Ok(())
    }
}

fn read_envelope(path: &Path) -> AppResult<VaultEnvelope> {
    let raw = fs::read(path)?;
    let envelope: VaultEnvelope = serde_json::from_slice(&raw)
        .map_err(|err| AppError::SecretStore(format!("保险箱文件格式已损坏: {err}")))?;
    if envelope.version != VAULT_VERSION {
        return Err(AppError::SecretStore(format!(
            "不支持的保险箱版本: {}",
            envelope.version
        )));
    }
    if envelope.kdf != VAULT_KDF || envelope.cipher != VAULT_CIPHER {
        return Err(AppError::SecretStore("保险箱加密算法标识异常".into()));
    }
    Ok(envelope)
}

fn derive_key(secret_material: &[u8], salt: &[u8]) -> AppResult<Zeroizing<[u8; 32]>> {
    let mut key = Zeroizing::new([0u8; 32]);
    Argon2::default()
        .hash_password_into(secret_material, salt, key.as_mut())
        .map_err(|err| AppError::SecretStore(format!("密钥派生失败: {err}")))?;
    Ok(key)
}

fn aad_for_mode(mode: VaultProtectionMode) -> Vec<u8> {
    let tag = match mode {
        VaultProtectionMode::MachineDerived => "machine_derived",
        VaultProtectionMode::MasterPassphrase => "master_passphrase",
    };
    format!("{VAULT_AAD_PREFIX}{tag}").into_bytes()
}

fn encrypt_payload(
    payload: &VaultPayload,
    mode: VaultProtectionMode,
    secret_material: &[u8],
) -> AppResult<VaultEnvelope> {
    let mut salt = [0u8; SALT_LEN];
    let mut nonce_bytes = [0u8; NONCE_LEN];
    OsRng.fill_bytes(&mut salt);
    OsRng.fill_bytes(&mut nonce_bytes);

    let key = derive_key(secret_material, &salt)?;
    let cipher = Aes256Gcm::new_from_slice(key.as_ref())
        .map_err(|err| AppError::SecretStore(format!("初始化 AES-GCM 失败: {err}")))?;

    let plaintext = Zeroizing::new(serde_json::to_vec(payload)?);
    let aad = aad_for_mode(mode);
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(
            nonce,
            Payload {
                msg: plaintext.as_ref(),
                aad: &aad,
            },
        )
        .map_err(|err| AppError::SecretStore(format!("保险箱加密失败: {err}")))?;

    Ok(VaultEnvelope {
        version: VAULT_VERSION,
        mode,
        kdf: VAULT_KDF.to_string(),
        cipher: VAULT_CIPHER.to_string(),
        salt: BASE64.encode(salt),
        nonce: BASE64.encode(nonce_bytes),
        ciphertext: BASE64.encode(ciphertext),
    })
}

fn decrypt_envelope(envelope: &VaultEnvelope, secret_material: &[u8]) -> AppResult<VaultPayload> {
    let salt = BASE64
        .decode(&envelope.salt)
        .map_err(|_| AppError::SecretStore("保险箱 salt 编码无效".into()))?;
    let nonce_bytes = BASE64
        .decode(&envelope.nonce)
        .map_err(|_| AppError::SecretStore("保险箱 nonce 编码无效".into()))?;
    let ciphertext = BASE64
        .decode(&envelope.ciphertext)
        .map_err(|_| AppError::SecretStore("保险箱密文编码无效".into()))?;

    if salt.len() != SALT_LEN || nonce_bytes.len() != NONCE_LEN {
        return Err(AppError::SecretStore("保险箱加密参数长度异常".into()));
    }

    let key = derive_key(secret_material, &salt)?;
    let cipher = Aes256Gcm::new_from_slice(key.as_ref())
        .map_err(|err| AppError::SecretStore(format!("初始化 AES-GCM 失败: {err}")))?;

    let aad = aad_for_mode(envelope.mode);
    let nonce = Nonce::from_slice(&nonce_bytes);
    let plaintext = cipher
        .decrypt(
            nonce,
            Payload {
                msg: &ciphertext,
                aad: &aad,
            },
        )
        .map_err(|_| {
            AppError::SecretStore(
                "保险箱解密失败：口令错误、设备指纹变化或密文已被篡改".into(),
            )
        })?;
    let plaintext = Zeroizing::new(plaintext);

    serde_json::from_slice(plaintext.as_ref())
        .map_err(|err| AppError::SecretStore(format!("保险箱明文结构解析失败: {err}")))
}

fn machine_key_material(app_data_dir: &Path) -> Zeroizing<String> {
    let mut hasher = Sha256::new();
    hasher.update(b"com.scholarmind.desktop::machine-vault-v2::");
    hasher.update(app_data_dir.to_string_lossy().as_bytes());
    hasher.update(b"::");

    if let Some(hw_id) = read_machine_id() {
        hasher.update(hw_id.as_bytes());
    }
    hasher.update(b"::");
    if let Ok(user) = std::env::var("USER").or_else(|_| std::env::var("USERNAME")) {
        hasher.update(user.as_bytes());
    }

    let digest = hasher.finalize();
    Zeroizing::new(BASE64.encode(digest))
}

fn read_machine_id() -> Option<String> {
    #[cfg(target_os = "linux")]
    {
        for candidate in ["/etc/machine-id", "/var/lib/dbus/machine-id"] {
            if let Ok(content) = fs::read_to_string(candidate) {
                let trimmed = content.trim();
                if !trimmed.is_empty() {
                    return Some(trimmed.to_string());
                }
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(output) = std::process::Command::new("ioreg")
            .args(["-rd1", "-c", "IOPlatformExpertDevice"])
            .output()
        {
            if output.status.success() {
                let stdout = String::from_utf8_lossy(&output.stdout);
                for line in stdout.lines() {
                    if line.contains("IOPlatformUUID") {
                        if let Some(val) = line.split('"').nth(3) {
                            let trimmed = val.trim();
                            if !trimmed.is_empty() {
                                return Some(trimmed.to_string());
                            }
                        }
                    }
                }
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Ok(output) = std::process::Command::new("reg")
            .args([
                "query",
                r"HKLM\SOFTWARE\Microsoft\Cryptography",
                "/v",
                "MachineGuid",
            ])
            .output()
        {
            if output.status.success() {
                let stdout = String::from_utf8_lossy(&output.stdout);
                for line in stdout.lines() {
                    if line.contains("MachineGuid") {
                        if let Some(val) = line.split_whitespace().last() {
                            let trimmed = val.trim();
                            if !trimmed.is_empty() {
                                return Some(trimmed.to_string());
                            }
                        }
                    }
                }
            }
        }
        if let Ok(profile) = std::env::var("USERPROFILE") {
            if !profile.trim().is_empty() {
                return Some(profile);
            }
        }
    }

    None
}

fn write_file_atomic_0600(target: &Path, bytes: &[u8]) -> AppResult<()> {
    let parent = target
        .parent()
        .ok_or_else(|| AppError::Io("无效的保险箱路径".into()))?;
    fs::create_dir_all(parent)?;

    let tmp_name = format!(
        ".{}.tmp.{}",
        target
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("secrets.vault.enc"),
        uuid::Uuid::now_v7()
    );
    let tmp_path = parent.join(tmp_name);

    let mut file = create_restricted_file(&tmp_path)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);

    fs::rename(&tmp_path, target)?;
    Ok(())
}

#[cfg(unix)]
fn create_restricted_file(path: &Path) -> AppResult<File> {
    use std::os::unix::fs::OpenOptionsExt;

    OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .map_err(Into::into)
}

#[cfg(not(unix))]
fn create_restricted_file(path: &Path) -> AppResult<File> {
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(Into::into)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn vault_roundtrip_persistence_and_delete() {
        let dir = tempdir().unwrap();
        {
            let mut vault = EncryptedVault::open(dir.path()).unwrap();
            assert!(!vault.is_locked());
            vault.set("provider:abc", "sk-secret-12345").unwrap();
            vault.set("pubmed:api_key", "ncbi-999").unwrap();
            assert_eq!(
                vault.get("provider:abc").unwrap().as_deref(),
                Some("sk-secret-12345")
            );
            assert!(vault.has("pubmed:api_key").unwrap());
        }

        // Raw file must NOT contain plaintext secret
        let vault_file = dir.path().join("secrets.vault.enc");
        let raw = fs::read_to_string(&vault_file).unwrap();
        assert!(!raw.contains("sk-secret-12345"));
        assert!(!raw.contains("ncbi-999"));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&vault_file).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        // Reload and verify persistence + deletion
        {
            let mut vault = EncryptedVault::open(dir.path()).unwrap();
            assert_eq!(
                vault.get("provider:abc").unwrap().as_deref(),
                Some("sk-secret-12345")
            );
            vault.delete("provider:abc").unwrap();
            assert_eq!(vault.get("provider:abc").unwrap(), None);
            assert!(!vault.has("provider:abc").unwrap());
        }

        {
            let vault = EncryptedVault::open(dir.path()).unwrap();
            assert_eq!(vault.get("provider:abc").unwrap(), None);
            assert_eq!(vault.get("pubmed:api_key").unwrap().as_deref(), Some("ncbi-999"));
        }
    }

    #[test]
    fn vault_detects_tampering() {
        let dir = tempdir().unwrap();
        let mut vault = EncryptedVault::open(dir.path()).unwrap();
        vault.set("easyscholar:secret_key", "es-key-xyz").unwrap();

        let vault_file = dir.path().join("secrets.vault.enc");
        let mut envelope: VaultEnvelope =
            serde_json::from_slice(&fs::read(&vault_file).unwrap()).unwrap();
        let mut ct = BASE64.decode(&envelope.ciphertext).unwrap();
        ct[0] ^= 0xFF;
        envelope.ciphertext = BASE64.encode(ct);
        fs::write(&vault_file, serde_json::to_vec(&envelope).unwrap()).unwrap();

        let mut reopened = EncryptedVault::open(dir.path()).unwrap();
        // Tampered vault must NOT crash startup; instead it enters locked recovery state with load_error
        assert!(reopened.is_locked());
        assert!(reopened.load_error().is_some());
        assert!(reopened.get("easyscholar:secret_key").is_err());

        // H7: machine_derived mode must REJECT passphrase unlock instead of returning Ok(())!
        let unlock_err = reopened.unlock("any-passphrase").unwrap_err();
        assert!(matches!(unlock_err, AppError::Validation(_)));
        assert!(unlock_err.to_string().contains("本机自动加密模式"));
        assert!(reopened.is_locked());

        // Resetting recovers cleanly
        reopened.reset().unwrap();
        assert!(!reopened.is_locked());
        assert!(reopened.load_error().is_none());
        reopened.set("easyscholar:secret_key", "es-recovered").unwrap();
        assert_eq!(
            reopened.get("easyscholar:secret_key").unwrap().as_deref(),
            Some("es-recovered")
        );
    }

    #[test]
    fn vault_master_passphrase_protection_and_wrong_passphrase() {
        let dir = tempdir().unwrap();
        {
            let mut vault = EncryptedVault::open(dir.path()).unwrap();
            vault
                .set_protection_mode(
                    VaultProtectionMode::MasterPassphrase,
                    Some("ScholarMind#2026".into()),
                )
                .unwrap();
            vault.set("provider:p1", "sk-passphrase-protected").unwrap();
        }

        let mut reopened = EncryptedVault::open(dir.path()).unwrap();
        assert!(reopened.is_locked());
        assert!(reopened.get("provider:p1").is_err());
        assert!(reopened.unlock("wrong-pass").is_err());
        reopened.unlock("ScholarMind#2026").unwrap();
        assert!(!reopened.is_locked());
        assert_eq!(
            reopened.get("provider:p1").unwrap().as_deref(),
            Some("sk-passphrase-protected")
        );
    }
}
