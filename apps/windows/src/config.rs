//! Config loading and saving that stays compatible with the keyhush CLI.
//!
//! The CLI stores non-secret settings in `<config dir>/config.json`. Keys are
//! never written here: they live in the OS keychain (Windows Credential
//! Manager on Windows). Unknown top-level fields from the CLI config (theme,
//! accessibility, spend caps, multi-model pairs, ...) are preserved so the
//! desktop app never drops settings it does not edit.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Component, Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::catalog::{validate_custom_base_url, ProviderId, PROVIDER_IDS};
use crate::error::{AppError, ErrorKind};

pub const CONFIG_VERSION: u32 = 1;

const KNOWN_TOP_LEVEL: [&str; 4] = ["version", "provider", "models", "customBaseUrl"];

#[derive(Clone, Debug, PartialEq)]
pub struct Config {
    pub provider: ProviderId,
    /// Last chosen model for each provider. Keys are never stored here.
    pub models: BTreeMap<String, String>,
    /// Only used by the "custom" provider. Validated when saved or loaded.
    pub custom_base_url: Option<String>,
    /// Non-secret CLI settings this app does not edit, kept as-is.
    pub extra: Map<String, Value>,
}

impl Config {
    /// The same starting point as the CLI's `createDefaultConfig()`.
    pub fn default_config() -> Self {
        let mut models = BTreeMap::new();
        for id in PROVIDER_IDS {
            if let Some(model) = id.default_model() {
                models.insert(id.as_str().to_string(), model.to_string());
            }
        }
        let mut extra = Map::new();
        extra.insert("accessible".to_string(), Value::Bool(false));
        Self {
            provider: ProviderId::Openai,
            models,
            custom_base_url: None,
            extra,
        }
    }

    /// The active model, or the provider's default when none is saved.
    pub fn active_model(&self) -> Option<String> {
        self.model_for(self.provider)
    }

    /// The saved model for a provider, or its catalog default.
    pub fn model_for(&self, provider: ProviderId) -> Option<String> {
        self.models
            .get(provider.as_str())
            .map(|model| model.trim())
            .filter(|model| !model.is_empty())
            .map(str::to_string)
            .or_else(|| provider.default_model().map(|model| model.to_string()))
    }

    /// Switch provider without losing the model chosen for each provider.
    pub fn set_provider(&mut self, provider: ProviderId) {
        self.provider = provider;
        let has_model = self
            .models
            .get(provider.as_str())
            .map(|model| !model.trim().is_empty())
            .unwrap_or(false);
        if !has_model {
            if let Some(default_model) = provider.default_model() {
                self.models
                    .insert(provider.as_str().to_string(), default_model.to_string());
            }
        }
    }

    /// Set the saved model for a provider (not only the active one).
    pub fn set_model(&mut self, provider: ProviderId, model: &str) -> Result<(), AppError> {
        let trimmed = model.trim();
        if trimmed.is_empty() {
            return Err(config_error("Model ID cannot be empty."));
        }
        if trimmed.chars().count() > 300 || trimmed.contains('\r') || trimmed.contains('\n') {
            return Err(config_error("That model ID is not valid."));
        }
        self.models
            .insert(provider.as_str().to_string(), trimmed.to_string());
        Ok(())
    }

    /// Set or clear the custom OpenAI-compatible base URL.
    pub fn set_custom_base_url(&mut self, url: Option<&str>) -> Result<(), AppError> {
        match url.map(str::trim).filter(|value| !value.is_empty()) {
            Some(value) => {
                let normalized = validate_custom_base_url(value)
                    .map_err(|reason| config_error(format!("That custom base URL is not valid: {reason}")))?;
                self.custom_base_url = Some(normalized);
            }
            None => self.custom_base_url = None,
        }
        Ok(())
    }

