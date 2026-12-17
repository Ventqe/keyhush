//! API key storage and lookup.
//!
//! Keys are stored in the OS keychain. On Windows that is the Windows
//! Credential Manager, using the same service and account names as the
//! keyhush CLI:
//!
//! - service: `keyhush`
//! - account: the provider ID (for example `groq`)
//!
//! The CLI uses `@napi-rs/keyring`, which wraps the same Rust keyring stack.
//! With the default Windows store configuration, `Entry::new(service, user)`
//! maps to the generic credential target `{user}.{service}`. The CLI and this
//! app therefore both address `groq.keyhush` for a Groq key.
//!
//! This app never writes keys to a plain file and never logs them. Environment
//! variables are checked first, matching the CLI's lookup order.

use std::collections::HashMap;
use std::fmt;
use std::sync::Mutex;

use crate::catalog::ProviderId;
use crate::error::{AppError, ErrorKind};

pub const KEYRING_SERVICE: &str = "keyhush";

/// Windows Credential Manager target name used by both the CLI and this app.
pub fn credential_target(provider: ProviderId) -> String {
    format!("{}.{}", provider.as_str(), KEYRING_SERVICE)
}

fn key_store_name() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "Windows Credential Manager"
    }
    #[cfg(not(target_os = "windows"))]
    {
        "OS keychain"
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum KeySource {
    /// An environment variable supplied the key. Contains only the variable name.
    Env(String),
    /// The key came from the OS keychain.
    Keychain,
}

/// A resolved API key. `Debug` never prints the key value.
#[derive(Clone, PartialEq, Eq)]
pub struct ResolvedKey {
    pub value: String,
    pub source: KeySource,
}

impl fmt::Debug for ResolvedKey {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("ResolvedKey")
            .field("value", &"<redacted>")
            .field("source", &self.source)
            .finish()
    }
}

pub trait KeyStore: Send + Sync {
    fn get(&self, provider: ProviderId) -> Result<Option<String>, AppError>;
    fn set(&self, provider: ProviderId, key: &str) -> Result<(), AppError>;
    fn delete(&self, provider: ProviderId) -> Result<bool, AppError>;
}

/// Real OS keychain store. On Windows this is the Windows Credential Manager.
#[derive(Clone, Copy, Debug, Default)]
pub struct OsKeyStore;

fn open_entry(provider: ProviderId, action: &str) -> Result<keyring::Entry, AppError> {
    keyring::Entry::new(KEYRING_SERVICE, provider.as_str())
        .map_err(|error| map_keyring_error(action, error))
}

fn map_keyring_error(action: &str, error: keyring::Error) -> AppError {
    let (detail, hint) = match error {
        keyring::Error::NoStorageAccess(_) => (
            "The key store is locked or access was denied.",
            "Unlock your key store and try again.",
        ),
        keyring::Error::NoDefaultStore => (
            "No key store is available on this system.",
            "Check that your key store is available and unlocked, then try again.",
        ),
        keyring::Error::PlatformFailure(_) => (
            "The key store is not available right now.",
            "Try again. If it keeps happening, check your user profile and key store.",
        ),
        keyring::Error::NotSupportedByStore(_) => (
            "This system does not support the key store.",
            "Set the provider key as an environment variable instead.",
        ),
        _ => (
            "The key store could not complete the request.",
            "Unlock your key store and try again.",
        ),
    };
    AppError::new(
        ErrorKind::KeyStore,
        format!("Could not {action} the key in {}. {detail}", key_store_name()),
    )
    .with_hint(hint)
}

impl KeyStore for OsKeyStore {
    fn get(&self, provider: ProviderId) -> Result<Option<String>, AppError> {
        let entry = open_entry(provider, "read")?;
        match entry.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(map_keyring_error("read", error)),
        }
    }

    fn set(&self, provider: ProviderId, key: &str) -> Result<(), AppError> {
        let key = normalize_api_key(key)?;
        let entry = open_entry(provider, "save")?;
        entry
            .set_password(&key)
            .map_err(|error| map_keyring_error("save", error))
    }

    fn delete(&self, provider: ProviderId) -> Result<bool, AppError> {
        let entry = open_entry(provider, "delete")?;
        match entry.delete_credential() {
            Ok(()) => Ok(true),
            Err(keyring::Error::NoEntry) => Ok(false),
            Err(error) => Err(map_keyring_error("delete", error)),
        }
    }
}