    /// Serialize to the CLI's `config.json` shape. Never includes API keys.
    pub fn to_json_string(&self) -> String {
        let mut object = Map::new();
        object.insert("version".to_string(), json!(CONFIG_VERSION));
        object.insert("provider".to_string(), json!(self.provider.as_str()));

        let mut models = Map::new();
        for (provider, model) in &self.models {
            models.insert(provider.clone(), Value::String(model.clone()));
        }
        object.insert("models".to_string(), Value::Object(models));

        if let Some(url) = &self.custom_base_url {
            object.insert("customBaseUrl".to_string(), Value::String(url.clone()));
        }

        for (key, value) in &self.extra {
            if KNOWN_TOP_LEVEL.contains(&key.as_str()) {
                continue;
            }
            object.insert(key.clone(), value.clone());
        }

        let mut text = serde_json::to_string_pretty(&Value::Object(object))
            .expect("serializing a JSON value cannot fail");
        text.push('\n');
        text
    }

    /// Parse and validate a `config.json` document. Errors never include file contents.
    pub fn from_json_str(text: &str) -> Result<Self, AppError> {
        let parsed: Value = serde_json::from_str(text).map_err(|_| {
            config_error("The config file is not valid JSON. Fix it or move it aside, then try again.")
        })?;
        Self::from_value(parsed)
    }

    fn from_value(value: Value) -> Result<Self, AppError> {
        let Value::Object(mut object) = value else {
            return Err(config_error(
                "The config file is not a JSON object. Fix it or move it aside, then try again.",
            ));
        };

        let version = object.remove("version");
        if version.as_ref().and_then(Value::as_u64) != Some(u64::from(CONFIG_VERSION)) {
            return Err(config_error(format!(
                "Unsupported config version. This app expects version {CONFIG_VERSION}. Fix the config file or move it aside, then try again."
            )));
        }

        let provider = match object.remove("provider") {
            Some(Value::String(raw)) => canonical_provider(&raw).ok_or_else(|| {
                config_error("The config file has an unknown provider. Choose a provider in Settings to replace it.")
            })?,
            _ => {
                return Err(config_error(
                    "The config file has an unknown provider. Choose a provider in Settings to replace it.",
                ));
            }
        };

        let models_value = object.remove("models").ok_or_else(|| {
            config_error("The config file has no valid models list. Choose a model in Settings to replace it.")
        })?;
        let Value::Object(models_object) = models_value else {
            return Err(config_error(
                "The config file has no valid models list. Choose a model in Settings to replace it.",
            ));
        };

        let mut models = BTreeMap::new();
        for (key, value) in models_object {
            if canonical_provider(&key).is_none() {
                return Err(config_error(
                    "The config file lists an unknown provider. Choose a provider in Settings to replace it.",
                ));
            }
            let Value::String(raw_model) = value else {
                return Err(config_error(format!(
                    "The config file has an invalid model for {key}. Choose a model in Settings to replace it."
                )));
            };
            let trimmed = raw_model.trim();
            if trimmed.is_empty()
                || trimmed.chars().count() > 300
                || trimmed.contains('\r')
                || trimmed.contains('\n')
            {
                return Err(config_error(format!(
                    "The config file has an invalid model for {key}. Choose a model in Settings to replace it."
                )));
            }
            models.insert(key, trimmed.to_string());
        }

        let custom_base_url = match object.remove("customBaseUrl") {
            None => None,
            Some(Value::String(raw)) => {
                let normalized = validate_custom_base_url(&raw).map_err(|reason| {
                    config_error(format!("The config file has an invalid custom base URL: {reason}"))
                })?;
                Some(normalized)
            }
            Some(_) => {
                return Err(config_error(
                    "The config file has an invalid custom base URL. Choose Custom endpoint in Settings to replace it.",
                ));
            }
        };

        Ok(Self {
            provider,
            models,
            custom_base_url,
            extra: object,
        })
    }
}

fn canonical_provider(value: &str) -> Option<ProviderId> {
    ProviderId::parse(value).filter(|provider| provider.as_str() == value)
}

fn config_error(message: impl Into<String>) -> AppError {
    AppError::new(ErrorKind::Config, message)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConfigPaths {
    pub config_dir: PathBuf,
    pub config_file: PathBuf,
    /// Kept for reference only. The desktop app never writes keys to this file.
    pub credentials_file: PathBuf,
}

/// Build paths for a config folder without applying the repo guard.
pub fn paths_for_dir(dir: PathBuf) -> ConfigPaths {
    ConfigPaths {
        config_file: dir.join("config.json"),
        credentials_file: dir.join("credentials.json"),
        config_dir: dir,
    }
}

/// Normalize a config folder and refuse folders inside a Git repository.
pub fn paths_for_config_dir(dir: PathBuf) -> Result<ConfigPaths, AppError> {
    let dir = normalize_path(&dir);
    if find_git_root(&dir).is_some() {
        return Err(AppError::new(
            ErrorKind::Config,
            format!(
                "Refusing to use a config folder inside a project or Git repository: {}",
                dir.display()
            ),
        )
        .with_hint("Unset KEYHUSH_CONFIG_DIR or choose a folder outside the project."));
    }
    Ok(paths_for_dir(dir))
}

/// Resolve the config folder the same way as the CLI, including `KEYHUSH_CONFIG_DIR`.
pub fn resolve_config_paths() -> Result<ConfigPaths, AppError> {
    let dir = match env_nonempty("KEYHUSH_CONFIG_DIR") {
        Some(override_dir) => {
            let raw = PathBuf::from(override_dir.trim());
            if raw.is_absolute() {
                raw
            } else {
                std::env::current_dir()
                    .unwrap_or_else(|_| PathBuf::from("."))
                    .join(raw)
            }
        }
        None => default_config_dir(),
    };
    paths_for_config_dir(dir)
}

/// OS user config folder for keyhush, matching `src/config/paths.ts`.
pub fn default_config_dir() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        if let Some(appdata) = env_nonempty("APPDATA") {
            return PathBuf::from(appdata).join("keyhush");
        }
        if let Some(home) = home_dir() {
            return home.join("AppData").join("Roaming").join("keyhush");
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Some(home) = home_dir() {
            return home
                .join("Library")
                .join("Application Support")
                .join("keyhush");
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Some(xdg) = env_nonempty("XDG_CONFIG_HOME") {
            return PathBuf::from(xdg).join("keyhush");
        }
        if let Some(home) = home_dir() {
            return home.join(".config").join("keyhush");
        }
    }
    #[allow(unreachable_code)]
    std::env::temp_dir().join("keyhush")
}

/// Load `config.json`. Returns `None` when the file does not exist yet.
pub fn load_config(paths: &ConfigPaths) -> Result<Option<Config>, AppError> {
    let text = match fs::read_to_string(&paths.config_file) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => {
            return Err(AppError::new(
                ErrorKind::Config,
                format!("Could not read the config file: {}", paths.config_file.display()),
            )
            .with_hint("Check that the file is readable, then try again."));
        }
    };

    match Config::from_json_str(&text) {
        Ok(config) => Ok(Some(config)),
        Err(mut error) => {
            error.message = format!("{} ({})", error.message, paths.config_file.display());
            Err(error)
        }
    }
}