/// In-memory store for tests and previews. Never used by the real app.
#[derive(Default)]
pub struct MemoryKeyStore {
    inner: Mutex<HashMap<String, String>>,
}

impl MemoryKeyStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_key(provider: ProviderId, key: &str) -> Self {
        let store = Self::new();
        let _ = store.set(provider, key);
        store
    }

    fn lock(&self, action: &str) -> Result<std::sync::MutexGuard<'_, HashMap<String, String>>, AppError> {
        self.inner.lock().map_err(|_| {
            AppError::new(
                ErrorKind::KeyStore,
                format!("Could not {action} the key in the in-memory key store."),
            )
        })
    }
}

impl KeyStore for MemoryKeyStore {
    fn get(&self, provider: ProviderId) -> Result<Option<String>, AppError> {
        let guard = self.lock("read")?;
        Ok(guard.get(provider.as_str()).cloned())
    }

    fn set(&self, provider: ProviderId, key: &str) -> Result<(), AppError> {
        let key = normalize_api_key(key)?;
        let mut guard = self.lock("save")?;
        guard.insert(provider.as_str().to_string(), key);
        Ok(())
    }

    fn delete(&self, provider: ProviderId) -> Result<bool, AppError> {
        let mut guard = self.lock("delete")?;
        Ok(guard.remove(provider.as_str()).is_some())
    }
}

fn key_error(message: impl Into<String>) -> AppError {
    AppError::new(ErrorKind::KeyStore, message)
}

/// Validate and trim a pasted key. Errors never include the key itself.
pub fn normalize_api_key(raw: &str) -> Result<String, AppError> {
    let key = raw.trim();
    if key.is_empty() {
        return Err(key_error("No API key was entered."));
    }
    if key.chars().count() < 8 {
        return Err(key_error("That API key is too short. Paste the full key."));
    }
    if key.chars().count() > 4096 {
        return Err(key_error(
            "That API key is too long. Check that you pasted only the key.",
        ));
    }
    if key.chars().any(char::is_whitespace) {
        return Err(key_error(
            "An API key cannot contain spaces or line breaks. Check that you pasted only the key.",
        ));
    }
    if key.chars().any(char::is_control) {
        return Err(key_error(
            "The API key contains control characters. Paste it again.",
        ));
    }
    Ok(key.to_string())
}

/// First non-empty environment variable for a provider, in catalog order.
pub fn env_key_for(
    provider: ProviderId,
    env: &dyn Fn(&str) -> Option<String>,
) -> Option<(String, String)> {
    for name in provider.meta().env_vars.iter() {
        if let Some(value) = env(name) {
            if !value.trim().is_empty() {
                return Some((name.to_string(), value));
            }
        }
    }
    None
}

/// Environment lookup using the current process environment.
pub fn env_key_for_process(provider: ProviderId) -> Option<(String, String)> {
    env_key_for(provider, &|name| std::env::var(name).ok())
}

/// Resolve a key: environment variable first, then the OS keychain.
///
/// Local providers never use a key. Custom endpoints accept an optional key.
pub fn resolve_key(
    provider: ProviderId,
    store: &dyn KeyStore,
    env: &dyn Fn(&str) -> Option<String>,
) -> Result<Option<ResolvedKey>, AppError> {
    let meta = provider.meta();
    if !meta.requires_key && !meta.key_optional {
        return Ok(None);
    }

    if let Some((name, value)) = env_key_for(provider, env) {
        let key = normalize_api_key(&value).map_err(|error| {
            key_error(format!(
                "Environment variable {name} is not a valid API key: {}",
                error.message
            ))
        })?;
        return Ok(Some(ResolvedKey {
            value: key,
            source: KeySource::Env(name),
        }));
    }

    match store.get(provider)? {
        Some(value) => Ok(Some(ResolvedKey {
            value,
            source: KeySource::Keychain,
        })),
        None => Ok(None),
    }
}