/// Save `config.json` atomically. The file never contains API keys.
pub fn save_config(paths: &ConfigPaths, config: &Config) -> Result<(), AppError> {
    let json = config.to_json_string();
    if let Err(mut error) = Config::from_json_str(&json) {
        error.message = format!("{} ({})", error.message, paths.config_file.display());
        return Err(error);
    }

    fs::create_dir_all(&paths.config_dir).map_err(|_| {
        AppError::new(
            ErrorKind::Config,
            format!("Could not create the config folder: {}", paths.config_dir.display()),
        )
        .with_hint("Check that you can write to this folder, then try again.")
    })?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&paths.config_dir, fs::Permissions::from_mode(0o700));
    }

    let unique = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let temp_file = paths
        .config_dir
        .join(format!(".config.json.tmp-{}-{unique}", std::process::id()));

    if fs::write(&temp_file, json.as_bytes()).is_err() {
        let _ = fs::remove_file(&temp_file);
        return Err(AppError::new(
            ErrorKind::Config,
            format!("Could not write the config file: {}", paths.config_file.display()),
        )
        .with_hint("Check that you can write to this folder, then try again."));
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&temp_file, fs::Permissions::from_mode(0o600));
    }

    if fs::rename(&temp_file, &paths.config_file).is_err() {
        let _ = fs::remove_file(&temp_file);
        return Err(AppError::new(
            ErrorKind::Config,
            format!("Could not save the config file: {}", paths.config_file.display()),
        )
        .with_hint("Close any program using the file, then try again."));
    }

    Ok(())
}

fn env_nonempty(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .filter(|value| !value.trim().is_empty())
}

#[cfg(target_os = "windows")]
fn home_dir() -> Option<PathBuf> {
    env_nonempty("USERPROFILE")
        .or_else(|| env_nonempty("HOME"))
        .map(PathBuf::from)
}

#[cfg(not(target_os = "windows"))]
fn home_dir() -> Option<PathBuf> {
    env_nonempty("HOME").map(PathBuf::from)
}

fn normalize_path(path: &Path) -> PathBuf {
    let absolute = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join(path)
    };
    let mut normalized = PathBuf::new();
    for component in absolute.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                normalized.pop();
            }
            other => normalized.push(other.as_os_str()),
        }
    }
    normalized
}