/// Resolve a key using the current process environment.
pub fn resolve_key_from_process_env(
    provider: ProviderId,
    store: &dyn KeyStore,
) -> Result<Option<ResolvedKey>, AppError> {
    resolve_key(provider, store, &|name| std::env::var(name).ok())
}

/// Mask an API key for display. Mirrors `maskKey` in `src/security/secrets.ts`.
pub fn mask_key(raw: &str) -> String {
    if raw.is_empty() || raw.chars().count() < 12 {
        return "****".to_string();
    }
    let family = if raw.starts_with("sk-") {
        "sk-"
    } else if raw.starts_with("gsk_") {
        "gsk_"
    } else if raw.starts_with("AIza") {
        "AIza"
    } else {
        ""
    };
    let tail: String = {
        let chars: Vec<char> = raw.chars().collect();
        chars[chars.len() - 4..].iter().collect()
    };
    format!("{family}...{tail}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn no_env(_: &str) -> Option<String> {
        None
    }

    #[test]
    fn credential_target_matches_cli_keyring_naming() {
        assert_eq!(credential_target(ProviderId::Groq), "groq.keyhush");
        assert_eq!(credential_target(ProviderId::Openai), "openai.keyhush");
        assert_eq!(credential_target(ProviderId::Custom), "custom.keyhush");
        assert_eq!(KEYRING_SERVICE, "keyhush");
    }

    #[test]
    fn normalize_api_key_accepts_and_trims() {
        assert_eq!(
            normalize_api_key("  sk-test-12345678  ").unwrap(),
            "sk-test-12345678"
        );
        assert!(normalize_api_key("").is_err());
        assert!(normalize_api_key("   ").is_err());
        assert!(normalize_api_key("short").is_err());
        assert!(normalize_api_key("has space 12345").is_err());
        assert!(normalize_api_key("line\nbreak-12345").is_err());
        assert!(normalize_api_key("control\u{0007}char-12345").is_err());
        assert!(normalize_api_key(&"x".repeat(4097)).is_err());
        assert!(normalize_api_key(&"x".repeat(4096)).is_ok());
    }

    #[test]
    fn mask_key_matches_cli_examples() {
        assert_eq!(mask_key("sk-1234567890abcdef"), "sk-...cdef");
        assert_eq!(mask_key("gsk_1234567890abcdef"), "gsk_...cdef");
        assert_eq!(mask_key("AIza1234567890abcdef"), "AIza...cdef");
        assert_eq!(mask_key("custom-token-1234"), "...1234");
        assert_eq!(mask_key("short"), "****");
        assert_eq!(mask_key(""), "****");
    }

    #[test]
    fn env_key_wins_over_keychain() {
        let store = MemoryKeyStore::with_key(ProviderId::Groq, "keychain-key-123");
        let env = |name: &str| {
            if name == "KEYHUSH_GROQ_API_KEY" {
                Some("env-key-123456".to_string())
            } else {
                None
            }
        };
        let resolved = resolve_key(ProviderId::Groq, &store, &env)
            .unwrap()
            .expect("env key");
        assert_eq!(resolved.value, "env-key-123456");
        assert_eq!(
            resolved.source,
            KeySource::Env("KEYHUSH_GROQ_API_KEY".to_string())
        );

        let from_store = resolve_key(ProviderId::Groq, &store, &no_env)
            .unwrap()
            .expect("keychain key");
        assert_eq!(from_store.value, "keychain-key-123");
        assert_eq!(from_store.source, KeySource::Keychain);
    }

    #[test]
    fn standard_env_var_is_used_when_namespaced_is_missing() {
        let store = MemoryKeyStore::new();
        let env = |name: &str| {
            if name == "GROQ_API_KEY" {
                Some("standard-env-key-123".to_string())
            } else {
                None
            }
        };
        let resolved = resolve_key(ProviderId::Groq, &store, &env)
            .unwrap()
            .expect("standard env key");
        assert_eq!(resolved.source, KeySource::Env("GROQ_API_KEY".to_string()));
    }

    #[test]
    fn invalid_env_key_does_not_leak_value() {
        let store = MemoryKeyStore::new();
        let env = |name: &str| {
            if name == "KEYHUSH_GROQ_API_KEY" {
                Some("bad key with spaces".to_string())
            } else {
                None
            }
        };
        let error = resolve_key(ProviderId::Groq, &store, &env).unwrap_err();
        assert_eq!(error.kind, ErrorKind::KeyStore);
        assert!(error.message.contains("KEYHUSH_GROQ_API_KEY"));
        assert!(!error.message.contains("bad key with spaces"));
        assert!(!error.message.contains("bad key"));
        assert!(error.hint.is_none());
    }

    #[test]
    fn local_providers_never_resolve_a_key() {
        let store = MemoryKeyStore::with_key(ProviderId::Ollama, "local-key-12345");
        let env = |_: &str| Some("env-key-123456".to_string());
        assert_eq!(resolve_key(ProviderId::Ollama, &store, &env).unwrap(), None);
        assert_eq!(resolve_key(ProviderId::Lmstudio, &store, &env).unwrap(), None);
        assert_eq!(resolve_key(ProviderId::Llamacpp, &store, &env).unwrap(), None);
    }

    #[test]
    fn custom_endpoint_key_is_optional() {
        let store = MemoryKeyStore::new();
        assert_eq!(resolve_key(ProviderId::Custom, &store, &no_env).unwrap(), None);

        let env = |name: &str| {
            if name == "KEYHUSH_CUSTOM_API_KEY" {
                Some("custom-key-12345".to_string())
            } else {
                None
            }
        };
        let resolved = resolve_key(ProviderId::Custom, &store, &env)
            .unwrap()
            .expect("custom key");
        assert_eq!(resolved.value, "custom-key-12345");
        assert_eq!(
            resolved.source,
            KeySource::Env("KEYHUSH_CUSTOM_API_KEY".to_string())
        );
    }

    #[test]
    fn memory_store_get_set_delete() {
        let store = MemoryKeyStore::new();
        assert_eq!(store.get(ProviderId::Groq).unwrap(), None);
        assert!(!store.delete(ProviderId::Groq).unwrap());
        store.set(ProviderId::Groq, "  gsk_1234567890abcdef  ").unwrap();
        assert_eq!(
            store.get(ProviderId::Groq).unwrap().as_deref(),
            Some("gsk_1234567890abcdef")
        );
        assert!(store.set(ProviderId::Groq, "short").is_err());
        assert!(store.delete(ProviderId::Groq).unwrap());
        assert_eq!(store.get(ProviderId::Groq).unwrap(), None);
    }

    #[test]
    fn resolved_key_debug_redacts_value() {
        let resolved = ResolvedKey {
            value: "sk-super-secret-value-1234".to_string(),
            source: KeySource::Keychain,
        };
        let debug = format!("{resolved:?}");
        assert!(debug.contains("<redacted>"));
        assert!(!debug.contains("sk-super-secret-value-1234"));
        assert!(!debug.contains("1234"));
    }

    #[test]
    fn env_key_for_skips_empty_values() {
        let env = |name: &str| match name {
            "KEYHUSH_GROQ_API_KEY" => Some("   ".to_string()),
            "GROQ_API_KEY" => Some("gsk_1234567890abcdef".to_string()),
            _ => None,
        };
        let found = env_key_for(ProviderId::Groq, &env).expect("fallback env var");
        assert_eq!(found.0, "GROQ_API_KEY");
        assert_eq!(found.1, "gsk_1234567890abcdef");
    }
}