fn find_git_root(start: &Path) -> Option<PathBuf> {
    for ancestor in start.ancestors() {
        if ancestor.join(".git").exists() {
            return Some(ancestor.to_path_buf());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn parse(text: &str) -> Result<Config, AppError> {
        Config::from_json_str(text)
    }

    #[test]
    fn default_config_matches_cli_defaults() {
        let config = Config::default_config();
        assert_eq!(config.provider, ProviderId::Openai);
        assert_eq!(config.active_model().as_deref(), Some("gpt-6-luna"));
        assert_eq!(
            config.models.get("groq").map(String::as_str),
            Some("openai/gpt-oss-120b")
        );
        assert_eq!(
            config.models.get("openrouter").map(String::as_str),
            Some("openrouter/free")
        );
        assert!(!config.models.contains_key("ollama"));
        assert!(!config.models.contains_key("lmstudio"));
        assert!(!config.models.contains_key("llamacpp"));
        assert!(!config.models.contains_key("custom"));
        assert_eq!(config.extra.get("accessible"), Some(&Value::Bool(false)));
        assert!(config.custom_base_url.is_none());
    }

    #[test]
    fn roundtrip_preserves_cli_fields_and_never_adds_keys() {
        let text = r#"{
            "version": 1,
            "provider": "groq",
            "models": { "groq": "openai/gpt-oss-120b", "openai": "gpt-6-luna" },
            "theme": "hush",
            "accessible": true,
            "keyScanShown": true,
            "costCaps": { "groq": 0.5 },
            "multi": { "compare": ["groq:openai/gpt-oss-120b", "openai:gpt-6-luna"] }
        }"#;
        let config = parse(text).expect("valid config");
        assert_eq!(config.provider, ProviderId::Groq);
        assert_eq!(config.active_model().as_deref(), Some("openai/gpt-oss-120b"));
        assert_eq!(config.extra.get("theme"), Some(&json!("hush")));
        assert_eq!(config.extra.get("accessible"), Some(&json!(true)));
        assert_eq!(config.extra.get("keyScanShown"), Some(&json!(true)));
        assert_eq!(config.extra.get("costCaps"), Some(&json!({ "groq": 0.5 })));

        let output = config.to_json_string();
        let value: Value = serde_json::from_str(&output).expect("valid JSON output");
        let object = value.as_object().expect("object");
        assert_eq!(object.get("version"), Some(&json!(1)));
        assert_eq!(object.get("provider"), Some(&json!("groq")));
        assert_eq!(object.get("theme"), Some(&json!("hush")));
        assert_eq!(object.get("accessible"), Some(&json!(true)));
        assert_eq!(object.get("keyScanShown"), Some(&json!(true)));
        assert_eq!(object.get("costCaps"), Some(&json!({ "groq": 0.5 })));
        assert!(object.get("multi").is_some());
        assert!(object.get("apiKey").is_none());
        assert!(object.get("api_key").is_none());
        assert!(object.get("keys").is_none());
        assert!(output.ends_with('\n'));

        let reparsed = parse(&output).expect("reparse");
        assert_eq!(reparsed, config);
    }

    #[test]
    fn rejects_bad_configs() {
        assert!(parse("not json").is_err());
        assert!(parse("[]").is_err());
        assert!(parse(r#"{"version":2,"provider":"openai","models":{}}"#).is_err());
        assert!(parse(r#"{"version":1,"provider":"google","models":{}}"#).is_err());
        assert!(parse(r#"{"version":1,"provider":"openai"}"#).is_err());
        assert!(parse(r#"{"version":1,"provider":"openai","models":[]}"#).is_err());
        assert!(parse(r#"{"version":1,"provider":"openai","models":{"unknown":"x"}}"#).is_err());
        assert!(parse(r#"{"version":1,"provider":"openai","models":{"openai":"  "}}"#).is_err());
        assert!(parse(r#"{"version":1,"provider":"openai","models":{"openai":"a\nb"}}"#).is_err());
        assert!(parse(
            r#"{"version":1,"provider":"custom","models":{},"customBaseUrl":"http://example.com/v1"}"#
        )
        .is_err());
        assert!(parse(
            r#"{"version":1,"provider":"custom","models":{},"customBaseUrl":"https://example.com/v1?x=1"}"#
        )
        .is_err());
        assert!(parse(
            r#"{"version":1,"provider":"custom","models":{},"customBaseUrl":123}"#
        )
        .is_err());
    }

    #[test]
    fn accepts_valid_custom_base_url_and_normalizes_it() {
        let config = parse(
            r#"{"version":1,"provider":"custom","models":{"custom":"my-model"},"customBaseUrl":"https://api.example.com/v1/"}"#,
        )
        .expect("valid custom config");
        assert_eq!(config.custom_base_url.as_deref(), Some("https://api.example.com/v1"));
        assert_eq!(config.active_model().as_deref(), Some("my-model"));

        let local = parse(
            r#"{"version":1,"provider":"custom","models":{},"customBaseUrl":"http://localhost:1234/v1"}"#,
        )
        .expect("loopback http is allowed");
        assert_eq!(local.custom_base_url.as_deref(), Some("http://localhost:1234/v1"));
    }

    #[test]
    fn set_model_validates_and_trims() {
        let mut config = Config::default_config();
        config.set_model(ProviderId::Groq, "  openai/gpt-oss-20b  ").unwrap();
        assert_eq!(
            config.model_for(ProviderId::Groq).as_deref(),
            Some("openai/gpt-oss-20b")
        );
        assert!(config.set_model(ProviderId::Groq, "   ").is_err());
        assert!(config.set_model(ProviderId::Groq, "a\nb").is_err());
        assert!(config.set_model(ProviderId::Groq, &"x".repeat(301)).is_err());
        assert!(config.set_model(ProviderId::Groq, &"x".repeat(300)).is_ok());
    }

    #[test]
    fn set_provider_keeps_models_and_fills_defaults() {
        let mut config = Config::default_config();
        config.set_model(ProviderId::Groq, "custom-groq-model").unwrap();
        config.set_provider(ProviderId::Groq);
        assert_eq!(config.provider, ProviderId::Groq);
        assert_eq!(config.active_model().as_deref(), Some("custom-groq-model"));

        config.set_provider(ProviderId::Anthropic);
        assert_eq!(config.active_model().as_deref(), Some("claude-haiku-5-5"));

        config.set_provider(ProviderId::Ollama);
        assert_eq!(config.provider, ProviderId::Ollama);
        assert_eq!(config.active_model(), None);
    }

    #[test]
    fn set_custom_base_url_validates_and_clears() {
        let mut config = Config::default_config();
        config.set_custom_base_url(Some("https://api.example.com/v1/")).unwrap();
        assert_eq!(config.custom_base_url.as_deref(), Some("https://api.example.com/v1"));
        assert!(config.set_custom_base_url(Some("http://example.com/v1")).is_err());
        assert!(config.set_custom_base_url(Some("https://user:pass@example.com/v1")).is_err());
        assert!(config.set_custom_base_url(Some("not a url")).is_err());
        config.set_custom_base_url(Some("   ")).unwrap();
        assert!(config.custom_base_url.is_none());
        config.set_custom_base_url(Some("http://127.0.0.1:8080/v1")).unwrap();
        config.set_custom_base_url(None).unwrap();
        assert!(config.custom_base_url.is_none());
    }

    #[test]
    fn save_and_load_roundtrip() {
        let temp = tempfile::tempdir().unwrap();
        let paths = paths_for_dir(temp.path().join("keyhush"));
        assert_eq!(load_config(&paths).unwrap(), None);

        let mut config = Config::default_config();
        config.set_provider(ProviderId::Groq);
        config.set_model(ProviderId::Groq, "openai/gpt-oss-20b").unwrap();
        config.extra.insert("theme".to_string(), json!("hush"));
        save_config(&paths, &config).unwrap();

        assert!(paths.config_file.exists());
        assert!(!paths.credentials_file.exists());
        let loaded = load_config(&paths).unwrap().expect("config exists");
        assert_eq!(loaded, config);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&paths.config_file).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
    }

    #[test]
    fn load_reports_path_for_bad_json_without_echoing_contents() {
        let temp = tempfile::tempdir().unwrap();
        let paths = paths_for_dir(temp.path().join("keyhush"));
        fs::create_dir_all(&paths.config_dir).unwrap();
        fs::write(&paths.config_file, "{ not json secret-value").unwrap();
        let error = load_config(&paths).unwrap_err();
        assert_eq!(error.kind, ErrorKind::Config);
        assert!(error.message.contains("config.json"));
        assert!(!error.message.contains("secret-value"));
    }

    #[test]
    fn repo_guard_rejects_config_folder_inside_git_repo() {
        let temp = tempfile::tempdir().unwrap();
        let project = temp.path().join("project");
        fs::create_dir_all(project.join(".git")).unwrap();
        let error = paths_for_config_dir(project.join("cfg")).unwrap_err();
        assert_eq!(error.kind, ErrorKind::Config);
        assert!(error.message.contains("Refusing to use a config folder"));
        assert!(error.hint.is_some());

        let outside = paths_for_config_dir(temp.path().join("cfg")).unwrap();
        assert_eq!(outside.config_file, temp.path().join("cfg").join("config.json"));
        assert_eq!(
            outside.credentials_file,
            temp.path().join("cfg").join("credentials.json")
        );
    }

    #[test]
    fn paths_for_dir_uses_cli_file_names() {
        let paths = paths_for_dir(PathBuf::from("/tmp/keyhush-test"));
        assert_eq!(paths.config_file, PathBuf::from("/tmp/keyhush-test/config.json"));
        assert_eq!(
            paths.credentials_file,
            PathBuf::from("/tmp/keyhush-test/credentials.json")
        );
    }
}
